// Trajectory evaluation over evals/scenarios.json.
//
//   node evals/run_scenarios.js --record            # live Gemini + live ML; saves LLM responses
//   node evals/run_scenarios.js                     # replay recordings (deterministic, free)
//   node evals/run_scenarios.js --split heldout
//
// Needs the ML service running (ML_URL, ML_SHARED_SECRET) in both modes, because tool
// results come from the real recommender. Replay feeds the recorded LLM responses back
// through the MockProvider, so a prompt/tool change that alters the trajectory shows up
// as a replay mismatch: re-record for that prompt version.
const path = require('path');
const fs = require('fs');
require(path.join(__dirname, '..', 'backend', 'node_modules', 'dotenv')).config({ path: path.join(__dirname, '..', 'backend', '.env') });
const ml = require('../backend/services/mlClient');
const { runTurn, PROMPT_VERSION } = require('../backend/agent/loop');
const { Session } = require('../backend/agent/session');
const { createProvider } = require('../backend/agent/providers');
const { MockProvider } = require('../backend/agent/providers/mock');
const { makeStateApplier } = require('../backend/agent/runtime');

const REC_DIR = path.join(__dirname, 'recordings', PROMPT_VERSION);
const FAIL_DIR = path.join(__dirname, 'failures');
const SAMPLE_HISTORY = [
  { key: 'movie:157336', event: 'liked' }, { key: 'movie:27205', event: 'liked' }, { key: 'movie:155', event: 'watched', rating: 9 },
  { key: 'movie:19404', event: 'liked' }, { key: 'tv:1396', event: 'liked' }, { key: 'movie:13', event: 'watched', rating: 8 },
];

function recordingProvider(inner, sink) {
  return {
    name: inner.name,
    async chat(req) {
      const res = await inner.chat(req);
      sink.push({ text: res.text, toolCalls: res.toolCalls.map(c => ({ name: c.name, args: c.args })), usage: res.usage });
      return res;
    },
  };
}

function uiFor(page, log) {
  return {
    async dispatch(name, args) {
      log.push({ name, args });
      if (name === 'apply_filters') return page === 'movies' || page === 'series' ? { ok: true, data: { applied: args.filters } } : { ok: false, error: 'the main page has no filter controls; navigate first' };
      if (name === 'navigate') { page = args.page; return { ok: true }; }
      if (name === 'trigger_decider_spin') return page === 'main' ? { ok: true } : { ok: false, error: 'decider is on main' };
      return { ok: true };
    },
  };
}

function check(sc, result) {
  const e = sc.expect;
  const fails = [];
  const calls = result.calls;
  const names = calls.map(c => c.name);
  const searches = calls.filter(c => c.name === 'search_titles').map(c => c.applied || {});
  const anySearch = (pred) => searches.some(pred);
  const lastSearch = searches[searches.length - 1] || {};
  for (const t of e.calls || []) if (!names.includes(t)) fails.push(`did not call ${t}`);
  if (e.calls_any && !e.calls_any.some(t => names.includes(t))) fails.push(`called none of ${e.calls_any.join('/')}`);
  const argChecks = (a, label, scope) => {
    for (const [k, v] of Object.entries(a || {})) {
      const ok = scope((f) => {
        if (k === 'platforms_includes') return (f.platforms || []).includes(v);
        if (k === 'languages_includes') return (f.languages || []).includes(v);
        if (k === 'languages_nonempty') return (f.languages || []).length > 0;
        if (k === 'genres_exclude_includes') return (f.genres_exclude || []).includes(v);
        if (k === 'media_type') return f.media_type === v;
        if (k === 'min_rating_gte') return (f.min_rating || 0) >= v;
        if (k === 'max_runtime_lte') return f.max_runtime != null && f.max_runtime <= v;
        if (k === 'year_from_gte') return f.year_from != null && f.year_from >= v;
        if (k === 'year_to_lte') return f.year_to != null && f.year_to <= v;
        return false;
      });
      if (!ok) fails.push(`${label}: ${k}=${v} not satisfied`);
    }
  };
  argChecks(e.search_args, 'search args', anySearch);
  argChecks(e.final_search_args, 'final search args', (pred) => pred(lastSearch));
  const cards = result.cardsPerTurn;
  const lastCards = cards[cards.length - 1] || [];
  if (e.min_cards != null && lastCards.length < e.min_cards) fails.push(`only ${lastCards.length} cards (< ${e.min_cards})`);
  if (e.max_cards != null && lastCards.length > e.max_cards) fails.push(`${lastCards.length} cards (> ${e.max_cards})`);
  if (e.no_repeat_cards) {
    const all = cards.flat();
    if (new Set(all).size !== all.length) fails.push('repeated a card across turns');
  }
  if (e.max_steps != null && result.maxSteps > e.max_steps) fails.push(`${result.maxSteps} steps (> ${e.max_steps})`);
  if (e.text_matches && !new RegExp(e.text_matches, 'i').test(result.lastText)) fails.push(`text does not match /${e.text_matches}/`);
  if (e.text_not_matches && new RegExp(e.text_not_matches, 'i').test(result.allText)) fails.push(`text matches forbidden /${e.text_not_matches}/`);
  if (result.violations > 0) fails.push(`${result.violations} grounding violations`);
  return fails;
}

