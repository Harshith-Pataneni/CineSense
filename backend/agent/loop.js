// The agent loop (ReAct): call the LLM; if it asks for tools, validate + execute them
// (independent read tools in parallel), append results, repeat; otherwise the text is
// the final answer. Hard limits keep a turn bounded in steps, calls, tokens and time.

const fs = require('fs');
const path = require('path');
const { BY_NAME, declarations } = require('./tools');
const { GroundingFilter } = require('./grounding');
const { LLMUnavailable } = require('./providers');
const { runFallbackTurn } = require('./fallback');

const PROMPT_VERSION = 'agent.v1';
const SYSTEM_PROMPT = fs.readFileSync(path.join(__dirname, 'prompts', `${PROMPT_VERSION}.md`), 'utf8');

const DEFAULT_LIMITS = {
  maxSteps: 6,
  maxToolCalls: 12,
  toolTimeoutMs: 3000,
  wallClockMs: 25000,
  maxTokens: 800,
};

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

function systemFor(session, uiState, tasteLine) {
  const parts = [SYSTEM_PROMPT];
  const ctx = session.contextSummary();
  if (ctx) parts.push(`\n## Conversation memory\n${ctx}`);
  if (uiState) {
    const vis = (uiState.visible_keys || []).slice(0, 10).join(', ');
    parts.push(`\n## What the user currently sees\nPage: ${uiState.page || 'unknown'}.${uiState.filters ? ` Filters: ${JSON.stringify(uiState.filters)}.` : ''}${vis ? ` Visible titles: ${vis}.` : ''}`);
  }
  if (tasteLine) parts.push(`\n## Taste (summary, not raw history)\n${tasteLine}`);
  return parts.join('\n');
}

/**
 * Run one user turn.
 * deps: { provider, ml, ui, state, history, tasteLine?, uiState?, limits?, signal?, emit }
 *   emit(event): { type: 'text', delta } | { type: 'tool.status', id, name, phase, ms?, error? }
 * Returns { text, trace, fallback }
 */
