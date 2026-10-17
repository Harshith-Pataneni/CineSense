// Integration tests for the WebSocket layer: real `ws` client <-> server, fake agent.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const WebSocket = require('ws');
const { createWsServer } = require('../ws/server');
const { CLOSE } = require('../ws/protocol');

const quiet = { info() {}, error() {} };

function verifyToken(token) {
  if (token === 'expired') { const e = new Error('expired'); e.expired = true; throw e; }
  if (!token.startsWith('user-')) throw new Error('bad token');
  return { id: token.slice(5) };
}

// Fake agent: streams text, reports a tool, round-trips one UI action, optional confirm.
async function fakeAgent({ text, ui, emit, confirm, signal }) {
  emit({ type: 'tool.status', id: 't1', name: 'search_titles', phase: 'start' });
  if (text === 'slow') {
    await new Promise((resolve, reject) => {
      const t = setTimeout(resolve, 1500);
      signal.addEventListener('abort', () => { clearTimeout(t); resolve(); });
    });
    if (signal.aborted) return { text: '', cancelled: true, trace: { steps: [], tool_calls: [], grounding_violations: [] } };
  }
  emit({ type: 'tool.status', id: 't1', name: 'search_titles', phase: 'end' });
  const filt = await ui.dispatch('apply_filters', { filters: { genres_include: ['Comedy'] } }, { awaitResult: true });
  await ui.dispatch('surface_recommendation_card', { key: 'movie:1' });
  let confirmed = null;
  if (text === 'add it') confirmed = await confirm({ tool: 'add_to_interested', key: 'movie:1', title: 'X', label: 'Add' });
  for (const piece of ['Here ', 'are ', 'some ', 'picks.']) emit({ type: 'text', delta: piece });
  return { text: `Here are some picks. filters_ok=${filt.ok} confirmed=${confirmed}`, trace: { steps: [1], tool_calls: [{ name: 'search_titles' }], grounding_violations: [], ms: 5 } };
}

async function setup(options = {}) {
  const server = http.createServer();
  const ws = createWsServer({ server, verifyToken, runAgentTurn: options.agent || fakeAgent, log: quiet,
    options: { authTimeoutMs: 300, graceMs: 400, messagesPerMinute: 5, pingIntervalMs: 60000, uiResultTimeoutMs: 300, ...options.ws } });
  await new Promise(r => server.listen(0, r));
  const url = `ws://127.0.0.1:${server.address().port}/ws`;
  return { url, ws, close: async () => { await ws.close(); await new Promise(r => server.close(r)); } };
}

// Small client helper: collects frames, waits for types.
function client(url) {
  const sock = new WebSocket(url);
  const frames = [];
  const waiters = [];
  sock.on('message', (raw) => {
    const f = JSON.parse(raw.toString());
    frames.push(f);
    for (const w of [...waiters]) if (w.pred(f)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(f); }
  });
  const closed = new Promise(r => sock.on('close', (code) => r(code)));
  return {
    sock, frames, closed,
    open: () => new Promise((r, j) => { sock.on('open', r); sock.on('error', j); }),
    send: (type, payload = {}) => sock.send(JSON.stringify({ v: 1, type, payload })),
    wait: (type, pred = () => true, ms = 3000) => {
      const hit = frames.find(f => f.type === type && pred(f));
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const w = { pred: (f) => f.type === type && pred(f), resolve };
        waiters.push(w);
        setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), ms);
      });
    },
  };
}

async function authed(url, token = 'user-a', extra = {}) {
  const c = client(url);
  await c.open();
  c.send('auth', { token, ...extra });
  const ok = await c.wait('auth.ok');
  return { c, ok };
}

// Auto-ack UI actions like the browser executor would.
function autoAck(c) {
  c.sock.on('message', (raw) => {
    const f = JSON.parse(raw.toString());
    if (f.type === 'ui.action') c.send('ui.result', { action_id: f.payload.action_id, ok: true });
  });
}

test('auth: no auth frame within the deadline -> 4401', async () => {
  const t = await setup();
  const c = client(t.url); await c.open();
  assert.strictEqual(await c.closed, CLOSE.AUTH_FAILED);
  await t.close();
});

test('auth: bad token -> 4401, expired -> 4403, non-auth first frame -> 4401', async () => {
  const t = await setup();
  for (const [token, code] of [['nope', CLOSE.AUTH_FAILED], ['expired', CLOSE.TOKEN_EXPIRED]]) {
    const c = client(t.url); await c.open();
    c.send('auth', { token });
    assert.strictEqual(await c.closed, code);
  }
  const c = client(t.url); await c.open();
  c.send('chat.send', { text: 'hi' });
  assert.strictEqual(await c.closed, CLOSE.AUTH_FAILED);
  await t.close();
});

test('happy path: streamed text, tool status, ui.action round trip, chat.end; seq strictly increasing', async () => {
  const t = await setup();
  const { c } = await authed(t.url);
  autoAck(c);
  c.send('chat.send', { text: 'funny movie' });
  const end = await c.wait('chat.end');
  const types = c.frames.map(f => f.type);
  for (const ty of ['chat.start', 'tool.status', 'ui.action', 'chat.delta', 'chat.end']) assert.ok(types.includes(ty), ty);
  assert.match(end.payload.text, /filters_ok=true/);
  const deltas = c.frames.filter(f => f.type === 'chat.delta').map(f => f.payload.text).join('');
  assert.strictEqual(deltas, 'Here are some picks.');
  assert.ok(c.frames.filter(f => f.type === 'chat.delta').length < 4, 'deltas are batched');
  const seqs = c.frames.filter(f => f.seq > 0).map(f => f.seq);
  assert.deepStrictEqual(seqs, [...seqs].sort((a, b) => a - b));
  c.sock.close(); await t.close();
});

