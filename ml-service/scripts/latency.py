"""Stage 6: /v1/recommend latency, excluding network.

    python scripts/latency.py [--n 500]

(1) in-process: Engine.recommend wall time; (2) through FastAPI's ASGI stack with
TestClient (adds validation + serialization, still no real network). Requests vary
history length, filters, mood text and mode so caches don't flatter the numbers.
"""
from __future__ import annotations

import argparse
import json
import os
import random
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cinesense_rec.config import ARTIFACTS_DIR, ML_ROOT, REPORTS_DIR  # noqa: E402

MOODS = ["cozy feel-good comedy", "slow burn psychological thriller", "something with my parents", "mind-bending sci-fi",
         "gritty crime drama", "light romantic comedy", "epic fantasy adventure", "dark comedy", "inspiring sports story"]
FILTERS = [{}, {"media_type": "movie"}, {"platforms": ["netflix"]}, {"genres_include": ["Comedy"]}, {"min_rating": 7.0},
           {"platforms": ["prime", "hotstar"], "media_type": "tv"}, {"languages": ["hi"]}, {"year_from": 2010}]


def requests(index: pd.DataFrame, n: int, seed: int = 0) -> list[dict]:
    rng = random.Random(seed)
    keys = index.loc[index["in_streaming_catalog"] | index["in_eval_universe"], "key"].tolist()
    out = []
    for i in range(n):
        hl = rng.choice([0, 1, 3, 8, 20, 50, 150])
        hist = [{"key": rng.choice(keys), "event": rng.choice(["liked", "watched", "interested", "disliked"]),
                 **({"rating": rng.randint(1, 10)} if rng.random() < 0.3 else {})} for _ in range(hl)]
        ctx = {"mode": "decider" if rng.random() < 0.15 else "feed", "seed": i}
        # Unique-ish mood strings defeat the query cache for most requests.
        if rng.random() < 0.35:
            ctx["mood_text"] = f"{rng.choice(MOODS)} {rng.randint(0, 10_000)}"
        out.append({"user": {"history": hist}, "context": ctx, "filters": rng.choice(FILTERS), "k": 20})
    return out


def pct(xs, q):
    return float(np.percentile(xs, q))


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--n", type=int, default=500)
    p.add_argument("--version", default=os.environ.get("ARTIFACT_VERSION", "v1"))
    a = p.parse_args()
    from cinesense_rec.scoring.engine import Engine
    t = time.perf_counter()
    eng = Engine(ARTIFACTS_DIR / a.version, ML_ROOT / "config" / "scoring.yaml")
    load_s = time.perf_counter() - t
    eng.recommend({"context": {"mood_text": "warm up"}, "k": 5})
    reqs = requests(eng.index, a.n)

    ms = []
    for r in reqs:
        t = time.perf_counter()
        eng.recommend(r)
        ms.append((time.perf_counter() - t) * 1000)

    os.environ.setdefault("ML_SHARED_SECRET", "latency")
    from fastapi.testclient import TestClient
    from app.main import app
    api_ms = []
    with TestClient(app) as c:
        for r in reqs[: min(200, len(reqs))]:
            t = time.perf_counter()
            resp = c.post("/v1/recommend", json=r, headers={"X-Internal-Secret": os.environ["ML_SHARED_SECRET"]})
            api_ms.append((time.perf_counter() - t) * 1000)
            assert resp.status_code == 200, resp.text
    out = {
        "requests": len(ms), "engine_load_s": round(load_s, 1),
        "engine_ms": {"p50": round(pct(ms, 50), 1), "p95": round(pct(ms, 95), 1), "p99": round(pct(ms, 99), 1), "max": round(max(ms), 1)},
        "asgi_ms": {"p50": round(pct(api_ms, 50), 1), "p95": round(pct(api_ms, 95), 1)},
        "target_p95_ms": 150,
    }
    out["meets_target"] = out["asgi_ms"]["p95"] < 150
    (REPORTS_DIR / "latency.json").write_text(json.dumps(out, indent=2))
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
