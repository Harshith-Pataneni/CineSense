# CineSense — rules for assistants

The build plan is `docs/PIPELINE.md`. It is the single source of truth.

- Work one stage at a time, in order. Do not start stage N+1 until stage N's gate passes.
- Explain each concept before implementing it; implement in small, reviewable steps.
- Run the stage's gate checks (tests, harness, validation scripts) and show the output before tagging `stage-N-done`.
- Never change the frozen contract (`docs/CONTRACT.md`), the split files, or the evaluation metrics without explicit approval, and log any such change in `docs/experiments.md`.
- Every reported number must trace back to a row in `docs/experiments.md`.
- Keys are always `type:id` (e.g. `movie:603`), never a bare id.
- Secrets (TMDB key, LLM key) live in `.env`, never in frontend code.

## Current working mode (set by Harshith, 2026-10-17)
Build stages continuously without pausing for per-step explanations; still pass every gate in order, commit, tag `stage-N-done`, and log numbers. Stop only for genuine blockers (keys, accounts). Full walkthrough happens afterwards.
LLM provider for the agent: Google Gemini (`GEMINI_API_KEY` in backend/.env).