async function runTurn(session, userText, deps) {
  const limits = { ...DEFAULT_LIMITS, ...(deps.limits || {}) };
  const emit = deps.emit || (() => {});
  const started = Date.now();
  const turn = { retrieved: new Map(), surfaced: [], lastResults: [], lastConstraints: null };
  // Titles that tools returned earlier in this conversation stay grounded, so follow-ups
  // like "open that one" or "add Up to my list" work without a fresh search.
  for (const m of session.contextMessages()) {
    if (m.role !== 'tool' || !m.result) continue;
    if (m.result.shown && m.result.title) turn.retrieved.set(m.result.shown, m.result.title);
    for (const r of m.result.results || []) if (r.key && r.title) turn.retrieved.set(r.key, r.title);
  }
  const trace = { prompt_version: PROMPT_VERSION, steps: [], tool_calls: [], grounding_violations: [], tokens: { input: 0, output: 0 }, provider: deps.provider.name };
  const rejected = session.applyRejections(userText, (k) => {
    const m = session.messages.find(x => x.role === 'tool' && x.result && x.result.shown === k);
    return m && m.result.title;
  });
  if (rejected.length) trace.rejected = rejected;

  const ctx = { session, turn, history: deps.history || [], ml: deps.ml, ui: deps.ui, state: deps.state };
  const newMessages = [{ role: 'user', text: userText }];
  const messages = [...session.contextMessages(), ...newMessages];
  const system = systemFor(session, deps.uiState, deps.tasteLine);
  const toolErrors = {};
  let totalCalls = 0;
  let finalText = '';

  const filter = new GroundingFilter(() => turn.retrieved.values(), (text) => {
    finalText += text;
    emit({ type: 'text', delta: text });
  });

  // Out of daily LLM budget: answer in basic mode without calling the model.
  if (deps.budget && deps.budget.exceeded()) {
    const fb = await runFallbackTurn(userText, ctx, emit);
    trace.fallback = { reason: 'daily LLM budget exceeded' };
    session.recordTurn([...newMessages, { role: 'assistant', text: fb.text }], turn.surfaced);
    return { text: fb.text, trace: finishTrace(trace, started, turn), fallback: true };
  }

  try {
    for (let step = 0; step < limits.maxSteps; step++) {
      const remaining = limits.wallClockMs - (Date.now() - started);
      if (remaining <= 0) throw new Error('turn wall-clock limit reached');
      const stepStart = Date.now();
      let res;
      try {
        res = await withTimeout(deps.provider.chat({
          system, messages, tools: declarations(), maxTokens: limits.maxTokens, signal: deps.signal,
          onEvent: (ev) => { if (ev.type === 'text') filter.push(ev.delta); },
        }), remaining, 'LLM call');
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        if (err instanceof LLMUnavailable || /timed out/.test(err.message)) {
          trace.fallback = { reason: err.message, step };
          filter.end();
          let text;
          if (step > 0 && turn.lastResults.length) {
            // LLM failed mid-turn but the search already ran: show what we found.
            const picks = turn.surfaced.length ? [] : turn.lastResults.slice(0, 3);
            for (const it of picks) {
              turn.surfaced.push(it.key);
              await ctx.ui.dispatch('surface_recommendation_card', { key: it.key, reason: '', item: it }, { awaitResult: false });
            }
            const shown = turn.lastResults.filter(i => turn.surfaced.includes(i.key));
            text = `(I'm in basic mode right now.) Here's what I found: ${shown.map(i => `**${i.title}**`).join(', ')}.`;
            emit({ type: 'text', delta: (finalText ? ' ' : '') + text });
            text = finalText ? `${finalText} ${text}` : text;
          } else {
            text = (await runFallbackTurn(userText, ctx, emit)).text;
          }
          session.recordTurn([...newMessages, { role: 'assistant', text }], turn.surfaced);
          return { text, trace: finishTrace(trace, started, turn), fallback: true };
        }
        throw err;
      }
      trace.tokens.input += res.usage.input; trace.tokens.output += res.usage.output;
      trace.steps.push({ step, ms: Date.now() - stepStart, tool_calls: res.toolCalls.map(c => c.name), finish: res.finishReason });

      if (!res.toolCalls.length) {
        filter.end();
        newMessages.push({ role: 'assistant', text: finalText });
        break;
      }
      // Text emitted alongside tool calls is a "thinking aloud" preamble; keep it in the transcript.
      filter.end();
      const assistantMsg = { role: 'assistant', text: res.text || '', toolCalls: res.toolCalls };
      messages.push(assistantMsg); newMessages.push(assistantMsg);
      if (finalText) { finalText += ' '; emit({ type: 'text', delta: ' ' }); }

      const calls = res.toolCalls.slice(0, Math.max(0, limits.maxToolCalls - totalCalls));
      totalCalls += calls.length;
      const reads = calls.filter(c => BY_NAME[c.name] && BY_NAME[c.name].kind === 'read');
      const others = calls.filter(c => !reads.includes(c));
      const results = new Map();
      await Promise.all(reads.map(async c => results.set(c.id, await execute(c, ctx, limits, emit, trace))));
      for (const c of others) results.set(c.id, await execute(c, ctx, limits, emit, trace));
      for (const c of res.toolCalls) {
        const result = results.get(c.id) || { error: 'tool call limit reached for this turn' };
        if (result && result.error) toolErrors[c.name] = (toolErrors[c.name] || 0) + 1;
        const toolMsg = { role: 'tool', toolCallId: c.id, name: c.name, result };
        messages.push(toolMsg); newMessages.push(toolMsg);
      }
      if (Object.values(toolErrors).some(n => n >= 2)) throw new Error('a tool failed twice');
      if (step === limits.maxSteps - 1) {
        // Out of steps: close with a plain sentence rather than silence.
        const msg = turn.surfaced.length ? 'Here is what I found.' : "Sorry, I couldn't finish that search. Could you rephrase?";
        filter.push(msg); filter.end();
        newMessages.push({ role: 'assistant', text: finalText });
        trace.step_limit_hit = true;
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      trace.cancelled = true;
      session.recordTurn([...newMessages, { role: 'assistant', text: finalText + ' [cancelled]' }], turn.surfaced);
      return { text: finalText, trace: finishTrace(trace, started, turn), cancelled: true };
    }
    trace.error = err.message;
    const sorry = "Sorry, something went wrong on my side. Please try again in a moment.";
    filter.push(sorry); filter.end();
    newMessages.push({ role: 'assistant', text: finalText });
  }
  trace.grounding_violations.push(...filter.violations);
  if (deps.budget) deps.budget.add(trace.tokens.input + trace.tokens.output);
  session.recordTurn(newMessages, turn.surfaced);
  return { text: finalText, trace: finishTrace(trace, started, turn), fallback: false };
}

function finishTrace(trace, started, turn) {
  trace.ms = Date.now() - started;
  trace.surfaced = [...turn.surfaced];
  trace.retrieved = [...turn.retrieved.keys()];
  return trace;
}

async function execute(call, ctx, limits, emit, trace) {
  const tool = BY_NAME[call.name];
  const t0 = Date.now();
  const rec = { id: call.id, name: call.name, args: call.args };
  trace.tool_calls.push(rec);
  if (!tool) {
    rec.error = 'unknown tool';
    return { error: `unknown tool ${call.name}` };
  }
  const args = JSON.parse(JSON.stringify(call.args || {}));
  if (!tool.validate(args)) {
    rec.error = 'invalid arguments';
    return { error: 'invalid arguments', details: tool.validate.errors.map(e => `${e.instancePath || '(root)'} ${e.message}`).slice(0, 5) };
  }
  if (tool.grounded && !ctx.turn.retrieved.has(args.key)) {
    trace.grounding_violations.push({ type: 'tool', tool: call.name, key: args.key });
    rec.error = 'not grounded';
    return { error: `key ${args.key} was not returned by a search in this turn; search first` };
  }
  emit({ type: 'tool.status', id: call.id, name: call.name, phase: 'start' });
  try {
    const result = await withTimeout(Promise.resolve(tool.execute(args, ctx)), tool.kind === 'state' ? 60000 : limits.toolTimeoutMs, call.name);
    rec.ms = Date.now() - t0;
    emit({ type: 'tool.status', id: call.id, name: call.name, phase: 'end', ms: rec.ms });
    return result;
  } catch (err) {
    rec.ms = Date.now() - t0;
    rec.error = err.message;
    emit({ type: 'tool.status', id: call.id, name: call.name, phase: 'error', error: err.message });
    return { error: err.message.slice(0, 200) };
  }
}

module.exports = { runTurn, PROMPT_VERSION, SYSTEM_PROMPT, DEFAULT_LIMITS };
