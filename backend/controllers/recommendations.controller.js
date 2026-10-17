const crypto = require('crypto');
const ml = require('../services/mlClient');
const { loadHistory, sanitizeGuestHistory } = require('../services/history');
const { fallbackRecommend } = require('../services/fallback');
const RecEvent = require('../models/RecEvent');

const AB_BASELINE_PCT = Number(process.env.AB_BASELINE_PCT || 0);
const ALLOWED_FILTERS = ['media_type', 'platforms', 'genres_include', 'genres_exclude', 'min_rating',
  'max_runtime', 'year_from', 'year_to', 'languages'];

// Deterministic A/B assignment: same user -> same arm.
function variantFor(userId) {
  if (!AB_BASELINE_PCT || !userId) return 'hybrid';
  const h = crypto.createHash('sha1').update(String(userId)).digest().readUInt16BE(0) % 100;
  return h < AB_BASELINE_PCT ? 'baseline' : 'hybrid';
}

function pickFilters(raw = {}) {
  const out = {};
  for (const k of ALLOWED_FILTERS) if (raw[k] !== undefined && raw[k] !== null && raw[k] !== '') out[k] = raw[k];
  return out;
}

function buildRequest(body, history) {
  const mode = ['feed', 'decider', 'similar'].includes(body.mode) ? body.mode : 'feed';
  const context = { mode };
  if (body.mood_text) context.mood_text = String(body.mood_text).slice(0, 500);
  if (Number.isInteger(body.seed)) context.seed = body.seed;
  if (body.seed_key) context.seed_key = body.seed_key;
  return {
    user: { history },
    context,
    filters: pickFilters(body.filters),
    k: Math.min(Math.max(Number(body.k) || 20, 1), 50),
    exclude_keys: Array.isArray(body.exclude_keys) ? body.exclude_keys.slice(0, 500) : [],
  };
}

async function recommendFor(history, body, { userId, variant }) {
  const req = buildRequest(body, history);
  const requestId = ml.newRequestId();
  let result;
  if (variant === 'baseline') {
    result = await fallbackRecommend({ filters: req.filters, k: req.k, mode: req.context.mode,
      exclude: new Set([...req.exclude_keys, ...history.map(h => h.key)]) });
    result.diagnostics.degraded = false;
  } else {
    try {
      result = await ml.recommend(req, { requestId });
    } catch (err) {
      console.warn(`[recommendations] ML failed, using fallback: ${err.message}`);
      result = await fallbackRecommend({ filters: req.filters, k: req.k, mode: req.context.mode,
        exclude: new Set([...req.exclude_keys, ...history.map(h => h.key)]) });
    }
  }
  delete result._request_id;
  delete result._ml_ms;
  result.request_id = requestId;
  result.variant = variant;
  result.history_size = history.length;
  return result;
}

exports.recommend = async (req, res) => {
  try {
    const history = await loadHistory(req.user.id);
    const result = await recommendFor(history, req.body || {}, { userId: req.user.id, variant: variantFor(req.user.id) });
    return res.json(result);
  } catch (err) {
    console.error('Error building recommendations:', err);
    return res.status(500).json({ error: 'Failed to build recommendations' });
  }
};

exports.recommendGuest = async (req, res) => {
  try {
    const history = sanitizeGuestHistory((req.body || {}).history);
    const result = await recommendFor(history, req.body || {}, { variant: 'hybrid' });
    return res.json(result);
  } catch (err) {
    console.error('Error building guest recommendations:', err);
    return res.status(500).json({ error: 'Failed to build recommendations' });
  }
};

exports.rank = async (req, res) => {
  const keys = Array.isArray(req.body?.candidate_keys) ? req.body.candidate_keys.filter(k => /^(movie|tv):\d+$/.test(k)).slice(0, 1000) : [];
  if (!keys.length) return res.json({ keys: [], scores: [] });
  try {
    const history = req.user ? await loadHistory(req.user.id) : sanitizeGuestHistory(req.body.history);
    const result = await ml.rank({ user: { history }, candidate_keys: keys });
    return res.json({ keys: result.keys, scores: result.scores, model_version: result.model_version });
  } catch (err) {
    // Degraded: keep the caller's order.
    return res.json({ keys, scores: keys.map(() => 0), degraded: true });
  }
};

exports.search = async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 200);
  if (!q) return res.json({ items: [] });
  try {
    const filters = req.query.media_type ? { media_type: req.query.media_type } : {};
    const result = await ml.search({ query: q, filters, k: Math.min(Number(req.query.k) || 8, 20) });
    return res.json({ items: result.items, model_version: result.model_version });
  } catch (err) {
    return res.status(503).json({ items: [], error: 'search unavailable' });
  }
};

exports.similar = async (req, res) => {
  const { type, id } = req.params;
  if (!['movie', 'tv'].includes(type) || !/^\d+$/.test(id)) return res.status(400).json({ error: 'bad key' });
  try {
    const result = await ml.similar(type, id, `?k=${Math.min(Number(req.query.k) || 10, 30)}`);
    return res.json(result);
  } catch (err) {
    return res.status(503).json({ items: [], error: 'similar unavailable' });
  }
};

exports.title = async (req, res) => {
  const { type, id } = req.params;
  if (!['movie', 'tv'].includes(type) || !/^d+$/.test(id)) return res.status(400).json({ error: 'bad key' });
  try {
    return res.json(await ml.title(type, id));
  } catch (err) {
    return res.status(err.status === 404 ? 404 : 503).json({ error: 'title unavailable' });
  }
};

const REC_EVENTS = new Set(['impression', 'open_detail', 'add_interested', 'add_watched', 'dismiss']);

exports.logEvents = async (req, res) => {
  const events = Array.isArray(req.body?.events) ? req.body.events.slice(0, 100) : [];
  const docs = events
    .filter(e => e && REC_EVENTS.has(e.event) && /^(movie|tv):\d+$/.test(e.key) && e.request_id && e.model_version)
    .map(e => ({
      request_id: String(e.request_id).slice(0, 64),
      user_id: req.user?.id,
      guest: !req.user,
      model_version: String(e.model_version).slice(0, 64),
      variant: e.variant === 'baseline' ? 'baseline' : 'hybrid',
      surface: String(e.surface || 'feed').slice(0, 16),
      event: e.event,
      key: e.key,
      position: Number.isInteger(e.position) ? e.position : undefined,
      ts: new Date(),
    }));
  if (!docs.length) return res.status(400).json({ error: 'no valid events' });
  try {
    await RecEvent.insertMany(docs, { ordered: false });
    return res.status(201).json({ inserted: docs.length });
  } catch (err) {
    console.error('Error logging rec events:', err.message);
    return res.status(500).json({ error: 'Failed to log events' });
  }
};

exports._internal = { variantFor, buildRequest, pickFilters };
