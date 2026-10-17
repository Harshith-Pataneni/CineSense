"""Offline evaluation harness: full ranking over the eval universe, no sampling.

Every model implements `Recommender`. The harness owns exclusion, top-k,
metrics, confidence intervals and slices, so models cannot accidentally
evaluate themselves differently.
"""
from __future__ import annotations

import json
import time
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from cinesense_rec.config import ARTIFACTS_DIR
from cinesense_rec.eval import metrics as M
from cinesense_rec.eval.split import EvalData

KS = (10, 20, 50)
MAIN_K = 10
BATCH = 1024
HEAD_SHARE = 0.2


@dataclass
class ItemInfo:
    """Per-item side information for the eval universe (aligned to EvalData.item_keys)."""
    content_emb: np.ndarray          # [N, d] unit rows (Stage 2 artifact)
    genres: list[list[str]]
    train_pop: np.ndarray            # train positive counts
    pop_rank: np.ndarray             # 0 = most popular
    is_head: np.ndarray              # top 20% by train popularity
    extra: dict = field(default_factory=dict)


def load_item_info(data: EvalData, version: str = "v1") -> ItemInfo:
    art = ARTIFACTS_DIR / version
    index = pd.read_parquet(art / "item_index.parquet")
    emb = np.load(art / "content_emb.npy", mmap_mode="r")
    rows = index.set_index("key").loc[data.item_keys, "row"].to_numpy()
    by_key = index.set_index("key").loc[data.item_keys]
    genres = by_key["genres"].map(list).tolist()
    years = by_key["year"].astype("float64").to_numpy()
    pop = np.zeros(len(data.item_keys), np.int64)
    for h in data.train:
        np.add.at(pop, h["idx"].to_numpy(), 1)
    order = np.argsort(-pop, kind="stable")
    pop_rank = np.empty_like(order)
    pop_rank[order] = np.arange(len(order))
    is_head = pop_rank < int(np.ceil(HEAD_SHARE * len(order)))
    return ItemInfo(np.asarray(emb[rows], dtype=np.float32), genres, pop, pop_rank, is_head,
                    extra={"artifact_rows": rows, "year": years})


class Recommender:
    """Interface every model implements."""
    name = "base"

    def fit(self, data: EvalData, items: ItemInfo) -> "Recommender":
        return self

    def score_histories(self, histories: list[pd.DataFrame], users: np.ndarray | None = None) -> np.ndarray:
        """Scores [B, N] over the eval universe. Each history has columns idx, rating, timestamp.

        `users` (eval-user indices) is only for transductive models such as MF-BPR,
        which have a learned row per training user; inductive models ignore it.
        """
        raise NotImplementedError

    def recommend(self, history: pd.DataFrame, k: int, exclude: np.ndarray | None = None) -> np.ndarray:
        """Single-user convenience: ranked item indices (the pipeline's `recommender(history, k, exclude)`)."""
        s = np.array(self.score_histories([history])[0], dtype=np.float64)
        s[history["idx"].to_numpy()] = -np.inf
        if exclude is not None:
            s[exclude] = -np.inf
        return np.argsort(-s, kind="stable")[:k]


def _exclusions(data: EvalData, u: int, split: str) -> np.ndarray:
    seen = data.train_ratings_by_user[u]
    if split == "test":
        seen = np.concatenate([seen, data.val[u]])
    return seen


def _topk(scores: np.ndarray, k: int) -> np.ndarray:
    idx = np.argpartition(-scores, k - 1, axis=1)[:, :k]
    order = np.argsort(-np.take_along_axis(scores, idx, axis=1), axis=1, kind="stable")
    return np.take_along_axis(idx, order, axis=1)


def rank_users(model: Recommender, data: EvalData, split: str, k: int, users: np.ndarray,
               history_fn=None) -> np.ndarray:
    """Top-k per user. `history_fn(history) -> history` lets analyses truncate histories
    (cold-user curve); exclusions still cover the full train period."""
    out = np.empty((len(users), k), np.int64)
    for start in range(0, len(users), BATCH):
        batch = users[start:start + BATCH]
        hists = [data.train[u] for u in batch]
        if history_fn is not None:
            hists = [history_fn(h) for h in hists]
        # Copy: models may return cached arrays (e.g. popularity) that we must not mutate.
        scores = np.array(model.score_histories(hists, users=batch), dtype=np.float32, copy=True)
        for row, u in enumerate(batch):
            scores[row, _exclusions(data, u, split)] = -np.inf
        out[start:start + len(batch)] = _topk(scores, k)
    return out


