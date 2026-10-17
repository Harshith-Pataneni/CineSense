"""Catalog ingestion entry point. Every step is cached and idempotent.

    python scripts/ingest.py harvest [--refresh]  # which titles are on which platform (India)
    python scripts/ingest.py movielens            # eval-universe links from MovieLens
    python scripts/ingest.py enrich               # TMDB details for candidates + linked movies
    python scripts/ingest.py build                # unified, cleaned catalog.parquet
    python scripts/ingest.py validate             # stats + invariants (non-zero exit on failure)
    python scripts/ingest.py all [--refresh]      # everything, in order

`--refresh` re-fetches discover pages (new releases, changed availability);
details for titles already cached are not re-downloaded.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from cinesense_rec.config import PROCESSED_DIR, RAW_DIR, REPORTS_DIR  # noqa: E402
from cinesense_rec.data import movielens  # noqa: E402
from cinesense_rec.data.catalog import build_catalog, catalog_hash  # noqa: E402
from cinesense_rec.data.enrich import fetch_details  # noqa: E402
from cinesense_rec.data.harvest import harvest_all  # noqa: E402
from cinesense_rec.data.tmdb_client import TOMBSTONE, TMDBClient  # noqa: E402
from cinesense_rec.data.validate import CatalogInvalid, validate  # noqa: E402

CANDIDATES = PROCESSED_DIR / "candidates.parquet"
ML_LINKS = PROCESSED_DIR / "ml_links.parquet"
DETAILS_KEYS = PROCESSED_DIR / "details_keys.json"
CATALOG = PROCESSED_DIR / "catalog.parquet"
TMDB_CACHE = RAW_DIR / "tmdb"


def write_report(name: str, data: dict) -> None:
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    (REPORTS_DIR / name).write_text(json.dumps(data, indent=2, default=str))


async def cmd_harvest(refresh: bool) -> None:
    t0 = time.perf_counter()
    async with TMDBClient(TMDB_CACHE) as client:
        df, log = await harvest_all(client, use_cache=not refresh)
        stats = dict(client.stats)
    PROCESSED_DIR.mkdir(parents=True, exist_ok=True)
    df.to_parquet(CANDIDATES, index=False)
    per_platform = df.explode("available_on").groupby(["available_on", "media_type"]).size()
    summary = {
        "titles": len(df),
        "by_media_type": df["media_type"].value_counts().to_dict(),
        "by_platform": {f"{p}/{m}": int(n) for (p, m), n in per_platform.items()},
        "multi_platform_titles": int((df["available_on"].str.len() > 1).sum()),
        "requests": stats,
        "seconds": round(time.perf_counter() - t0, 1),
        "slices": log,
    }
    write_report("harvest_stats.json", summary)
    print(json.dumps({k: v for k, v in summary.items() if k != "slices"}, indent=2))


def cmd_movielens() -> None:
    ratings = movielens.load_ratings()
    links = movielens.load_links()
    linked, report = movielens.eval_universe_links(ratings, links)
    movielens.save(linked, ML_LINKS)
    write_report("movielens_linkage.json", report)
    print(json.dumps(report, indent=2))


async def cmd_enrich() -> None:
    keys = set(pd.read_parquet(CANDIDATES)["key"])
    if ML_LINKS.exists():
        keys |= set(pd.read_parquet(ML_LINKS)["key"])
    keys = sorted(keys)
    t0 = time.perf_counter()
    async with TMDBClient(TMDB_CACHE) as client:
        details = await fetch_details(client, keys)
        stats = dict(client.stats)
    missing = sorted(k for k, v in details.items() if v is None)
    DETAILS_KEYS.write_text(json.dumps({"keys": keys, "missing": missing}))
    report = {"keys": len(keys), "missing_404": len(missing), "requests": stats,
              "seconds": round(time.perf_counter() - t0, 1)}
    write_report("enrich_stats.json", report)
    print(json.dumps(report, indent=2))


def _load_cached_details(keys: list[str]) -> dict[str, dict | None]:
    out = {}
    for key in keys:
        media_type, tmdb_id = key.split(":")
        path = TMDB_CACHE / media_type / f"{tmdb_id}.json"
        data = json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
        out[key] = None if data == TOMBSTONE else data
    return out


def cmd_build() -> None:
    candidates = pd.read_parquet(CANDIDATES)
    ml_links = pd.read_parquet(ML_LINKS) if ML_LINKS.exists() else None
    keys = json.loads(DETAILS_KEYS.read_text())["keys"]
    details = _load_cached_details(keys)
    catalog, report = build_catalog(candidates, details, ml_links)
    catalog.to_parquet(CATALOG, index=False)
    report["catalog_hash"] = catalog_hash(catalog)
    write_report("build_stats.json", report)
    print(json.dumps(report, indent=2))


def cmd_validate() -> None:
    catalog = pd.read_parquet(CATALOG)
    try:
        stats = validate(catalog)
    except CatalogInvalid as e:
        print(f"CATALOG INVALID: {e}", file=sys.stderr)
        sys.exit(1)
    write_report("catalog_stats.json", stats)
    print(json.dumps(stats, indent=2))
    print("catalog OK")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["harvest", "movielens", "enrich", "build", "validate", "all"])
    parser.add_argument("--refresh", action="store_true", help="re-fetch discover pages")
    args = parser.parse_args()
    if args.command in ("harvest", "all"):
        asyncio.run(cmd_harvest(args.refresh))
    if args.command in ("movielens", "all"):
        cmd_movielens()
    if args.command in ("enrich", "all"):
        asyncio.run(cmd_enrich())
    if args.command in ("build", "all"):
        cmd_build()
    if args.command in ("validate", "all"):
        cmd_validate()


if __name__ == "__main__":
    main()
