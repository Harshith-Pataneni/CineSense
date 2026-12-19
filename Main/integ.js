// ─── API CONFIGURATION & CONSTANTS ───
const API_BASE_URL = (typeof window !== 'undefined' && window.location.hostname.endsWith('.vercel.app'))
  ? 'https://cinesense-9jya.onrender.com/api'
  : (typeof window !== 'undefined' && window.location.protocol.startsWith('http') && !window.location.origin.includes(':5500'))
    ? '/api'
    : 'http://localhost:5000/api';
const IMAGE_BASE_URL = 'https://image.tmdb.org/t/p/w500';
const FALLBACK_POSTER = 'https://images.unsplash.com/photo-1489599849927-2ee91cede3ba?w=500&auto=format&fit=crop&q=60';

const platforms = [
  { id: 8, name: 'Netflix', color: '#e50914' },
  { id: 119, name: 'Prime Video', color: '#00a8e1' },
  { id: 122, name: 'JioHotstar', color: '#2264d1' },
  { id: 237, name: 'SonyLIV', color: '#00b4d8' },
  { id: 232, name: 'Zee5', color: '#9333ea' }
];

function getPosterUrl(item) {
  if (!item) return FALLBACK_POSTER;
  const p = item.poster || item.poster_path;
  if (!p || p === 'null' || p === 'undefined') return FALLBACK_POSTER;
  if (p.startsWith('http://') || p.startsWith('https://')) return p;
  const path = p.startsWith('/') ? p : `/${p}`;
  return `${IMAGE_BASE_URL}${path}`;
}

// ─── WATCHED TITLES STORAGE (SHARED ACROSS APP & ADAPTER) ───
const WATCHED_STORAGE_KEY = 'decider_watched_titles';

function getWatchedTitles() {
  if (window.UserAdapter) return window.UserAdapter.getWatchedTitles();
  try {
    return JSON.parse(localStorage.getItem(WATCHED_STORAGE_KEY) || '[]');
  } catch (e) {
    return [];
  }
}

function isWatched(id) {
  if (!id) return false;
  if (window.UserAdapter) return window.UserAdapter.isWatched(id);
  return getWatchedTitles().some(item => String(item.id) === String(id));
}

function toggleWatched(item) {
  if (!item || !item.id) return false;
  if (window.UserAdapter) {
    const isNow = !isWatched(item.id);
    window.UserAdapter.toggleWatched(item).then(() => updateWatchedUI());
    updateWatchedUI();
    return isNow;
  }
  let list = getWatchedTitles();
  const exists = list.some(w => String(w.id) === String(item.id));

  if (exists) {
    list = list.filter(w => String(w.id) !== String(item.id));
  } else {
    list.unshift({
      id: item.id,
      title: item.title || item.name || 'Untitled',
      type: item.type || (item.title ? 'movie' : 'tv'),
      poster: item.poster || (item.poster_path ? `${IMAGE_BASE_URL}${item.poster_path}` : FALLBACK_POSTER),
      rating: item.rating || (item.vote_average ? item.vote_average.toFixed(1) : 'NR'),
      year: item.year || (item.release_date || item.first_air_date || '').slice(0, 4) || 'N/A',
      overview: item.overview || '',
      watchedAt: new Date().toISOString()
    });
  }

  localStorage.setItem(WATCHED_STORAGE_KEY, JSON.stringify(list));
  updateWatchedUI();
  return !exists;
}

function clearWatchedHistory() {
  if (window.UserAdapter) {
    window.UserAdapter.clearWatchedHistory().then(() => updateWatchedUI());
  } else {
    localStorage.setItem(WATCHED_STORAGE_KEY, JSON.stringify([]));
  }
  updateWatchedUI();
}

// ─── INTERESTED TITLES STORAGE (SHARED ACROSS APP & ADAPTER) ───
const INTERESTED_STORAGE_KEY = 'decider_interested_titles';

function getInterestedTitles() {
  if (window.UserAdapter) return window.UserAdapter.getInterestedTitles();
  try {
    return JSON.parse(localStorage.getItem(INTERESTED_STORAGE_KEY) || '[]');
  } catch (e) {
    return [];
  }
}

function isInterested(id) {
  if (!id) return false;
  if (window.UserAdapter) return window.UserAdapter.isInterested(id);
  return getInterestedTitles().some(item => String(item.id) === String(id));
}

function toggleInterested(item) {
  if (!item || !item.id) return false;
  if (window.UserAdapter) {
    const isNow = !isInterested(item.id);
    window.UserAdapter.toggleInterested(item).then(() => updateInterestedUI());
    updateInterestedUI();
    return isNow;
  }
  let list = getInterestedTitles();
  const exists = list.some(w => String(w.id) === String(item.id));

  if (exists) {
    list = list.filter(w => String(w.id) !== String(item.id));
  } else {
    list.unshift({
      id: item.id,
      title: item.title || item.name || 'Untitled',
      type: item.type || (item.title ? 'movie' : 'tv'),
      poster: item.poster || (item.poster_path ? `${IMAGE_BASE_URL}${item.poster_path}` : FALLBACK_POSTER),
      rating: item.rating || (item.vote_average ? item.vote_average.toFixed(1) : 'NR'),
      year: item.year || (item.release_date || item.first_air_date || '').slice(0, 4) || 'N/A',
      overview: item.overview || '',
      interestedAt: new Date().toISOString()
    });
  }

  localStorage.setItem(INTERESTED_STORAGE_KEY, JSON.stringify(list));
  updateInterestedUI();
  return !exists;
}

