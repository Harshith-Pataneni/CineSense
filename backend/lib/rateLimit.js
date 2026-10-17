// In-memory token bucket. capacity tokens, refilled at `perMinute` per minute.
// Single-process only; fine for this app's scale.

function createBucket({ capacity, perMinute }) {
  const buckets = new Map();
  const refillPerMs = perMinute / 60000;

  function take(id, now = Date.now()) {
    let b = buckets.get(id);
    if (!b) {
      b = { tokens: capacity, at: now };
      buckets.set(id, b);
    }
    b.tokens = Math.min(capacity, b.tokens + (now - b.at) * refillPerMs);
    b.at = now;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    if (buckets.size > 10000) buckets.delete(buckets.keys().next().value);
    return true;
  }

  return { take };
}

function rateLimitMiddleware(opts, keyFn = (req) => req.ip) {
  const bucket = createBucket(opts);
  return (req, res, next) => {
    if (bucket.take(keyFn(req))) return next();
    return res.status(429).json({ error: 'rate limited' });
  };
}

module.exports = { createBucket, rateLimitMiddleware };
