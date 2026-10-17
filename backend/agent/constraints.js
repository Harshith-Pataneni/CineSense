// The Constraint object: the agent's central data structure.
// The LLM only ever produces *names* (genres, platforms, languages); this module
// resolves them to the ML contract's filter vocabulary. The model never handles ids.

const MOVIE_GENRES = ['Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary', 'Drama', 'Family',
  'Fantasy', 'History', 'Horror', 'Music', 'Mystery', 'Romance', 'Science Fiction', 'TV Movie', 'Thriller', 'War', 'Western'];
const TV_GENRES = ['Action & Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary', 'Drama', 'Family', 'Kids',
  'Mystery', 'News', 'Reality', 'Sci-Fi & Fantasy', 'Soap', 'Talk', 'War & Politics', 'Western'];

// Lower-case synonym -> canonical genre names (movie and TV variants both listed).
const GENRE_SYNONYMS = {
  'action': ['Action', 'Action & Adventure'],
  'adventure': ['Adventure', 'Action & Adventure'],
  'animation': ['Animation'], 'animated': ['Animation'], 'anime': ['Animation'], 'cartoon': ['Animation'],
  'comedy': ['Comedy'], 'funny': ['Comedy'], 'comedies': ['Comedy'], 'sitcom': ['Comedy'], 'light': ['Comedy'],
  'crime': ['Crime'], 'heist': ['Crime'], 'gangster': ['Crime'], 'detective': ['Crime', 'Mystery'],
  'documentary': ['Documentary'], 'docu': ['Documentary'], 'documentaries': ['Documentary'],
  'drama': ['Drama'], 'emotional': ['Drama'],
  'family': ['Family'], 'kids': ['Family', 'Kids', 'Animation'],
  'fantasy': ['Fantasy', 'Sci-Fi & Fantasy'],
  'history': ['History'], 'historical': ['History'], 'period': ['History'],
  'horror': ['Horror'], 'scary': ['Horror'], 'gory': ['Horror'], 'gore': ['Horror'],
  'music': ['Music'], 'musical': ['Music'],
  'mystery': ['Mystery'], 'whodunit': ['Mystery'],
  'romance': ['Romance'], 'romantic': ['Romance'], 'rom-com': ['Romance', 'Comedy'], 'romcom': ['Romance', 'Comedy'], 'love story': ['Romance'],
  'sci-fi': ['Science Fiction', 'Sci-Fi & Fantasy'], 'scifi': ['Science Fiction', 'Sci-Fi & Fantasy'],
  'science fiction': ['Science Fiction', 'Sci-Fi & Fantasy'], 'space': ['Science Fiction', 'Sci-Fi & Fantasy'],
  'thriller': ['Thriller'], 'thrillers': ['Thriller'], 'suspense': ['Thriller'],
  'war': ['War', 'War & Politics'], 'political': ['War & Politics'],
  'western': ['Western'],
  'reality': ['Reality'],
};
const ALL_GENRES = new Set([...MOVIE_GENRES, ...TV_GENRES]);

const PLATFORM_SYNONYMS = {
  netflix: 'netflix',
  prime: 'prime', 'prime video': 'prime', amazon: 'prime', 'amazon prime': 'prime',
  hotstar: 'hotstar', jiohotstar: 'hotstar', 'disney+': 'hotstar', disney: 'hotstar', 'disney+ hotstar': 'hotstar', jio: 'hotstar',
  sonyliv: 'sonyliv', 'sony liv': 'sonyliv', sony: 'sonyliv',
  zee5: 'zee5', zee: 'zee5',
};

const LANGUAGE_SYNONYMS = {
  english: 'en', hindi: 'hi', bollywood: 'hi', tamil: 'ta', kollywood: 'ta', telugu: 'te', tollywood: 'te',
  malayalam: 'ml', kannada: 'kn', bengali: 'bn', marathi: 'mr', punjabi: 'pa', gujarati: 'gu',
  korean: 'ko', 'k-drama': 'ko', kdrama: 'ko', japanese: 'ja', spanish: 'es', french: 'fr', german: 'de', italian: 'it',
  chinese: 'zh', mandarin: 'zh', turkish: 'tr',
};
const LANGUAGE_CODES = new Set(Object.values(LANGUAGE_SYNONYMS));

