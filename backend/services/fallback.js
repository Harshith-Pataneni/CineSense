// Degraded-mode recommendations when the ML service is down or slow:
// the original weighted-random logic (rating x popularity) over TMDB discover.
// Also serves as the A/B "baseline" arm.

const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const PROVIDERS = { netflix: '8', prime: '119|2100', hotstar: '2336|122|315', sonyliv: '237', zee5: '232' };
const PROVIDER_TO_PLATFORM = { 8: 'netflix', 119: 'prime', 2100: 'prime', 2336: 'hotstar', 122: 'hotstar', 315: 'hotstar', 237: 'sonyliv', 232: 'zee5' };

async function discover(mediaType, filters, page) {
  const params = new URLSearchParams({
    api_key: process.env.TMDB_API_KEY,
    watch_region: 'IN',
    with_watch_monetization_types: 'flatrate|free|ads',
    sort_by: 'popularity.desc',
    'vote_count.gte': '20',
    include_adult: 'false',
    page: String(page),
  });
  const plats = (filters.platforms || []).map(p => PROVIDERS[p]).filter(Boolean);
  params.set('with_watch_providers', plats.length ? plats.join('|') : Object.values(PROVIDERS).join('|'));
  if (filters.min_rating) params.set('vote_average.gte', String(filters.min_rating));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(`${TMDB_BASE_URL}/discover/${mediaType}?${params}`, { signal: controller.signal });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.results || []).filter(r => r.poster_path).map(r => ({ ...r, media_type: mediaType }));
  } catch (e) {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function weightedSample(items, k, rng = Math.random) {
  const pool = items.map(it => ({ it, w: Math.max(it.vote_average || 0, 0.1) * Math.log1p(it.popularity || 0) + 0.01 }));
  const out = [];
  while (out.length < k && pool.length) {
    const total = pool.reduce((s, p) => s + p.w, 0);
    let r = rng() * total;
    let i = 0;
    for (; i < pool.length - 1; i++) {
      r -= pool[i].w;
      if (r <= 0) break;
    }
    out.push(pool[i].it);
    pool.splice(i, 1);
  }
  return out;
}

async function fallbackRecommend({ filters = {}, k = 20, exclude = new Set(), mode = 'feed' }) {
  const types = filters.media_type ? [filters.media_type] : ['movie', 'tv'];
  const pages = await Promise.all(types.flatMap(t => [1, 2].map(p => discover(t, filters, p))));
  const all = pages.flat().filter(r => !exclude.has(`${r.media_type}:${r.id}`));
  const picked = weightedSample(all, mode === 'decider' ? 1 : k);
  return {
    model_version: 'fallback-weighted-random',
    items: picked.map(r => ({
      key: `${r.media_type}:${r.id}`,
      title: r.title || r.name,
      year: Number((r.release_date || r.first_air_date || '').slice(0, 4)) || null,
      media_type: r.media_type,
      poster_path: r.poster_path,
      rating: Math.round((r.vote_average || 0) * 10) / 10,
      votes: r.vote_count || 0,
      genres: [],
      platforms: (filters.platforms || []),
      overview: r.overview || '',
      score: 0,
      reasons: [],
    })),
    diagnostics: { n_candidates: all.length, n_after_filters: all.length, degraded: true },
  };
}

module.exports = { fallbackRecommend, weightedSample, PROVIDER_TO_PLATFORM };
