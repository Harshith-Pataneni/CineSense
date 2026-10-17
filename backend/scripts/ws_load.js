// Small load test for the WebSocket layer: N concurrent sockets, each runs one turn
// against a fake agent (isolates the transport from LLM/ML latency).
//   node scripts/ws_load.js [N=50]
const http = require('http');
const WebSocket = require('ws');
const { createWsServer } = require('../ws/server');

const N = Number(process.argv[2] || 50);

async function fakeAgent({ ui, emit }) {
  emit({ type: 'tool.status', id: 't', name: 'search_titles', phase: 'start' });
  await new Promise(r => setTimeout(r, 50));
  await ui.dispatch('apply_filters', {}, { awaitResult: true });
  for (let i = 0; i < 40; i++) emit({ type: 'text', delta: 'tok ' });
  return { text: 'done', trace: { steps: [1], tool_calls: [], grounding_violations: [], ms: 50 } };
}

function pct(a, p) { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }

(async () => {
  const server = http.createServer();
  const ws = createWsServer({ server, verifyToken: (t) => ({ id: t }), runAgentTurn: fakeAgent, log: {},
    options: { maxSocketsPerUser: 1, messagesPerMinute: 100 } });
  await new Promise(r => server.listen(0, r));
  const url = `ws://127.0.0.1:${server.address().port}/ws`;
  const t0 = Date.now();
  const results = await Promise.all(Array.from({ length: N }, (_, i) => new Promise((resolve) => {
    const s = new WebSocket(url);
    const start = Date.now();
    let firstDelta = null;
    let frames = 0;
    s.on('open', () => s.send(JSON.stringify({ v: 1, type: 'auth', payload: { token: `u${i}` } })));
    s.on('message', (raw) => {
      frames++;
      const f = JSON.parse(raw);
      if (f.type === 'auth.ok') s.send(JSON.stringify({ v: 1, type: 'chat.send', payload: { text: 'hi' } }));
      if (f.type === 'ui.action') s.send(JSON.stringify({ v: 1, type: 'ui.result', payload: { action_id: f.payload.action_id, ok: true } }));
      if (f.type === 'chat.delta' && firstDelta === null) firstDelta = Date.now() - start;
      if (f.type === 'chat.end') { s.close(); resolve({ ok: true, ms: Date.now() - start, firstDelta, frames }); }
    });
    s.on('error', () => resolve({ ok: false }));
  })));
  const ok = results.filter(r => r.ok);
  console.log(JSON.stringify({
    sockets: N, completed: ok.length, wall_ms: Date.now() - t0,
    turn_p50_ms: pct(ok.map(r => r.ms), 0.5), turn_p95_ms: pct(ok.map(r => r.ms), 0.95),
    first_delta_p95_ms: pct(ok.map(r => r.firstDelta), 0.95),
    frames_per_turn_avg: Math.round(ok.reduce((s, r) => s + r.frames, 0) / ok.length),
  }, null, 2));
  await ws.close();
  server.close();
})();
