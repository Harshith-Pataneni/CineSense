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
| 2026-10-17 | 2 | Plan change: full encoder x template grid too slow on CPU (~20-40 min per run); ran all templates for MiniLM, then other encoders on the best template | — | — | — | Decision |
| 2026-10-17 | 2 | Template choice (MiniLM): T1 overview / T2 meta+overview / T3 +people | recall@10 | 0.0259 / 0.0377 / 0.0340 | T2 | TMDB-rec benchmark, 30,285 query titles |
| 2026-10-17 | 2 | Encoders on T2 | recall@10 (genre@10) | — | tfidf 0.0608 (0.755); bge-small 0.0570 (0.854); gte-small 0.0555 (0.846); e5-small 0.0465 (0.855); minilm 0.0377 (0.763) | reports/encoder_benchmark.json |
| 2026-10-18 | 2 | Dense + lexical fusion (bge-small + LSA-256 TF-IDF), a chosen on even query half, reported on odd half | held-out recall@10 | 0.0577 (dense only) | 0.0801 (a=0.7) | reports/stage2_fusion_bge.json |
| 2026-10-18 | 2 | + structured similarity (genres, language, year, runtime buckets), s chosen on tune half | held-out recall@10 / MRR@20 / genre@10 | 0.0801 / — / 0.926 | 0.0987 / 0.2515 / 0.997 (s=0.8) | kept: wins on held-out half |
| 2026-10-18 | 2 | Artifact v1 = bge-small, T2, lexical a=0.7, structured s=0.8, 704-d, 32,959 rows | content_emb sha1 | — | 006150b5ba12 | docs/stage2_sanity.md, docs/figures/stage2_tsne.png |
| 2026-10-18 | 2 | Mood queries: raw retrieval favours literal word matches; plausible with a vote floor; final judgement deferred to Stage 8 agent eval (no offline mood data) | — | — | — | Limitation |
| 2026-10-18 | 3 | Split frozen: ml-25m, 30,000 users sampled (seed 0) from 124,247 with >=20 positives; per-user 70/10/20 temporal | split hash | — | bc61d6468502 | 1.97M train pos, 271k val, 594k test |
| 2026-10-18 | 3 | Plan assumption failed: "content profile clearly above popularity" does not hold on MovieLens (content centroid ranks obscure titles); verified not a bug (row alignment + neighbours checked) | — | — | — | Logged per PIPELINE 0.1 |
| 2026-10-18 | 4 | Plan change: "cold items < 5 train interactions" is nearly empty when the eval universe is movies with >= 50 ratings; added strict item cold start (5% of items hidden from all training histories) | — | — | — | Decision |
| 2026-10-18 | 8 | Gemini free tier: gemini-3.5-flash limited to 20 requests/day/model; default model -> gemini-3.8-flash with per-model 429 fallback (3.5-flash, 3.1-flash-lite) | — | — | — | Decision |
| 2026-10-18 | 8 | Gemini thinking tokens count against maxOutputTokens (286/300 observed) -> separate thinking budget (default 0) | — | — | — | Bug fix |
| 2026-10-18 | 3 | Baselines on val (30k users), NDCG@10 [95% CI] | NDCG@10 | — | random 0.0010; popularity 0.0550 [0.0536, 0.0564]; bayesian 0.0298; content 0.0130; content-weighted 0.0138; item-kNN 0.0963 [0.0945, 0.0982] | docs/results.md, reports/eval/*_val.json |
