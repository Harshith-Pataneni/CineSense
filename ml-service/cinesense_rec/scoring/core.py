"""Pure scoring primitives shared by the serving engine and the offline evaluator.

Nothing here touches files or HTTP; every function is deterministic given its inputs.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy.stats import rankdata

# ---------------- user profile ----------------

EVENT_WEIGHTS = {"liked": 1.0, "watched": 0.6, "interested": 0.5, "disliked": -1.0, "skipped": -0.3}
SECONDS_PER_DAY = 86_400.0


def event_weight(event: str, rating10: float | None) -> float:
    """Base weight of one interaction. A rating (1-10) on a watched event replaces the
    default: 10 -> +1.0, 8 -> +0.6, 5 -> 0, 2 -> -0.6."""
    if event == "watched" and rating10 is not None and not math.isnan(rating10):
        return float(np.clip((rating10 - 5.0) / 5.0, -1.0, 1.0))
    return EVENT_WEIGHTS.get(event, 0.0)


def decayed_weights(base: np.ndarray, ts_seconds: np.ndarray, now_seconds: float, half_life_days: float) -> np.ndarray:
    """base * 0.5 ** (age / half_life). Equivalent to exp(-age / tau) with tau = half_life / ln 2."""
    age = np.maximum(now_seconds - ts_seconds, 0.0) / SECONDS_PER_DAY
    return base * np.power(0.5, age / half_life_days)


def rocchio_profile(emb: np.ndarray, rows: np.ndarray, weights: np.ndarray,
                    beta: float = 1.0, gamma: float = 0.5) -> np.ndarray | None:
    """Rocchio: beta * mean(positives) - gamma * mean(negatives), L2-normalized.
    Returns None when there is no positive signal."""
    pos, neg = weights > 0, weights < 0
    if not pos.any():
        return None
    p = (weights[pos, None] * emb[rows[pos]]).sum(0) / weights[pos].sum()
    v = beta * p
    if neg.any():
        n = (-weights[neg, None] * emb[rows[neg]]).sum(0) / (-weights[neg]).sum()
        v = v - gamma * n
    norm = np.linalg.norm(v)
    return (v / norm).astype(np.float32) if norm > 1e-9 else None


# ---------------- features ----------------

def bayesian_average(R: np.ndarray, v: np.ndarray, C: float, m: float) -> np.ndarray:
    """WR = v/(v+m) * R + m/(v+m) * C. Few votes -> pulled toward the global mean C."""
    v = v.astype(np.float64)
    return (v / (v + m)) * R + (m / (v + m)) * C


def percentile_rank(x: np.ndarray) -> np.ndarray:
    """Rank-normalize to [0, 1] within the given set (ties share the average rank).
    Puts cosines, ratings and popularity on one comparable scale."""
    n = len(x)
    if n <= 1:
        return np.ones(n, np.float32)
    return ((rankdata(x, method="average") - 1.0) / (n - 1)).astype(np.float32)


FEATURES = ("tt", "content", "mood", "quality", "popularity", "recency", "genre")


@dataclass
class Weights:
    tt: float = 0.0
    content: float = 0.0
    mood: float = 0.0
    quality: float = 0.0
    popularity: float = 0.0
    recency: float = 0.0
    genre: float = 0.0

    @classmethod
    def from_dict(cls, d: dict) -> "Weights":
        return cls(**{k: float(d.get(k, 0.0)) for k in FEATURES})

    def as_dict(self) -> dict:
        return {k: getattr(self, k) for k in FEATURES}


def fuse(features: dict[str, np.ndarray | None], w: Weights, n: int) -> tuple[np.ndarray, dict[str, np.ndarray]]:
    """Percentile-normalize each available feature over the candidates, then weighted sum.
    Missing features contribute nothing (their weight is effectively zero)."""
    normed: dict[str, np.ndarray] = {}
    score = np.zeros(n, np.float32)
    for name in FEATURES:
        x = features.get(name)
        wt = getattr(w, name)
        if x is None or wt == 0.0:
            continue
        normed[name] = percentile_rank(np.asarray(x, np.float64))
        score += wt * normed[name]
    return score, normed


# ---------------- re-ranking ----------------

def mmr(scores: np.ndarray, emb: np.ndarray, k: int, lam: float,
        primary_genre: np.ndarray | None = None, genre_cap: int | None = None,
        cap_window: int = 10) -> np.ndarray:
    """Maximal Marginal Relevance over candidates (positions into `scores`).

    Picks argmax of lam * score - (1 - lam) * max_sim(to already chosen). Scores
    should be on a [0, 1] scale (fused percentiles are) so lam is meaningful.
    Optional soft cap: at most `genre_cap` items per primary genre within the first
    `cap_window` picks, relaxed automatically if it would leave the list short.
    """
    n = len(scores)
    k = min(k, n)
    chosen: list[int] = []
    available = np.ones(n, bool)
    max_sim = np.zeros(n, np.float32)
    genre_count: dict[int, int] = {}
    for _ in range(k):
        obj = lam * scores - (1.0 - lam) * max_sim
        obj = np.where(available, obj, -np.inf)
        if genre_cap is not None and primary_genre is not None and len(chosen) < cap_window:
            capped = np.array([genre_count.get(int(g), 0) >= genre_cap for g in primary_genre])
            trial = np.where(capped, -np.inf, obj)
            if np.isfinite(trial).any():
                obj = trial
        j = int(np.argmax(obj))
        if not np.isfinite(obj[j]):
            break
        chosen.append(j)
        available[j] = False
        if primary_genre is not None:
            g = int(primary_genre[j])
            genre_count[g] = genre_count.get(g, 0) + 1
        if lam < 1.0:
            max_sim = np.maximum(max_sim, emb @ emb[j])
    return np.array(chosen, np.int64)


def ensure_mix(order: np.ndarray, is_tv: np.ndarray, window: int = 10, min_minority: int = 2) -> np.ndarray:
    """If the top `window` is all one media type, pull up to `min_minority` of the other
    type (best-ranked first) into the window, replacing the lowest-ranked items."""
    order = list(order)
    top = order[:window]
    tv_in = sum(bool(is_tv[i]) for i in top)
    for want_tv, have in ((True, tv_in), (False, len(top) - tv_in)):
        need = min_minority - have
        if need <= 0:
            continue
        pool = [i for i in order[window:] if bool(is_tv[i]) == want_tv][:need]
        if not pool:
            continue
        replace = [i for i in reversed(top) if bool(is_tv[i]) != want_tv][:len(pool)]
        for r in replace:
            top.remove(r)
        top = top + pool
        order = top + [i for i in order if i not in top]
        top = order[:window]
    return np.array(order, np.int64)


def softmax_sample(scores: np.ndarray, temperature: float, rng: np.random.Generator) -> int:
    """Sample one index from softmax(score / T). Small T -> near-greedy; large T -> uniform."""
    z = (scores - scores.max()) / max(temperature, 1e-6)
    p = np.exp(z)
    p /= p.sum()
    return int(rng.choice(len(scores), p=p))
