"""The hybrid recommender inside the offline harness (Stage 5 tuning + ablations).

Item space = MovieLens eval universe. Priors come from the train split only:
quality = Bayesian average of train-period ratings, popularity = train positive
counts. History = train positives (as rated `watched` events) + train-period
explicit negatives (as `disliked`), exactly like an app user's event log.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from cinesense_rec.eval.harness import ItemInfo, Recommender
from cinesense_rec.eval.split import EvalData
from cinesense_rec.models.baselines import bayesian_average
from cinesense_rec.models.tt_runtime import TwoTowerRuntime
from cinesense_rec.scoring import core
from cinesense_rec.scoring.hybrid import HybridScorer, ScoringConfig, UserSignal, genre_matrix, primary_genre_ids

# Ratings in [2.5, 4) are neutral: they carry no event in the simulated log.


class HybridRec(Recommender):
    def __init__(self, config: ScoringConfig, tt: TwoTowerRuntime | None, name: str = "hybrid",
                 preset: str | None = None, weights: core.Weights | None = None,
                 mmr_lambda: float | None = None, diversify: bool = True, k_out: int = 50):
        self.cfg, self.tt, self.name = config, tt, name
        self.preset, self.weights, self.mmr_lambda = preset, weights, mmr_lambda
        self.diversify, self.k_out = diversify, k_out

    def fit(self, data: EvalData, items: ItemInfo):
        n = len(data.item_keys)
        quality, _, _ = bayesian_average(data.train_ratings, n)
        years = items.extra.get("year")
        G, vocab = genre_matrix(items.genres)
        tt_emb = self.tt.item_emb[items.extra["artifact_rows"]] if self.tt is not None else None
        self.rows_full = items.extra["artifact_rows"]
        self.scorer = HybridScorer(
            content_emb=items.content_emb, quality=quality, popularity=items.train_pop.astype(np.float64),
            year=years if years is not None else np.full(n, np.nan), genre_matrix=G,
            is_tv=np.zeros(n, bool), primary_genre=primary_genre_ids(items.genres, vocab),
            config=self.cfg, tt_item_emb=tt_emb, ref_year=2020,
        )
        negs = data.train_ratings[data.train_ratings["part"] == "train_neg"]
        user_pos = {uid: i for i, uid in enumerate(data.users)}
        self.neg = {user_pos[uid]: (g["idx"].to_numpy(), g["timestamp"].to_numpy().astype(np.float64))
                    for uid, g in negs.groupby("userId")}
        self.data = data
        return self

    def _signal(self, h: pd.DataFrame, u: int | None) -> UserSignal:
        rows = h["idx"].to_numpy()
        base = np.array([core.event_weight("watched", r * 2.0) for r in h["rating"].to_numpy()], np.float32)
        ts = h["timestamp"].to_numpy().astype(np.float64)
        if u is not None and u in self.neg:
            n_idx, n_ts = self.neg[u]
            rows = np.concatenate([rows, n_idx])
            base = np.concatenate([base, np.full(len(n_idx), core.EVENT_WEIGHTS["disliked"], np.float32)])
            ts = np.concatenate([ts, n_ts])
        now = float(ts.max()) if len(ts) else 0.0
        return UserSignal(rows, base, ts, now).finalize(self.cfg.half_life_days)

    def score_histories(self, histories, users=None):
        n = len(self.data.item_keys)
        out = np.full((len(histories), n), -1.0, np.float32)
        tt_vecs = None
        if self.tt is not None:
            batch = [(self.rows_full[h["idx"].to_numpy()], h["rating"].to_numpy(np.float32),
                      h["timestamp"].to_numpy()) for h in histories]
            tt_vecs = self.tt.user_vectors(batch)
        mask = np.ones(n, bool)
        for b, h in enumerate(histories):
            u = None if users is None else int(users[b])
            sig = self._signal(h, u)
            sig.tt_vec = tt_vecs[b] if tt_vecs is not None else None
            m = mask.copy()
            m[sig.rows] = False
            r = self.scorer.rank(sig, m, self.k_out, preset=self.preset, weights=self.weights,
                                 mmr_lambda=self.mmr_lambda, diversify=self.diversify, mix=False)
            # Encode rank order as descending scores; everything else stays below.
            out[b, r.rows] = np.linspace(1.0, 0.5, len(r.rows), dtype=np.float32)
        return out
