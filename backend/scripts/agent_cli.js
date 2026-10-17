// Terminal chat with the agent (Stage 8): no browser, no WebSocket, no Mongo.
//   node scripts/agent_cli.js            # real provider (GEMINI_API_KEY) + running ML service
//   LLM_PROVIDER=mock node scripts/agent_cli.js
// History can be seeded with keys:  --history movie:603:liked,movie:27205:watched:9
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const readline = require('readline');
const ml = require('../services/mlClient');
const { runTurn } = require('../agent/loop');
const { Session } = require('../agent/session');
const { createProvider } = require('../agent/providers');
const { makeCollectingUI, makeStateApplier } = require('../agent/runtime');

const arg = process.argv.find(a => a.startsWith('--history='));
const history = arg ? arg.slice(10).split(',').map(s => {
  const [type, id, event, rating] = s.split(':');
  return { key: `${type}:${id}`, event: event || 'liked', ...(rating ? { rating: Number(rating) } : {}) };
}) : [];

const session = new Session({ userId: 'cli' });
const provider = createProvider();
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
console.log(`CineSense agent (${provider.name}). Ctrl+C to quit.`);

function ask() {
  rl.question('\nyou> ', async (text) => {
    if (!text.trim()) return ask();
    const ui = makeCollectingUI();
    process.stdout.write('bot> ');
    const out = await runTurn(session, text, {
      provider, ml, history, ui,
      state: makeStateApplier({ userId: 'cli', confirm: async (r) => { console.log(`\n  [confirm] ${r.label}: ${r.title}? (auto-yes in CLI)`); return true; }, write: async () => {} }),
      emit: (ev) => {
        if (ev.type === 'text') process.stdout.write(ev.delta);
        if (ev.type === 'tool.status' && ev.phase === 'start') process.stdout.write(`\n  [${ev.name}…]\n     `);
      },
    });
    for (const a of ui.actions) console.log(`\n  ui.action ${a.name} ${JSON.stringify(a.args.item ? { key: a.args.key, title: a.args.item.title } : a.args)}`);
    const t = out.trace;
    console.log(`\n  [${t.steps.length} steps, ${t.tool_calls.length} tools, ${t.ms} ms, ${t.tokens.input}+${t.tokens.output} tokens, violations ${t.grounding_violations.length}${out.fallback ? ', BASIC MODE' : ''}]`);
    ask();
  });
}
ask();
