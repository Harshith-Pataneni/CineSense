"""Sentence encoders with their query / passage prefixes (from each model card).

All are 384-d bi-encoders. Outputs are L2-normalized, so cosine == dot product.
- e5 was trained with "query: " / "passage: " prefixes and expects them.
- bge recommends an instruction prefix for short retrieval queries only.
- MiniLM and gte use no prefixes.
"""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache

import numpy as np


@dataclass(frozen=True)
class EncoderSpec:
    name: str
    model_id: str
    query_prefix: str = ""
    passage_prefix: str = ""


ENCODERS: dict[str, EncoderSpec] = {
    "minilm": EncoderSpec("minilm", "sentence-transformers/all-MiniLM-L6-v2"),
    "bge-small": EncoderSpec(
        "bge-small", "BAAI/bge-small-en-v1.5",
        query_prefix="Represent this sentence for searching relevant passages: ",
    ),
    "e5-small": EncoderSpec("e5-small", "intfloat/e5-small-v2", "query: ", "passage: "),
    "gte-small": EncoderSpec("gte-small", "thenlper/gte-small"),
}
MAX_SEQ_LEN = 256


@lru_cache(maxsize=4)
def load_model(name: str):
    from sentence_transformers import SentenceTransformer

    model = SentenceTransformer(ENCODERS[name].model_id, device="cpu")
    model.max_seq_length = MAX_SEQ_LEN
    return model


def _encode(name: str, texts: list[str], batch_size: int, progress: bool) -> np.ndarray:
    emb = load_model(name).encode(
        texts, batch_size=batch_size, normalize_embeddings=True,
        convert_to_numpy=True, show_progress_bar=progress,
    )
    return emb.astype(np.float32)


def embed_passages(name: str, texts: list[str], batch_size: int = 128, progress: bool = False) -> np.ndarray:
    spec = ENCODERS[name]
    return _encode(name, [spec.passage_prefix + t for t in texts], batch_size, progress)


def embed_queries(name: str, texts: list[str], batch_size: int = 64) -> np.ndarray:
    spec = ENCODERS[name]
    return _encode(name, [spec.query_prefix + t for t in texts], batch_size, False)
