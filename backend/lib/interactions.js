// Pure helpers for the interactions event log (no DB access, unit-testable).

const EVENTS = ['watched', 'interested', 'liked', 'disliked', 'skipped'];
const MEDIA_TYPES = ['movie', 'tv'];
const KEY_RE = /^(movie|tv):\d+$/;

// Movie and TV ids collide on TMDB, so a title is always `type:id`, never a bare id.
function makeKey(mediaType, mediaId) {
  const type = String(mediaType || '').trim();
  const id = String(mediaId || '').trim();
  if (!MEDIA_TYPES.includes(type) || !/^\d+$/.test(id)) return null;
  return `${type}:${id}`;
}

// Returns { value } on success or { error } with a human-readable message.
function validateInteraction(body) {
  const { key, event, rating, ts } = body || {};
  if (typeof key !== 'string' || !KEY_RE.test(key)) {
    return { error: 'key must look like movie:603 or tv:1399' };
  }
  if (!EVENTS.includes(event)) {
    return { error: `event must be one of ${EVENTS.join(', ')}` };
  }
  const value = { key, event, ts: new Date() };
  if (rating !== undefined && rating !== null) {
    const r = Number(rating);
    if (Number.isNaN(r) || r < 1 || r > 10) return { error: 'rating must be between 1 and 10' };
    value.rating = Math.round(r * 10) / 10;
  }
  if (ts !== undefined) {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return { error: 'ts must be an ISO date' };
    value.ts = d;
  }
  return { value };
}

// Shape sent to the ML service (docs/CONTRACT.md, user.history[]).
function toHistoryItem(doc) {
  const item = { key: doc.key, event: doc.event, ts: new Date(doc.ts).toISOString() };
  if (doc.rating !== undefined && doc.rating !== null) item.rating = doc.rating;
  return item;
}

module.exports = { EVENTS, makeKey, validateInteraction, toHistoryItem };
