// Chat session state + context-window budgeting.
//
// The model sees: system prompt, a running summary of older turns, and the last
// KEEP_TURNS turns verbatim (with tool results already truncated). Older turns are
// folded into the summary deterministically (no extra LLM call).

const crypto = require('crypto');

const KEEP_TURNS = 10;
const MAX_RESULT_CHARS = 1500;
const REJECT_RE = /\b(seen (it|that|this|them)|already (seen|watched)|watched (it|that|this) already|not (that|this) one|not that|no thanks|something else|not interested|don'?t like (it|that))\b/i;

function truncateResult(result) {
  const s = JSON.stringify(result);
  if (s.length <= MAX_RESULT_CHARS) return result;
  if (result && Array.isArray(result.results)) {
    return { ...result, results: result.results.slice(0, 5).map(r => ({ key: r.key, title: r.title, year: r.year })), truncated: true };
  }
  return { truncated: true, preview: s.slice(0, MAX_RESULT_CHARS) };
}

class Session {
  constructor({ sessionId, userId, messages = [], summary = '', excludedKeys = [], surfacedKeys = [], turns = 0 } = {}) {
    this.sessionId = sessionId || crypto.randomUUID();
    this.userId = userId;
    this.messages = messages;
    this.summary = summary;
    this.excludedKeys = new Set(excludedKeys);
    this.surfacedKeys = surfacedKeys;
    this.turns = turns;
  }

  // Messages for the next LLM call (excluding the new user message).
  contextMessages() {
    const firstKept = Math.max(0, this.turns - KEEP_TURNS);
    return this.messages.filter(m => (m.turn || 0) >= firstKept);
  }

  contextSummary() {
    const parts = [];
    if (this.summary) parts.push(`Earlier in this conversation: ${this.summary}`);
    if (this.excludedKeys.size) parts.push(`The user rejected these titles; never suggest them again: ${[...this.excludedKeys].join(', ')}.`);
    return parts.join('\n');
  }

  // Rejection handling: "seen it" / "not that one" excludes the titles we just surfaced
  // (or only the ones named, if the user names any).
  applyRejections(userText, titleOf = () => null) {
    if (!REJECT_RE.test(userText)) return [];
    const last = this.surfacedKeys.slice(-5);
    const named = last.filter(k => {
      const t = titleOf(k);
      return t && userText.toLowerCase().includes(String(t).toLowerCase());
    });
    const rejected = named.length ? named : last;
    rejected.forEach(k => this.excludedKeys.add(k));
    return rejected;
  }

  recordTurn(newMessages, surfaced) {
    const turn = this.turns;
    for (const m of newMessages) {
      const copy = { ...m, turn };
      if (copy.role === 'tool') copy.result = truncateResult(copy.result);
      this.messages.push(copy);
    }
    this.surfacedKeys.push(...surfaced);
    this.surfacedKeys = this.surfacedKeys.slice(-50);
    this.turns += 1;
    this.compact();
  }

  // Fold turns that fall out of the window into the running summary.
  compact() {
    const firstKept = this.turns - KEEP_TURNS;
    if (firstKept <= 0) return;
    const old = this.messages.filter(m => (m.turn || 0) < firstKept);
    if (!old.length) return;
    const lines = [];
    for (const m of old) {
      if (m.role === 'user') lines.push(`user asked "${String(m.text).slice(0, 80)}"`);
      if (m.role === 'tool' && m.name === 'surface_recommendation_card' && m.result && m.result.shown) lines.push(`you showed ${m.result.shown}`);
    }
    this.summary = [this.summary, lines.join('; ')].filter(Boolean).join('; ').slice(-1500);
    this.messages = this.messages.filter(m => (m.turn || 0) >= firstKept);
  }

  toDoc() {
    return {
      sessionId: this.sessionId, userId: this.userId, messages: this.messages, summary: this.summary,
      excludedKeys: [...this.excludedKeys], surfacedKeys: this.surfacedKeys, turns: this.turns, updatedAt: new Date(),
    };
  }
}

class MemoryStore {
  constructor() { this.map = new Map(); }
  async load(sessionId, userId) {
    const doc = this.map.get(sessionId);
    if (doc && String(doc.userId) !== String(userId)) return null;
    return doc ? new Session(JSON.parse(JSON.stringify(doc))) : null;
  }
  async save(session) { this.map.set(session.sessionId, JSON.parse(JSON.stringify(session.toDoc()))); }
  async deleteUser(userId) { for (const [k, v] of this.map) if (String(v.userId) === String(userId)) this.map.delete(k); }
}

class MongoStore {
  constructor() { this.Model = require('../models/ChatSession'); }
  async load(sessionId, userId) {
    const doc = await this.Model.findOne({ sessionId }).lean();
    if (!doc) return null;
    if (String(doc.userId) !== String(userId)) return null;  // never resume someone else's session
    return new Session(doc);
  }
  async save(session) {
    await this.Model.updateOne({ sessionId: session.sessionId }, { $set: session.toDoc() }, { upsert: true });
  }
  async deleteUser(userId) { await this.Model.deleteMany({ userId }); }
}

module.exports = { Session, MemoryStore, MongoStore, truncateResult, KEEP_TURNS, REJECT_RE };