// JSON Schema the LLM fills (names only). Shared by the extractor and search_titles.
const CONSTRAINT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    media_type: { type: 'string', enum: ['movie', 'tv', 'any'] },
    genres_include: { type: 'array', items: { type: 'string' }, maxItems: 5 },
    genres_exclude: { type: 'array', items: { type: 'string' }, maxItems: 5 },
    min_rating: { type: 'number', minimum: 0, maximum: 10 },
    min_runtime: { type: 'integer', minimum: 1, maximum: 600 },
    max_runtime: { type: 'integer', minimum: 1, maximum: 600 },
    era_from: { type: 'integer', minimum: 1900, maximum: 2100 },
    era_to: { type: 'integer', minimum: 1900, maximum: 2100 },
    languages: { type: 'array', items: { type: 'string' }, maxItems: 5 },
    platforms: { type: 'array', items: { type: 'string' }, maxItems: 5 },
    vibe_text: { type: 'string', maxLength: 300 },
    avoid_seen: { type: 'boolean' },
    count: { type: 'integer', minimum: 1, maximum: 10 },
  },
};

function resolveGenres(names) {
  const out = new Set();
  for (const raw of names || []) {
    const n = String(raw).trim();
    if (ALL_GENRES.has(n)) { out.add(n); continue; }
    const syn = GENRE_SYNONYMS[n.toLowerCase()];
    if (syn) syn.forEach(g => out.add(g));
    else {
      const ci = [...ALL_GENRES].find(g => g.toLowerCase() === n.toLowerCase());
      if (ci) out.add(ci);
    }
  }
  return [...out];
}

function resolvePlatforms(names) {
  const out = new Set();
  for (const raw of names || []) {
    const p = PLATFORM_SYNONYMS[String(raw).trim().toLowerCase()];
    if (p) out.add(p);
  }
  return [...out];
}

function resolveLanguages(names) {
  const out = new Set();
  for (const raw of names || []) {
    const s = String(raw).trim().toLowerCase();
    if (LANGUAGE_CODES.has(s)) out.add(s);
    else if (LANGUAGE_SYNONYMS[s]) out.add(LANGUAGE_SYNONYMS[s]);
  }
  return [...out];
}

// Constraint (names) -> normalized constraint (canonical names, sane ranges).
function normalize(c = {}) {
  const out = {};
  if (['movie', 'tv'].includes(c.media_type)) out.media_type = c.media_type;
  const inc = resolveGenres(c.genres_include);
  const exc = resolveGenres(c.genres_exclude).filter(g => !inc.includes(g));
  if (inc.length) out.genres_include = inc;
  if (exc.length) out.genres_exclude = exc;
  if (Number.isFinite(c.min_rating)) out.min_rating = Math.min(Math.max(c.min_rating, 0), 9.5);
  if (Number.isFinite(c.max_runtime)) out.max_runtime = Math.round(c.max_runtime);
  if (Number.isFinite(c.min_runtime)) out.min_runtime = Math.round(c.min_runtime);
  if (Number.isFinite(c.era_from)) out.era_from = Math.round(c.era_from);
  if (Number.isFinite(c.era_to)) out.era_to = Math.round(c.era_to);
  if (out.era_from && out.era_to && out.era_from > out.era_to) [out.era_from, out.era_to] = [out.era_to, out.era_from];
  const langs = resolveLanguages(c.languages);
  if (langs.length) out.languages = langs;
  const plats = resolvePlatforms(c.platforms);
  if (plats.length) out.platforms = plats;
  if (c.vibe_text && String(c.vibe_text).trim()) out.vibe_text = String(c.vibe_text).trim().slice(0, 300);
  out.avoid_seen = c.avoid_seen !== false;
  out.count = Number.isInteger(c.count) ? Math.min(Math.max(c.count, 1), 10) : 5;
  return out;
}

// Normalized constraint -> ML contract filters.
function toFilters(n) {
  const f = {};
  if (n.media_type) f.media_type = n.media_type;
  if (n.genres_include) f.genres_include = n.genres_include;
  if (n.genres_exclude) f.genres_exclude = n.genres_exclude;
  if (n.min_rating != null) f.min_rating = n.min_rating;
  if (n.max_runtime != null) f.max_runtime = n.max_runtime;
  if (n.era_from != null) f.year_from = n.era_from;
  if (n.era_to != null) f.year_to = n.era_to;
  if (n.languages) f.languages = n.languages;
  if (n.platforms) f.platforms = n.platforms;
  return f;
}

module.exports = {
  CONSTRAINT_SCHEMA, MOVIE_GENRES, TV_GENRES, GENRE_SYNONYMS, PLATFORM_SYNONYMS, LANGUAGE_SYNONYMS,
  resolveGenres, resolvePlatforms, resolveLanguages, normalize, toFilters,
};
