// Extractor evaluation: field-level precision / recall, exact match, JSON validity,
// per category and per split, plus failure buckets.
//   node evals/run_extractor.js                 # rule-based baseline
//   node evals/run_extractor.js --llm           # Gemini extractor (needs GEMINI_API_KEY)
//   node evals/run_extractor.js --llm --split heldout
const path = require('path');
const fs = require('fs');
require(path.join(__dirname, '..', 'backend', 'node_modules', 'dotenv')).config({ path: path.join(__dirname, '..', 'backend', '.env') });
const { normalize } = require('../backend/agent/constraints');
const { extract } = require('../backend/agent/ruleExtractor');

const FIELDS = ['media_type', 'genres_include', 'genres_exclude', 'min_rating', 'min_runtime', 'max_runtime', 'era_from', 'era_to', 'languages', 'platforms', 'count'];
const TOL = { min_rating: 0.5, min_runtime: 10, max_runtime: 10, era_from: 0, era_to: 0, count: 0 };

// Movie and TV genre vocabularies name the same genre differently; the engine treats
// siblings as one genre, so the scorer compares canonical families.
const GENRE_FAMILY = { 'Sci-Fi & Fantasy': 'Science Fiction', 'Action & Adventure': 'Action', 'War & Politics': 'War', Kids: 'Family' };
function canonGenres(list) { return list ? [...new Set(list.map(g => GENRE_FAMILY[g] || g))] : list; }

function pairs(c, goldHasCount) {
  c = { ...c, genres_include: canonGenres(c.genres_include), genres_exclude: canonGenres(c.genres_exclude) };
  const out = [];
  for (const f of FIELDS) {
    const v = c[f];
    if (v === undefined || v === null) continue;
    if (f === 'count' && !goldHasCount) continue;  // count defaults to 5 when not asked
    if (Array.isArray(v)) v.forEach(x => out.push([f, x]));
    else out.push([f, v]);
  }
  return out;
}

function match(a, b) {
  if (a[0] !== b[0]) return false;
  if (typeof a[1] === 'number' && typeof b[1] === 'number') return Math.abs(a[1] - b[1]) <= (TOL[a[0]] ?? 0);
  return a[1] === b[1];
}

function score(pred, gold) {
  const goldNorm = normalize(gold);
  const hasCount = gold.count != null;
  const P = pairs(pred, hasCount);
  const G = pairs(goldNorm, hasCount);
  const usedG = new Set();
  let tp = 0;
  for (const p of P) {
    const j = G.findIndex((g, i) => !usedG.has(i) && match(p, g));
    if (j >= 0) { usedG.add(j); tp++; }
  }
  const missed = G.filter((_, i) => !usedG.has(i));
  const spurious = P.filter(p => !G.some(g => match(p, g)));
  return { tp, nPred: P.length, nGold: G.length, exact: missed.length === 0 && spurious.length === 0, missed, spurious };
}

function bucket(s, cat) {
  if (s.exact) return null;
  const fields = new Set([...s.missed, ...s.spurious].map(x => x[0]));
  if (cat === 'negation' && (fields.has('genres_exclude') || fields.has('genres_include'))) return 'negation';
  if (fields.has('genres_include') || fields.has('genres_exclude')) return 'genre_mapping';
  if (fields.has('max_runtime') || fields.has('min_runtime')) return 'runtime';
  if (fields.has('era_from') || fields.has('era_to')) return 'era';
  if (fields.has('languages') || fields.has('platforms')) return 'language_platform';
  return 'other';
}

async function main() {
  const useLLM = process.argv.includes('--llm');
  const splitArg = process.argv.includes('--split') ? process.argv[process.argv.indexOf('--split') + 1] : null;
  const gold = fs.readFileSync(path.join(__dirname, 'extractor_gold.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
    .filter(g => !splitArg || g.split === splitArg);
  let run;
  let name = 'rule';
  if (useLLM) {
    const { createProvider } = require('../backend/agent/providers');
    const { extractWithLLM, EXTRACTOR_PROMPT_VERSION } = require('../backend/agent/extractor');
    const provider = createProvider('gemini');
    name = `${provider.name}_${EXTRACTOR_PROMPT_VERSION}`;
    run = async (t) => extractWithLLM(provider, t);
  } else {
    run = async (t) => ({ valid: true, constraints: extract(t) });
  }

  const rows = [];
  for (const g of gold) {
    let out;
    try { out = await run(g.text); } catch (e) { out = { valid: false, error: e.message }; }
    const s = out.valid ? score(out.constraints, g.gold) : { tp: 0, nPred: 0, nGold: pairs(normalize(g.gold), g.gold.count != null).length, exact: false, missed: [], spurious: [] };
    rows.push({ ...g, valid: out.valid, pred: out.constraints, ...s, bucket: out.valid ? bucket(s, g.cat) : 'invalid_json' });
  }

  const agg = (rs) => {
    const tp = rs.reduce((a, r) => a + r.tp, 0);
    const np = rs.reduce((a, r) => a + r.nPred, 0);
    const ng = rs.reduce((a, r) => a + r.nGold, 0);
    return {
      n: rs.length,
      json_valid_rate: +(rs.filter(r => r.valid).length / rs.length).toFixed(4),
      field_precision: np ? +(tp / np).toFixed(4) : 1,
      field_recall: ng ? +(tp / ng).toFixed(4) : 1,
      exact_match: +(rs.filter(r => r.exact).length / rs.length).toFixed(4),
    };
  };
  const report = { extractor: name, date: new Date().toISOString().slice(0, 10), overall: agg(rows), by_split: {}, by_category: {}, failure_buckets: {} };
  for (const sp of [...new Set(rows.map(r => r.split))]) report.by_split[sp] = agg(rows.filter(r => r.split === sp));
  for (const c of [...new Set(rows.map(r => r.cat))]) report.by_category[c] = agg(rows.filter(r => r.cat === c));
  for (const r of rows) if (r.bucket) report.failure_buckets[r.bucket] = (report.failure_buckets[r.bucket] || 0) + 1;
  report.failures = rows.filter(r => !r.exact).map(r => ({ id: r.id, text: r.text, bucket: r.bucket, missed: r.missed, spurious: r.spurious }));

  const outDir = path.join(__dirname, 'results');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, `extractor_${name.replace(/[^a-z0-9._-]/gi, '_')}${splitArg ? `_${splitArg}` : ''}.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ extractor: name, overall: report.overall, by_split: report.by_split, failure_buckets: report.failure_buckets }, null, 2));
}

main().catch(e => { console.error(e); process.exit(1); });