function clearInterestedHistory() {
  if (window.UserAdapter) {
    window.UserAdapter.clearInterestedHistory().then(() => updateInterestedUI());
  } else {
    localStorage.setItem(INTERESTED_STORAGE_KEY, JSON.stringify([]));
  }
  updateInterestedUI();
}

if (window.UserAdapter) {
  window.UserAdapter.onLibraryChange(() => {
    updateWatchedUI();
    updateInterestedUI();
  });
}

// ─── SIDEBAR & MY HUB MANAGEMENT ───
const toggle = document.getElementById('sidebar-toggle');
const overlay = document.getElementById('sidebarOverlay') || document.querySelector('.overlay');
const openSidebarBtn = document.getElementById('openSidebarBtn');
const openSidebarNavBtn = document.getElementById('openSidebarNavBtn');
const closeSidebarXBtn = document.getElementById('closeSidebarXBtn');

function setSidebarOpen(open) {
  document.body.classList.toggle('sidebar-open', open);
  if (toggle) toggle.checked = open;
}

if (toggle) {
  toggle.addEventListener('change', () => {
    document.body.classList.toggle('sidebar-open', toggle.checked);
  });
}

openSidebarNavBtn?.addEventListener('click', () => setSidebarOpen(true));
openSidebarBtn?.addEventListener('click', () => setSidebarOpen(true));
closeSidebarXBtn?.addEventListener('click', () => setSidebarOpen(false));
overlay?.addEventListener('click', () => setSidebarOpen(false));

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.classList.contains('sidebar-open')) {
    setSidebarOpen(false);
  }
});

// Hub Tab Switching (Watched & Interested)
const hubTabs = document.querySelectorAll('.hub-tab');
const hubPanels = document.querySelectorAll('.hub-panel');

hubTabs.forEach(tab => {
  tab.addEventListener('click', () => {
    const tabName = tab.dataset.tab;
    hubTabs.forEach(t => t.classList.toggle('active', t === tab));
    hubPanels.forEach(p => p.classList.toggle('active', p.id === `${tabName}Panel`));
  });
});

// Update Watched UI & Badges
function updateWatchedUI() {
  const list = getWatchedTitles();
  const count = list.length;

  const countBadge = document.getElementById('watchedCountBadge');
  const tabBadge = document.getElementById('watchedTabBadge');
  if (countBadge) countBadge.textContent = count;
  if (tabBadge) tabBadge.textContent = count;

  const watchedList = document.getElementById('watchedList');
  if (!watchedList) return;

  if (count === 0) {
    watchedList.innerHTML = `
      <div class="hub-empty-state">
        <span style="font-size: 2.2rem;">🍿</span>
        <h4>No watched titles yet</h4>
        <p>Click "Mark as Watched" on any movie or series to keep track of your viewing history here!</p>
      </div>
    `;
    return;
  }

  watchedList.innerHTML = list.map(item => `
    <div class="sidebar-media-item" data-id="${item.id}" data-type="${item.type}">
      <img src="${getPosterUrl(item)}" class="sidebar-media-thumb" alt="${item.title}" onerror="this.src='${FALLBACK_POSTER}'" />
      <div class="sidebar-media-info">
        <div class="sidebar-media-title" title="${item.title}">${item.title}</div>
        <div class="sidebar-media-meta">
          <span>⭐ ${item.rating}</span>
          <span>📅 ${item.year}</span>
          <span class="sidebar-media-type">${item.type === 'tv' ? 'Series' : 'Film'}</span>
        </div>
      </div>
      <button type="button" class="btn-remove-watched" data-id="${item.id}" title="Remove from watched">&times;</button>
    </div>
  `).join('');

  // Remove single watched item handler
  watchedList.querySelectorAll('.btn-remove-watched').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.id;
      if (window.UserAdapter) {
        window.UserAdapter.removeWatched(id);
      } else {
        const currentList = getWatchedTitles().filter(w => String(w.id) !== String(id));
        localStorage.setItem(WATCHED_STORAGE_KEY, JSON.stringify(currentList));
      }
      updateWatchedUI();
    });
  });

  // Clicking an item in the watched list opens detail modal
  watchedList.querySelectorAll('.sidebar-media-item').forEach(card => {
    card.addEventListener('click', () => {
      const id = card.dataset.id;
      const found = getWatchedTitles().find(w => String(w.id) === String(id));
      if (found) {
        showItemDetailsModal(found);
      }
    });
  });
}

document.getElementById('clearWatchedBtn')?.addEventListener('click', () => {
  if (confirm('Clear all watched history?')) {
    clearWatchedHistory();
  }
});

