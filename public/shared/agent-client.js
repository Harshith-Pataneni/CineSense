// CineSense agent client: one WebSocket per tab, protocol v1 (docs/PROTOCOL.md).
// Auth-first handshake, session id + last seq in sessionStorage (survives page
// navigation), reconnect with exponential backoff + full jitter, resume/replay.

const SS_SESSION = 'cs_session_id';
const SS_SEQ = 'cs_last_seq';

function ssGet(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
function ssSet(k, v) { try { sessionStorage.setItem(k, v); } catch (e) { /* private mode */ } }

export function defaultWsUrl() {
  const loc = window.location;
  if (loc.hostname.endsWith('.vercel.app')) return 'wss://cinesense-9jya.onrender.com/ws';
  if (loc.protocol.startsWith('http') && !loc.origin.includes(':5500')) return `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/ws`;
  return 'ws://localhost:5000/ws';
}

export class AgentClient extends EventTarget {
  constructor({ url = defaultWsUrl(), getToken = () => localStorage.getItem('token') } = {}) {
    super();
    this.url = url;
    this.getToken = getToken;
    this.ws = null;
    this.status = 'offline';
    this.attempt = 0;
    this.sessionId = ssGet(SS_SESSION);
    this.lastSeq = Number(ssGet(SS_SEQ) || 0);
    this.queue = [];          // frames sent while connecting
    this.authed = false;
    this.stopped = false;
    this.reconnectTimer = null;
  }

  setStatus(s) {
    if (this.status === s) return;
    this.status = s;
    this.dispatchEvent(new CustomEvent('status', { detail: s }));
  }

  connect() {
    const token = this.getToken();
    if (!token || token.startsWith('guest')) {
      this.setStatus('login_required');
      return;
    }
    this.stopped = false;
    this.setStatus('connecting');
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      // Browsers can't set headers on a WebSocket, so the JWT goes in the first frame.
      this.raw('auth', { token, ...(this.sessionId ? { session_id: this.sessionId, last_seq: this.lastSeq } : {}) });
    };
    ws.onmessage = (ev) => {
      let frame;
      try { frame = JSON.parse(ev.data); } catch (e) { return; }
      this.onFrame(frame);
    };
    ws.onclose = (ev) => {
      this.authed = false;
      if (this.ws === ws) this.ws = null;
      if (ev.code === 4401) { this.setStatus('login_required'); return; }
      if (ev.code === 4403) { this.dispatchEvent(new CustomEvent('token_expired')); this.setStatus('login_required'); return; }
      if (this.stopped) { this.setStatus('offline'); return; }
      this.setStatus('offline');
      this.scheduleReconnect(ev.code === 4429 ? 5 : 0);
    };
    ws.onerror = () => { /* onclose follows */ };
  }

  scheduleReconnect(extraAttempts = 0) {
    clearTimeout(this.reconnectTimer);
    // Full jitter: random(0, min(30 s, 1 s * 2^attempt)).
    const cap = Math.min(30000, 1000 * 2 ** (this.attempt + extraAttempts));
    const delay = Math.random() * cap;
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  onFrame(frame) {
    if (frame.type === 'auth.ok') {
      this.authed = true;
      this.attempt = 0;
      if (this.sessionId && frame.payload.session_id !== this.sessionId) {
        // Server started a fresh session: old seq numbers no longer apply.
        this.lastSeq = 0;
        ssSet(SS_SEQ, '0');
        this.dispatchEvent(new CustomEvent('session_reset'));
      }
      this.sessionId = frame.payload.session_id;
      ssSet(SS_SESSION, this.sessionId);
      this.setStatus('online');
      const q = this.queue.splice(0);
      q.forEach(([t, p]) => this.raw(t, p));
    }
    this.dispatchEvent(new CustomEvent('frame', { detail: frame }));
    this.dispatchEvent(new CustomEvent(frame.type, { detail: frame }));
  }

  // Called by the consumer after it has fully processed a sequenced frame.
  ack(frame) {
    if (frame.seq && frame.seq > this.lastSeq) {
      this.lastSeq = frame.seq;
      ssSet(SS_SEQ, String(frame.seq));
    }
  }

  raw(type, payload = {}) {
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify({ v: 1, type, payload, ts: Date.now() }));
      return true;
    }
    return false;
  }

  send(type, payload = {}) {
    if (this.authed && this.raw(type, payload)) return true;
    this.queue.push([type, payload]);
    if (!this.ws) this.connect();
    return false;
  }

  close() {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    if (this.ws) this.ws.close(1000, 'bye');
  }
}
