// Online metrics per model_version / variant and per position, from rec_events.
//   node scripts/rec_report.js
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const RecEvent = require('../models/RecEvent');

function rate(n, d) { return d ? (n / d).toFixed(4) : '—'; }

async function main() {
  await mongoose.connect(process.env.MONGO_URI, { tls: true, tlsAllowInvalidCertificates: true });
  const byModel = await RecEvent.aggregate([
    { $group: { _id: { model: '$model_version', variant: '$variant', event: '$event' }, n: { $sum: 1 } } },
  ]);
  const table = {};
  for (const r of byModel) {
    const k = `${r._id.model} [${r._id.variant}]`;
    table[k] = table[k] || {};
    table[k][r._id.event] = r.n;
  }
  console.log('\nPer model_version (CTR = open_detail / impression):');
  console.table(Object.fromEntries(Object.entries(table).map(([k, v]) => [k, {
    impressions: v.impression || 0,
    ctr: rate(v.open_detail || 0, v.impression || 0),
    add_rate: rate((v.add_interested || 0) + (v.add_watched || 0), v.impression || 0),
    dismiss_rate: rate(v.dismiss || 0, v.impression || 0),
  }])));
  const byPos = await RecEvent.aggregate([
    { $match: { position: { $lt: 10 } } },
    { $group: { _id: { pos: '$position', event: '$event' }, n: { $sum: 1 } } },
  ]);
  const pos = {};
  for (const r of byPos) { pos[r._id.pos] = pos[r._id.pos] || {}; pos[r._id.pos][r._id.event] = r.n; }
  console.log('\nPer position (0 = top):');
  console.table(Object.fromEntries(Object.entries(pos).sort((a, b) => a[0] - b[0]).map(([p, v]) => [p, {
    impressions: v.impression || 0, ctr: rate(v.open_detail || 0, v.impression || 0),
  }])));
  console.log('\nNote: with few users these are illustrative, not statistical evidence.');
  await mongoose.disconnect();
}

main().catch(err => { console.error(err); process.exit(1); });
