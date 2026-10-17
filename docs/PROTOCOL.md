# CineSense WebSocket protocol — v1

Endpoint: `ws(s)://<gateway>/ws` (library `ws`, no Socket.IO). Max frame size 16 KB. Text frames only.

## Envelope

Every frame, both directions:

```jsonc
{ "v": 1, "type": "chat.send", "id": "a1b2c3", "session_id": "…", "seq": 17, "ts": 1760000000000, "payload": { } }
```

- `seq` is assigned by the server per session, strictly increasing. The client remembers the last `seq` it processed and sends it on resume.
- Frames not tied to a session (`auth.ok`, `resume.ok`, `pong`, pre-session errors) carry `seq: 0` and are not replayed.
- Every inbound frame is validated against a JSON Schema (`backend/ws/protocol.js`). An invalid frame gets a `chat.error` with code `bad_frame`. Five invalid frames close the socket with 4400.

## Client → server

| type | payload | notes |
|---|---|---|
| `auth` | `{ token, session_id?, last_seq? }` | **Must be the first frame, within 5 s**, or the socket closes with 4401. Browsers can't set headers on a WebSocket, and a URL would get logged, so the JWT goes in this frame. `session_id` + `last_seq` resume a session in the same step. |
| `resume` | `{ session_id, last_seq }` | Re-attach to a session after auth and replay the frames with `seq > last_seq`. |
| `chat.send` | `{ text }` (1–1000 chars) | Starts a run. Only one run per session: a second send during a run gets `busy`. Rate limit: 10 per minute per user. |
| `chat.cancel` | `{ run_id? }` | Aborts the LLM stream and pending tools. |
| `ui.state` | `{ page, filters?, visible_keys? }` | Tells the agent what the user currently sees. Sent on load and (debounced) on filter changes. |
| `ui.result` | `{ action_id, ok, error?, data? }` | Acknowledges a `ui.action`. Duplicate acks (e.g. after a resume) are ignored. |
| `confirm` | `{ confirm_id, yes }` | The user's answer to a `confirm.request`. |
| `ping` | `{}` | App-level keepalive. The server answers with `pong`. |

## Server → client

| type | payload | notes |
|---|---|---|
| `auth.ok` | `{ session_id, resumed, seq, run_active }` | `resumed: false` means a new session (unknown, expired, or owned by another user). |
| `resume.ok` | `{ session_id, from_seq, to_seq, gap, run_active }` | `gap: true` means the 200-frame ring no longer covers the missed range. The client then re-renders from its own transcript. |
| `chat.start` | `{ run_id }` | |
| `chat.delta` | `{ run_id, text }` | Token deltas, batched every ~40 ms. The server pauses when `bufferedAmount` is above 1 MB. |
| `tool.status` | `{ run_id, id, name, phase: start\|end\|error, ms?, error? }` | Drives the activity chips ("Searching the catalog…"). |
| `ui.action` | `{ run_id, action_id, name, args }` | `name` ∈ `apply_filters`, `navigate`, `trigger_decider_spin`, `surface_recommendation_card`, `open_title_detail`. `apply_filters` waits up to 2 s for `ui.result` (8 s right after a `navigate`). The others are fire-and-forget. |
| `confirm.request` | `{ run_id, confirm_id, tool, key, title, label }` | A state-changing tool is waiting. If there's no `confirm` within 60 s, it counts as "no". |
| `chat.end` | `{ run_id, text, fallback, trace? }` | `text` is the full grounded reply. `fallback: true` means basic mode. |
| `chat.error` | `{ run_id?, code, message, retryable }` | Codes: `busy`, `rate_limited`, `bad_frame`, `agent_failed`, `cancelled`. |
| `pong` | `{}` | |

## One turn

```
client                      server
  chat.send ───────────────▶
            ◀─────────────── chat.start {run_id}
            ◀─────────────── tool.status search_titles start/end
            ◀─────────────── ui.action apply_filters {action_id}
  ui.result {action_id} ───▶            (becomes the tool result the model sees)
            ◀─────────────── ui.action surface_recommendation_card (fire-and-forget)
            ◀─────────────── chat.delta … chat.delta
            ◀─────────────── chat.end {text}
```

## Sessions, resume and page navigation

- The client keeps `session_id` and `last_seq` in `sessionStorage`. That survives navigating between the Main, Movies and Series pages within one tab.
- The server keeps a ring buffer of the last 200 outbound frames per session. On `auth` (with `session_id`, `last_seq`) or `resume`, it replays everything after `last_seq`.
- **Grace window:** when a socket closes during a run, the run keeps going for 20 s. If the same session reconnects in that window, the frames are replayed and the run finishes normally. Otherwise the run is cancelled.
- A session can only be resumed by the user who owns it.
- The client applies `ui.action` idempotently by `action_id`, so a replay never applies the same action twice.

## Heartbeats and reconnect

- The server sends a WebSocket ping every 25 s and terminates any connection that hasn't answered with a pong within 10 s.
- The client reconnects with exponential backoff and full jitter: delay = random(0, min(30 s, 1 s · 2^attempt)). The delay resets after a successful `auth.ok`.
- Idle sockets (no client frames for 30 min) are closed with 4408.

## Limits and close codes

| code | meaning | client action |
|---|---|---|
| 1000 | normal / replaced by a newer connection for this session | — |
| 1009 | frame too large (> 16 KB) | don't retry the same frame |
| 4400 | too many invalid frames | reconnect |
| 4401 | auth missing, late or invalid | log in again |
| 4403 | token expired | refresh the token, then reconnect |
| 4408 | idle | reconnect on next use |
| 4429 | rate limited / more than 3 sockets per user | back off |

The browser `Origin` is checked against `ALLOWED_ORIGINS` when that's set. In production, use `wss://` only.

## Tracing

One id chain runs through a turn: frame `id` → `run_id` → tool call id → ML `X-Request-Id`. The server logs the frame counts per type, the run duration, and disconnect codes.