test('ui.action without acknowledgement times out into a structured failure', async () => {
  const t = await setup();
  const { c } = await authed(t.url);
  c.send('chat.send', { text: 'no ack' });
  const end = await c.wait('chat.end');
  assert.match(end.payload.text, /filters_ok=false/);
  c.sock.close(); await t.close();
});

test('busy: a second chat.send during a run gets a busy error; cancel aborts the run', async () => {
  const t = await setup();
  const { c } = await authed(t.url);
  autoAck(c);
  c.send('chat.send', { text: 'slow' });
  await c.wait('chat.start');
  c.send('chat.send', { text: 'again' });
  const busy = await c.wait('chat.error', f => f.payload.code === 'busy');
  assert.ok(busy.payload.retryable);
  c.send('chat.cancel', {});
  await c.wait('chat.error', f => f.payload.code === 'cancelled');
  await c.wait('chat.end');
  c.sock.close(); await t.close();
});

test('reconnect mid-run: resume replays missed frames and the run completes', async () => {
  const t = await setup();
  const { c, ok } = await authed(t.url);
  const sessionId = ok.payload.session_id;
  c.send('chat.send', { text: 'slow' });
  const start = await c.wait('chat.start');
  c.sock.terminate();                                    // page navigation / network drop
  await new Promise(r => setTimeout(r, 100));
  const { c: c2, ok: ok2 } = await authed(t.url, 'user-a', { session_id: sessionId, last_seq: start.seq });
  assert.strictEqual(ok2.payload.resumed, true);
  assert.strictEqual(ok2.payload.session_id, sessionId);
  autoAck(c2);
  // The ui.action sent while disconnected (or after) must be delivered; ack it so the run ends.
  const action = await c2.wait('ui.action', () => true, 4000);
  c2.send('ui.result', { action_id: action.payload.action_id, ok: true });
  c2.send('ui.result', { action_id: action.payload.action_id, ok: true });  // duplicate ack is ignored
  const end = await c2.wait('chat.end', () => true, 4000);
  assert.strictEqual(end.payload.run_id, start.payload.run_id);
  const resume = await c2.wait('resume.ok');
  assert.strictEqual(resume.payload.gap, false);
  c2.sock.close(); await t.close();
});

test('grace window: a run is cancelled if the session does not come back', async () => {
  let aborted = false;
  const t = await setup({ agent: async ({ signal }) => {
    await new Promise(r => { signal.addEventListener('abort', () => { aborted = true; r(); }); setTimeout(r, 2000); });
    return { text: '', cancelled: signal.aborted, trace: { steps: [], tool_calls: [], grounding_violations: [] } };
  } });
  const { c } = await authed(t.url);
  c.send('chat.send', { text: 'x' });
  await c.wait('chat.start');
  c.sock.terminate();
  await new Promise(r => setTimeout(r, 700));
  assert.ok(aborted);
  await t.close();
});

test("a session cannot be resumed by a different user", async () => {
  const t = await setup();
  const { c, ok } = await authed(t.url, 'user-a');
  c.sock.close();
  const { ok: other } = await authed(t.url, 'user-b', { session_id: ok.payload.session_id, last_seq: 0 });
  assert.strictEqual(other.payload.resumed, false);
  assert.notStrictEqual(other.payload.session_id, ok.payload.session_id);
  await t.close();
});

test('confirm: state-changing tool waits for an explicit yes', async () => {
  const t = await setup();
  const { c } = await authed(t.url);
  autoAck(c);
  c.send('chat.send', { text: 'add it' });
  const req = await c.wait('confirm.request');
  assert.strictEqual(req.payload.key, 'movie:1');
  c.send('confirm', { confirm_id: req.payload.confirm_id, yes: true });
  const end = await c.wait('chat.end');
  assert.match(end.payload.text, /confirmed=true/);
  c.sock.close(); await t.close();
});

test('limits: oversize frame closes the socket (1009); rate limit; max sockets per user', async () => {
  const t = await setup();
  const { c } = await authed(t.url);
  c.sock.send(JSON.stringify({ v: 1, type: 'chat.send', payload: { text: 'x'.repeat(20000) } }));
  assert.strictEqual(await c.closed, 1009);

  const { c: r } = await authed(t.url, 'user-r');
  autoAck(r);
  for (let i = 0; i < 6; i++) {
    r.send('chat.send', { text: `m${i}` });
    await r.wait('chat.end', f => true, 3000).catch(() => {});
    r.frames.length = 0;
  }
  r.send('chat.send', { text: 'one more' });
  await r.wait('chat.error', f => f.payload.code === 'rate_limited');
  r.sock.close();

  const socks = [];
  for (let i = 0; i < 3; i++) socks.push((await authed(t.url, 'user-m')).c);
  const extra = client(t.url); await extra.open();
  extra.send('auth', { token: 'user-m' });
  assert.strictEqual(await extra.closed, CLOSE.RATE_LIMITED);
  socks.forEach(s => s.sock.close());
  await t.close();
});

test('bad frames get a bad_frame error, not a crash', async () => {
  const t = await setup();
  const { c } = await authed(t.url);
  c.sock.send('not json');
  await c.wait('chat.error', f => f.payload.code === 'bad_frame');
  c.send('chat.send', {});  // missing text
  const e = await c.wait('chat.error', f => /chat.send/.test(f.payload.message));
  assert.ok(e);
  c.sock.close(); await t.close();
});
