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


class LexicalModel:
    """TF-IDF -> truncated SVD (LSA) -> L2-normalized dense vectors. Fitted once on the
    catalog, saved with the artifacts, and reused to project query text at serving time."""

    def __init__(self, dim: int = 256, seed: int = 0):
        self.dim, self.seed = dim, seed

    def fit_transform(self, texts: list[str]) -> np.ndarray:
        from sklearn.decomposition import TruncatedSVD
        X, self.vectorizer = tfidf_matrix(texts)
        self.svd = TruncatedSVD(n_components=self.dim, random_state=self.seed)
        return self._norm(self.svd.fit_transform(X))

    def transform(self, texts: list[str]) -> np.ndarray:
        X = normalize(self.vectorizer.transform(texts))
        return self._norm(self.svd.transform(X))

    @staticmethod
    def _norm(Z) -> np.ndarray:
        Z = np.asarray(Z, dtype=np.float32)
        return Z / np.maximum(np.linalg.norm(Z, axis=1, keepdims=True), 1e-9)


def lexical_dense(texts: list[str], dim: int = 256, seed: int = 0) -> np.ndarray:
    """TF-IDF compressed with truncated SVD (LSA) to a dense, L2-normalized matrix,
    so it can be fused with the encoder embeddings in one matrix multiply."""
    return LexicalModel(dim, seed).fit_transform(texts)
