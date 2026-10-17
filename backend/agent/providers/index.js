// LLM provider abstraction (decision D8).
//
// Every provider implements:
//   chat({ system, messages, tools, temperature, maxTokens, signal, onEvent }) -> Promise<Result>
// where messages use a provider-neutral shape:
//   { role: 'user' | 'assistant', text?, toolCalls?: [{ id, name, args }] }
//   { role: 'tool', toolCallId, name, result }
// onEvent receives normalized stream events: { type: 'text', delta } | { type: 'tool_call', call }
// Result: { text, toolCalls: [{ id, name, args }], finishReason, usage: { input, output } }

const { GeminiProvider } = require('./gemini');
const { MockProvider } = require('./mock');

function createProvider(name = process.env.LLM_PROVIDER || 'gemini', opts = {}) {
  if (name === 'mock') return new MockProvider(opts.script || []);
  if (name === 'gemini') return new GeminiProvider(opts);
  throw new Error(`unknown LLM provider ${name}`);
}

class LLMUnavailable extends Error {
  constructor(message, { status, retryable = true } = {}) {
    super(message);
    this.status = status;
    this.retryable = retryable;
  }
}

module.exports = { createProvider, LLMUnavailable };
