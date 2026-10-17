// Per-user daily LLM token budget (in-memory, resets at UTC midnight).
// When exceeded, the agent answers in basic (rule-based) mode instead of calling the LLM.

const DAILY_TOKENS = Number(process.env.LLM_DAILY_TOKENS_PER_USER || 60000);
const usage = new Map();  // userId -> { day, tokens }

function today() { return new Date().toISOString().slice(0, 10); }

function forUser(userId, limit = DAILY_TOKENS) {
  const key = String(userId || 'anon');
  return {
    exceeded() {
      const u = usage.get(key);
      return Boolean(u && u.day === today() && u.tokens >= limit);
    },
    add(tokens) {
      const d = today();
      const u = usage.get(key);
      usage.set(key, { day: d, tokens: (u && u.day === d ? u.tokens : 0) + (tokens || 0) });
    },
    used() {
      const u = usage.get(key);
      return u && u.day === today() ? u.tokens : 0;
    },
  };
}

module.exports = { forUser, DAILY_TOKENS };
