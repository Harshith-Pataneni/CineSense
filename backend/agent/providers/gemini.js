// Google Gemini provider over the REST generateContent API (function calling + SSE streaming).
// Model is configurable (GEMINI_MODEL) because names change; check the current docs.

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_MODEL = 'gemini-3.5-flash';
// Free-tier quotas are per model (e.g. 20 requests/day), so on a 429 or 503 we move down this list.
const DEFAULT_FALLBACKS = 'gemini-3.8-flash,gemini-3.1-flash-lite';
// Shared across provider instances: model -> epoch ms until which it is out of quota.
const exhaustedUntil = new Map();

function retryDelayMs(text) {
  const m = /"retryDelay"s*:s*"(d+(?:.d+)?)s"/.exec(text);
  return m ? Math.ceil(Number(m[1]) * 1000) : 60_000;
}

// Gemini accepts an OpenAPI subset: strip keywords it rejects.
function toGeminiSchema(schema) {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (['additionalProperties', '$schema', 'default'].includes(k)) continue;
    out[k] = typeof v === 'object' ? toGeminiSchema(v) : v;
  }
  return out;
}

function toContents(messages) {
  const contents = [];
  for (const m of messages) {
    if (m.role === 'user') contents.push({ role: 'user', parts: [{ text: m.text }] });
    else if (m.role === 'assistant') {
      const parts = [];
      if (m.text) parts.push({ text: m.text });
      for (const c of m.toolCalls || []) {
        const part = { functionCall: { name: c.name, args: c.args || {} } };
        if (c.thoughtSignature) part.thoughtSignature = c.thoughtSignature;
        parts.push(part);
      }
      if (parts.length) contents.push({ role: 'model', parts });
    } else if (m.role === 'tool') {
      const part = { functionResponse: { name: m.name, response: { result: m.result } } };
      const last = contents[contents.length - 1];
      // Consecutive tool results go in one user turn, matching the model's parallel calls.
      if (last && last.role === 'user' && last.parts.every(p => p.functionResponse)) last.parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
    }
  }
  return contents;
}

class GeminiProvider {
  constructor({ apiKey = process.env.GEMINI_API_KEY, model = process.env.GEMINI_MODEL || DEFAULT_MODEL, fetchImpl = fetch,
    thinkingBudget = Number(process.env.GEMINI_THINKING_BUDGET || 0),
    fallbacks = (process.env.GEMINI_FALLBACK_MODELS ?? DEFAULT_FALLBACKS) } = {}) {
    this.apiKey = apiKey;
    this.model = model;
    this.models = [model, ...String(fallbacks).split(',').map(x => x.trim()).filter(x => x && x !== model)];
    // Thinking tokens count against maxOutputTokens on Gemini; budget them separately so they
    // can never starve the visible reply (observed: 286 of 300 tokens spent on thoughts).
    this.thinkingBudget = thinkingBudget;
    this.fetch = fetchImpl;
    this.name = `gemini:${model}`;
  }

  async chat({ system, messages, tools = [], temperature = 0.4, maxTokens = 800, signal, onEvent = () => {}, stream = true, responseSchema }) {
    const { LLMUnavailable } = require('./index');
    if (!this.apiKey) throw new LLMUnavailable('GEMINI_API_KEY not set', { retryable: false });
    const body = {
      contents: toContents(messages),
      generationConfig: {
        temperature,
        maxOutputTokens: maxTokens + this.thinkingBudget,
        thinkingConfig: { thinkingBudget: this.thinkingBudget },
      },
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (tools.length) {
      body.tools = [{ functionDeclarations: tools.map(t => ({ name: t.name, description: t.description, parameters: toGeminiSchema(t.parameters) })) }];
      body.toolConfig = { functionCallingConfig: { mode: 'AUTO' } };
    }
    if (responseSchema) {
      body.generationConfig.responseMimeType = 'application/json';
      body.generationConfig.responseSchema = toGeminiSchema(responseSchema);
    }
    const method = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
    let res;
    let lastError = null;
    const now = Date.now();
    const candidates = this.models.filter(m => !(exhaustedUntil.get(m) > now));
    for (const model of candidates) {
      try {
        res = await this.fetch(`${BASE}/models/${model}:${method}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
          body: JSON.stringify(body),
          signal,
        });
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        throw new LLMUnavailable(`Gemini unreachable: ${err.message}`);
      }
      if (res.ok) {
        this.lastModel = model;
        break;
      }
      const text = await res.text();
      lastError = new LLMUnavailable(`Gemini ${model} HTTP ${res.status}: ${text.slice(0, 300)}`, {
        status: res.status, retryable: res.status === 429 || res.status >= 500,
      });
      if (res.status !== 429 && res.status < 500) throw lastError;
      exhaustedUntil.set(model, Date.now() + (res.status === 429 ? retryDelayMs(text) : 30_000));
      res = null;
    }
    if (!res) throw lastError || new LLMUnavailable('all Gemini models are out of quota', { status: 429 });
    const result = { text: '', toolCalls: [], finishReason: null, usage: { input: 0, output: 0 } };
    const absorb = (chunk) => {
      const cand = (chunk.candidates || [])[0];
      if (chunk.usageMetadata) {
        result.usage.input = chunk.usageMetadata.promptTokenCount || result.usage.input;
        const um = chunk.usageMetadata;
        result.usage.output = (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0) || result.usage.output;
      }
      if (!cand) return;
      if (cand.finishReason) result.finishReason = cand.finishReason;
      for (const part of (cand.content && cand.content.parts) || []) {
        if (part.thought) continue;
        if (part.text) {
          result.text += part.text;
          onEvent({ type: 'text', delta: part.text });
        }
        if (part.functionCall) {
          const call = { id: `call_${result.toolCalls.length}_${Date.now().toString(36)}`, name: part.functionCall.name, args: part.functionCall.args || {} };
          if (part.thoughtSignature) call.thoughtSignature = part.thoughtSignature;
          result.toolCalls.push(call);
          onEvent({ type: 'tool_call', call });
        }
      }
    };
    if (!stream) {
      absorb(await res.json());
      return result;
    }
    // Server-sent events: lines "data: {json}" separated by blank lines.
    const decoder = new TextDecoder();
    let buf = '';
    for await (const bytes of res.body) {
      buf += decoder.decode(bytes, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try { absorb(JSON.parse(payload)); } catch (e) { /* partial line; ignore */ }
      }
    }
    return result;
  }
}

module.exports = { GeminiProvider, toContents, toGeminiSchema };
