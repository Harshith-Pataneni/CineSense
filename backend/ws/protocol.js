// CineSense WebSocket protocol v1 (documented in docs/PROTOCOL.md).
// Envelope for every frame: { v: 1, type, id, session_id, seq, ts, payload }

const Ajv = require('ajv');
const crypto = require('crypto');

const VERSION = 1;

const CLOSE = {
  NORMAL: 1000,
  AUTH_FAILED: 4401,      // no/invalid auth frame within the deadline
  TOKEN_EXPIRED: 4403,    // JWT expired: refresh and reconnect
  IDLE: 4408,             // no client frames for IDLE_MS
  RATE_LIMITED: 4429,     // too many messages or sockets
  BAD_FRAME: 4400,        // schema violation (repeated)
};

const ERR = {
  BUSY: 'busy',                 // a run is already active in this session
  RATE_LIMITED: 'rate_limited',
  BAD_FRAME: 'bad_frame',
  NOT_AUTHENTICATED: 'not_authenticated',
  AGENT_FAILED: 'agent_failed',
  CANCELLED: 'cancelled',
};

const str = (max) => ({ type: 'string', maxLength: max });
const INBOUND = {
  auth: { type: 'object', required: ['token'], properties: { token: str(4096), session_id: str(64), last_seq: { type: 'integer', minimum: 0 } } },
  resume: { type: 'object', required: ['session_id'], properties: { session_id: str(64), last_seq: { type: 'integer', minimum: 0 } } },
  'chat.send': { type: 'object', required: ['text'], properties: { text: { type: 'string', minLength: 1, maxLength: 1000 } } },
  'chat.cancel': { type: 'object', properties: { run_id: str(64) } },
  'ui.state': { type: 'object', properties: {
    page: { type: 'string', enum: ['main', 'movies', 'series', 'other'] },
    filters: { type: 'object' },
    visible_keys: { type: 'array', maxItems: 50, items: { type: 'string', pattern: '^(movie|tv):\\d+$' } },
  } },
  'ui.result': { type: 'object', required: ['action_id', 'ok'], properties: { action_id: str(64), ok: { type: 'boolean' }, error: str(300), data: { type: 'object' } } },
  confirm: { type: 'object', required: ['confirm_id', 'yes'], properties: { confirm_id: str(64), yes: { type: 'boolean' } } },
  ping: { type: 'object' },
};

const ENVELOPE = {
  type: 'object',
  required: ['v', 'type'],
  properties: {
    v: { const: VERSION },
    type: { type: 'string', enum: Object.keys(INBOUND) },
    id: str(64),
    session_id: str(64),
    ts: { type: 'number' },
    payload: { type: 'object' },
  },
};

const ajv = new Ajv({ allErrors: false, strict: false });
const validateEnvelope = ajv.compile(ENVELOPE);
const validators = Object.fromEntries(Object.entries(INBOUND).map(([k, s]) => [k, ajv.compile(s)]));

// Returns { frame } or { error }.
function parseInbound(raw) {
  let frame;
  try {
    frame = JSON.parse(raw);
  } catch (e) {
    return { error: 'invalid JSON' };
  }
  if (!validateEnvelope(frame)) return { error: `bad envelope: ${ajv.errorsText(validateEnvelope.errors)}` };
  const payload = frame.payload || {};
  const v = validators[frame.type];
  if (!v(payload)) return { error: `bad ${frame.type} payload: ${ajv.errorsText(v.errors)}` };
  return { frame: { ...frame, payload } };
}

function frameId() {
  return crypto.randomBytes(6).toString('hex');
}

function outbound(type, payload, { sessionId, seq }) {
  return { v: VERSION, type, id: frameId(), session_id: sessionId, seq, ts: Date.now(), payload };
}

module.exports = { VERSION, CLOSE, ERR, INBOUND, parseInbound, outbound, frameId };