def prepare(data: EvalData) -> None:
    """Precompute per-user 'seen in train period' arrays (positives + other + negatives)."""
    if hasattr(data, "train_ratings_by_user"):
        return
    by_user = data.train_ratings.groupby("userId")["idx"].apply(lambda s: s.to_numpy())
    data.train_ratings_by_user = [by_user.get(u, np.empty(0, np.int64)) for u in data.users]


def evaluate(model: Recommender, data: EvalData, items: ItemInfo, split: str = "val",
             max_users: int | None = None, seed: int = 0, history_fn=None) -> dict:
    assert split in ("val", "test")
    prepare(data)
    targets = data.val if split == "val" else data.test
    users = np.array([u for u in range(len(data.users)) if len(targets[u])])
    if max_users and len(users) > max_users:
        users = np.sort(np.random.default_rng(seed).choice(users, max_users, replace=False))
    t0 = time.perf_counter()
    kmax = max(KS)
    ranked = rank_users(model, data, split, kmax, users, history_fn)
    secs = time.perf_counter() - t0
    rel = [targets[u] for u in users]
    hits = M.hit_matrix(ranked, rel)

    per_user = {}
    res: dict = {"model": model.name, "split": split, "users": int(len(users)),
                 "split_hash": data.split_hash, "rank_seconds": round(secs, 1)}
    for k in KS:
        per_user[f"ndcg@{k}"] = M.ndcg_at_k(hits, rel, k)
        per_user[f"recall@{k}"] = M.recall_at_k(hits, rel, k)
        res[f"ndcg@{k}"] = float(per_user[f"ndcg@{k}"].mean())
        res[f"recall@{k}"] = float(per_user[f"recall@{k}"].mean())
    res[f"precision@{MAIN_K}"] = float(M.precision_at_k(hits, MAIN_K).mean())
    res[f"hitrate@{MAIN_K}"] = float(M.hitrate_at_k(hits, MAIN_K).mean())
    res[f"map@{MAIN_K}"] = float(M.map_at_k(hits, rel, MAIN_K).mean())
    res["mrr@50"] = float(M.mrr(hits).mean())
    main = per_user[f"ndcg@{MAIN_K}"]
    res[f"ndcg@{MAIN_K}_std"] = float(main.std())
    res[f"ndcg@{MAIN_K}_ci95"] = M.bootstrap_ci(main)

    n_items = len(data.item_keys)
    res[f"coverage@{MAIN_K}"] = M.coverage(ranked, n_items, MAIN_K)
    res[f"long_tail_share@{MAIN_K}"] = M.long_tail_share(ranked, items.is_head, MAIN_K)
    res[f"avg_pop_rank@{MAIN_K}"] = M.avg_popularity_rank(ranked, items.pop_rank, MAIN_K)
    sample = np.random.default_rng(seed).choice(len(ranked), min(3000, len(ranked)), replace=False)
    res[f"ild@{MAIN_K}"] = M.intra_list_diversity(ranked[sample], items.content_emb, MAIN_K)
    res[f"genre_entropy@{MAIN_K}"] = M.genre_entropy(ranked[sample], items.genres, MAIN_K)

    # Slices: light vs heavy users (history length quartiles) and head vs tail targets.
    hist_len = np.array([len(data.train[u]) for u in users])
    q1, q3 = np.quantile(hist_len, [0.25, 0.75])
    res["slice_light_users_ndcg@10"] = float(main[hist_len <= q1].mean())
    res["slice_heavy_users_ndcg@10"] = float(main[hist_len >= q3].mean())
    tail_rel = [r[~items.is_head[r]] for r in rel]
    head_rel = [r[items.is_head[r]] for r in rel]
    for name, rr in (("head", head_rel), ("tail", tail_rel)):
        has = np.array([len(r) > 0 for r in rr])
        if has.any():
            h = M.hit_matrix(ranked[has], [r for r, ok in zip(rr, has) if ok])
            res[f"slice_{name}_targets_recall@50"] = float(
                M.recall_at_k(h, [r for r, ok in zip(rr, has) if ok], 50).mean())
    res["_per_user_ndcg@10"] = main  # for paired comparisons; stripped before saving
    res["_users"] = users
    return res


def strip(res: dict) -> dict:
    return {k: v for k, v in res.items() if not k.startswith("_")}


def to_json(res: dict) -> str:
    return json.dumps(strip(res), indent=2, default=float)
