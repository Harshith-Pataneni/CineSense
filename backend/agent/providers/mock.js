// Deterministic mock provider: replays a script of responses (free, offline tests).
//
// A script step is either a static response
//   { text?, toolCalls?: [{ name, args }] }
// or a function (request) -> response, so tests can react to tool results
// (e.g. surface whatever key search_titles returned).

class MockProvider {
  constructor(script = []) {
    this.script = [...script];
    this.calls = [];
    this.name = 'mock';
  }

  async chat(req) {
    this.calls.push(req);
    if (req.signal && req.signal.aborted) {
      const e = new Error('aborted'); e.name = 'AbortError'; throw e;
    }
    const step = this.script.length ? this.script.shift() : { text: 'OK.' };
    if (step && step.throw) {
      const { LLMUnavailable } = require('./index');
      throw new LLMUnavailable(step.throw, { retryable: false });
    }
    const resp = typeof step === 'function' ? step(req) : step;
    const toolCalls = (resp.toolCalls || []).map((c, i) => ({ id: c.id || `mock_${this.calls.length}_${i}`, name: c.name, args: c.args || {} }));
    const onEvent = req.onEvent || (() => {});
    for (const call of toolCalls) onEvent({ type: 'tool_call', call });
    const text = resp.text || '';
    // Stream text in small pieces to exercise delta batching downstream.
    for (let i = 0; i < text.length; i += 12) onEvent({ type: 'text', delta: text.slice(i, i + 12) });
    return { text, toolCalls, finishReason: 'STOP', usage: { input: 100, output: Math.ceil(text.length / 4) } };
  }
}

module.exports = { MockProvider };
