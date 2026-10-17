"""Intrinsic content-similarity benchmark.

Weak ground truth: TMDB's own item-to-item recommendations. For every title
with >= MIN_RECS recommended titles inside the catalog, rank all other titles
by similarity and measure how many of those recommendations land in the top K.

Caveat: TMDB recommendations skew popular and franchise-heavy, so we also report
genre-consistency@10 (share of top-10 neighbours sharing >= 1 genre) and inspect
neighbours by hand.
"""
from __future__ import annotations

import numpy as np
import pandas as pd
import scipy.sparse as sp

MIN_RECS = 5
CHUNK = 1024


def ground_truth(catalog: pd.DataFrame) -> tuple[np.ndarray, list[np.ndarray]]:
    """(query row indices, list of relevant row-index arrays)."""
    pos = {k: i for i, k in enumerate(catalog["key"])}
    queries, relevant = [], []
    ok = catalog["text_quality"].to_numpy() == "ok"
    for i, recs in enumerate(catalog["tmdb_recommendation_keys"]):
        if not ok[i]:
            continue
        rel = np.array(sorted({pos[k] for k in recs if k in pos and pos[k] != i}), dtype=np.int64)
        if len(rel) >= MIN_RECS:
            queries.append(i)
            relevant.append(rel)
    return np.array(queries, dtype=np.int64), relevant


def neighbours(emb, queries: np.ndarray, k: int) -> np.ndarray:
    """Top-k neighbour rows for each query row (self excluded), dense or sparse emb."""
    out = np.empty((len(queries), k), dtype=np.int64)
    for start in range(0, len(queries), CHUNK):
        q = queries[start:start + CHUNK]
        if sp.issparse(emb):
            scores = (emb[q] @ emb.T).toarray()
        else:
            scores = emb[q] @ emb.T
        scores[np.arange(len(q)), q] = -np.inf
        idx = np.argpartition(-scores, k - 1, axis=1)[:, :k]
        order = np.argsort(-np.take_along_axis(scores, idx, axis=1), axis=1, kind="stable")
        out[start:start + len(q)] = np.take_along_axis(idx, order, axis=1)
    return out


def evaluate(emb, catalog: pd.DataFrame, queries: np.ndarray, relevant: list[np.ndarray]) -> dict:
    nn = neighbours(emb, queries, 20)
    genres = [set(g) for g in catalog["genres"]]
    r10, r20, rr, gc = [], [], [], []
    for row, rel, q in zip(nn, relevant, queries):
        hits = np.isin(row, rel)
        r10.append(hits[:10].sum() / min(len(rel), 10))
        r20.append(hits.sum() / min(len(rel), 20))
        first = np.flatnonzero(hits)
        rr.append(1.0 / (first[0] + 1) if len(first) else 0.0)
        qg = genres[q]
        gc.append(np.mean([bool(qg & genres[j]) for j in row[:10]]) if qg else np.nan)
    return {
        "recall@10": round(float(np.mean(r10)), 4),
        "recall@20": round(float(np.mean(r20)), 4),
        "mrr@20": round(float(np.mean(rr)), 4),
        "genre_consistency@10": round(float(np.nanmean(gc)), 4),
        "n_queries": int(len(queries)),
    }
