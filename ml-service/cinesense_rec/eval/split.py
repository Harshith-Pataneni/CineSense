"""Per-user temporal split of MovieLens into train / val / test.

Rules (frozen; changing them needs a row in docs/experiments.md):
  - Universe: MovieLens movies linked to a catalog row (`in_eval_universe`).
  - Positive: rating >= 4.0. Explicit negative: rating <= 2.5.
  - Users: >= 20 positives; deterministic sample of N_USERS (seed 0).
  - Each user's positives sorted by time: oldest 70% train, next 10% val, newest 20% test.
  - "Train ratings" (for popularity / Bayesian average / negatives) = every rating
    a user made at or before their last train positive. Nothing later is visible.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd

from cinesense_rec.config import PROCESSED_DIR

POS_THRESHOLD = 4.0
NEG_THRESHOLD = 2.5
MIN_POSITIVES = 20
N_USERS = 30_000
SEED = 0
TRAIN_FRAC, VAL_FRAC = 0.7, 0.1
SPLIT_PATH = PROCESSED_DIR / "split.parquet"
META_PATH = PROCESSED_DIR / "split_meta.json"


def make_split(ratings: pd.DataFrame, movieid_to_key: dict[int, str]) -> tuple[pd.DataFrame, dict]:
    r = ratings[ratings["movieId"].isin(movieid_to_key)].copy()
    dropped_unmapped = int(len(ratings) - len(r))
    r["key"] = r["movieId"].map(movieid_to_key)

    pos = r[r["rating"] >= POS_THRESHOLD]
    n_pos = pos.groupby("userId").size()
    eligible = np.sort(n_pos[n_pos >= MIN_POSITIVES].index.to_numpy())
    rng = np.random.default_rng(SEED)
    users = np.sort(rng.choice(eligible, size=min(N_USERS, len(eligible)), replace=False))
    r = r[r["userId"].isin(users)]

    # Deterministic order: time, then movieId to break ties.
    r = r.sort_values(["userId", "timestamp", "movieId"], kind="stable")
    is_pos = r["rating"] >= POS_THRESHOLD
    pos = r[is_pos].copy()
    pos["rank"] = pos.groupby("userId").cumcount()
    pos["n"] = pos.groupby("userId")["rank"].transform("size")
    n_train = np.floor(pos["n"] * TRAIN_FRAC).astype(int)
    n_val = np.maximum(np.floor(pos["n"] * VAL_FRAC).astype(int), 1)
    pos["part"] = np.where(pos["rank"] < n_train, "train",
                  np.where(pos["rank"] < n_train + n_val, "val", "test"))

    cutoff = pos[pos["part"] == "train"].groupby("userId")["timestamp"].max()
    rest = r[~is_pos].copy()
    rest = rest[rest["timestamp"] <= rest["userId"].map(cutoff)]
    rest["part"] = np.where(rest["rating"] <= NEG_THRESHOLD, "train_neg", "train_other")

    split = pd.concat([pos[["userId", "key", "rating", "timestamp", "part"]],
                       rest[["userId", "key", "rating", "timestamp", "part"]]])
    split = split.sort_values(["userId", "timestamp", "key"], kind="stable").reset_index(drop=True)
    split["userId"] = split["userId"].astype("int32")
    split["rating"] = split["rating"].astype("float32")

    digest = hashlib.sha1(pd.util.hash_pandas_object(split, index=False).values.tobytes()).hexdigest()[:12]
    meta = {
        "hash": digest,
        "users": int(split["userId"].nunique()),
        "eligible_users": int(len(eligible)),
        "items_in_universe": len(set(movieid_to_key.values())),
        "ratings_dropped_unmapped": dropped_unmapped,
        "counts": split["part"].value_counts().to_dict(),
        "rules": {"pos": POS_THRESHOLD, "neg": NEG_THRESHOLD, "min_positives": MIN_POSITIVES,
                  "n_users": N_USERS, "seed": SEED, "fractions": [TRAIN_FRAC, VAL_FRAC, 1 - TRAIN_FRAC - VAL_FRAC]},
    }
    return split, meta


def save_split(split: pd.DataFrame, meta: dict) -> None:
    SPLIT_PATH.parent.mkdir(parents=True, exist_ok=True)
    split.to_parquet(SPLIT_PATH, index=False)
    META_PATH.write_text(json.dumps(meta, indent=2))


@dataclass
class EvalData:
    """Everything the harness needs, indexed over the eval-universe items."""
    item_keys: np.ndarray            # [N] keys, eval-universe order
    item_pos: dict[str, int]         # key -> index
    users: np.ndarray                # [U] userIds
    train: list[pd.DataFrame]        # per user: train positives (key, rating, timestamp, idx)
    train_neg: list[np.ndarray]      # per user: explicit-negative item indices (train period)
    val: list[np.ndarray]            # per user: val target item indices
    test: list[np.ndarray]           # per user: test target item indices
    train_ratings: pd.DataFrame      # all train-period ratings (pos + other + neg), with idx
    split_hash: str


def load_eval_data(item_keys: list[str] | np.ndarray, path: Path = SPLIT_PATH) -> EvalData:
    split = pd.read_parquet(path)
    meta = json.loads(META_PATH.read_text())
    item_keys = np.asarray(item_keys)
    item_pos = {k: i for i, k in enumerate(item_keys)}
    split = split[split["key"].isin(item_pos)].copy()
    split["idx"] = split["key"].map(item_pos).astype(np.int64)
    users = np.sort(split["userId"].unique())
    groups = {u: g for u, g in split.groupby("userId", sort=True)}
    train, neg, val, test = [], [], [], []
    for u in users:
        g = groups[u]
        train.append(g.loc[g["part"] == "train", ["key", "rating", "timestamp", "idx"]].reset_index(drop=True))
        neg.append(g.loc[g["part"] == "train_neg", "idx"].to_numpy())
        val.append(g.loc[g["part"] == "val", "idx"].to_numpy())
        test.append(g.loc[g["part"] == "test", "idx"].to_numpy())
    train_ratings = split[split["part"].isin(["train", "train_other", "train_neg"])]
    return EvalData(item_keys, item_pos, users, train, neg, val, test, train_ratings, meta["hash"])
