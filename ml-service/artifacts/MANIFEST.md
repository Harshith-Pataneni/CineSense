# Artifacts manifest

Model artifacts are git-ignored. Each version lives in `artifacts/vN/` and is described here.

| Version | Date | Encoder | Catalog snapshot | Notes |
|---|---|---|---|---|
| v0dev | 2026-10-17 | all-MiniLM-L6-v2 / T1 (dense only) | eb56008f178a | Provisional, smoke-testing only. Never report numbers from it. |
| v1 | 2026-10-18 | bge-small-en-v1.5 / T2 + LSA-256 TF-IDF (a=0.7) + structured (s=0.8), 704-d | eb56008f178a | Stage 2 choice; see experiments.md. model/ added by Stage 4. |
