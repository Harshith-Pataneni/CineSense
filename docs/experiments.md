# Experiments log

Every number in the README or resume must trace back to a row here.

| Date | Stage | What changed | Metric | Before | After | Notes |
|---|---|---|---|---|---|---|
| 2026-10-16 | 0 | Plan change: Python 3.12 instead of 3.11 (3.11 not installed; all libs have 3.12 wheels) | — | — | — | Logged per PIPELINE 0.1 |
| 2026-10-16 | 0 | Contract v1 frozen (docs/CONTRACT.md); success criteria fixed | — | — | — | |
| 2026-10-16 | 1 | Monetization filter = flatrate\|free\|ads (Hotstar/Zee5/SonyLIV are largely ad-supported) | — | — | — | Decision |
| 2026-10-16 | 1 | Plan change: Hotstar provider id 122/315 → 2336 (JioHotstar); added Prime-with-Ads 2100 | hotstar movies harvested | 254 | 4786 | Ids in PIPELINE were stale; verified via /watch/providers?watch_region=IN |
| 2026-10-16 | 1 | Harvest v1: 22,370 titles (15,391 movie / 6,979 tv), 1,987 on >1 platform | re-run network calls | 1624 | 0 | reports/harvest_stats.json |
