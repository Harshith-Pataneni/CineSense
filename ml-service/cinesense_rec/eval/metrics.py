"""Ranking metrics, vectorized over users. Implemented from scratch on purpose.

Inputs everywhere:
  ranked: int array [U, K] of item indices, best first
  relevant: list of length U, each a 1-D int array of relevant item indices
"""
from __future__ import annotations

import numpy as np


def hit_matrix(ranked: np.ndarray, relevant: list[np.ndarray]) -> np.ndarray:
    """Boolean [U, K]: is ranked[u, i] relevant for user u?"""
    return np.stack([np.isin(row, rel) for row, rel in zip(ranked, relevant)]) if len(ranked) else np.zeros((0, ranked.shape[1]), bool)


def _n_rel(relevant: list[np.ndarray]) -> np.ndarray:
    return np.array([len(r) for r in relevant], dtype=np.float64)


def recall_at_k(hits: np.ndarray, relevant: list[np.ndarray], k: int) -> np.ndarray:
    return hits[:, :k].sum(1) / np.maximum(_n_rel(relevant), 1)


def precision_at_k(hits: np.ndarray, k: int) -> np.ndarray:
    return hits[:, :k].sum(1) / k


def hitrate_at_k(hits: np.ndarray, k: int) -> np.ndarray:
    return hits[:, :k].any(1).astype(np.float64)


def ndcg_at_k(hits: np.ndarray, relevant: list[np.ndarray], k: int) -> np.ndarray:
    """Binary relevance, log2 discount; ideal DCG puts min(|rel|, k) hits at the top."""
    discounts = 1.0 / np.log2(np.arange(2, k + 2))
    dcg = (hits[:, :k] * discounts).sum(1)
    ideal_n = np.minimum(_n_rel(relevant), k).astype(int)
    idcg = np.cumsum(discounts)[np.maximum(ideal_n - 1, 0)] * (ideal_n > 0)
    return np.divide(dcg, idcg, out=np.zeros_like(dcg), where=idcg > 0)


def map_at_k(hits: np.ndarray, relevant: list[np.ndarray], k: int) -> np.ndarray:
    h = hits[:, :k].astype(np.float64)
    prec_at_i = np.cumsum(h, 1) / np.arange(1, k + 1)
    denom = np.minimum(_n_rel(relevant), k)
    return np.divide((prec_at_i * h).sum(1), denom, out=np.zeros(len(h)), where=denom > 0)


def mrr(hits: np.ndarray) -> np.ndarray:
    """Reciprocal rank of the first hit within the ranked list (0 if none)."""
    rr = 1.0 / (hits.argmax(1) + 1)
    return np.where(hits.any(1), rr, 0.0)


# ---------- beyond accuracy ----------

def coverage(ranked: np.ndarray, n_items: int, k: int) -> float:
    return len(np.unique(ranked[:, :k])) / n_items


def long_tail_share(ranked: np.ndarray, is_head: np.ndarray, k: int) -> float:
    """Share of recommendations outside the head (top 20% most popular) items."""
    return float(1.0 - is_head[ranked[:, :k]].mean())


def avg_popularity_rank(ranked: np.ndarray, pop_rank: np.ndarray, k: int) -> float:
    """Mean popularity rank (0 = most popular) of recommended items; higher = more novel."""
    return float(pop_rank[ranked[:, :k]].mean())


def intra_list_diversity(ranked: np.ndarray, emb: np.ndarray, k: int) -> float:
    """Mean over lists of mean pairwise (1 - cosine) between recommended items."""
    E = emb[ranked[:, :k]]  # [U, k, d], rows unit-length
    sims = np.einsum("ukd,ujd->ukj", E, E)
    iu = np.triu_indices(k, 1)
    return float((1.0 - sims[:, iu[0], iu[1]]).mean())


def genre_entropy(ranked: np.ndarray, item_genres: list[list[int]], k: int) -> float:
    """Mean per-list Shannon entropy (bits) of the genre distribution in the top k."""
    out = []
    for row in ranked[:, :k]:
        counts: dict[int, int] = {}
        for i in row:
            for g in item_genres[i]:
                counts[g] = counts.get(g, 0) + 1
        if counts:
            p = np.array(list(counts.values()), dtype=np.float64)
            p /= p.sum()
            out.append(float(-(p * np.log2(p)).sum()))
    return float(np.mean(out)) if out else 0.0


def bootstrap_ci(values: np.ndarray, n_boot: int = 1000, seed: int = 0, alpha: float = 0.05) -> tuple[float, float]:
    """Percentile bootstrap CI for the mean of per-user values."""
    rng = np.random.default_rng(seed)
    n = len(values)
    means = values[rng.integers(0, n, size=(n_boot, n))].mean(1)
    return float(np.quantile(means, alpha / 2)), float(np.quantile(means, 1 - alpha / 2))
