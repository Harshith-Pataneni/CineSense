"""TMDB client tests using a fake transport (no network)."""
import asyncio

import httpx
import pytest

from cinesense_rec.data.tmdb_client import TMDBClient, TMDBError


def make_client(tmp_path, handler, **kw):
    return TMDBClient(tmp_path, api_key="k", transport=httpx.MockTransport(handler), **kw)


def test_second_call_hits_cache(tmp_path):
    calls = []

    def handler(req):
        calls.append(req.url)
        return httpx.Response(200, json={"id": 603})

    async def go():
        async with make_client(tmp_path, handler) as c:
            a = await c.get("/movie/603", cache_name="movie/603.json")
            b = await c.get("/movie/603", cache_name="movie/603.json")
            return a, b, c.stats

    a, b, stats = asyncio.run(go())
    assert a == b == {"id": 603}
    assert len(calls) == 1 and stats["cache_hits"] == 1
    assert (tmp_path / "movie" / "603.json").exists()


def test_retries_on_429_then_succeeds(tmp_path):
    responses = iter([
        httpx.Response(429, headers={"Retry-After": "0"}),
        httpx.Response(200, json={"ok": 1}),
    ])

    async def go():
        async with make_client(tmp_path, lambda req: next(responses)) as c:
            return await c.get("/x"), c.stats

    data, stats = asyncio.run(go())
    assert data == {"ok": 1} and stats["retries"] == 1


def test_404_returns_none_and_401_raises(tmp_path):
    async def go(status):
        async with make_client(tmp_path, lambda req: httpx.Response(status)) as c:
            return await c.get(f"/s{status}")

    assert asyncio.run(go(404)) is None
    with pytest.raises(TMDBError):
        asyncio.run(go(401))


def test_gives_up_after_max_retries(tmp_path):
    def handler(req):
        return httpx.Response(503, headers={"Retry-After": "0"})

    async def go():
        async with make_client(tmp_path, handler, max_retries=2) as c:
            return await c.get("/down")

    with pytest.raises(TMDBError):
        asyncio.run(go())


def test_concurrency_is_bounded(tmp_path):
    state = {"now": 0, "peak": 0}

    class SlowTransport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request):
            state["now"] += 1
            state["peak"] = max(state["peak"], state["now"])
            await asyncio.sleep(0.01)
            state["now"] -= 1
            return httpx.Response(200, json={})

    async def go():
        async with TMDBClient(tmp_path, api_key="k", transport=SlowTransport(), max_in_flight=3) as c:
            await asyncio.gather(*(c.get(f"/m/{i}") for i in range(20)))

    asyncio.run(go())
    assert state["peak"] <= 3


def test_404_is_cached_as_tombstone(tmp_path):
    calls = []

    def handler(req):
        calls.append(1)
        return httpx.Response(404)

    async def go():
        async with make_client(tmp_path, handler) as c:
            return await c.get("/movie/1", cache_name="movie/1.json"), await c.get("/movie/1", cache_name="movie/1.json")

    assert asyncio.run(go()) == (None, None) and len(calls) == 1
