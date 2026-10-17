"""Shared fixtures: a tiny synthetic MovieLens-like split."""
import numpy as np
import pandas as pd
import pytest

from cinesense_rec.eval import harness, split as S


@pytest.fixture()
def data(tmp_path, monkeypatch, request):
    monkeypatch.setattr(S, "SPLIT_PATH", tmp_path / "split.parquet")
    monkeypatch.setattr(S, "META_PATH", tmp_path / "meta.json")
    rng = np.random.default_rng(0)
    rows = []
    for u in range(40):
        items = rng.choice(60, size=35, replace=False)
        for t, i in enumerate(items):
            rating = 4.5 if t < 28 else rng.choice([1.0, 3.0])
            rows.append((u, int(i), rating, 1_000 + t * 10))
    ratings = pd.DataFrame(rows, columns=["userId", "movieId", "rating", "timestamp"])
    mapping = {i: f"movie:{i + 1}" for i in range(60)}
    sp, meta = S.make_split(ratings, mapping)
    S.save_split(sp, meta)
    d = S.load_eval_data([f"movie:{i + 1}" for i in range(60)], S.SPLIT_PATH)
    emb = np.eye(60, dtype=np.float32)
    pop = np.zeros(60, np.int64)
    for h in d.train:
        np.add.at(pop, h["idx"].to_numpy(), 1)
    order = np.argsort(-pop, kind="stable")
    pop_rank = np.empty_like(order); pop_rank[order] = np.arange(60)
    items = harness.ItemInfo(emb, [["Drama"]] * 60, pop, pop_rank, pop_rank < 12)
    request.node.raw = (ratings, mapping, meta)
    return sp, d, items


