"""FastAPI layer over cinesense_rec (thin on purpose: parse, call engine, return).

    uvicorn app.main:app --port 8000

Env: ML_SHARED_SECRET (required header X-Internal-Secret), ARTIFACT_VERSION (default v1),
     ML_ADMIN_SECRET (for /admin/reload; defaults to the shared secret).
"""
from __future__ import annotations

import hmac
import logging
import os
import time
import uuid
from contextlib import asynccontextmanager

import pandas as pd
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from app.schemas import RankRequest, RankResponse, RecommendRequest, RecommendResponse, SearchRequest, TasteRequest
from cinesense_rec.config import ARTIFACTS_DIR, ML_ROOT
from cinesense_rec.scoring.engine import Engine

log = logging.getLogger("cinesense.ml")
STATE: dict = {}


def load_engine() -> Engine:
    version = os.environ.get("ARTIFACT_VERSION", "v1")
    engine = Engine(ARTIFACTS_DIR / version, ML_ROOT / "config" / "scoring.yaml")
    # Warm-up: loads the query encoder and touches every code path once.
    engine.recommend({"context": {"mood_text": "warm up", "now": 0}, "k": 5})
    return engine


@asynccontextmanager
async def lifespan(app: FastAPI):
    t0 = time.perf_counter()
    STATE["engine"] = load_engine()
    log.info("engine loaded in %.1fs", time.perf_counter() - t0)
    yield
    STATE.clear()


app = FastAPI(title="CineSense ML", version="1", lifespan=lifespan)


def require_secret(x_internal_secret: str | None = Header(default=None)) -> None:
    expected = os.environ.get("ML_SHARED_SECRET")
    if not expected:
        raise HTTPException(503, "ML_SHARED_SECRET not configured")
    if not x_internal_secret or not hmac.compare_digest(x_internal_secret, expected):
        raise HTTPException(401, "bad internal secret")


@app.middleware("http")
async def request_id(request: Request, call_next):
    rid = request.headers.get("x-request-id") or uuid.uuid4().hex[:12]
    t0 = time.perf_counter()
    response = await call_next(request)
    response.headers["x-request-id"] = rid
    response.headers["x-elapsed-ms"] = f"{(time.perf_counter() - t0) * 1000:.1f}"
    return response


def engine() -> Engine:
    return STATE["engine"]


@app.get("/health")
def health():
    return {"ok": "engine" in STATE}


@app.get("/version", dependencies=[Depends(require_secret)])
def version():
    return engine().version_info()


@app.post("/v1/recommend", response_model=RecommendResponse, dependencies=[Depends(require_secret)])
async def recommend(req: RecommendRequest):
    return await run_in_threadpool(engine().recommend, req.model_dump(exclude_none=True))


@app.post("/v1/search", response_model=RecommendResponse, dependencies=[Depends(require_secret)])
async def search(req: SearchRequest):
    payload = {
        "user": req.user.model_dump(exclude_none=True),
        "context": {"mood_text": req.query, "mode": "feed"},
        "filters": req.filters.model_dump(exclude_none=True),
        "k": req.k,
        "exclude_keys": req.exclude_keys or [],
    }
    return await run_in_threadpool(engine().recommend, payload)


@app.post("/v1/rank", response_model=RankResponse, dependencies=[Depends(require_secret)])
async def rank(req: RankRequest):
    return await run_in_threadpool(engine().rank_keys, req.model_dump(exclude_none=True))


@app.post("/v1/taste", dependencies=[Depends(require_secret)])
async def taste(req: TasteRequest):
    return await run_in_threadpool(engine().taste, req.model_dump(exclude_none=True))


@app.get("/v1/similar/{media_type}/{tmdb_id}", response_model=RecommendResponse,
         dependencies=[Depends(require_secret)])
async def similar(media_type: str, tmdb_id: int, k: int = 10, platforms: str | None = None):
    if media_type not in ("movie", "tv"):
        raise HTTPException(422, "media_type must be movie or tv")
    filters = {"platforms": platforms.split(",")} if platforms else {}
    payload = {"context": {"mode": "similar", "seed_key": f"{media_type}:{tmdb_id}"},
               "filters": filters, "k": min(max(k, 1), 50)}
    return await run_in_threadpool(engine().recommend, payload)


@app.get("/v1/title/{media_type}/{tmdb_id}", dependencies=[Depends(require_secret)])
def title(media_type: str, tmdb_id: int):
    eng = engine()
    key = f"{media_type}:{tmdb_id}"
    if key not in eng.pos:
        raise HTTPException(404, "unknown title")
    r = eng.index.iloc[eng.pos[key]]
    return {
        "key": key, "title": r["title"], "year": None if pd.isna(r["year"]) else int(r["year"]),
        "media_type": r["media_type"], "overview": r["overview"], "genres": list(r["genres"]),
        "keywords": list(r["keywords"])[:10], "rating": float(r["vote_average"]), "votes": int(r["vote_count"]),
        "runtime": None if pd.isna(r["runtime"]) else int(r["runtime"]),
        "platforms": list(r["available_on"]), "poster_path": r["poster_path"],
        "original_language": r["original_language"], "snapshot_date": r["snapshot_date"],
    }


@app.post("/admin/reload")
def reload(x_admin_secret: str | None = Header(default=None)):
    expected = os.environ.get("ML_ADMIN_SECRET") or os.environ.get("ML_SHARED_SECRET")
    if not expected or not x_admin_secret or not hmac.compare_digest(x_admin_secret, expected):
        raise HTTPException(401, "bad admin secret")
    STATE["engine"] = load_engine()
    return engine().version_info()
