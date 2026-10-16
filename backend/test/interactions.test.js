const test = require('node:test');
const assert = require('node:assert');
const { makeKey, validateInteraction, toHistoryItem } = require('../lib/interactions');

test('makeKey builds type:id and rejects bad input', () => {
  assert.strictEqual(makeKey('movie', 603), 'movie:603');
  assert.strictEqual(makeKey('tv', '1399'), 'tv:1399');
  assert.strictEqual(makeKey('person', 1), null);
  assert.strictEqual(makeKey('movie', 'abc'), null);
});

test('validateInteraction accepts a valid event', () => {
  const { value, error } = validateInteraction({ key: 'movie:603', event: 'liked', rating: 8.25 });
  assert.strictEqual(error, undefined);
  assert.strictEqual(value.key, 'movie:603');
  assert.strictEqual(value.rating, 8.3);
  assert.ok(value.ts instanceof Date);
});

test('validateInteraction rejects bare ids, unknown events and bad ratings', () => {
  assert.ok(validateInteraction({ key: '603', event: 'liked' }).error);
  assert.ok(validateInteraction({ key: 'movie:603', event: 'loved' }).error);
  assert.ok(validateInteraction({ key: 'movie:603', event: 'liked', rating: 11 }).error);
  assert.ok(validateInteraction({ key: 'movie:603', event: 'liked', ts: 'nope' }).error);
});

test('toHistoryItem matches the contract shape', () => {
  const item = toHistoryItem({ key: 'tv:1399', event: 'watched', ts: new Date('2026-10-01T00:00:00Z') });
  assert.deepStrictEqual(item, { key: 'tv:1399', event: 'watched', ts: '2026-10-01T00:00:00.000Z' });
});
