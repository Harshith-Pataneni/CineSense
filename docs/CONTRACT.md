# ML service contract — v1 (FROZEN)

Changing this file requires explicit approval and a row in `docs/experiments.md`.

Conventions: every title is identified by a key `type:id` where type is `movie` or `tv` (e.g. `movie:603`, `tv:1399`). Bare ids are never used. All calls carry the header `X-Internal-Secret`.

## POST /v1/recommend

### Request
```jsonc
{
  "user": {
    "history": [
      { "key": "movie:603", "event": "liked", "rating": 9, "ts": "2026-10-01T12:00:00Z" }
      // event ∈ watched | interested | liked | disliked | skipped ; rating optional (1–10)
    ]
  },
  "context": {
    "mood_text": "cozy feel-good comedy",   // optional
    "mode": "feed",                         // feed | decider | similar
    "seed": 42                              // optional; same seed + input → same output
  },
  "filters": {                              // all optional
    "media_type": "movie",                  // movie | tv
    "platforms": ["netflix", "prime"],      // netflix | prime | hotstar | sonyliv | zee5
    "genres_include": ["Comedy"],
    "genres_exclude": ["Horror"],
    "min_rating": 7.0,
    "max_runtime": 120,
    "year_from": 1990,
    "year_to": 2026,
    "languages": ["en", "hi"]
  },
  "k": 20,
  "exclude_keys": ["movie:550"]             // optional
}
```

### Response
```jsonc
{
  "model_version": "v1",
  "items": [
    {
      "key": "movie:13", "title": "Forrest Gump", "year": 1994, "media_type": "movie",
      "poster_path": "/abc.jpg", "rating": 8.5, "votes": 27000,
      "genres": ["Comedy", "Drama"], "platforms": ["netflix"],
      "overview": "...", "score": 0.83,
      "reasons": [
        { "type": "because_liked", "payload": { "key": "movie:603", "title": "The Matrix" } }
        // type ∈ because_liked | shared_genre | quality | mood_match
      ]
    }
  ],
  "diagnostics": {
    "n_candidates": 900,
    "n_after_filters": 120,
    "relaxation_hint": "min_rating 8.5 removed 94% of candidates",  // optional
    "degraded": false                                               // optional
  }
}
```

### Rules
- Never returns an item in `exclude_keys` or a history item with event watched/disliked.
- Every returned item satisfies every filter.
- Unknown history keys are ignored and reported in diagnostics; conflicting filters return `items: []` with diagnostics, never a 500.
- The service is stateless: the caller sends the full history on each call.

## Success criteria (decided before building)
1. Hybrid beats every baseline on NDCG@10 in the Stage 3 harness.
2. `/v1/recommend` p95 latency < 150 ms, excluding network.
3. Agent grounding rate 100% (never surfaces a title the tools did not return).
