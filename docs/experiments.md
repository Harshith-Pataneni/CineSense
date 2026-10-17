# Experiments log

Every number in the README or resume must trace back to a row here.

| Date | Stage | What changed | Metric | Before | After | Notes |
|---|---|---|---|---|---|---|
| 2026-10-16 | 0 | Plan change: Python 3.12 instead of 3.11 (3.11 not installed; all libs have 3.12 wheels) | — | — | — | Logged per PIPELINE 0.1 |
| 2026-10-16 | 0 | Contract v1 frozen (docs/CONTRACT.md); success criteria fixed | — | — | — | |
| 2026-10-16 | 1 | Monetization filter = flatrate\|free\|ads (Hotstar/Zee5/SonyLIV are largely ad-supported) | — | — | — | Decision |
| 2026-10-16 | 1 | Plan change: Hotstar provider id 122/315 → 2336 (JioHotstar); added Prime-with-Ads 2100 | hotstar movies harvested | 254 | 4786 | Ids in PIPELINE were stale; verified via /watch/providers?watch_region=IN |
| 2026-10-16 | 1 | Harvest v1: 22,370 titles (15,391 movie / 6,979 tv), 1,987 on >1 platform | re-run network calls | 1624 | 0 | reports/harvest_stats.json |
| 2026-10-17 | 1 | Eval dataset = ml-25m; eval universe = movies with >= 50 ratings | linkage rate | — | 0.9988 | 13,160 / 13,176 linked; reports/movielens_linkage.json |
| 2026-10-17 | 1 | Catalog v1 built (catalog_hash eb56008f178a, snapshot 2026-10-17) | rows | — | 32,959 | 21,612 streaming (15,042 movie / 6,570 tv), 13,039 eval, 1,692 both; 122 404s, 757 no-poster dropped, 0 adult |
| 2026-10-17 | 1 | Missing-field rates (streaming) | overview / keywords / genres | — | 1.2% / 40.2% / 4.0% | 227 low text quality; reports/catalog_stats.json |
| 2026-10-17 | 1 | Platform agreement discover vs details | share | — | 0.9964 | JustWatch data consistent across endpoints |
| 2026-10-17 | 1 | 404s cached as tombstones | re-run network calls | 122 | 0 | full enrich re-run |
| 2026-10-17 | 1 | EDA priors for serving Bayesian average | C / m | — | 6.4836 / 283 | m = p80 of vote_count; reports/eda.json |
| 2026-10-17 | 1 | TV runtime fallback to last_episode_to_air.runtime (episode_run_time mostly empty) | tv runtime missing | — | (in 2.2% overall) | Decision |