// Update Interested UI & Badges
function updateInterestedUI() {
  const list = getInterestedTitles();
  const count = list.length;

  const tabBadge = document.getElementById('interestedTabBadge');
  if (tabBadge) tabBadge.textContent = count;

  const interestedList = document.getElementById('interestedList');
  if (!interestedList) return;

  if (count === 0) {
    interestedList.innerHTML = `
      <div class="hub-empty-state">
        <span style="font-size: 2.2rem;">🔖</span>
        <h4>No interested titles yet</h4>
        <p>Click "+ Interested" on any movie or series to save titles you want to watch!</p>
      </div>
    `;
    return;
  }

  interestedList.innerHTML = list.map(item => `
    <div class="sidebar-media-item" data-id="${item.id}" data-type="${item.type}">
      <img src="${getPosterUrl(item)}" class="sidebar-media-thumb" alt="${item.title}" onerror="this.src='${FALLBACK_POSTER}'" />
      <div class="sidebar-media-info">
        <div class="sidebar-media-title" title="${item.title}">${item.title}</div>
        <div class="sidebar-media-meta">
          <span>⭐ ${item.rating}</span>
          <span>📅 ${item.year}</span>
          <span class="sidebar-media-type">${item.type === 'tv' ? 'Series' : 'Film'}</span>
        </div>
      </div>
      <button type="button" class="btn-remove-interested" data-id="${item.id}" title="Remove from interested">&times;</button>
    </div>
  `).join('');

  // Remove single interested item handler
  interestedList.querySelectorAll('.btn-remove-interested').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.id;
      if (window.UserAdapter) {
        window.UserAdapter.removeInterested(id);
      } else {
        const currentList = getInterestedTitles().filter(w => String(w.id) !== String(id));
        localStorage.setItem(INTERESTED_STORAGE_KEY, JSON.stringify(currentList));
      }
      updateInterestedUI();
    });
  });

  // Clicking an item in the interested list opens detail modal
  interestedList.querySelectorAll('.sidebar-media-item').forEach(card => {
    card.addEventListener('click', () => {
      const id = card.dataset.id;
      const found = getInterestedTitles().find(w => String(w.id) === String(id));
      if (found) {
        showItemDetailsModal(found);
      }
    });
  });
}

document.getElementById('clearInterestedBtn')?.addEventListener('click', () => {
  if (confirm('Clear all interested titles?')) {
    clearInterestedHistory();
  }
});

// ─── SHOWCASE HORIZONTAL SHELVES (FOR YOU & TRENDING) ───
let shelvesLoaded = false;

function createShelfCard(item, reasonText = '') {
  const card = document.createElement('article');
  card.className = 'shelf-card';
  const poster = getPosterUrl(item);
  card.innerHTML = `
    <img src="${poster}" class="shelf-card-poster" alt="${item.title}" loading="lazy" onerror="this.src='${FALLBACK_POSTER}'" />
    <div class="shelf-card-body">
      <div class="shelf-card-title" title="${item.title}">${item.title}</div>
      <div class="shelf-card-meta">
        <span>⭐ ${item.rating || 'NR'}</span>
        <span>📅 ${item.year || 'N/A'}</span>
      </div>
      ${reasonText ? `<div class="shelf-card-reason">${reasonText}</div>` : ''}
    </div>
  `;
  card.addEventListener('click', () => showItemDetailsModal(item));
  return card;
}

async function loadShelves() {
  if (shelvesLoaded) return;
  shelvesLoaded = true;
  const forYouCarousel = document.getElementById('forYouCarousel');
  const popularCarousel = document.getElementById('popularCarousel');

  const setupScroll = (prevId, nextId, container) => {
    document.getElementById(prevId)?.addEventListener('click', () => container.scrollBy({ left: -420, behavior: 'smooth' }));
    document.getElementById(nextId)?.addEventListener('click', () => container.scrollBy({ left: 420, behavior: 'smooth' }));
  };
  if (forYouCarousel) setupScroll('forYouPrevBtn', 'forYouNextBtn', forYouCarousel);
  if (popularCarousel) setupScroll('popularPrevBtn', 'popularNextBtn', popularCarousel);

  // 1. Load For You Carousel
  if (forYouCarousel) {
    const R = window.CineSenseReco;
    try {
      const data = R ? await R.recommend({ k: 12 }) : null;
      const items = (data && data.items && data.items.length) ? data.items : [];
      forYouCarousel.replaceChildren();
      if (!items.length) {
        forYouCarousel.innerHTML = `<div class="shelf-loading">Rate or add titles to your watchlist to unlock custom AI curation!</div>`;
      } else {
        items.forEach(it => {
          const item = R.toLegacyItem(it);
          const reason = (it.reasons && it.reasons[0]) ? R.reasonText(it.reasons[0]) : '';
          forYouCarousel.appendChild(createShelfCard(item, reason));
        });
      }
    } catch (e) {
      forYouCarousel.innerHTML = `<div class="shelf-loading">Could not load recommendations right now.</div>`;
    }
  }

  // 2. Load Trending & Popular Carousel
  if (popularCarousel) {
    try {
      const res = await fetch(`${API_BASE_URL}/discover?type=movie&sort_by=popularity.desc&vote_count.gte=100&page=1`);
      const data = await res.json();
      const items = (data.results || []).filter(item => item && item.poster_path).slice(0, 14);
      popularCarousel.replaceChildren();
      items.forEach(raw => {
        const item = {
          id: raw.id,
          title: raw.title || raw.name,
          type: raw.media_type || (raw.title ? 'movie' : 'tv'),
          poster: raw.poster_path ? `${IMAGE_BASE_URL}${raw.poster_path}` : FALLBACK_POSTER,
          rating: raw.vote_average ? raw.vote_average.toFixed(1) : 'NR',
          year: (raw.release_date || raw.first_air_date || '').slice(0, 4),
          overview: raw.overview || ''
        };
        popularCarousel.appendChild(createShelfCard(item, '🔥 Trending'));
      });
    } catch (e) {
      popularCarousel.innerHTML = `<div class="shelf-loading">Could not load trending titles right now.</div>`;
    }
  }
}

