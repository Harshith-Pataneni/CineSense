// Shared recommendation helpers for every page (classic script -> window.CineSenseReco).
// API calls to the gateway, reason chips, interaction + rec_event logging.
(function () {
  const API = window.location.hostname.endsWith('.vercel.app')
    ? 'https://cinesense-9jya.onrender.com/api'
    : (window.location.protocol.startsWith('http') && !window.location.origin.includes(':5500')) ? '/api' : 'http://localhost:5000/api';
  const IMG = 'https://image.tmdb.org/t/p/w342';
  const FALLBACK_POSTER = 'https://images.unsplash.com/photo-1489599849927-2ee91cede3ba?w=500&auto=format&fit=crop&q=60';
  const PLATFORM_NAMES = { netflix: 'Netflix', prime: 'Prime Video', hotstar: 'JioHotstar', sonyliv: 'SonyLIV', zee5: 'Zee5' };
  const PLATFORM_COLORS = { netflix: '#e50914', prime: '#00a8e1', hotstar: '#2264d1', sonyliv: '#00b4d8', zee5: '#9333ea' };
  // Page platform ids (TMDB provider ids used by the existing UI) <-> contract keys.
  const PLATFORM_ID_TO_KEY = { 8: 'netflix', 119: 'prime', 122: 'hotstar', 2336: 'hotstar', 237: 'sonyliv', 232: 'zee5' };
  const PLATFORM_KEY_TO_ID = { netflix: 8, prime: 119, hotstar: 122, sonyliv: 237, zee5: 232 };
  const GUEST_HISTORY_KEY = 'cs_guest_history';

  function token() {
    const t = localStorage.getItem('token');
    return t && !t.startsWith('guest') ? t : null;
  }
  function authHeaders() {
    const t = token();
    return t ? { Authorization: `Bearer ${t}` } : {};
  }
  async function post(path, body) {
    const res = await fetch(`${API}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(body || {}),
    });
    if (!res.ok) throw new Error(`${path} -> ${res.status}`);
    return res.json();
  }
  async function get(path) {
    const res = await fetch(`${API}${path}`, { headers: authHeaders() });
    if (!res.ok) throw new Error(`${path} -> ${res.status}`);
    return res.json();
  }

  function guestHistory() {
    try { return JSON.parse(localStorage.getItem(GUEST_HISTORY_KEY) || '[]'); } catch (e) { return []; }
  }

  // Personalized recommendations; guests send their local history.
  function recommend(opts = {}) {
    if (token()) return post('/recommendations', opts);
    return post('/recommendations/guest', { ...opts, history: guestHistory() });
  }

  function rank(candidateKeys) {
    return post('/recommendations/rank', { candidate_keys: candidateKeys, ...(token() ? {} : { history: guestHistory() }) });
  }

  function search(q, mediaType) {
    return get(`/recommendations/search?q=${encodeURIComponent(q)}${mediaType ? `&media_type=${mediaType}` : ''}`);
  }

  function title(key) {
    const [type, id] = key.split(':');
    return get(`/recommendations/title/${type}/${id}`);
  }

  // Explicit feedback (thumbs, not interested). Guests keep it locally.
  async function logInteraction(key, event, rating) {
    if (!/^(movie|tv):\d+$/.test(key)) return;
    const item = { key, event, ts: new Date().toISOString(), ...(rating ? { rating } : {}) };
    if (!token()) {
      const h = guestHistory();
      h.unshift(item);
      localStorage.setItem(GUEST_HISTORY_KEY, JSON.stringify(h.slice(0, 300)));
      return;
    }
    try { await post('/interactions', item); } catch (e) { console.warn('interaction log failed', e); }
  }

  // Online evaluation log, batched.
  let pending = [];
  let flushTimer = null;
  function logRecEvent(ev) {
    if (!ev || !ev.request_id || !ev.key) return;
    pending.push(ev);
    if (!flushTimer) flushTimer = setTimeout(flushRecEvents, 1500);
  }
  function flushRecEvents() {
    flushTimer = null;
    if (!pending.length) return;
    const events = pending.splice(0, 100);
    post('/recommendations/events', { events }).catch(() => {});
  }
  window.addEventListener('pagehide', flushRecEvents);

  function reasonText(r) {
    if (!r) return '';
    if (r.type === 'because_liked') return `Because you liked ${r.payload.title}`;
    if (r.type === 'quality') return `Highly rated · ${r.payload.rating}`;
    if (r.type === 'mood_match') return 'Matches your mood';
    if (r.type === 'shared_genre') return `You like ${r.payload.genres.join(' / ')}`;
    return '';
  }

  // Reason chips as DOM nodes (textContent only: TMDB text is untrusted).
  function reasonChips(reasons, max = 2) {
    const wrap = document.createElement('div');
    wrap.className = 'cs-reasons';
    for (const r of (reasons || []).slice(0, max)) {
      const t = reasonText(r);
      if (!t) continue;
      const chip = document.createElement('span');
      chip.className = `cs-reason-chip cs-reason-${r.type}`;
      chip.textContent = t;
      wrap.appendChild(chip);
    }
    return wrap;
  }

  function posterUrl(p) {
    if (!p) return FALLBACK_POSTER;
    if (p.startsWith('http')) return p;
    return `${IMG}${p.startsWith('/') ? p : `/${p}`}`;
  }

  // Item from the contract -> the shape the existing pages' modals/adapters expect.
  function toLegacyItem(it) {
    const [type, id] = it.key.split(':');
    const plat = (it.platforms || [])[0];
    return {
      id: Number(id), type, title: it.title, year: it.year || 'N/A',
      rating: it.rating != null ? Number(it.rating).toFixed(1) : 'NR',
      votes: it.votes ? Number(it.votes).toLocaleString() : '',
      overview: it.overview || '', poster: posterUrl(it.poster_path), poster_path: it.poster_path,
      platform: plat ? { id: PLATFORM_KEY_TO_ID[plat], name: PLATFORM_NAMES[plat], color: PLATFORM_COLORS[plat] } : null,
      platforms: it.platforms || [], reasons: it.reasons || [], key: it.key,
    };
  }

  window.CineSenseReco = {
    API, recommend, rank, search, title, logInteraction, logRecEvent, flushRecEvents,
    reasonText, reasonChips, posterUrl, toLegacyItem, token,
    PLATFORM_NAMES, PLATFORM_COLORS, PLATFORM_ID_TO_KEY, PLATFORM_KEY_TO_ID, FALLBACK_POSTER,
  };
})();
