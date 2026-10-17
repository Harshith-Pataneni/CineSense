"""Brute-force top-k retrieval over an L2-normalized matrix.

At ~35k x 384 a full matrix-vector product takes a few milliseconds on CPU,
so approximate nearest-neighbour search is unnecessary.
"""
from __future__ import annotations

import numpy as np


def topk(
    query: np.ndarray, matrix: np.ndarray, k: int, mask: np.ndarray | None = None
) -> tuple[np.ndarray, np.ndarray]:
    """Return (row indices, scores) of the k highest dot products, best first.

    `mask` is a boolean array over rows; False rows are never returned.
    """
    scores = matrix @ query
    if mask is not None:
        scores = np.where(mask, scores, -np.inf)
        k = min(k, int(mask.sum()))
    k = min(k, scores.shape[0])
    if k <= 0:
        return np.empty(0, dtype=np.int64), np.empty(0, dtype=np.float32)
    idx = np.argpartition(-scores, k - 1)[:k]
    idx = idx[np.argsort(-scores[idx], kind="stable")]
    return idx, scores[idx]


def topk_batch(queries: np.ndarray, matrix: np.ndarray, k: int, exclude_self: bool = False) -> np.ndarray:
    """Top-k row indices for many queries at once (rows of `queries`), best first."""
    scores = queries @ matrix.T
    if exclude_self:
        np.fill_diagonal(scores, -np.inf)
    idx = np.argpartition(-scores, k - 1, axis=1)[:, :k]
    order = np.argsort(-np.take_along_axis(scores, idx, axis=1), axis=1, kind="stable")
    return np.take_along_axis(idx, order, axis=1)
