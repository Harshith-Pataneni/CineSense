"""Project-wide paths and constants."""
from pathlib import Path

from dotenv import load_dotenv

ML_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = ML_ROOT.parent
DATA_DIR = ML_ROOT / "data"
RAW_DIR = DATA_DIR / "raw"
PROCESSED_DIR = DATA_DIR / "processed"
REPORTS_DIR = ML_ROOT / "reports"
ARTIFACTS_DIR = ML_ROOT / "artifacts"

# ml-service/.env wins; backend/.env is a fallback so both services can share one key.
load_dotenv(ML_ROOT / ".env")
load_dotenv(REPO_ROOT / "backend" / ".env")

WATCH_REGION = "IN"
# Decision (experiments.md, 2026-10-16): include free and ad-supported titles,
# because much of Hotstar / Zee5 / SonyLIV is ad-supported.
MONETIZATION_TYPES = "flatrate|free|ads"

# Our platform key -> TMDB watch-provider ids (India), checked against
# /watch/providers?watch_region=IN on 2026-10-16. Hotstar is now JioHotstar (2336);
# 122/315 are legacy ids with a few stragglers. 2100 = Prime Video with Ads (same service).
PLATFORMS: dict[str, list[int]] = {
    "netflix": [8],
    "prime": [119, 2100],
    "hotstar": [2336, 122, 315],
    "sonyliv": [237],
    "zee5": [232],
}
MEDIA_TYPES = ("movie", "tv")
