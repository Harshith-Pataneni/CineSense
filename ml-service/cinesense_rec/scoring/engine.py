"""Serving engine: `/v1/recommend` request dict -> response dict (docs/CONTRACT.md).

Loaded once per process. Pure with respect to the request: same request (with
the same `context.now` and `seed`) -> same response.
"""
from __future__ import annotations

import hashlib
import json
import time
from collections import OrderedDict
from pathlib import Path

import numpy as np
import pandas as pd
import yaml

from cinesense_rec.scoring import core
from cinesense_rec.scoring.hybrid import HybridScorer, ScoringConfig, UserSignal, genre_matrix, primary_genre_ids

PLATFORM_KEYS = ("netflix", "prime", "hotstar", "sonyliv", "zee5")
# Movie and TV genre vocabularies differ on TMDB; a filter on one name matches its siblings.
GENRE_SYNONYMS = {
    "Science Fiction": ["Sci-Fi & Fantasy"], "Fantasy": ["Sci-Fi & Fantasy"],
    "Sci-Fi & Fantasy": ["Science Fiction", "Fantasy"],
    "Action": ["Action & Adventure"], "Adventure": ["Action & Adventure"],
    "Action & Adventure": ["Action", "Adventure"],
    "War": ["War & Politics"], "War & Politics": ["War"],
    "Kids": ["Family"], "Family": ["Kids"],
}
MIN_VOTES_FOR_RATING_FILTER = 10
POSITIVE_DEFAULT_RATING10 = {"liked": 9.0, "watched": 8.0, "interested": 8.0}
REASON_SIM_THRESHOLD = 0.45
QUALITY_REASON_MIN = 7.5
MOOD_REASON_MIN_PCT = 0.8


def project_query(dense_q: np.ndarray, text: str, config: dict, lex_model, total_dim: int) -> np.ndarray:
    """Map a query into the item space exactly as items were built:
    [sqrt(a) * dense ; sqrt(1 - a) * lexical] (+ zeros for any structured block)."""
    parts = [dense_q.astype(np.float32)]
    a = config.get("lexical_a", 1.0)
    if a < 1.0 and lex_model is not None:
        parts = [np.sqrt(a) * parts[0], np.sqrt(1.0 - a) * lex_model.transform([text])[0]]
    q = np.concatenate(parts)
    s = config.get("structured_fusion_a", 1.0)
    if s < 1.0:
        q = np.sqrt(s) * q
    if q.shape[0] < total_dim:
        q = np.concatenate([q, np.zeros(total_dim - q.shape[0], np.float32)])
    return q.astype(np.float32)


