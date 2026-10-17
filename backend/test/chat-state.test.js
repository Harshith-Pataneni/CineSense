// Unit tests for the browser chat reducer (public/shared/chat-state.js).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'public', 'shared', 'chat-state.js')).href);

test('a full turn reduces to one user message and one finished bot message', async () => {
  const { reduce, initialState } = await load();
  const events = [
    { type: 'user_send', text: 'funny movie' },
    { type: 'chat.start', payload: { run_id: 'r1' } },
    { type: 'tool.status', payload: { run_id: 'r1', id: 't1', name: 'search_titles', phase: 'start' } },
    { type: 'tool.status', payload: { run_id: 'r1', id: 't1', name: 'search_titles', phase: 'end' } },
    { type: 'card', runId: 'r1', card: { key: 'movie:1', title: 'A' } },
    { type: 'card', runId: 'r1', card: { key: 'movie:1', title: 'A' } },   // replayed duplicate
    { type: 'chat.delta', payload: { run_id: 'r1', text: 'Here ' } },
    { type: 'chat.delta', payload: { run_id: 'r1', text: 'you go.' } },
    { type: 'chat.end', payload: { run_id: 'r1', text: 'Here you go.' } },
  ];
  const s = events.reduce(reduce, initialState());
  assert.strictEqual(s.messages.length, 2);
  const bot = s.messages[1];
  assert.strictEqual(bot.text, 'Here you go.');
  assert.strictEqual(bot.streaming, false);
  assert.strictEqual(bot.cards.length, 1);
  assert.deepStrictEqual(bot.chips.map(c => [c.label, c.phase]), [['Searching the catalog', 'end']]);
  assert.strictEqual(s.running, null);
});

test('errors: busy is global, run errors attach to the bot message; confirm answers stick', async () => {
  const { reduce, initialState, lastUserText } = await load();
  let s = reduce(initialState(), { type: 'user_send', text: 'add it' });
  s = reduce(s, { type: 'chat.start', payload: { run_id: 'r2' } });
  s = reduce(s, { type: 'chat.error', payload: { code: 'busy', message: 'wait', retryable: true } });
  assert.strictEqual(s.lastError.code, 'busy');
  s = reduce(s, { type: 'confirm.request', payload: { run_id: 'r2', confirm_id: 'c1', title: 'X', label: 'Add' } });
  s = reduce(s, { type: 'confirm_answered', confirmId: 'c1', yes: true });
  assert.strictEqual(s.messages[1].confirm.answered, true);
  s = reduce(s, { type: 'chat.error', payload: { run_id: 'r2', code: 'agent_failed', message: 'oops', retryable: true } });
  assert.strictEqual(s.messages[1].error.code, 'agent_failed');
  assert.strictEqual(lastUserText(s), 'add it');
});
