// WebSocket layer (Stage 9): raw `ws`, our own small protocol (docs/PROTOCOL.md).
//
// Responsibilities: auth-first handshake, heartbeats, per-session ordered frames with
// sequence numbers + a replay ring buffer (resume), a grace window that keeps a run
// alive across page navigations, one active run per session, cancel, UI-action round
// trips with acknowledgements, confirmations for state-changing tools, delta batching
// with backpressure, rate limits and close codes.

const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { CLOSE, ERR, parseInbound, outbound, frameId } = require('./protocol');
const { createBucket } = require('../lib/rateLimit');

const DEFAULTS = {
  path: '/ws',
  maxPayload: 16 * 1024,
  authTimeoutMs: 5000,
  pingIntervalMs: 25000,
  pongTimeoutMs: 10000,
  idleMs: 30 * 60 * 1000,
  graceMs: 20000,
  ringSize: 200,
  maxSocketsPerUser: 3,
  messagesPerMinute: 10,
  deltaFlushMs: 40,
  uiResultTimeoutMs: 2000,
  uiResultAfterNavTimeoutMs: 8000,
  confirmTimeoutMs: 60000,
  highWaterBytes: 1 << 20,
  sessionTtlMs: 60 * 60 * 1000,
};

class SessionChannel {
  constructor(id, userId, opts) {
    this.id = id;
    this.userId = userId;
    this.opts = opts;
    this.seq = 0;
    this.ring = [];
    this.ws = null;
    this.run = null;
    this.graceTimer = null;
    this.uiState = null;
    this.pendingUi = new Map();
    this.pendingConfirm = new Map();
    this.lastNavAt = 0;
    this.touched = Date.now();
    this.stats = { frames_out: {}, frames_in: {} };
  }

  send(type, payload = {}) {
    const frame = outbound(type, payload, { sessionId: this.id, seq: ++this.seq });
    this.ring.push(frame);
    if (this.ring.length > this.opts.ringSize) this.ring.shift();
    this.stats.frames_out[type] = (this.stats.frames_out[type] || 0) + 1;
    this.deliver(frame);
    return frame;
  }

  deliver(frame) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(frame));
  }

  // Replay frames after last_seq. Returns false if the ring no longer covers the gap.
  replay(lastSeq) {
    const oldest = this.ring.length ? this.ring[0].seq : this.seq + 1;
    const covered = lastSeq + 1 >= oldest || lastSeq >= this.seq;
    for (const f of this.ring) if (f.seq > lastSeq) this.deliver(f);
    return covered;
  }

  async drain() {
    // Backpressure: wait while the socket's send buffer is above the high-water mark.
    while (this.ws && this.ws.readyState === 1 && this.ws.bufferedAmount > this.opts.highWaterBytes) {
      await new Promise(r => setTimeout(r, 20));
    }
  }
}

