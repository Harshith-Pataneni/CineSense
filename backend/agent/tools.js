// Tool catalog for the agent. Each tool: name, description (written for the model),
// JSON Schema, kind (read | ui | state), and an executor.
//
// Results are deliberately compact (top 8 titles x 6 fields): every token here is
// paid for again on every later step of the turn.

const Ajv = require('ajv');
const { CONSTRAINT_SCHEMA, normalize, toFilters } = require('./constraints');

const ajv = new Ajv({ allErrors: true, strict: false, coerceTypes: true });
const KEY = { type: 'string', pattern: '^(movie|tv):\\d+$', description: 'Title key exactly as returned by a search tool, e.g. movie:603' };
const MAX_RESULTS = 8;

function compactItem(it) {
  const reason = (it.reasons || []).map(r => {
    if (r.type === 'because_liked') return `because you liked ${r.payload.title}`;
    if (r.type === 'quality') return `highly rated (${r.payload.rating})`;
    if (r.type === 'mood_match') return 'matches the mood';
    if (r.type === 'shared_genre') return `you like ${r.payload.genres.join('/')}`;
    return null;
  }).filter(Boolean)[0];
  return {
    key: it.key,
    title: it.title,
    year: it.year,
    type: it.media_type,
    rating: it.rating,
    platforms: it.platforms,
    genres: (it.genres || []).slice(0, 2),
    ...(reason ? { why: reason } : {}),
  };
}

function findItem(ctx, key) {
  return (ctx.turn.lastResults || []).find(i => i.key === key) || { key, title: ctx.turn.retrieved.get(key) };
}

function remember(ctx, items) {
  for (const it of items) ctx.turn.retrieved.set(it.key, it.title);
}

