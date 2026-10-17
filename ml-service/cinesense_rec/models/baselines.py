"""Stage 3 baselines B0-B5. All statistics come from the train split only
(leakage guard: no TMDB popularity or vote_average offline)."""
from __future__ import annotations

import numpy as np
import pandas as pd
import scipy.sparse as sp

from cinesense_rec.eval.harness import ItemInfo, Recommender
from cinesense_rec.eval.split import EvalData


class RandomRec(Recommender):
    name = "B0_random"

    def __init__(self, seed: int = 0):
        self.seed = seed

    def fit(self, data, items):
        self.n = len(data.item_keys)
        self.rng = np.random.default_rng(self.seed)
        return self

    def score_histories(self, histories, users=None):
        return self.rng.random((len(histories), self.n), dtype=np.float32)


class PopularityRec(Recommender):
    name = "B1_popularity"

    def fit(self, data, items):
        self.scores = items.train_pop.astype(np.float32)
        return self

    def score_histories(self, histories, users=None):
        return np.broadcast_to(self.scores, (len(histories), len(self.scores)))


def bayesian_average(train_ratings: pd.DataFrame, n_items: int, m_percentile: float = 50) -> tuple[np.ndarray, float, float]:
    """WR = v/(v+m) * R + m/(v+m) * C, per item, from train-period ratings."""
    g = train_ratings.groupby("idx")["rating"].agg(["mean", "size"])
    R = np.zeros(n_items, np.float64)
    v = np.zeros(n_items, np.float64)
    R[g.index.to_numpy()] = g["mean"].to_numpy()
    v[g.index.to_numpy()] = g["size"].to_numpy()
    C = float(train_ratings["rating"].mean())
    m = float(np.percentile(v[v > 0], m_percentile))
    return (v / (v + m)) * R + (m / (v + m)) * C, C, m


class BayesianAvgRec(Recommender):
    name = "B2_bayesian_avg"

    def fit(self, data, items):
        self.scores, self.C, self.m = bayesian_average(data.train_ratings, len(data.item_keys))
        self.scores = self.scores.astype(np.float32)
        return self

    def score_histories(self, histories, users=None):
        return np.broadcast_to(self.scores, (len(histories), len(self.scores)))


class ContentProfileRec(Recommender):
    """B3: mean of liked content embeddings. B4 (weighted=True): weights = rating - 3."""

    def __init__(self, weighted: bool = False):
        self.weighted = weighted
        self.name = "B4_content_weighted" if weighted else "B3_content_profile"

    def fit(self, data, items):
        self.E = items.content_emb
        return self

    def profiles(self, histories):
        P = np.zeros((len(histories), self.E.shape[1]), np.float32)
        for i, h in enumerate(histories):
            if len(h) == 0:
                continue
            w = (h["rating"].to_numpy(np.float32) - 3.0) if self.weighted else np.ones(len(h), np.float32)
            P[i] = w @ self.E[h["idx"].to_numpy()]
        return P / np.maximum(np.linalg.norm(P, axis=1, keepdims=True), 1e-9)

    def score_histories(self, histories, users=None):
        return self.profiles(histories) @ self.E.T


class ItemKNNRec(Recommender):
    """B5: item-based CF. Cosine similarity between item columns of the binary
    train user-item matrix, keeping the top `n_neighbors` per item; a user's
    score for item j = sum over history items i of sim(i, j)."""
    name = "B5_item_knn"

    def __init__(self, n_neighbors: int = 100, chunk: int = 1024):
        self.n_neighbors, self.chunk = n_neighbors, chunk

    def fit(self, data: EvalData, items: ItemInfo):
        n = len(data.item_keys)
        rows = np.concatenate([np.full(len(h), u) for u, h in enumerate(data.train)])
        cols = np.concatenate([h["idx"].to_numpy() for h in data.train])
        X = sp.csr_matrix((np.ones(len(rows), np.float32), (rows, cols)), shape=(len(data.train), n))
        X.data[:] = 1.0
        norms = np.sqrt(np.asarray(X.multiply(X).sum(0))).ravel()
        Xn = (X @ sp.diags(1.0 / np.maximum(norms, 1e-9))).tocsc().astype(np.float32)
        XnT = Xn.T.tocsr()
        sim_rows, sim_cols, sim_vals = [], [], []
        for start in range(0, n, self.chunk):
            block = (XnT[start:start + self.chunk] @ Xn).toarray()  # [chunk, n]
            for r in range(block.shape[0]):
                block[r, start + r] = 0.0
            k = min(self.n_neighbors, n - 1)
            top = np.argpartition(-block, k - 1, axis=1)[:, :k]
            vals = np.take_along_axis(block, top, axis=1)
            sim_rows.append(np.repeat(np.arange(start, start + block.shape[0]), k))
            sim_cols.append(top.ravel())
            sim_vals.append(vals.ravel())
        self.S = sp.csr_matrix(
            (np.concatenate(sim_vals), (np.concatenate(sim_rows), np.concatenate(sim_cols))), shape=(n, n)
        )
        self.n = n
        return self

    def score_histories(self, histories, users=None):
        rows = np.concatenate([np.full(len(h), i) for i, h in enumerate(histories)]) if histories else []
        cols = np.concatenate([h["idx"].to_numpy() for h in histories]) if histories else []
        H = sp.csr_matrix((np.ones(len(rows), np.float32), (rows, cols)), shape=(len(histories), self.n))
        return (H @ self.S).toarray()


BASELINES = {
    "random": RandomRec,
    "popularity": PopularityRec,
    "bayesian_avg": BayesianAvgRec,
    "content_profile": lambda: ContentProfileRec(weighted=False),
    "content_weighted": lambda: ContentProfileRec(weighted=True),
    "item_knn": ItemKNNRec,
}