class Engine:
    def __init__(self, artifacts_dir: Path, scoring_yaml: Path, encoder_fn=None):
        t0 = time.perf_counter()
        self.dir = artifacts_dir
        self.config = json.loads((artifacts_dir / "config.json").read_text())
        self.index = pd.read_parquet(artifacts_dir / "item_index.parquet")
        self.E = np.load(artifacts_dir / "content_emb.npy")
        raw_cfg = yaml.safe_load(scoring_yaml.read_text())
        self.raw_cfg = raw_cfg
        self.cfg = ScoringConfig.from_dict(raw_cfg)
        self.model_version = raw_cfg.get("model_version", self.config["version"])
        self.pos = {k: i for i, k in enumerate(self.index["key"])}

        self.tt = None
        model_dir = artifacts_dir / "model"
        if (model_dir / "two_tower.pt").exists():
            from cinesense_rec.models.tt_runtime import TwoTowerRuntime
            self.tt = TwoTowerRuntime(model_dir, self.E)

        idx = self.index
        C, m = float(raw_cfg["prior"]["C"]), float(raw_cfg["prior"]["m"])
        quality = core.bayesian_average(idx["vote_average"].to_numpy(np.float64),
                                        idx["vote_count"].to_numpy(np.float64), C, m)
        self.quality_wr = quality
        genres = idx["genres"].map(list).tolist()
        G, vocab = genre_matrix(genres)
        self.genre_vocab = vocab
        self.scorer = HybridScorer(
            content_emb=self.E, quality=quality, popularity=idx["popularity"].to_numpy(np.float64),
            year=idx["year"].astype("float64").to_numpy(), genre_matrix=G,
            is_tv=(idx["media_type"] == "tv").to_numpy(), primary_genre=primary_genre_ids(genres, vocab),
            config=self.cfg, tt_item_emb=self.tt.item_emb if self.tt is not None else None,
        )
        self._build_masks(G, vocab)
        self._encoder_fn = encoder_fn
        self.lex_model = None
        if self.config.get("lexical_a", 1.0) < 1.0:
            import joblib
            self.lex_model = joblib.load(artifacts_dir / "lexical.joblib")
        self._query_cache: OrderedDict[str, np.ndarray] = OrderedDict()
        self.load_seconds = time.perf_counter() - t0

    # ---------------- masks ----------------
    def _build_masks(self, G: np.ndarray, vocab: list[str]) -> None:
        idx = self.index
        self.servable = idx["in_streaming_catalog"].to_numpy()
        self.media = {mt: (idx["media_type"] == mt).to_numpy() for mt in ("movie", "tv")}
        on = idx["available_on"].map(set)
        self.platform = {p: on.map(lambda s, p=p: p in s).to_numpy() for p in PLATFORM_KEYS}
        self.genre_col = {g: G[:, i] > 0 for i, g in enumerate(vocab)}
        self.vote_average = idx["vote_average"].to_numpy(np.float64)
        self.vote_count = idx["vote_count"].to_numpy(np.int64)
        self.runtime = idx["runtime"].astype("float64").to_numpy()
        self.year = idx["year"].astype("float64").to_numpy()
        self.language = idx["original_language"].fillna("").to_numpy()

    def _genre_mask(self, names: list[str]) -> np.ndarray:
        m = np.zeros(len(self.index), bool)
        for name in names:
            for g in [name, *GENRE_SYNONYMS.get(name, [])]:
                if g in self.genre_col:
                    m |= self.genre_col[g]
        return m

    def filter_masks(self, f: dict) -> dict[str, np.ndarray]:
        """One boolean mask per active filter (so diagnostics can blame the strictest)."""
        out: dict[str, np.ndarray] = {}
        if f.get("media_type") in self.media:
            out["media_type"] = self.media[f["media_type"]]
        if f.get("platforms"):
            m = np.zeros(len(self.index), bool)
            for p in f["platforms"]:
                m |= self.platform.get(p, np.zeros(len(self.index), bool))
            out["platforms"] = m
        if f.get("genres_include"):
            out["genres_include"] = self._genre_mask(f["genres_include"])
        if f.get("genres_exclude"):
            out["genres_exclude"] = ~self._genre_mask(f["genres_exclude"])
        if f.get("min_rating") is not None:
            out["min_rating"] = (self.vote_average >= float(f["min_rating"])) & (
                self.vote_count >= MIN_VOTES_FOR_RATING_FILTER)
        if f.get("max_runtime") is not None:
            out["max_runtime"] = self.runtime <= float(f["max_runtime"])
        if f.get("year_from") is not None:
            out["year_from"] = self.year >= int(f["year_from"])
        if f.get("year_to") is not None:
            out["year_to"] = self.year <= int(f["year_to"])
        if f.get("languages"):
            out["languages"] = np.isin(self.language, list(f["languages"]))
        return out

    # ---------------- inputs ----------------
    def embed_query(self, text: str) -> np.ndarray:
        key = text.strip().lower()
        if key in self._query_cache:
            self._query_cache.move_to_end(key)
            return self._query_cache[key]
        if self._encoder_fn is None:
            from cinesense_rec.features.encoders import embed_queries
            vec = embed_queries(self.config["encoder"], [text])[0]
        else:
            vec = self._encoder_fn(text)
        vec = project_query(vec, text, self.config, self.lex_model, self.E.shape[1])
        self._query_cache[key] = vec
        if len(self._query_cache) > 1000:
            self._query_cache.popitem(last=False)
        return vec

    def parse_history(self, history: list[dict], now: float) -> tuple[UserSignal, list[str], np.ndarray]:
        rows, base, ts, unknown, r10 = [], [], [], [], []
        for h in history:
            key = h.get("key")
            if key not in self.pos:
                unknown.append(key)
                continue
            rating = h.get("rating")
            rows.append(self.pos[key])
            base.append(core.event_weight(h.get("event", ""), rating))
            t = h.get("ts")
            ts.append(pd.Timestamp(t).timestamp() if t else now)
            r10.append(rating if rating is not None else POSITIVE_DEFAULT_RATING10.get(h.get("event"), 8.0))
        sig = UserSignal(np.array(rows, np.int64), np.array(base, np.float32),
                         np.array(ts, np.float64), now).finalize(self.cfg.half_life_days)
        if self.tt is not None and sig.n_pos > 0:
            pos = sig.base_w > 0
            sig.tt_vec = self.tt.user_vector(sig.rows[pos], np.array(r10, np.float32)[pos] / 2.0, sig.ts[pos])
        return sig, unknown, np.array(rows, np.int64)

    # ---------------- main entry ----------------
    def recommend(self, req: dict) -> dict:
        ctx = req.get("context") or {}
        filters = req.get("filters") or {}
        k = int(req.get("k", 20))
        mode = ctx.get("mode", "feed")
        now = float(ctx["now"]) if ctx.get("now") is not None else time.time()
        seed = ctx.get("seed")
        sig, unknown, hist_rows = self.parse_history((req.get("user") or {}).get("history") or [], now)

        if ctx.get("mood_text"):
            sig.mood_vec = self.embed_query(ctx["mood_text"])
        if mode == "similar":
            seed_key = ctx.get("seed_key")
            if seed_key not in self.pos:
                return self._empty(k, unknown, reason=f"unknown seed_key {seed_key}")
            sig.seed_row = self.pos[seed_key]

        base = self.servable.copy()
        excluded = np.zeros(len(base), bool)
        excluded[hist_rows] = True
        for key in req.get("exclude_keys") or []:
            if key in self.pos:
                excluded[self.pos[key]] = True
        if sig.seed_row is not None:
            excluded[sig.seed_row] = True
        base &= ~excluded
        fmasks = self.filter_masks(filters)
        mask = base.copy()
        for m in fmasks.values():
            mask &= m

        diagnostics = {"n_candidates": int(base.sum()), "n_after_filters": int(mask.sum()),
                       "snapshot_date": self.config["snapshot_date"]}
        if unknown:
            diagnostics["unknown_keys"] = unknown[:20]
        if mask.sum() < k and fmasks:
            diagnostics["relaxation_hint"] = self._relaxation_hint(base, fmasks)

        if mode == "decider":
            rng = np.random.default_rng(seed)
            ranked = self.scorer.decide(sig, mask, rng)
        else:
            ranked = self.scorer.rank(sig, mask, k, mix=None if not filters.get("media_type") else False)
        diagnostics["n_retrieved"] = ranked.n_candidates
        diagnostics["preset"] = ranked.preset
        items = [self._item(int(r), float(s), ranked, i, sig, ctx) for i, (r, s) in
                 enumerate(zip(ranked.rows, ranked.scores))]
        return {"model_version": self.model_version, "items": items, "diagnostics": diagnostics}

    def _empty(self, k: int, unknown: list[str], reason: str) -> dict:
        d = {"n_candidates": 0, "n_after_filters": 0, "relaxation_hint": reason}
        if unknown:
            d["unknown_keys"] = unknown[:20]
        return {"model_version": self.model_version, "items": [], "diagnostics": d}

    def _relaxation_hint(self, base: np.ndarray, fmasks: dict[str, np.ndarray]) -> str:
        n = max(int(base.sum()), 1)
        worst, worst_share = None, -1.0
        for name, m in fmasks.items():
            share = 1.0 - (base & m).sum() / n
            if share > worst_share:
                worst, worst_share = name, share
        return f"{worst} removed {worst_share:.0%} of candidates"

    def _item(self, row: int, score: float, ranked, pos: int, sig: UserSignal, ctx: dict) -> dict:
        r = self.index.iloc[row]
        reasons = []
        positive = sig.weights > 0
        if positive.any():
            sims = self.E[sig.rows[positive]] @ self.E[row]
            contrib = sig.weights[positive] * sims
            j = int(np.argmax(contrib))
            if sims[j] >= REASON_SIM_THRESHOLD:
                src = self.index.iloc[int(sig.rows[positive][j])]
                reasons.append({"type": "because_liked",
                                "payload": {"key": src["key"], "title": src["title"], "similarity": round(float(sims[j]), 3)}})
            liked_genres = {g for gr in sig.rows[positive] for g in self.index.iloc[int(gr)]["genres"]}
            shared = [g for g in r["genres"] if g in liked_genres]
            if shared:
                reasons.append({"type": "shared_genre", "payload": {"genres": shared[:3]}})
        if self.quality_wr[row] >= QUALITY_REASON_MIN:
            reasons.append({"type": "quality", "payload": {"rating": round(float(r["vote_average"]), 1),
                                                            "votes": int(r["vote_count"])}})
        mood_pct = ranked.normed.get("mood")
        if mood_pct is not None and mood_pct[pos] >= MOOD_REASON_MIN_PCT:
            reasons.append({"type": "mood_match", "payload": {"mood_text": ctx.get("mood_text")}})
        return {
            "key": r["key"], "title": r["title"],
            "year": None if pd.isna(r["year"]) else int(r["year"]),
            "media_type": r["media_type"], "poster_path": r["poster_path"],
            "rating": round(float(r["vote_average"]), 1), "votes": int(r["vote_count"]),
            "genres": list(r["genres"]), "platforms": list(r["available_on"]),
            "overview": r["overview"], "score": round(score, 4), "reasons": reasons,
        }

    # ---------------- other endpoints ----------------
    def rank_keys(self, req: dict) -> dict:
        """Rank an arbitrary candidate list for a user (`Sort by For You`)."""
        keys = [k for k in req.get("candidate_keys", []) if k in self.pos]
        if not keys:
            return {"model_version": self.model_version, "keys": [], "scores": []}
        now = time.time()
        sig, _, _ = self.parse_history((req.get("user") or {}).get("history") or [], now)
        mask = np.zeros(len(self.index), bool)
        mask[[self.pos[k] for k in keys]] = True
        r = self.scorer.rank(sig, mask, len(keys), diversify=False)
        ranked = [self.index.at[int(i), "key"] for i in r.rows]
        rest = [k for k in keys if k not in set(ranked)]
        return {"model_version": self.model_version, "keys": ranked + rest,
                "scores": [round(float(s), 4) for s in r.scores] + [0.0] * len(rest)}

    def taste(self, req: dict) -> dict:
        """Compact taste summary for the agent: never raw history."""
        sig, _, _ = self.parse_history((req.get("user") or {}).get("history") or [], time.time())
        pos = sig.base_w > 0
        counts: dict[str, float] = {}
        for row, w in zip(sig.rows[pos], sig.weights[pos]):
            for g in self.index.iloc[int(row)]["genres"]:
                counts[g] = counts.get(g, 0.0) + float(w)
        top = [g for g, _ in sorted(counts.items(), key=lambda kv: -kv[1])[:6]]
        order = np.argsort(-sig.ts[pos], kind="stable")[:5]
        recent = [{"key": self.index.at[int(r), "key"], "title": self.index.at[int(r), "title"]}
                  for r in sig.rows[pos][order]]
        langs: dict[str, int] = {}
        for row in sig.rows[pos]:
            lang = self.language[int(row)]
            langs[lang] = langs.get(lang, 0) + 1
        return {
            "n_positive": int(pos.sum()), "n_negative": int((sig.base_w < 0).sum()),
            "top_genres": top, "top_languages": [l for l, _ in sorted(langs.items(), key=lambda kv: -kv[1])[:3]],
            "recent_likes": recent,
        }

    def version_info(self) -> dict:
        def sha(p: Path) -> str | None:
            return hashlib.sha1(p.read_bytes()).hexdigest()[:12] if p.exists() else None
        return {
            "model_version": self.model_version,
            "artifact_version": self.config["version"],
            "encoder": self.config["encoder"], "template": self.config["template"],
            "catalog_hash": self.config["catalog_hash"], "snapshot_date": self.config["snapshot_date"],
            "two_tower": self.tt is not None,
            "hashes": {"content_emb": self.config.get("content_emb_sha1"),
                       "scoring_yaml": hashlib.sha1(yaml.safe_dump(self.raw_cfg).encode()).hexdigest()[:12],
                       "two_tower": sha(self.dir / "model" / "two_tower.pt")},
            "titles": int(self.servable.sum()),
        }