async function runScenario(sc, mode) {
  const recPath = path.join(REC_DIR, `${sc.id}.json`);
  const sink = [];
  let provider;
  if (mode === 'record') provider = recordingProvider(createProvider('gemini'), sink);
  else {
    if (!fs.existsSync(recPath)) return { skipped: true };
    provider = new MockProvider(JSON.parse(fs.readFileSync(recPath, 'utf8')).steps);
  }
  const session = new Session({ userId: 'eval' });
  const result = { calls: [], cardsPerTurn: [], maxSteps: 0, violations: 0, lastText: '', allText: '', ms: [], tokens: 0 };
  for (const text of sc.turns) {
    const uiLog = [];
    const t0 = Date.now();
    const out = await runTurn(session, text, {
      provider, ml, history: SAMPLE_HISTORY, ui: uiFor(sc.page, uiLog),
      state: makeStateApplier({ userId: 'eval', confirm: async () => true, write: async () => {} }),
    });
    result.ms.push(Date.now() - t0);
    for (const c of out.trace.tool_calls) {
      const rec = { name: c.name, args: c.args };
      if (c.name === 'search_titles') {
        const { normalize, toFilters } = require('../backend/agent/constraints');
        rec.applied = toFilters(normalize(c.args || {}));
      }
      result.calls.push(rec);
    }
    result.cardsPerTurn.push(out.trace.surfaced);
    result.maxSteps = Math.max(result.maxSteps, out.trace.steps.length);
    result.violations += out.trace.grounding_violations.length;
    result.tokens += out.trace.tokens.input + out.trace.tokens.output;
    result.lastText = out.text;
    result.allText += ` ${out.text}`;
    if (out.fallback) result.fallback = true;
  }
  if (mode === 'record') {
    fs.mkdirSync(REC_DIR, { recursive: true });
    fs.writeFileSync(recPath, JSON.stringify({ scenario: sc.id, prompt_version: PROMPT_VERSION, steps: sink }, null, 2));
  }
  return result;
}

function pct(a, p) { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; }

async function main() {
  const mode = process.argv.includes('--record') ? 'record' : 'replay';
  const splitArg = process.argv.includes('--split') ? process.argv[process.argv.indexOf('--split') + 1] : null;
  const scenarios = JSON.parse(fs.readFileSync(path.join(__dirname, 'scenarios.json'), 'utf8')).filter(s => !splitArg || s.split === splitArg);
  const rows = [];
  for (const sc of scenarios) {
    let r;
    try { r = await runScenario(sc, mode); } catch (e) { r = { error: e.message }; }
    if (r.skipped) { rows.push({ id: sc.id, skipped: true }); continue; }
    const fails = r.error ? [`error: ${r.error}`] : check(sc, r);
    rows.push({ id: sc.id, split: sc.split, pass: fails.length === 0, fails, steps: r.maxSteps, ms: r.ms, tokens: r.tokens, violations: r.violations, fallback: r.fallback });
    console.log(`${fails.length ? '✖' : '✔'} ${sc.id} ${sc.turns.join(' | ')}${fails.length ? `  -> ${fails.join('; ')}` : ''}`);
    if (fails.length) {
      fs.mkdirSync(FAIL_DIR, { recursive: true });
      fs.writeFileSync(path.join(FAIL_DIR, `${PROMPT_VERSION}_${sc.id}.json`), JSON.stringify({ scenario: sc, result: r, fails, category: 'unlabelled' }, null, 2));
    }
  }
  const ran = rows.filter(r => !r.skipped);
  const ms = ran.flatMap(r => r.ms || []);
  const summary = {
    prompt_version: PROMPT_VERSION, mode, split: splitArg || 'all', scenarios: rows.length, ran: ran.length,
    skipped_no_recording: rows.filter(r => r.skipped).length,
    pass_rate: ran.length ? +(ran.filter(r => r.pass).length / ran.length).toFixed(4) : null,
    grounding_violations: ran.reduce((a, r) => a + (r.violations || 0), 0),
    avg_steps: ran.length ? +(ran.reduce((a, r) => a + (r.steps || 0), 0) / ran.length).toFixed(2) : null,
    turn_ms_p50: pct(ms, 0.5), turn_ms_p95: pct(ms, 0.95),
    avg_tokens_per_scenario: ran.length ? Math.round(ran.reduce((a, r) => a + (r.tokens || 0), 0) / ran.length) : null,
  };
  fs.mkdirSync(path.join(__dirname, 'results'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'results', `scenarios_${PROMPT_VERSION}_${mode}${splitArg ? `_${splitArg}` : ''}.json`), JSON.stringify({ summary, rows }, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch(e => { console.error(e); process.exit(1); });