const TOOLS = [
  // ---------------- read tools ----------------
  {
    name: 'search_titles',
    kind: 'read',
    description: 'Search the CineSense catalog (titles streaming in India) using structured constraints plus a free-text vibe. '
      + 'Always call this before recommending anything. Returns up to 8 titles with keys. Put the mood/feel in vibe_text; '
      + 'put hard requirements (type, genres, runtime, era, language, platform, rating) in the other fields. '
      + 'If no results come back, read `relaxation_hint` and retry once with that constraint loosened.',
    parameters: CONSTRAINT_SCHEMA,
    async execute(args, ctx) {
      const c = normalize(args);
      ctx.turn.lastConstraints = c;
      const filters = toFilters(c);
      const exclude = [...ctx.session.excludedKeys];
      const k = Math.min(Math.max(c.count + 3, MAX_RESULTS), 12);
      const body = { user: { history: ctx.history }, filters, k, exclude_keys: exclude };
      let data;
      try {
        data = c.vibe_text
          ? await ctx.ml.search({ ...body, query: c.vibe_text })
          : await ctx.ml.recommend({ ...body, context: { mode: 'feed' } });
      } catch (err) {
        const { fallbackRecommend } = require('../services/fallback');
        data = await fallbackRecommend({ filters, k, mode: 'feed', exclude: new Set(exclude) });
      }
      const items = (data.items || []).slice(0, MAX_RESULTS);
      remember(ctx, items);
      ctx.turn.lastResults = items;
      const out = { count: items.length, results: items.map(compactItem), applied_filters: filters };
      if (!items.length) out.relaxation_hint = (data.diagnostics || {}).relaxation_hint || 'no matches; loosen a constraint';
      return out;
    },
  },
  {
    name: 'get_taste_summary',
    kind: 'read',
    description: "Summarize the user's taste: top genres, how many titles they've watched/liked, and a few recent likes. "
      + 'Use when the user asks for "something for me" without details, or asks what you know about their taste.',
    parameters: { type: 'object', properties: {} },
    async execute(_args, ctx) {
      try {
        const data = await ctx.ml.taste({ user: { history: ctx.history } });
        for (const r of data.recent_likes || []) ctx.turn.retrieved.set(r.key, r.title);
        return data;
      } catch (err) {
        const likes = (ctx.history || []).filter(h => h.event === 'liked' || (h.rating && h.rating >= 4));
        return {
          n_positive: likes.length,
          top_genres: ['Drama', 'Action', 'Comedy'],
          recent_likes: likes.slice(0, 3).map(h => ({ key: h.key, title: h.title || h.key })),
        };
      }
    },
  },
  {
    name: 'get_title_details',
    kind: 'read',
    description: 'Get details for one title (overview, genres, runtime, platforms). Use for comparisons or when asked about a specific title.',
    parameters: { type: 'object', properties: { key: KEY }, required: ['key'] },
    async execute({ key }, ctx) {
      const [type, id] = key.split(':');
      let d;
      try {
        d = await ctx.ml.title(type, id);
      } catch (err) {
        const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
        const res = await fetch(`${TMDB_BASE_URL}/${type === 'tv' ? 'tv' : 'movie'}/${id}?api_key=${process.env.TMDB_API_KEY}`);
        const raw = await res.json();
        d = {
          key,
          title: raw.title || raw.name,
          year: (raw.release_date || raw.first_air_date || '').slice(0, 4),
          media_type: type,
          rating: raw.vote_average ? Math.round(raw.vote_average * 10) / 10 : 0,
          votes: raw.vote_count || 0,
          runtime: raw.runtime || (raw.episode_run_time && raw.episode_run_time[0]) || null,
          genres: (raw.genres || []).map(g => g.name),
          platforms: [],
          overview: raw.overview || '',
        };
      }
      ctx.turn.retrieved.set(d.key, d.title);
      return { key: d.key, title: d.title, year: d.year, type: d.media_type, rating: d.rating, votes: d.votes,
        runtime: d.runtime, genres: d.genres, platforms: d.platforms, overview: String(d.overview || '').slice(0, 400) };
    },
  },
  {
    name: 'find_similar',
    kind: 'read',
    description: 'Find titles similar to one title ("more like X"). Needs a key returned by a previous tool.',
    parameters: { type: 'object', properties: { key: KEY, count: { type: 'integer', minimum: 1, maximum: 8 } }, required: ['key'] },
    async execute({ key, count = 6 }, ctx) {
      const [type, id] = key.split(':');
      let items = [];
      try {
        const data = await ctx.ml.similar(type, id, `?k=${Math.min(count + 4, 12)}`);
        items = (data.items || []).filter(i => !ctx.session.excludedKeys.has(i.key)).slice(0, count);
      } catch (err) {
        const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
        const res = await fetch(`${TMDB_BASE_URL}/${type === 'tv' ? 'tv' : 'movie'}/${id}/similar?api_key=${process.env.TMDB_API_KEY}`);
        const raw = await res.json();
        items = (raw.results || []).filter(r => r.poster_path && !ctx.session.excludedKeys.has(`${type}:${r.id}`)).slice(0, count).map(r => ({
          key: `${type}:${r.id}`,
          title: r.title || r.name,
          year: (r.release_date || r.first_air_date || '').slice(0, 4),
          media_type: type,
          rating: r.vote_average ? Math.round(r.vote_average * 10) / 10 : 0,
          platforms: [],
          genres: [],
        }));
      }
      remember(ctx, items);
      return { count: items.length, results: items.map(compactItem) };
    },
  },

  // ---------------- UI tools (become ui.action frames) ----------------
  {
    name: 'apply_filters',
    kind: 'ui',
    awaitResult: true,
    description: 'Reflect the understood constraints in the visible page filters (Movies/Series pages). Call this after a successful search '
      + 'so the user sees what you understood. Fails if the current page has no filter controls; then navigate first.',
    parameters: CONSTRAINT_SCHEMA,
    async execute(args, ctx) {
      const c = normalize(args);
      return ctx.ui.dispatch('apply_filters', { filters: toFilters(c), media_type: c.media_type || null }, { awaitResult: true });
    },
  },
  {
    name: 'navigate',
    kind: 'ui',
    description: 'Navigate the app to a page: main, movies or series.',
    parameters: { type: 'object', properties: { page: { type: 'string', enum: ['main', 'movies', 'series'] } }, required: ['page'] },
    async execute({ page }, ctx) {
      return ctx.ui.dispatch('navigate', { page }, { awaitResult: false });
    },
  },
  {
    name: 'trigger_decider_spin',
    kind: 'ui',
    description: 'Open the random-but-personalized decider on the main page (when the user wants you to "just pick one" or "spin").',
    parameters: { type: 'object', properties: {
      type: { type: 'string', enum: ['movie', 'tv'] },
      platform: { type: 'string', enum: ['netflix', 'prime', 'hotstar', 'sonyliv', 'zee5'] },
    } },
    async execute(args, ctx) {
      return ctx.ui.dispatch('trigger_decider_spin', args, { awaitResult: false });
    },
  },
  {
    name: 'spotlight_pick',
    kind: 'ui',
    grounded: true,
    description: 'Spotlight the best chosen title for the user in the interactive Spotlight modal, passing all shortlisted candidates so the user can easily cycle through them if they want alternatives.',
    parameters: {
      type: 'object',
      properties: {
        key: KEY,
        candidates: { type: 'array', items: KEY, description: 'All shortlisted title keys (e.g. 3-6 titles)' },
        reason: { type: 'string', maxLength: 140, description: 'Why this top title was chosen' },
      },
      required: ['key'],
    },
    async execute({ key, candidates, reason }, ctx) {
      const bestItem = findItem(ctx, key);
      const list = (candidates && candidates.length ? candidates : (ctx.turn.lastResults || []).map(r => r.key));
      const candidateItems = list.map(k => findItem(ctx, k)).filter(Boolean);
      ctx.turn.surfaced.push(key);
      const r = await ctx.ui.dispatch('spotlight_pick', {
        key,
        item: bestItem,
        candidates: candidateItems.length ? candidateItems : [bestItem],
        reason: reason || '',
      }, { awaitResult: false });
      return { ...r, spotlighted: key, title: bestItem.title };
    },
  },
  {
    name: 'surface_recommendation_card',
    kind: 'ui',
    grounded: true,
    description: 'Show a recommendation card in the chat for one title. Only keys returned by a tool in this turn are allowed. '
      + 'Call once per title you recommend (up to the number requested).',
    parameters: { type: 'object', properties: { key: KEY, reason: { type: 'string', maxLength: 140 } }, required: ['key'] },
    async execute({ key, reason }, ctx) {
      const item = (ctx.turn.lastResults || []).find(i => i.key === key) || { key, title: ctx.turn.retrieved.get(key) };
      ctx.turn.surfaced.push(key);
      const r = await ctx.ui.dispatch('surface_recommendation_card', { key, reason: reason || '', item }, { awaitResult: false });
      return { ...r, shown: key, title: item.title };
    },
  },
  {
    name: 'open_title_detail',
    kind: 'ui',
    grounded: true,
    description: 'Open the full detail view (poster, trailer, rating) for one title.',
    parameters: { type: 'object', properties: { key: KEY }, required: ['key'] },
    async execute({ key }, ctx) {
      return ctx.ui.dispatch('open_title_detail', { key }, { awaitResult: false });
    },
  },

  // ---------------- state-changing tools (need explicit user confirmation) ----------------
  {
    name: 'add_to_interested',
    kind: 'state',
    grounded: true,
    description: "Add a title to the user's Interested list. The user will be asked to confirm; only call when they asked for it.",
    parameters: { type: 'object', properties: { key: KEY }, required: ['key'] },
    async execute({ key }, ctx) {
      return ctx.state.apply('add_to_interested', key, findItem(ctx, key));
    },
  },
  {
    name: 'mark_watched',
    kind: 'state',
    grounded: true,
    description: 'Mark a title as watched. The user will be asked to confirm; only call when they said they watched it.',
    parameters: { type: 'object', properties: { key: KEY }, required: ['key'] },
    async execute({ key }, ctx) {
      return ctx.state.apply('mark_watched', key, findItem(ctx, key));
    },
  },
];

for (const t of TOOLS) t.validate = ajv.compile(t.parameters);
const BY_NAME = Object.fromEntries(TOOLS.map(t => [t.name, t]));

function declarations() {
  return TOOLS.map(t => ({ name: t.name, description: t.description, parameters: t.parameters }));
}

module.exports = { TOOLS, BY_NAME, declarations, compactItem };
