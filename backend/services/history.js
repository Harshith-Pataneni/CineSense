// Build the contract-shaped history (user.history[]) for a user.
// Source of truth is the Interaction event log; titles that predate the log
// (in the legacy Watched / Interested / Rating collections) are merged in once.

const Interaction = require('../models/Interaction');
const Watched = require('../models/Watched');
const Interested = require('../models/Interested');
const Rating = require('../models/Rating');
const { makeKey, toHistoryItem } = require('../lib/interactions');

const HISTORY_LIMIT = 500;

function mergeLegacy(events, legacy) {
  const seen = new Set(events.map(e => `${e.key}|${e.event}`));
  const out = [...events];
  for (const item of legacy) {
    if (!item.key || seen.has(`${item.key}|${item.event}`)) continue;
    seen.add(`${item.key}|${item.event}`);
    out.push(item);
  }
  return out;
}

// Legacy rows may lack dates; fall back to now rather than crash.
function iso(...dates) {
  for (const d of dates) {
    const t = d ? new Date(d) : null;
    if (t && !Number.isNaN(t.getTime())) return t.toISOString();
  }
  return new Date().toISOString();
}

function legacyToHistory(watched, interested, ratings) {
  const ratingByKey = new Map(ratings.map(r => [makeKey(r.mediaType, r.mediaId), r]));
  const items = [];
  for (const w of watched) {
    const key = makeKey(w.mediaType, w.mediaId);
    const r = ratingByKey.get(key);
    const item = { key, event: 'watched', ts: iso(w.watchedAt, w.createdAt) };
    if (r) item.rating = r.rating;
    items.push(item);
  }
  for (const r of ratings) {
    const key = makeKey(r.mediaType, r.mediaId);
    if (watched.some(w => makeKey(w.mediaType, w.mediaId) === key)) continue;
    items.push({ key, event: 'watched', rating: r.rating, ts: iso(r.ratedAt, r.createdAt) });
  }
  for (const i of interested) {
    items.push({ key: makeKey(i.mediaType, i.mediaId), event: 'interested', ts: iso(i.interestedAt, i.createdAt) });
  }
  return items.filter(i => i.key);
}

async function loadHistory(userId) {
  const [events, watched, interested, ratings] = await Promise.all([
    Interaction.find({ userId }).sort({ ts: -1 }).limit(HISTORY_LIMIT).lean(),
    Watched.find({ userId }).lean(),
    Interested.find({ userId }).lean(),
    Rating.find({ userId }).lean(),
  ]);
  const merged = mergeLegacy(events.map(toHistoryItem), legacyToHistory(watched, interested, ratings));
  return merged.slice(0, HISTORY_LIMIT);
}

// Guests send their own history; keep only well-formed items.
function sanitizeGuestHistory(history) {
  if (!Array.isArray(history)) return [];
  const EVENTS = new Set(['watched', 'interested', 'liked', 'disliked', 'skipped']);
  return history.slice(0, 300).filter(h => h && /^(movie|tv):\d+$/.test(h.key) && EVENTS.has(h.event)).map(h => {
    const item = { key: h.key, event: h.event };
    const r = Number(h.rating);
    if (h.rating != null && r >= 1 && r <= 10) item.rating = r;
    if (h.ts && !Number.isNaN(Date.parse(h.ts))) item.ts = new Date(h.ts).toISOString();
    return item;
  });
}

module.exports = { loadHistory, legacyToHistory, mergeLegacy, sanitizeGuestHistory };
