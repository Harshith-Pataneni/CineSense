"""Stage 6 service tests: contract (Pydantic schema), golden files, properties.

Run against the real artifacts in artifacts/<ARTIFACT_VERSION>; skipped when absent (CI).
Golden files: tests/golden/*.json. Regenerate deliberately with UPDATE_GOLDEN=1.
"""
import json
import os
from pathlib import Path

import pytest

from cinesense_rec.config import ARTIFACTS_DIR

VERSION = os.environ.get("ARTIFACT_VERSION", "v1")
ART = ARTIFACTS_DIR / VERSION
pytestmark = pytest.mark.skipif(not (ART / "content_emb.npy").exists(), reason="artifacts not built")
GOLDEN = Path(__file__).parent / "golden"
SECRET = "test-secret"
H = {"X-Internal-Secret": SECRET}
NOW = 1_790_000_000  # fixed clock -> deterministic time decay


@pytest.fixture(scope="module")
def client():
    os.environ["ML_SHARED_SECRET"] = SECRET
    from fastapi.testclient import TestClient

    from app.main import app
    with TestClient(app) as c:
        yield c


HISTORY = [
    {"key": "movie:157336", "event": "liked"},            # Interstellar
    {"key": "movie:27205", "event": "liked"},             # Inception
    {"key": "movie:155", "event": "watched", "rating": 9},
    {"key": "movie:603", "event": "liked"},               # The Matrix
    {"key": "movie:13", "event": "disliked"},
    {"key": "tv:1396", "event": "watched", "rating": 10},  # Breaking Bad
]


def rec(client, **body):
    body.setdefault("context", {}).setdefault("now", NOW)
    r = client.post("/v1/recommend", json=body, headers=H)
    assert r.status_code == 200, r.text
    return r.json()


def test_auth_required(client):
    assert client.post("/v1/recommend", json={}).status_code == 401
    assert client.post("/v1/recommend", json={}, headers={"X-Internal-Secret": "nope"}).status_code == 401
    assert client.get("/health").json()["ok"] is True


def test_contract_shape_and_version(client):
    from app.schemas import RecommendResponse
    data = rec(client, user={"history": HISTORY}, k=10)
    RecommendResponse.model_validate(data)
    assert data["model_version"]
    assert len(data["items"]) == 10
    assert all(it["reasons"] for it in data["items"][:5]), "personalized items carry reasons"
    v = client.get("/version", headers=H).json()
    assert v["catalog_hash"] and v["model_version"] == data["model_version"]


def test_never_returns_history_or_excluded(client):
    exclude = ["movie:550", "movie:680"]
    data = rec(client, user={"history": HISTORY}, k=50, exclude_keys=exclude)
    keys = {it["key"] for it in data["items"]}
    assert not keys & {h["key"] for h in HISTORY}
    assert not keys & set(exclude)


@pytest.mark.parametrize("filters", [
    {"media_type": "tv"},
    {"platforms": ["netflix"]},
    {"platforms": ["zee5"], "media_type": "movie"},
    {"genres_include": ["Comedy"]},
    {"genres_exclude": ["Horror", "Drama"]},
    {"min_rating": 7.5},
    {"max_runtime": 100, "media_type": "movie"},
    {"year_from": 2015, "year_to": 2020},
    {"languages": ["hi", "ta"]},
])
def test_every_item_satisfies_filters(client, filters):
    data = rec(client, user={"history": HISTORY}, filters=filters, k=30)
    title = lambda k: client.get(f"/v1/title/{k.replace(':', '/')}", headers=H).json()
    synonyms = {"Comedy": {"Comedy"}, "Horror": {"Horror"}, "Drama": {"Drama"}}
    for it in data["items"]:
        if "media_type" in filters:
            assert it["media_type"] == filters["media_type"]
        if "platforms" in filters:
            assert set(it["platforms"]) & set(filters["platforms"])
        if "genres_include" in filters:
            assert set(it["genres"]) & set().union(*(synonyms[g] for g in filters["genres_include"]))
        if "genres_exclude" in filters:
            assert not set(it["genres"]) & set(filters["genres_exclude"])
        if "min_rating" in filters:
            assert it["rating"] >= filters["min_rating"]
        if "year_from" in filters:
            assert filters["year_from"] <= it["year"] <= filters["year_to"]
        if "max_runtime" in filters or "languages" in filters:
            t = title(it["key"])
            if "max_runtime" in filters:
                assert t["runtime"] is not None and t["runtime"] <= filters["max_runtime"]
            if "languages" in filters:
                assert t["original_language"] in filters["languages"]