// ─── AUTH GUARD + USER BAR ───
const urlParams = new URLSearchParams(window.location.search);
const tokenParam = urlParams.get('token');
if (tokenParam) {
  localStorage.setItem('token', tokenParam);
  try {
    const payload = JSON.parse(atob(tokenParam.split('.')[1]));
    if (payload.email) localStorage.setItem('userEmail', payload.email);
    if (payload.name) localStorage.setItem('userName', payload.name);
  } catch (e) {}
  if (window.UserAdapter) {
    window.UserAdapter.migrateGuestData(tokenParam).then(() => {
      if (window.UserAdapter) window.UserAdapter.syncLibrary();
    });
  }
  window.history.replaceState({}, document.title, window.location.pathname);
}
if (!localStorage.getItem('token')) {
  window.location.href = '../Login/login.html';
}

// User profile dropdown is managed centrally by UserAdapter.initUserBar()
if (window.UserAdapter) window.UserAdapter.initUserBar();


// Category cards navigation
const moviesCard = document.querySelector('.card-movies');
const seriesCard = document.querySelector('.card-series');
moviesCard?.addEventListener('click', () => { window.location.href = '../Movies/index.html'; });
seriesCard?.addEventListener('click', () => { window.location.href = '../Series/index.html'; });

// ─── DECIDER MODAL CONTROLLER ───
const modal = document.getElementById('deciderModal');
const modalTitle = document.getElementById('modalTitle');
const modalBody = document.getElementById('modalBody');
const closeModalBtn = document.getElementById('closeModalBtn');

function openModal(title, htmlContent) {
  if (!modal) return;
  if (modalTitle) modalTitle.textContent = title;
  if (modalBody) modalBody.innerHTML = htmlContent;
  modal.classList.add('active');
}

function closeModal() {
  if (modal) modal.classList.remove('active');
}

closeModalBtn?.addEventListener('click', closeModal);
window.addEventListener('click', (e) => {
  if (e.target === modal) closeModal();
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeModal();
});

// ─── API HELPERS (RESILIENT & GUARANTEED RESULTS) ───
async function fetchRandomItem(type = 'movie', platformId = null) {
  // Hotstar is JioHotstar (2336) in India; 122/315 are legacy ids with a few stragglers.
  const provider = platformId === 122 ? '2336|122|315' : platformId;
  const provParam = platformId ? `&with_watch_providers=${encodeURIComponent(provider)}&watch_region=IN` : '';

  // Random page 1 or 2
  const page = Math.floor(Math.random() * 2) + 1;
  let url = `${API_BASE_URL}/discover?type=${type}${provParam}&sort_by=popularity.desc&vote_count.gte=5&page=${page}`;

  try {
    let res = await fetch(url);
    let data = await res.json();
    let items = (data.results || []).filter(item => item && item.poster_path);

    // Reliable fallback: if random page yielded no items, always fallback to page 1
    if (!items.length) {
      url = `${API_BASE_URL}/discover?type=${type}${provParam}&sort_by=popularity.desc&page=1`;
      res = await fetch(url);
      data = await res.json();
      items = (data.results || []).filter(item => item && item.poster_path);
    }

    if (!items.length) return null;
    return items[Math.floor(Math.random() * items.length)];
  } catch (err) {
    console.error('Fetch error:', err);
    return null;
  }
}

