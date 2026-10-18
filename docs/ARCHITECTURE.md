# CineSense architecture

## Components

```
Browser: Main / Movies / Series pages
  shared modules (public/shared/): reco.js · agent-client.js · chat-widget.js · ui-actions.js · chat-state.js
     │ REST (JWT)                               │ WebSocket /ws (protocol v1, docs/PROTOCOL.md)
     ▼                                          ▼
Gateway: Node / Express + ws (backend/)
  auth (JWT, Google OAuth) · TMDB proxy · interactions event log · recommendations routes
  agent orchestrator (agent/): loop · tools · grounding · session/context budget · providers (Gemini, mock)
  MongoDB: users, interactions, legacy watched/interested/ratings, chat_sessions (TTL), rec_events
     │ HTTP + X-Internal-Secret (docs/CONTRACT.md)
     ▼
ML service: Python / FastAPI (ml-service/app) — a thin layer over cinesense_rec/
  Engine: artifacts loaded once at startup · filter masks · query-embedding LRU
  HybridScorer: retrieve (two-tower, content profile, mood, prior) → filter → features → fuse → MMR → reasons
     ▲
Offline pipelines (ml-service/scripts): ingest → embed/benchmark → split → baselines → train → tune → final eval
  artifacts/vN: content_emb.npy · item_index.parquet · config.json · model/{item_tower_emb.npy, two_tower.pt, …}
```

## Why it is shaped like this (locked decisions D1–D9 in PIPELINE.md)

| Decision | Reason | Cost |
|---|---|---|
| Two services | The ML stack lives in Python; auth and sockets already lived in Node. The boundary is one small HTTP contract. | One extra hop (~ms on localhost) |
| Stateless ML service | The gateway sends the full history on every call: no user store to keep in sync, and testing is trivial. | Larger payloads (≤ 2,000 events) |
| One catalog matrix + flags | MovieLens movies (needed for evaluation) and streaming titles (needed for serving) share one embedding matrix. Serving filters by mask. | ~11k rows that are never served |
| Fusion in a re-ranker | Each signal stays separate and inspectable → explanations, ablations, per-situation presets. | Weights need tuning |
| Agent in Node | The orchestrator owns the WebSocket, so UI actions and tool results stay in one process. | — |
| Raw `ws` | Every frame is ours: auth-first handshake, heartbeat, resume, close codes. | ~400 lines we maintain |
| Multi-page frontend kept | The chat is a shared module. Sessions survive page changes through sessionStorage plus a server grace window. | Cross-page actions rely on replay |

## Request flows

**Feed (`POST /api/recommendations`).** The gateway loads the user's history: the interaction log, merged with legacy lists from before the log existed. It calls `/v1/recommend` with a 1.5 s timeout. If that fails, it falls back to the old weighted-random over TMDB discover and marks the response `degraded`. The response carries a `request_id`, which the UI echoes in `rec_events` so impressions can be joined to the clicks that follow.

**Chat (WebSocket).** `auth` (JWT in the first frame) → `chat.send` → `runTurn`:
1. The LLM is called with the system prompt, a summary of older turns, the last 10 turns, the UI state and a one-line taste summary.
2. Tool calls are validated (JSON Schema). Read tools run in parallel against the ML service. UI tools become `ui.action` frames and wait for `ui.result` where it matters. State-changing tools wait for an explicit `confirm`.
3. Text deltas pass through the grounding filter, which drops any bold title no tool returned this turn. They're batched every 40 ms as `chat.delta`.
4. `chat.end` carries the final grounded text.

If the LLM is unavailable, rate limited or over budget, the turn falls back to basic mode: rule-based extraction, then the same search tool and cards, with a visible note.

**Page navigation mid-turn.** `navigate` → the browser leaves the page and the socket closes. The server keeps the run alive for a 20 s grace window. The next page reconnects with `session_id` and `last_seq`, the server replays the missed frames (e.g. `apply_filters`), and the client executes them idempotently by `action_id`.

## Hybrid scoring (Stage 5)

1. **Profile:** event weights (liked 1.0, watched 0.6 or rating-scaled, interested 0.5, disliked −1.0, skipped −0.3) × time decay. The content profile is Rocchio (positives − 0.5·negatives). The two-tower user vector comes from positives only.
2. **Candidates:** up to 300 each from two-tower, content-profile and mood retrieval, plus a quality/popularity prior for histories under 5. All retrieval runs inside the filter mask, after removing history and excluded keys.
3. **Features:** two-tower score, content score, mood score, Bayesian-average quality, log-popularity, recency, genre affinity. Each is percentile-ranked inside the candidate set.
4. **Fusion:** a weighted sum with presets: personalized (5+ positives), cold start (fewer), mood (mood text present), similar ("more like this").
5. **Diversity:** MMR over content embeddings, with at most 3 per primary genre in the top 10, and a movie/series mix when the type isn't filtered.
6. **Decider mode:** softmax(score / 0.2) over the top 50 with a seed. Random, but personalized.
7. **Reasons:** "because you liked X" (the history item with the largest weight × cosine), shared genres, quality, mood match.

## Offline evaluation

MovieLens 25M, with a deterministic sample of 30k users who have 20 or more positives (rating ≥ 4). Each user's positives are split by time: 70/10/20 into train/val/test. Ranking is over the full ~13k-movie universe, with no negative sampling. Popularity and quality priors offline come from the train split only (the leakage guard); TMDB values are used only for serving. Everything is tuned on validation; the test split is evaluated once (`scripts/final_eval.py`).

## Security notes

- The TMDB, LLM and shared secrets live in `.env` files only. The frontend never sees a key.
- The ML service requires `X-Internal-Secret` on every route except `/health`. It's meant to sit on a private network.
- WebSocket: auth must come within 5 s, then `ALLOWED_ORIGINS`, 16 KB frames, 10 messages/min/user, and at most 3 sockets per user.
- Prompt injection: tool results are labelled as data in the prompt. Grounding is enforced in code, and state-changing tools only run after a `confirm` frame from the user's browser, so a successful injection still can't change user data.
- All chat rendering uses `textContent`, because TMDB text is untrusted.
