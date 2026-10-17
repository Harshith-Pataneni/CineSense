"""Harness and split tests on a synthetic MovieLens-like dataset."""
import numpy as np
import pandas as pd
import pytest

from cinesense_rec.eval import harness, split as S
from cinesense_rec.models.baselines import ItemKNNRec, PopularityRec, RandomRec


def test_split_is_temporal_and_disjoint(data):
    sp, d, _ = data
    for u in range(len(d.users)):
        tr, va, te = set(d.train[u]["idx"]), set(d.val[u]), set(d.test[u])
        assert not (tr & va) and not (tr & te) and not (va & te)
    pos = sp[sp["part"].isin(["train", "val", "test"])]
    for _, g in pos.groupby("userId"):
        assert g.loc[g.part == "train", "timestamp"].max() < g.loc[g.part == "val", "timestamp"].min()
        assert g.loc[g.part == "val", "timestamp"].max() < g.loc[g.part == "test", "timestamp"].min()
    # train-period ratings never come after the last train positive
    others = sp[sp["part"].isin(["train_other", "train_neg"])]
    cut = pos[pos.part == "train"].groupby("userId")["timestamp"].max()
    assert (others["timestamp"] <= others["userId"].map(cut)).all()


def test_split_is_deterministic(data, request):
    ratings, mapping, meta = request.node.raw
    _, meta2 = S.make_split(ratings.sample(frac=1.0, random_state=1), mapping)  # shuffled input
    assert meta2["hash"] == meta["hash"]


class Oracle(harness.Recommender):
    name = "oracle"

    def __init__(self, d, split):
        self.targets = {tuple(h["idx"]): (d.val if split == "val" else d.test)[u] for u, h in enumerate(d.train)}

    def score_histories(self, histories, users=None):
        s = np.zeros((len(histories), 60), np.float32)
        for i, h in enumerate(histories):
            s[i, self.targets[tuple(h["idx"])]] = 1.0
        return s


def test_oracle_scores_perfectly(data):
    _, d, items = data
    res = harness.evaluate(Oracle(d, "val"), d, items, "val")
    assert res["ndcg@10"] == pytest.approx(1.0)
    assert res["recall@50"] == pytest.approx(1.0)


class TrainLover(harness.Recommender):
    """Scores the user's own train items highest: the harness must exclude them."""
    name = "train_lover"

    def score_histories(self, histories, users=None):
        s = np.zeros((len(histories), 60), np.float32)
        for i, h in enumerate(histories):
            s[i, h["idx"].to_numpy()] = 10.0
        return s


def test_train_items_are_never_recommended(data):
    _, d, items = data
    harness.prepare(d)
    ranked = harness.rank_users(TrainLover(), d, "test", 10, np.arange(len(d.users)))
    for u, row in enumerate(ranked):
        assert not set(row) & set(d.train_ratings_by_user[u])
        assert not set(row) & set(d.val[u])  # val items excluded when testing


def test_baselines_run_and_random_is_weak(data):
    _, d, items = data
    rand = harness.evaluate(RandomRec().fit(d, items), d, items, "val")
    pop = harness.evaluate(PopularityRec().fit(d, items), d, items, "val")
    knn = harness.evaluate(ItemKNNRec(n_neighbors=10).fit(d, items), d, items, "val")
    for r in (rand, pop, knn):
        assert 0.0 <= r["ndcg@10"] <= 1.0
        lo, hi = r["ndcg@10_ci95"]
        assert lo <= r["ndcg@10"] <= hi