def test_conflicting_filters_return_empty_with_hint_not_500(client):
    data = rec(client, filters={"min_rating": 9.9, "year_from": 1950, "year_to": 1951, "languages": ["mr"]}, k=10)
    assert data["items"] == []
    assert data["diagnostics"]["n_after_filters"] == 0
    assert "removed" in data["diagnostics"]["relaxation_hint"]


def test_unknown_keys_are_reported(client):
    data = rec(client, user={"history": [{"key": "movie:999999999", "event": "liked"}]}, k=5)
    assert "movie:999999999" in data["diagnostics"]["unknown_keys"]
    bad = client.post("/v1/recommend", json={"user": {"history": [{"key": "x", "event": "loved"}]}}, headers=H)
    assert bad.status_code == 422


def test_deterministic_given_seed_and_clock(client):
    body = dict(user={"history": HISTORY}, context={"mode": "decider", "seed": 7, "now": NOW}, k=1)
    a, b = rec(client, **body), rec(client, **body)
    assert [i["key"] for i in a["items"]] == [i["key"] for i in b["items"]]
    feed1 = rec(client, user={"history": HISTORY}, k=10)
    feed2 = rec(client, user={"history": HISTORY}, k=10)
    assert [i["key"] for i in feed1["items"]] == [i["key"] for i in feed2["items"]]


def test_decider_varies_with_seed(client):
    picks = {rec(client, user={"history": HISTORY}, context={"mode": "decider", "seed": s, "now": NOW}, k=1)["items"][0]["key"]
             for s in range(8)}
    assert len(picks) > 1


def test_cold_start_ladder(client):
    cold = rec(client, k=10)
    assert cold["diagnostics"]["preset"] == "cold_start"
    one = rec(client, user={"history": HISTORY[:2]}, k=10)
    assert one["diagnostics"]["preset"] == "cold_start"
    full = rec(client, user={"history": HISTORY}, k=10)
    assert full["diagnostics"]["preset"] == "personalized"
    mood = rec(client, context={"mood_text": "cozy feel-good comedy", "now": NOW}, k=10)
    assert mood["diagnostics"]["preset"] == "mood"


def test_search_rank_similar_taste(client):
    s = client.post("/v1/search", json={"query": "slow burn psychological thriller", "k": 5}, headers=H).json()
    assert len(s["items"]) == 5
    keys = [it["key"] for it in s["items"]]
    r = client.post("/v1/rank", json={"user": {"history": HISTORY}, "candidate_keys": keys[::-1]}, headers=H).json()
    assert sorted(r["keys"]) == sorted(keys)
    sim = client.get("/v1/similar/movie/603?k=5", headers=H).json()
    assert len(sim["items"]) == 5 and all(i["key"] != "movie:603" for i in sim["items"])
    taste = client.post("/v1/taste", json={"user": {"history": HISTORY}}, headers=H).json()
    assert taste["n_positive"] == 5 and taste["top_genres"]


@pytest.mark.parametrize("name,body", [
    ("feed_personalized", {"user": {"history": HISTORY}, "k": 10}),
    ("mood_cozy", {"context": {"mood_text": "cozy feel-good comedy"}, "k": 10}),
    ("netflix_tv", {"user": {"history": HISTORY}, "filters": {"platforms": ["netflix"], "media_type": "tv"}, "k": 10}),
])
def test_golden(client, name, body):
    data = rec(client, **json.loads(json.dumps(body)))
    keys = [it["key"] for it in data["items"]]
    path = GOLDEN / f"{name}.json"
    if os.environ.get("UPDATE_GOLDEN") or not path.exists():
        GOLDEN.mkdir(exist_ok=True)
        path.write_text(json.dumps({"model_version": data["model_version"], "keys": keys}, indent=2))
        pytest.skip("golden file written")
    golden = json.loads(path.read_text())
    if golden["model_version"] != data["model_version"]:
        pytest.skip("model version changed; regenerate golden files deliberately")
    assert keys == golden["keys"]
