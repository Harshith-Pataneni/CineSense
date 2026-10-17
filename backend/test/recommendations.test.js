const test = require('node:test');
const assert = require('node:assert');
const { legacyToHistory, mergeLegacy, sanitizeGuestHistory } = require('../services/history');
const { weightedSample } = require('../services/fallback');
const { createBucket } = require('../lib/rateLimit');
const { _internal } = require('../controllers/recommendations.controller');

test('legacy lists become contract history with type:id keys and ratings attached', () => {
  const h = legacyToHistory(
    [{ mediaType: 'movie', mediaId: '603', watchedAt: '2026-01-01' }],
    [{ mediaType: 'tv', mediaId: '1399', interestedAt: '2026-01-02' }],
    [{ mediaType: 'movie', mediaId: '603', rating: 9 }, { mediaType: 'movie', mediaId: '13', rating: 4 }],
  );
  assert.deepStrictEqual(h.map(x => [x.key, x.event, x.rating]), [
    ['movie:603', 'watched', 9], ['movie:13', 'watched', 4], ['tv:1399', 'interested', undefined],
  ]);
});

test('mergeLegacy does not duplicate events already in the log', () => {
  const merged = mergeLegacy([{ key: 'movie:603', event: 'watched' }], [{ key: 'movie:603', event: 'watched' }, { key: 'movie:13', event: 'watched' }]);
  assert.strictEqual(merged.length, 2);
});

test('guest history is sanitized', () => {
  const h = sanitizeGuestHistory([{ key: '603', event: 'liked' }, { key: 'movie:1', event: 'loved' },
    { key: 'tv:2', event: 'liked', rating: 99 }, { key: 'movie:3', event: 'watched', rating: 8 }]);
  assert.deepStrictEqual(h, [{ key: 'tv:2', event: 'liked' }, { key: 'movie:3', event: 'watched', rating: 8 }]);
});

test('weighted sample returns k distinct items', () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ id: i, vote_average: i % 10, popularity: i }));
  const out = weightedSample(items, 5);
  assert.strictEqual(new Set(out.map(o => o.id)).size, 5);
});

test('token bucket allows capacity then blocks, then refills', () => {
  const b = createBucket({ capacity: 2, perMinute: 60 });
  assert.ok(b.take('x', 0)); assert.ok(b.take('x', 0)); assert.ok(!b.take('x', 0));
  assert.ok(b.take('x', 1000)); // one token per second
});

test('buildRequest clamps k, keeps only known filters', () => {
  const r = _internal.buildRequest({ k: 999, mode: 'nope', filters: { platforms: ['netflix'], evil: 1 } }, []);
  assert.strictEqual(r.k, 50);
  assert.strictEqual(r.context.mode, 'feed');
  assert.deepStrictEqual(r.filters, { platforms: ['netflix'] });
});