function createWsServer({ server, verifyToken, runAgentTurn, allowedOrigins = null, options = {}, log = console }) {
  const opts = { ...DEFAULTS, ...options };
  const sessions = new Map();          // session_id -> SessionChannel
  const socketsByUser = new Map();     // userId -> Set<ws>
  const sendBucket = createBucket({ capacity: opts.messagesPerMinute, perMinute: opts.messagesPerMinute });

  const wss = new WebSocketServer({
    server,
    path: opts.path,
    maxPayload: opts.maxPayload,
    verifyClient: (info, cb) => {
      const origin = info.origin || info.req.headers.origin;
      if (allowedOrigins && origin && !allowedOrigins.includes(origin)) return cb(false, 403, 'origin not allowed');
      cb(true);
    },
  });

  function closeWith(ws, code, reason) {
    try { ws.close(code, reason); } catch (e) { /* already closed */ }
  }

  function sendRaw(ws, type, payload) {
    if (ws.readyState === 1) ws.send(JSON.stringify(outbound(type, payload, { sessionId: null, seq: 0 })));
  }

  // ---------------- heartbeat ----------------
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.awaitingPong) { ws.terminate(); continue; }
      ws.awaitingPong = true;
      ws.pongDeadline = setTimeout(() => { if (ws.awaitingPong) ws.terminate(); }, opts.pongTimeoutMs);
      try { ws.ping(); } catch (e) { /* closed */ }
    }
    // Expire abandoned sessions.
    const now = Date.now();
    for (const [id, s] of sessions) if (!s.ws && !s.run && now - s.touched > opts.sessionTtlMs) sessions.delete(id);
  }, opts.pingIntervalMs);
  wss.on('close', () => clearInterval(heartbeat));

  wss.on('connection', (ws) => {
    ws.awaitingPong = false;
    // Without a listener, protocol errors (e.g. oversize frames -> 1009) would be uncaught and crash the process.
    ws.on('error', (err) => { log.info && log.info(`[ws] socket error: ${err.message}`); });
    ws.on('pong', () => { ws.awaitingPong = false; clearTimeout(ws.pongDeadline); });
    const authTimer = setTimeout(() => { if (!ws.user) closeWith(ws, CLOSE.AUTH_FAILED, 'auth timeout'); }, opts.authTimeoutMs);
    let idleTimer = null;
    let badFrames = 0;
    const resetIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => closeWith(ws, CLOSE.IDLE, 'idle'), opts.idleMs);
    };

    ws.on('message', async (raw, isBinary) => {
      if (isBinary) return closeWith(ws, CLOSE.BAD_FRAME, 'binary not supported');
      const { frame, error } = parseInbound(raw.toString());
      if (error) {
        badFrames += 1;
        sendRaw(ws, 'chat.error', { code: ERR.BAD_FRAME, message: error, retryable: false });
        if (badFrames >= 5) closeWith(ws, CLOSE.BAD_FRAME, 'too many bad frames');
        return;
      }
      resetIdle();
      // Auth must be the first frame: nothing else is processed before it.
      if (!ws.user) {
        if (frame.type !== 'auth') return closeWith(ws, CLOSE.AUTH_FAILED, 'auth required first');
        return handleAuth(ws, frame.payload, authTimer);
      }
      const s = ws.channel;
      if (s) {
        s.touched = Date.now();
        s.stats.frames_in[frame.type] = (s.stats.frames_in[frame.type] || 0) + 1;
      }
      switch (frame.type) {
        case 'auth': return; // already authenticated
        case 'ping': return sendRaw(ws, 'pong', {});
        case 'resume': return handleResume(ws, frame.payload);
        case 'chat.send': return handleSend(ws, frame.payload);
        case 'chat.cancel': return handleCancel(s);
        case 'ui.state': if (s) s.uiState = frame.payload; return;
        case 'ui.result': return resolvePending(s && s.pendingUi, frame.payload.action_id, frame.payload);
        case 'confirm': return resolvePending(s && s.pendingConfirm, frame.payload.confirm_id, frame.payload.yes === true);
        default: return;
      }
    });

    ws.on('close', (code) => {
      clearTimeout(authTimer);
      clearTimeout(idleTimer);
      clearTimeout(ws.expiryTimer);
      clearTimeout(ws.pongDeadline);
      if (ws.user) {
        const set = socketsByUser.get(ws.user.id);
        if (set) { set.delete(ws); if (!set.size) socketsByUser.delete(ws.user.id); }
      }
      const s = ws.channel;
      if (s && s.ws === ws) {
        s.ws = null;
        log.info && log.info(`[ws] session ${s.id} socket closed (${code}); run active: ${Boolean(s.run)}`);
        if (s.run) {
          // Grace window: the user is probably navigating between pages.
          clearTimeout(s.graceTimer);
          s.graceTimer = setTimeout(() => {
            if (!s.ws && s.run) {
              log.info && log.info(`[ws] session ${s.id} not resumed within grace window; cancelling run`);
              s.run.abort.abort();
            }
          }, opts.graceMs);
        }
      }
    });
  });

  function handleAuth(ws, payload, authTimer) {
    let user;
    try {
      user = verifyToken(payload.token);
    } catch (e) {
      return closeWith(ws, e.expired ? CLOSE.TOKEN_EXPIRED : CLOSE.AUTH_FAILED, 'invalid token');
    }
    if (!user || !user.id) return closeWith(ws, CLOSE.AUTH_FAILED, 'invalid token');
    const set = socketsByUser.get(user.id) || new Set();
    if (set.size >= opts.maxSocketsPerUser) return closeWith(ws, CLOSE.RATE_LIMITED, 'too many connections');
    clearTimeout(authTimer);
    ws.user = user;
    set.add(ws);
    socketsByUser.set(user.id, set);
    if (user.exp) {
      const ms = user.exp * 1000 - Date.now();
      ws.expiryTimer = setTimeout(() => closeWith(ws, CLOSE.TOKEN_EXPIRED, 'token expired'), Math.max(ms, 0));
    }
    // Attach to an existing session (resume) or create a new one.
    let s = payload.session_id && sessions.get(payload.session_id);
    let resumed = false;
    if (s && String(s.userId) === String(user.id)) {
      resumed = true;
    } else {
      s = new SessionChannel(payload.session_id && !sessions.has(payload.session_id) ? payload.session_id : crypto.randomUUID(), user.id, opts);
      sessions.set(s.id, s);
    }
    attach(ws, s);
    sendRaw(ws, 'auth.ok', { session_id: s.id, resumed, seq: s.seq, run_active: Boolean(s.run) });
    if (resumed && payload.last_seq != null) doReplay(ws, s, payload.last_seq);
  }

  function attach(ws, s) {
    if (s.ws && s.ws !== ws) closeWith(s.ws, CLOSE.NORMAL, 'replaced by newer connection');
    s.ws = ws;
    ws.channel = s;
    clearTimeout(s.graceTimer);
    s.touched = Date.now();
  }

  function doReplay(ws, s, lastSeq) {
    const covered = s.replay(lastSeq);
    sendRaw(ws, 'resume.ok', { session_id: s.id, from_seq: lastSeq, to_seq: s.seq, gap: !covered, run_active: Boolean(s.run) });
  }

  function handleResume(ws, payload) {
    const s = sessions.get(payload.session_id);
    if (!s || String(s.userId) !== String(ws.user.id)) {
      return sendRaw(ws, 'resume.ok', { session_id: ws.channel && ws.channel.id, gap: true, unknown_session: true });
    }
    attach(ws, s);
    doReplay(ws, s, payload.last_seq || 0);
  }

  function resolvePending(map, id, value) {
    if (!map || !map.has(id)) return;  // idempotent: duplicate acks after resume are ignored
    const { resolve, timer } = map.get(id);
    clearTimeout(timer);
    map.delete(id);
    resolve(value);
  }

  function handleCancel(s) {
    if (s && s.run) s.run.abort.abort();
  }

  async function handleSend(ws, payload) {
    const s = ws.channel;
    if (!sendBucket.take(String(ws.user.id))) {
      return s.send('chat.error', { code: ERR.RATE_LIMITED, message: 'Too many messages; wait a moment.', retryable: true });
    }
    if (s.run) return s.send('chat.error', { code: ERR.BUSY, message: 'Still working on the previous message.', retryable: true });
    const runId = frameId();
    const abort = new AbortController();
    s.run = { id: runId, abort, started: Date.now() };
    s.send('chat.start', { run_id: runId });

    // Delta batching: coalesce tokens into one frame every deltaFlushMs.
    let pending = '';
    let flushTimer = null;
    const flush = async () => {
      flushTimer = null;
      if (!pending) return;
      await s.drain();
      const text = pending; pending = '';
      s.send('chat.delta', { run_id: runId, text });
    };

    const ui = {
      dispatch: (name, args, { awaitResult = false } = {}) => {
        const actionId = frameId();
        if (name === 'navigate') s.lastNavAt = Date.now();
        s.send('ui.action', { run_id: runId, action_id: actionId, name, args });
        if (!awaitResult) return Promise.resolve({ ok: true, delivered: Boolean(s.ws) });
        const timeoutMs = Date.now() - s.lastNavAt < 10000 ? opts.uiResultAfterNavTimeoutMs : opts.uiResultTimeoutMs;
        return new Promise((resolve) => {
          const timer = setTimeout(() => {
            s.pendingUi.delete(actionId);
            resolve({ ok: false, error: 'no acknowledgement from the page (it may lack this control)' });
          }, timeoutMs);
          s.pendingUi.set(actionId, { resolve: (r) => resolve({ ok: r.ok, error: r.error, data: r.data }), timer });
        });
      },
    };
    const confirm = ({ tool, key, title, label }) => {
      const confirmId = frameId();
      s.send('confirm.request', { run_id: runId, confirm_id: confirmId, tool, key, title, label });
      return new Promise((resolve) => {
        const timer = setTimeout(() => { s.pendingConfirm.delete(confirmId); resolve(false); }, opts.confirmTimeoutMs);
        s.pendingConfirm.set(confirmId, { resolve, timer });
        abort.signal.addEventListener('abort', () => resolvePending(s.pendingConfirm, confirmId, false), { once: true });
      });
    };
    const emit = (ev) => {
      if (ev.type === 'text') {
        pending += ev.delta;
        if (!flushTimer) flushTimer = setTimeout(flush, opts.deltaFlushMs);
      } else if (ev.type === 'tool.status') {
        s.send('tool.status', { run_id: runId, ...ev, type: undefined });
      }
    };

    let result;
    try {
      result = await runAgentTurn({ userId: ws.user.id, sessionId: s.id, text: payload.text, uiState: s.uiState, ui, confirm, emit, signal: abort.signal });
      clearTimeout(flushTimer);
      await flush();
      if (result && result.cancelled) {
        s.send('chat.error', { run_id: runId, code: ERR.CANCELLED, message: 'Cancelled.', retryable: true });
      }
      s.send('chat.end', {
        run_id: runId,
        text: result ? result.text : '',
        fallback: Boolean(result && result.fallback),
        trace: result && result.trace ? {
          steps: result.trace.steps.length, tool_calls: result.trace.tool_calls.map(c => c.name),
          ms: result.trace.ms, grounding_violations: result.trace.grounding_violations.length,
        } : undefined,
      });
    } catch (err) {
      clearTimeout(flushTimer);
      await flush();
      log.error && log.error(`[ws] run ${runId} failed: ${err.message}`);
      s.send('chat.error', { run_id: runId, code: ERR.AGENT_FAILED, message: 'Something went wrong. Please try again.', retryable: true });
      s.send('chat.end', { run_id: runId, text: '', error: true });
    } finally {
      for (const [, p] of s.pendingUi) clearTimeout(p.timer);
      s.pendingUi.clear();
      const ms = Date.now() - s.run.started;
      s.run = null;
      log.info && log.info(`[ws] run ${runId} done in ${ms}ms frames_out=${JSON.stringify(s.stats.frames_out)}`);
    }
  }

  return {
    wss,
    sessions,
    close: () => new Promise((resolve) => {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      wss.close(() => resolve());
    }),
  };
}

module.exports = { createWsServer, DEFAULTS };
