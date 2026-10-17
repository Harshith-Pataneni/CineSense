// HTTP client for the internal Python ML service (docs/CONTRACT.md).
// Every call carries the shared secret and a request id, and has a hard timeout.

const crypto = require('crypto');

const ML_URL = process.env.ML_URL || 'http://127.0.0.1:8000';
const DEFAULT_TIMEOUT_MS = Number(process.env.ML_TIMEOUT_MS || 1500);

class MLError extends Error {
  constructor(message, { status, timeout } = {}) {
    super(message);
    this.status = status;
    this.timeout = Boolean(timeout);
  }
}

function newRequestId() {
  return crypto.randomBytes(6).toString('hex');
}

async function call(method, path, body, { timeoutMs = DEFAULT_TIMEOUT_MS, requestId } = {}) {
  const secret = process.env.ML_SHARED_SECRET;
  if (!secret) throw new MLError('ML_SHARED_SECRET not configured');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const rid = requestId || newRequestId();
  const started = Date.now();
  try {
    const res = await fetch(`${ML_URL}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Secret': secret,
        'X-Request-Id': rid,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new MLError(`ML ${path} -> ${res.status}: ${text.slice(0, 200)}`, { status: res.status });
    }
    const data = await res.json();
    data._request_id = rid;
    data._ml_ms = Date.now() - started;
    return data;
  } catch (err) {
    if (err.name === 'AbortError') throw new MLError(`ML ${path} timed out after ${timeoutMs}ms`, { timeout: true });
    if (err instanceof MLError) throw err;
    throw new MLError(`ML ${path} unreachable: ${err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  MLError,
  newRequestId,
  recommend: (body, opts) => call('POST', '/v1/recommend', body, opts),
  search: (body, opts) => call('POST', '/v1/search', body, opts),
  rank: (body, opts) => call('POST', '/v1/rank', body, opts),
  similar: (type, id, query = '', opts) => call('GET', `/v1/similar/${type}/${id}${query}`, null, opts),
  title: (type, id, opts) => call('GET', `/v1/title/${type}/${id}`, null, opts),
  taste: (body, opts) => call('POST', '/v1/taste', body, opts),
  health: (opts) => call('GET', '/health', null, opts),
};
