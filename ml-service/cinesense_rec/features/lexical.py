"""TF-IDF lexical baseline (also reused later as a hybrid retrieval component)."""
from __future__ import annotations

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.preprocessing import normalize


def tfidf_matrix(texts: list[str], max_features: int = 50_000) -> tuple[np.ndarray, TfidfVectorizer]:
    vec = TfidfVectorizer(
        max_features=max_features, ngram_range=(1, 2), min_df=2, sublinear_tf=True,
        stop_words="english", dtype=np.float32,
    )
    X = vec.fit_transform(texts)
    return normalize(X), vec  # sparse, rows L2-normalized
