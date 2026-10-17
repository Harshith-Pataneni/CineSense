// Builds the per-turn dependencies (history, taste, UI dispatcher, state applier)
// for a real user, independent of transport (REST in Stage 8, WebSocket in Stage 9).

const ml = require('../services/mlClient');
const { loadHistory } = require('../services/history');
const { createProvider } = require('./providers');
const budget = require('./budget');

const STATE_TOOLS = {
  add_to_interested: { event: 'interested', label: 'Add to Interested' },
  mark_watched: { event: 'watched', label: 'Mark as watched' },
};

// Writes go to the event log *and* the legacy lists the existing UI reads.
async function writeState(userId, tool, key, titleInfo) {
  const Interaction = require('../models/Interaction');
  const Watched = require('../models/Watched');
  const Interested = require('../models/Interested');
  const [mediaType, mediaId] = key.split(':');
  const spec = STATE_TOOLS[tool];
  await Interaction.create({ userId, key, event: spec.event });
  const Model = tool === 'mark_watched' ? Watched : Interested;
  const poster = titleInfo && titleInfo.poster_path ? `https://image.tmdb.org/t/p/w500${titleInfo.poster_path}` : '';
  await Model.findOneAndUpdate(
    { userId, mediaId, mediaType },
    { $setOnInsert: { userId, mediaId, mediaType, title: (titleInfo && titleInfo.title) || key, poster, poster_path: poster,
      rating: titleInfo && titleInfo.rating ? String(titleInfo.rating) : 'NR', year: titleInfo && titleInfo.year ? String(titleInfo.year) : 'N/A',
      overview: (titleInfo && titleInfo.overview) || '' } },
    { upsert: true },
  );
}

/**
 * confirm(request) -> Promise<boolean>; resolves only on an explicit user "yes".
 * Without a confirm channel (REST), state tools return needs_confirmation and do nothing.
 */
function makeStateApplier({ userId, confirm, write = writeState }) {
  return {
    async apply(tool, key, info) {
      const spec = STATE_TOOLS[tool];
      if (!spec) return { error: 'unknown state tool' };
      if (!confirm) return { status: 'needs_confirmation', note: 'Ask the user to use the button on the card; nothing was changed.' };
      const ok = await confirm({ tool, key, title: info && info.title, label: spec.label });
      if (!ok) return { status: 'declined', note: 'The user said no; nothing was changed.' };
      await write(userId, tool, key, info);
      return { status: 'done' };
    },
  };
}

function makeCollectingUI() {
  const actions = [];
  return {
    actions,
    async dispatch(name, args) {
      actions.push({ name, args });
      return { ok: true, delivered: false, note: 'recorded (no live UI attached)' };
    },
  };
}

const tasteCache = new Map();
async function tasteLine(userId, history) {
  const key = `${userId}:${history.length}:${history[0] && history[0].ts}`;
  if (tasteCache.has(key)) return tasteCache.get(key);
  let line = '';
  try {
    const t = await ml.taste({ user: { history } }, { timeoutMs: 800 });
    if (t.n_positive) {
      line = `Likes ${t.top_genres.slice(0, 4).join(', ')}. ${t.n_positive} positive titles`
        + (t.recent_likes.length ? `; recently liked ${t.recent_likes.slice(0, 3).map(r => r.title).join(', ')}.` : '.');
    } else line = 'New user: no history yet.';
  } catch (e) { line = ''; }
  tasteCache.set(key, line);
  if (tasteCache.size > 500) tasteCache.delete(tasteCache.keys().next().value);
  return line;
}

async function buildDeps({ userId, ui, confirm, uiState, signal, emit, provider }) {
  const history = userId ? await loadHistory(userId) : [];
  return {
    provider: provider || createProvider(),
    ml,
    history,
    tasteLine: await tasteLine(userId, history),
    ui: ui || makeCollectingUI(),
    state: makeStateApplier({ userId, confirm }),
    uiState,
    signal,
    emit,
    budget: budget.forUser(userId),
  };
}

module.exports = { buildDeps, makeStateApplier, makeCollectingUI, writeState, STATE_TOOLS };
