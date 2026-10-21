// UI action registry: executes `ui.action` frames from the agent against the
// current page's adapter (window.CineSenseUI), idempotently by action_id.

const SS_DONE = 'cs_done_actions';
const PAGE_URLS = { main: '../Main/index.html', movies: '../Movies/index.html', series: '../Series/index.html' };

const handlers = new Map();

function doneSet() {
  try { return new Set(JSON.parse(sessionStorage.getItem(SS_DONE) || '[]')); } catch (e) { return new Set(); }
}
function markDone(id) {
  const s = doneSet();
  s.add(id);
  try { sessionStorage.setItem(SS_DONE, JSON.stringify([...s].slice(-200))); } catch (e) { /* ignore */ }
}

export function currentPage() {
  const p = window.location.pathname.toLowerCase();
  if (p.includes('/movies/')) return 'movies';
  if (p.includes('/series/')) return 'series';
  if (p.includes('/main/')) return 'main';
  return 'other';
}

/** register(name, handler(args) -> result | Promise<result>, { pages?: string[] }) */
export function register(name, handler, { pages = null } = {}) {
  handlers.set(name, { handler, pages });
}

// Wait until the page adapter announces itself (scripts load in any order).
export function adapterReady(timeoutMs = 4000) {
  if (window.CineSenseUI && window.CineSenseUI.ready) return Promise.resolve(window.CineSenseUI);
  return new Promise((resolve) => {
    const done = () => resolve(window.CineSenseUI || null);
    window.addEventListener('cinesense:ui-ready', done, { once: true });
    setTimeout(done, timeoutMs);
  });
}

/** Execute one ui.action frame. Returns { ok, error?, data? } or null if already executed. */
export async function execute(frame, ctx) {
  const { action_id: id, name, args } = frame.payload;
  if (doneSet().has(id)) return null;           // replayed after resume: never apply twice
  const entry = handlers.get(name);
  if (!entry) { markDone(id); return { ok: false, error: `unknown action ${name}` }; }
  const page = currentPage();
  if (entry.pages && !entry.pages.includes(page)) {
    markDone(id);
    return { ok: false, error: `the ${page} page has no controls for ${name}; navigate to ${entry.pages.join(' or ')} first` };
  }
  markDone(id);
  try {
    await adapterReady();
    const data = await entry.handler(args || {}, ctx);
    return { ok: true, data: data && typeof data === 'object' ? data : undefined };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err).slice(0, 300) };
  }
}

// ---------------- built-in actions ----------------
register('navigate', ({ page }) => {
  const url = PAGE_URLS[page];
  if (!url) throw new Error(`unknown page ${page}`);
  if (currentPage() === page) return { already_there: true };
  // Let the ack and the seq bookkeeping finish before unloading.
  setTimeout(() => { window.location.href = url; }, 60);
  return { navigating: page };
});

register('apply_filters', async ({ filters = {}, media_type }) => {
  const ui = window.CineSenseUI;
  if (!ui || !ui.applyFilters) throw new Error('this page has no filter controls');
  const page = currentPage();
  if (media_type === 'tv' && page === 'movies') throw new Error('the user is on the Movies page but asked for series; navigate to series first');
  if (media_type === 'movie' && page === 'series') throw new Error('the user is on the Series page but asked for movies; navigate to movies first');
  return ui.applyFilters(filters);
}, { pages: ['movies', 'series'] });

register('trigger_decider_spin', async ({ type, platform }) => {
  const ui = window.CineSenseUI;
  if (!ui || !ui.openDecider) throw new Error('the decider is on the main page');
  return ui.openDecider(type || null, platform || null);
}, { pages: ['main'] });

register('open_title_detail', async ({ key }) => {
  const ui = window.CineSenseUI;
  if (!ui || !ui.openDetail) throw new Error('no detail view on this page');
  return ui.openDetail(key);
});

register('spotlight_pick', async ({ key, item, candidates, reason }) => {
  const ui = window.CineSenseUI;
  if (ui && ui.showSpotlight) return ui.showSpotlight(item, candidates, reason);
  if (ui && ui.openDetail) return ui.openDetail(key);
  return { shown: key };
});

// surface_recommendation_card is rendered by the chat widget itself (page-agnostic).
register('surface_recommendation_card', (args, ctx) => {
  if (ctx && ctx.renderCard) ctx.renderCard(args);
  return { shown: args.key };
});

