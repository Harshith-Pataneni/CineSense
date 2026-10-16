"""Catalog ingestion entry point.

    python scripts/ingest.py harvest     # which titles are on which platform (India)
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from cinesense_rec.config import PROCESSED_DIR, RAW_DIR, REPORTS_DIR  # noqa: E402
from cinesense_rec.data.harvest import harvest_all  # noqa: E402
from cinesense_rec.data.tmdb_client import TMDBClient  # noqa: E402


async def cmd_harvest() -> None:
    t0 = time.perf_counter()
    async with TMDBClient(RAW_DIR / "tmdb") as client:
        df, log = await harvest_all(client)
        stats = dict(client.stats)

    PROCESSED_DIR.mkdir(parents=True, exist_ok=True)
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    df.to_parquet(PROCESSED_DIR / "candidates.parquet", index=False)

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
    (REPORTS_DIR / "harvest_stats.json").write_text(json.dumps(summary, indent=2))
    print(json.dumps({k: v for k, v in summary.items() if k != "slices"}, indent=2))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["harvest"])
    args = parser.parse_args()
    if args.command == "harvest":
        asyncio.run(cmd_harvest())


if __name__ == "__main__":
    main()