async function getTrailerUrl(id, type, title, year) {
  try {
    const res = await fetch(`${API_BASE_URL}/trailer?type=${type}&id=${id}`);
    if (res.ok) {
      const data = await res.json();
      if (data.trailerUrl) return data.trailerUrl;
      const yt = (data.results || []).filter(v => v.site === 'YouTube' && v.key);
      const match = yt.find(v => v.type === 'Trailer' && v.official)
                 || yt.find(v => v.type === 'Trailer')
                 || yt[0];
      if (match) return `https://www.youtube.com/watch?v=${match.key}`;
    }
  } catch (e) {}
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(`${title} ${year} trailer`.trim())}`;
}

function formatTitle(item, type, platform) {
  return {
    id: item.id,
    type,
    title: item.title || item.name || 'Untitled',
    year: (item.release_date || item.first_air_date || '').slice(0, 4) || 'N/A',
    rating: item.vote_average ? item.vote_average.toFixed(1) : 'NR',
    votes: item.vote_count ? item.vote_count.toLocaleString() : '',
    overview: item.overview || 'No synopsis available for this title.',
    poster: item.poster_path ? `${IMAGE_BASE_URL}${item.poster_path}` : FALLBACK_POSTER,
    platform: platform || platforms.find(p => p.id === item.platformId) || platforms[Math.floor(Math.random() * platforms.length)]
  };
}

// ─── VIEW 1: PLATFORM CHOICE MODAL (MOVIE OR SERIES) ───
function showChoiceModal(platform) {
  openModal(`Select on ${platform.name}`, `
    <div class="platform-choice-view">
      <div class="choice-platform-pill" style="border-color: ${platform.color}; background: ${platform.color}25;">
        <span style="display: inline-block; width: 10px; height: 10px; border-radius: 50%; background: ${platform.color};"></span>
        <span>${platform.name}</span>
      </div>
      <h3 class="choice-title">What would you like to watch?</h3>
      <p class="choice-subtitle">Pick whether you want a feature film or a TV series on ${platform.name}:</p>
      <div class="choice-buttons-grid">
        <button type="button" class="choice-btn" id="chooseMovieBtn">
          <span class="choice-icon">🎬</span>
          <span class="choice-label">Movie</span>
          <span class="choice-desc">Popular films, blockbusters & indie releases</span>
        </button>
        <button type="button" class="choice-btn" id="chooseSeriesBtn">
          <span class="choice-icon">📺</span>
          <span class="choice-label">TV Series</span>
          <span class="choice-desc">Binge-worthy seasons, miniseries & shows</span>
        </button>
      </div>
    </div>
  `);

  document.getElementById('chooseMovieBtn')?.addEventListener('click', () => {
    loadAndShowRecommendation('movie', platform, 'platform');
  });

  document.getElementById('chooseSeriesBtn')?.addEventListener('click', () => {
    loadAndShowRecommendation('tv', platform, 'platform');
  });
}

// ─── VIEW 2: RECOMMENDATION SPOTLIGHT MODAL ───
// The decider asks the recommender for one personalized, quality-aware random pick
// (softmax sampling over the top 50). "Spin Again" uses a new seed and excludes
// everything already shown this session. The old weighted-random path is the fallback.
const DECIDER_SHOWN_KEY = 'cs_decider_shown';

function deciderShown() {
  try { return JSON.parse(sessionStorage.getItem(DECIDER_SHOWN_KEY) || '[]'); } catch (e) { return []; }
}

function rememberShown(key) {
  const list = deciderShown().filter(k => k !== key);
  list.push(key);
  try { sessionStorage.setItem(DECIDER_SHOWN_KEY, JSON.stringify(list.slice(-200))); } catch (e) {}
}

async function fetchPersonalizedPick(type, platform) {
  const R = window.CineSenseReco;
  if (!R) return null;
  const filters = {};
  if (type) filters.media_type = type;
  const platKey = platform ? R.PLATFORM_ID_TO_KEY[platform.id] : null;
  if (platKey) filters.platforms = [platKey];
  try {
    const data = await R.recommend({ mode: 'decider', filters, k: 1, seed: Math.floor(Math.random() * 1e9), exclude_keys: deciderShown() });
    const it = (data.items || [])[0];
    if (!it) return null;
    rememberShown(it.key);
    const item = R.toLegacyItem(it);
    item.platform = platform || item.platform || platforms[0];
    item.snapshot = data.diagnostics && data.diagnostics.snapshot_date;
    item.recRequest = { request_id: data.request_id, model_version: data.model_version, variant: data.variant, position: 0, surface: 'decider' };
    R.logRecEvent({ ...item.recRequest, event: 'impression', key: it.key });
    return item;
  } catch (e) {
    return null;
  }
}

async function loadAndShowRecommendation(type, platform, spinContext) {
  const typeLabel = type === 'movie' ? 'Movie' : 'TV Series';
  const platformName = platform ? platform.name : 'Streaming Platforms';

  openModal(`Decider Recommendation`, `
    <div class="modal-loading-state">
      <div class="dice-spinner">🎲</div>
      <h3>Finding a standout ${typeLabel.toLowerCase()}...</h3>
      <p>Rolling the decider across top titles on ${platformName}...</p>
    </div>
  `);

  let item = await fetchPersonalizedPick(type, platform);
  if (!item) {
    const rawItem = await fetchRandomItem(type, platform?.id);
    if (rawItem) item = formatTitle(rawItem, type, platform);
  }
  if (!item) {
    if (modalBody) {
      modalBody.innerHTML = `
        <div style="text-align: center; padding: 40px 20px;">
          <div style="font-size: 3rem; margin-bottom: 12px;">😕</div>
          <h3>No title found</h3>
          <p style="color: var(--text-muted); margin-bottom: 20px;">Could not fetch a recommendation right now. Please try again.</p>
          <button type="button" class="btn-spin-again" id="retryBtn">Retry</button>
        </div>
      `;
      document.getElementById('retryBtn')?.addEventListener('click', () => {
        loadAndShowRecommendation(type, platform, spinContext);
      });
    }
    return;
  }

  const trailerUrl = await getTrailerUrl(item.id, type, item.title, item.year);

  renderSpotlightModalContent(item, typeLabel, trailerUrl, () => {
    if (spinContext === 'surprise') {
      handleSurpriseMe();
    } else {
      loadAndShowRecommendation(type, platform, spinContext);
    }
  });
}

// Render detailed modal for any media item (from decider or from sidebar lists)
async function showItemDetailsModal(item) {
  const type = item.type || 'movie';
  const typeLabel = type === 'tv' ? 'TV Series' : 'Movie';
  const trailerUrl = await getTrailerUrl(item.id, type, item.title, item.year);
  const platform = item.platform || platforms[0];
  const fullItem = { ...item, platform };

  renderSpotlightModalContent(fullItem, typeLabel, trailerUrl, null);
}

function renderSpotlightModalContent(item, typeLabel, trailerUrl, onSpinAgain) {
  if (modalTitle) modalTitle.textContent = `${item.platform.name} • ${typeLabel}`;
  if (!modalBody) return;

  const watched = isWatched(item.id);
  const interested = isInterested(item.id);
  const currentRating = window.UserAdapter ? window.UserAdapter.getRating(item.id) : null;
  const ratingDescs = {
    1: '1/10 • Appalling 🤢',
    2: '2/10 • Terrible 👎',
    3: '3/10 • Poor 🥱',
    4: '4/10 • Below Average 😐',
    5: '5/10 • Average / Meh 🤔',
    6: '6/10 • Decent Watch 👍',
    7: '7/10 • Good Film 👌',
    8: '8/10 • Great! 🔥',
    9: '9/10 • Incredible! 🌟',
    10: '10/10 • Masterpiece 🏆'
  };

  modalBody.innerHTML = `
    <div class="spotlight-card">
      <div>
        <img class="spotlight-poster" src="${item.poster}" alt="${item.title}" onerror="this.src='${FALLBACK_POSTER}'" />
      </div>
      <div class="spotlight-details">
        <span class="spotlight-platform-pill" style="background: ${item.platform.color}25; color: #fff; border: 1px solid ${item.platform.color};">
          <span style="width: 8px; height: 8px; border-radius: 50%; background: ${item.platform.color};"></span>
          Streaming on ${item.platform.name} • ${typeLabel}
        </span>
        <h2 class="spotlight-title">${item.title}</h2>
        <div class="spotlight-meta">
          <span class="rating">⭐ ${item.rating}</span>
          <span>📅 ${item.year}</span>
          ${item.votes ? `<span style="color: var(--text-dim); font-size: 0.82rem;">(${item.votes} votes)</span>` : ''}
        </div>
        <p class="spotlight-overview">${item.overview}</p>
        <div class="spotlight-actions">
          <a href="${trailerUrl}" target="_blank" rel="noopener noreferrer" class="btn-trailer">
            <span>▶</span>
            <span>Watch Trailer on YouTube</span>
          </a>
          <button type="button" class="btn-interested ${interested ? 'active' : ''}" id="toggleInterestedBtn">
            <span>${interested ? '★ Interested' : '+ Interested'}</span>
          </button>
          <button type="button" class="btn-watched ${watched ? 'active' : ''}" id="toggleWatchedBtn">
            <span>${watched ? '✓ Watched' : '+ Mark as Watched'}</span>
          </button>
          ${onSpinAgain ? `
            <button type="button" class="btn-spin-again" id="spinAgainBtn">
              <span>🎲</span>
              <span>Spin Again</span>
            </button>
          ` : ''}
        </div>
        <div class="spotlight-rating-card" id="spotlightRatingCard">
          <div class="rating-header-row">
            <div class="rating-label-group">
              <span class="rating-icon-sparkle">✨</span>
              <span class="rating-title-text">Your Rating</span>
            </div>
            <div class="rating-score-pill ${currentRating ? '' : 'empty'}" id="ratingScorePill">
              ${currentRating ? `⭐ ${currentRating} / 10` : 'Not Rated'}
            </div>
          </div>

          <div class="rating-stars-track" id="ratingStarsTrack">
            ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(starNum => `
              <button type="button" class="star-rating-btn ${currentRating && starNum <= currentRating ? 'active' : ''}" data-val="${starNum}" aria-label="Rate ${starNum} out of 10">
                ★
              </button>
            `).join('')}
          </div>

          <div class="rating-footer-row">
            <span class="rating-desc-text" id="ratingDescText">
              ${currentRating ? (ratingDescs[currentRating] || 'Rated') : 'Hover or tap a star to rate'}
            </span>
            <button type="button" class="btn-clear-rating" id="clearRatingBtn" style="${currentRating ? '' : 'display:none;'}">
              Clear Rating
            </button>
          </div>
        </div>
      </div>
    </div>
  `;

  // ─── INTERACTIVE STAR RATING CONTROLLER ───
  const starsTrack = document.getElementById('ratingStarsTrack');
  const scorePill = document.getElementById('ratingScorePill');
  const descText = document.getElementById('ratingDescText');
  const clearBtn = document.getElementById('clearRatingBtn');
  let selectedRating = currentRating;

  if (starsTrack) {
    const starBtns = starsTrack.querySelectorAll('.star-rating-btn');

    starBtns.forEach(btn => {
      // Hover preview
      btn.addEventListener('mouseenter', () => {
        const val = Number(btn.dataset.val);
        starBtns.forEach(s => {
          s.classList.toggle('hovered', Number(s.dataset.val) <= val);
        });
        if (scorePill) {
          scorePill.className = 'rating-score-pill';
          scorePill.textContent = `⭐ ${val} / 10`;
        }
        if (descText) {
          descText.textContent = ratingDescs[val] || '';
          descText.style.color = '#fbbf24';
        }
      });

      // Click to rate
      btn.addEventListener('click', () => {
        const val = Number(btn.dataset.val);
        selectedRating = val;

        btn.classList.add('just-rated');
        setTimeout(() => btn.classList.remove('just-rated'), 350);

        starBtns.forEach(s => {
          s.classList.toggle('active', Number(s.dataset.val) <= val);
          s.classList.remove('hovered');
        });

        if (scorePill) {
          scorePill.className = 'rating-score-pill';
          scorePill.textContent = `⭐ ${val} / 10`;
        }
        if (descText) {
          descText.textContent = ratingDescs[val] || 'Rated';
          descText.style.color = '#e2e8f0';
        }
        if (clearBtn) clearBtn.style.display = 'inline-block';

        if (window.UserAdapter) {
          window.UserAdapter.setRating(item, val);
        }
      });
    });

    // Restore on mouse leave
    starsTrack.addEventListener('mouseleave', () => {
      starBtns.forEach(s => {
        s.classList.remove('hovered');
        s.classList.toggle('active', selectedRating && Number(s.dataset.val) <= selectedRating);
      });
      if (scorePill) {
        if (selectedRating) {
          scorePill.className = 'rating-score-pill';
          scorePill.textContent = `⭐ ${selectedRating} / 10`;
        } else {
          scorePill.className = 'rating-score-pill empty';
          scorePill.textContent = 'Not Rated';
        }
      }
      if (descText) {
        descText.textContent = selectedRating ? (ratingDescs[selectedRating] || 'Rated') : 'Hover or tap a star to rate';
        descText.style.color = '#94a3b8';
      }
    });
  }

  // Clear rating button
  clearBtn?.addEventListener('click', () => {
    selectedRating = null;
    const starBtns = starsTrack?.querySelectorAll('.star-rating-btn') || [];
    starBtns.forEach(s => {
      s.classList.remove('active', 'hovered');
    });
    if (scorePill) {
      scorePill.className = 'rating-score-pill empty';
      scorePill.textContent = 'Not Rated';
    }
    if (descText) {
      descText.textContent = 'Rating removed';
      descText.style.color = '#94a3b8';
    }
    if (clearBtn) clearBtn.style.display = 'none';

    if (window.UserAdapter) {
      window.UserAdapter.removeRating(item.id, item.type);
    }
  });

  // Explicit feedback: thumbs + "not interested" go to the interaction log.
  const R = window.CineSenseReco;
  const itemKey = `${item.type || 'movie'}:${item.id}`;
  const actionsRow = modalBody.querySelector('.spotlight-actions');
  if (R && actionsRow) {
    const fb = document.createElement('div');
    fb.className = 'cs-feedback';
    [['👍 Loved it', 'liked'], ['👎 Not for me', 'disliked'], ['🙈 Not interested', 'skipped']].forEach(([label, event]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.addEventListener('click', () => {
        R.logInteraction(itemKey, event);
        fb.querySelectorAll('button').forEach(x => x.classList.remove('cs-on'));
        btn.classList.add('cs-on');
        if (event === 'skipped' && item.recRequest) R.logRecEvent({ ...item.recRequest, event: 'dismiss', key: itemKey });
        recommendedLoaded = false;
      });
      fb.appendChild(btn);
    });
    actionsRow.insertAdjacentElement('afterend', fb);
  }
  if (item.snapshot) {
    const pill = modalBody.querySelector('.spotlight-platform-pill');
    if (pill) {
      const snap = document.createElement('span');
      snap.className = 'cs-snapshot';
      snap.textContent = `availability as of ${item.snapshot}`;
      pill.insertAdjacentElement('afterend', snap);
    }
  }
  if (item.reasons && item.reasons.length && R) {
    const titleEl = modalBody.querySelector('.spotlight-title');
    if (titleEl) titleEl.insertAdjacentElement('afterend', R.reasonChips(item.reasons, 3));
  }

  // Toggle Interested Button Handler
  document.getElementById('toggleInterestedBtn')?.addEventListener('click', () => {
    const isNowInterested = toggleInterested(item);
    if (isNowInterested && item.recRequest && R) R.logRecEvent({ ...item.recRequest, event: 'add_interested', key: itemKey });
    const btn = document.getElementById('toggleInterestedBtn');
    if (btn) {
      btn.classList.toggle('active', isNowInterested);
      btn.innerHTML = `<span>${isNowInterested ? '★ Interested' : '+ Interested'}</span>`;
    }
  });

  // Toggle Watched Button Handler
  document.getElementById('toggleWatchedBtn')?.addEventListener('click', () => {
    const isNowWatched = toggleWatched(item);
    if (isNowWatched && item.recRequest && R) R.logRecEvent({ ...item.recRequest, event: 'add_watched', key: itemKey });
    const btn = document.getElementById('toggleWatchedBtn');
    if (btn) {
      btn.classList.toggle('active', isNowWatched);
      btn.innerHTML = `<span>${isNowWatched ? '✓ Watched' : '+ Mark as Watched'}</span>`;
    }
  });

  // Spin Again Handler
  if (onSpinAgain) {
    document.getElementById('spinAgainBtn')?.addEventListener('click', onSpinAgain);
  }

  modal.classList.add('active');
}

// ─── SURPRISE ME (RANDOM MOVIE OR TV SERIES) ───
function handleSurpriseMe() {
  const randomType = Math.random() < 0.5 ? 'movie' : 'tv';
  const randomPlatform = platforms[Math.floor(Math.random() * platforms.length)];
  loadAndShowRecommendation(randomType, randomPlatform, 'surprise');
}

// ─── EVENT ATTACHMENTS ───

// 1. Platform Ticker Pills (opens Movie/Series choice popup)
document.querySelectorAll('.ticker-item').forEach(ticker => {
  ticker.addEventListener('click', () => {
    const platformId = Number(ticker.dataset.platform);
    const platform = platforms.find(p => p.id === platformId);
    if (platform) {
      showChoiceModal(platform);
    }
  });
});

// 2. Surprise Me button (in top navbar)
document.getElementById('surpriseMeBtn')?.addEventListener('click', (e) => {
  e.preventDefault();
  handleSurpriseMe();
});

// 3. Sidebar Random Pick button
document.getElementById('sidebarRandomPick')?.addEventListener('click', (e) => {
  e.preventDefault();
  setSidebarOpen(false);
  handleSurpriseMe();
});

// 4. Bottom Quick Decider Buttons
document.getElementById('pickRandomMovieBtn')?.addEventListener('click', () => {
  loadAndShowRecommendation('movie', null, 'movie');
});

document.getElementById('pickRandomSeriesBtn')?.addEventListener('click', () => {
  loadAndShowRecommendation('tv', null, 'series');
});

// ─── PAGE ADAPTER FOR THE AGENT (public/shared/ui-actions.js) ───
window.CineSenseUI = {
  page: 'main',
  ready: true,
  async openDecider(type, platformKey) {
    const R = window.CineSenseReco;
    const pid = platformKey && R ? R.PLATFORM_KEY_TO_ID[platformKey] : null;
    const platform = pid ? platforms.find(p => p.id === pid) : null;
    if (!type) { handleSurpriseMe(); return { opened: 'surprise' }; }
    loadAndShowRecommendation(type, platform, type === 'movie' ? 'movie' : 'series');
    return { opened: type, platform: platformKey || null };
  },
  async openDetail(key) {
    const R = window.CineSenseReco;
    const t = await R.title(key);
    const item = R.toLegacyItem({ ...t, media_type: t.media_type || key.split(':')[0] });
    item.snapshot = t.snapshot_date;
    showItemDetailsModal(item);
    return { opened: key };
  },
  async showSpotlight(item, candidates = [], reason = '') {
    if (!item) return { ok: false };
    const all = (Array.isArray(candidates) && candidates.length) ? candidates : [item];
    let currentIndex = all.findIndex(c => (c.key && item.key && c.key === item.key) || (c.id && item.id && String(c.id) === String(item.id)));
    if (currentIndex < 0) currentIndex = 0;

    const renderCandidate = async (idx) => {
      const target = all[idx];
      let fullItem = target;
      if (target.key && (!target.overview || !target.poster)) {
        const R = window.CineSenseReco;
        if (R) {
          try {
            const t = await R.title(target.key);
            fullItem = R.toLegacyItem({ ...t, media_type: t.media_type || target.key.split(':')[0] });
          } catch (e) {}
        }
      }
      if (!fullItem.id && fullItem.key && fullItem.key.includes(':')) {
        const [kType, kId] = fullItem.key.split(':');
        fullItem.type = fullItem.type || kType;
        fullItem.id = Number(kId) || kId;
      }
      if (!fullItem.poster && fullItem.poster_path) {
        fullItem.poster = `${IMAGE_BASE_URL}${fullItem.poster_path}`;
      }
      if (!fullItem.platform) {
        fullItem.platform = platforms[0];
      }

      const typeLabel = fullItem.type === 'tv' ? 'TV Series' : 'Movie';
      const trailerUrl = await getTrailerUrl(fullItem.id, fullItem.type || 'movie', fullItem.title, fullItem.year);

      renderSpotlightModalContent(fullItem, typeLabel, trailerUrl, null);

      if (all.length > 1 && modalBody) {
        const candidateBar = document.createElement('div');
        candidateBar.className = 'spotlight-candidate-bar';
        const nextIdx = (idx + 1) % all.length;
        candidateBar.innerHTML = `
          <div class="spotlight-candidate-header">
            <span class="spotlight-agent-badge">
              <span>🤖</span> <span>CineSense Agent Pick ${idx + 1} of ${all.length}</span>
              ${reason ? `<span style="opacity: 0.8; font-weight: normal;">• ${reason}</span>` : ''}
            </span>
            <button type="button" class="spotlight-next-btn" id="nextCandidateBtn">
              Next Pick (${nextIdx + 1}/${all.length}) →
            </button>
          </div>
          <div class="candidate-chips-list">
            ${all.map((c, i) => `
              <button type="button" class="candidate-chip ${i === idx ? 'active' : ''}" data-idx="${i}">
                ${i === 0 ? '🎯 ' : ''}${c.title || c.key || `Option ${i + 1}`}
              </button>
            `).join('')}
          </div>
        `;
        modalBody.prepend(candidateBar);

        candidateBar.querySelector('#nextCandidateBtn')?.addEventListener('click', () => {
          renderCandidate(nextIdx);
        });

        candidateBar.querySelectorAll('.candidate-chip').forEach(btn => {
          btn.addEventListener('click', () => {
            const chosen = Number(btn.dataset.idx);
            if (chosen !== idx) renderCandidate(chosen);
          });
        });
      }
    };

    await renderCandidate(currentIndex);
    return { spotlighted: item.title || item.key };
  },
  getState() { return {}; },
};
window.dispatchEvent(new Event('cinesense:ui-ready'));

// Initial boot
updateWatchedUI();
updateInterestedUI();
loadShelves();