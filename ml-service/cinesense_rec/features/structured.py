"""Structured similarity features: genres, language, year bucket, runtime bucket.

Fusion trick: if text and structured vectors are each unit-length, then
concat(sqrt(a) * text, sqrt(1 - a) * struct) is also unit-length and its dot
product equals a * text_sim + (1 - a) * struct_sim. So fused similarity is
still a single matrix multiply.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

YEAR_BUCKETS = [0, 1970, 1980, 1990, 2000, 2010, 2015, 2020, 9999]
RUNTIME_BUCKETS = [0, 30, 60, 90, 120, 150, 9999]
TOP_LANGUAGES = 20


def structured_matrix(catalog: pd.DataFrame) -> np.ndarray:
    genres = sorted({g for gs in catalog["genres"] for g in gs})
    langs = catalog["original_language"].value_counts().head(TOP_LANGUAGES).index.tolist()
    g_idx = {g: i for i, g in enumerate(genres)}
    l_idx = {l: i for i, l in enumerate(langs)}
    n = len(catalog)
    G = np.zeros((n, len(genres)), np.float32)
    L = np.zeros((n, len(langs) + 1), np.float32)
    Y = np.zeros((n, len(YEAR_BUCKETS)), np.float32)
    R = np.zeros((n, len(RUNTIME_BUCKETS)), np.float32)
    for i, r in enumerate(catalog.itertuples(index=False)):
        for g in r.genres:
            G[i, g_idx[g]] = 1.0
        L[i, l_idx.get(r.original_language, len(langs))] = 1.0
        if pd.notna(r.year):
            Y[i, np.searchsorted(YEAR_BUCKETS, r.year, side="right")] = 1.0
        if pd.notna(r.runtime):
            R[i, np.searchsorted(RUNTIME_BUCKETS, r.runtime, side="right")] = 1.0
    G /= np.maximum(np.linalg.norm(G, axis=1, keepdims=True), 1e-9)
    # Weight blocks: genres matter most; each block is unit-length (or zero) before weighting.
    M = np.hstack([0.7 * G, 0.4 * L, 0.4 * Y, 0.4 * R])
    return M / np.maximum(np.linalg.norm(M, axis=1, keepdims=True), 1e-9)


def fuse(text: np.ndarray, struct: np.ndarray, a: float) -> np.ndarray:
    return np.hstack([np.sqrt(a) * text, np.sqrt(1.0 - a) * struct]).astype(np.float32)
