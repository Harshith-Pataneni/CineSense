"""Hybrid scorer: retrieve -> filter -> features -> fuse -> diversify.

`HybridScorer` works on plain arrays over some item set, so the same code runs
  - online (Engine): over the whole catalog with TMDB-based priors, and
  - offline (HybridRec): over the MovieLens eval universe with train-split priors
    (the leakage guard: no TMDB popularity or vote_average in offline evaluation).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

import numpy as np

from cinesense_rec.scoring import core

PRESETS = ("personalized", "cold_start", "mood", "similar")


@dataclass
class ScoringConfig:
    presets: dict[str, core.Weights]
    mmr_lambda: float = 0.7
    genre_cap: int | None = 3
    retrieve_k: int = 300
    prior_k: int = 200
    min_history_tt: int = 5
    half_life_days: float = 90.0
    recency_half_life_years: float = 8.0
    rocchio_gamma: float = 0.5
    decider_top: int = 50
    decider_temperature: float = 0.2
    mix_media: bool = True

    @classmethod
    def from_dict(cls, d: dict) -> "ScoringConfig":
        presets = {k: core.Weights.from_dict(v) for k, v in d["presets"].items()}
        rest = {k: v for k, v in d.items() if k in cls.__dataclass_fields__ and k != "presets"}
        return cls(presets=presets, **rest)


@dataclass
class UserSignal:
    rows: np.ndarray            # item rows in this scorer's item space
    base_w: np.ndarray          # event weights (signed)
    ts: np.ndarray              # seconds
    now: float
    tt_vec: np.ndarray | None = None   # user-tower output, if available
    mood_vec: np.ndarray | None = None
    seed_row: int | None = None        # "similar" mode

    weights: np.ndarray = field(init=False)

    def finalize(self, half_life_days: float) -> "UserSignal":
        self.weights = core.decayed_weights(self.base_w, self.ts, self.now, half_life_days)
        return self

    @property
    def n_pos(self) -> int:
        return int((self.base_w > 0).sum())


@dataclass
class Ranked:
    rows: np.ndarray
    scores: np.ndarray
    normed: dict[str, np.ndarray]     # per-feature percentiles, aligned with rows
    preset: str
    profile: np.ndarray | None
    n_candidates: int


class HybridScorer:
    def __init__(self, content_emb: np.ndarray, quality: np.ndarray, popularity: np.ndarray,
                 year: np.ndarray, genre_matrix: np.ndarray, is_tv: np.ndarray, primary_genre: np.ndarray,
                 config: ScoringConfig, tt_item_emb: np.ndarray | None = None, ref_year: int = 2026):
        self.E = content_emb
        self.T = tt_item_emb
        self.quality = quality.astype(np.float64)
        self.popularity = np.log1p(np.maximum(popularity, 0)).astype(np.float64)
        yrs = np.where(np.isnan(year), ref_year - 30, year)
        self.recency = np.power(0.5, np.maximum(ref_year - yrs, 0) / config.recency_half_life_years)
        self.G = genre_matrix.astype(np.float32)   # [N, n_genres] multi-hot
        self.is_tv = is_tv
        self.primary_genre = primary_genre
        self.cfg = config
        self._prior = None

    # ---------- retrieval ----------
    def _top(self, scores: np.ndarray, mask: np.ndarray, k: int) -> np.ndarray:
        s = np.where(mask, scores, -np.inf)
        k = min(k, int(mask.sum()))
        if k <= 0:
            return np.empty(0, np.int64)
        return np.argpartition(-s, k - 1)[:k]

    def prior_scores(self) -> np.ndarray:
        if self._prior is None:
            q = core.percentile_rank(self.quality)
            p = core.percentile_rank(self.popularity)
            self._prior = 0.6 * q + 0.4 * p
        return self._prior

    def choose_preset(self, u: UserSignal) -> str:
        if u.seed_row is not None:
            return "similar"
        if u.mood_vec is not None:
            return "mood"
        return "personalized" if u.n_pos >= self.cfg.min_history_tt else "cold_start"

    def rank(self, u: UserSignal, mask: np.ndarray, k: int, preset: str | None = None,
             weights: core.Weights | None = None, mmr_lambda: float | None = None,
             diversify: bool = True, mix: bool | None = None) -> Ranked:
        cfg = self.cfg
        preset = preset or self.choose_preset(u)
        w = weights or cfg.presets[preset]
        profile = core.rocchio_profile(self.E, u.rows, u.weights, gamma=cfg.rocchio_gamma) if len(u.rows) else None
        use_tt = self.T is not None and u.tt_vec is not None and u.n_pos >= cfg.min_history_tt

        # 1. candidate generation (each retriever within the filter mask)
        lists = []
        s_tt = self.T @ u.tt_vec if use_tt else None
        s_content = self.E @ profile if profile is not None else None
        s_mood = self.E[:, :u.mood_vec.shape[0]] @ u.mood_vec if u.mood_vec is not None else None
        s_seed = None
        if u.seed_row is not None:
            s_seed = self.E @ self.E[u.seed_row]
            lists.append(self._top(s_seed, mask, cfg.retrieve_k))
            if self.T is not None:
                lists.append(self._top(self.T @ self.T[u.seed_row], mask, cfg.retrieve_k))
        for s, wt in ((s_tt, w.tt), (s_content, w.content), (s_mood, w.mood)):
            if s is not None and wt > 0:
                lists.append(self._top(s, mask, cfg.retrieve_k))
        if u.n_pos < cfg.min_history_tt or not lists:
            lists.append(self._top(self.prior_scores(), mask, cfg.prior_k))
        cand = np.unique(np.concatenate(lists)) if lists else np.empty(0, np.int64)
        if len(cand) == 0:
            return Ranked(cand, np.empty(0, np.float32), {}, preset, profile, 0)

        # 2. features on candidates
        genre_aff = None
        if profile is not None and w.genre > 0:
            pos = u.weights > 0
            dist = (u.weights[pos, None] * self.G[u.rows[pos]]).sum(0)
            if dist.sum() > 0:
                genre_aff = self.G[cand] @ (dist / dist.sum())
        feats = {
            "tt": s_tt[cand] if s_tt is not None else None,
            "content": (s_seed if s_seed is not None else s_content)[cand]
                       if (s_seed is not None or s_content is not None) else None,
            "mood": s_mood[cand] if s_mood is not None else None,
            "quality": self.quality[cand],
            "popularity": self.popularity[cand],
            "recency": self.recency[cand],
            "genre": genre_aff,
        }
        if u.seed_row is not None and self.T is not None:
            feats["tt"] = (self.T[cand] @ self.T[u.seed_row])
        score, normed = core.fuse(feats, w, len(cand))
        total_w = sum(getattr(w, f) for f in normed) or 1.0
        score = score / total_w  # keep fused scores in [0, 1] so MMR lambda is meaningful

        # 3. diversity re-rank
        lam = cfg.mmr_lambda if mmr_lambda is None else mmr_lambda
        if diversify:
            pre = np.argsort(-score, kind="stable")[: max(k * 5, 100)]
            pick = core.mmr(score[pre], self.E[cand[pre]], k, lam,
                            primary_genre=self.primary_genre[cand[pre]], genre_cap=cfg.genre_cap)
            order = pre[pick]
            if (cfg.mix_media if mix is None else mix):
                order = core.ensure_mix(order, self.is_tv[cand], window=min(10, k))[:k]
        else:
            order = np.argsort(-score, kind="stable")[:k]
        return Ranked(cand[order], score[order], {f: v[order] for f, v in normed.items()},
                      preset, profile, len(cand))

    def decide(self, u: UserSignal, mask: np.ndarray, rng: np.random.Generator) -> Ranked:
        """Decider mode: personalized + quality-aware, but still random."""
        r = self.rank(u, mask, self.cfg.decider_top, diversify=False)
        if len(r.rows) == 0:
            return r
        j = core.softmax_sample(r.scores, self.cfg.decider_temperature, rng)
        return Ranked(r.rows[[j]], r.scores[[j]], {f: v[[j]] for f, v in r.normed.items()},
                      r.preset, r.profile, r.n_candidates)


def genre_matrix(genres: list[list[str]], vocab: list[str] | None = None) -> tuple[np.ndarray, list[str]]:
    vocab = vocab or sorted({g for gs in genres for g in gs})
    pos = {g: i for i, g in enumerate(vocab)}
    G = np.zeros((len(genres), len(vocab)), np.float32)
    for i, gs in enumerate(genres):
        for g in gs:
            if g in pos:
                G[i, pos[g]] = 1.0
    return G, vocab


def primary_genre_ids(genres: list[list[str]], vocab: list[str]) -> np.ndarray:
    pos = {g: i for i, g in enumerate(vocab)}
    return np.array([pos[gs[0]] if len(gs) and gs[0] in pos else -1 for gs in genres], np.int64)


TTUserFn = Callable[[np.ndarray, np.ndarray, np.ndarray], np.ndarray | None]
