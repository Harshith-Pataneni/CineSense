// Basic mode: used when the LLM is unavailable, rate limited or times out.
// Same Constraint object, same search tool, same cards, templated text, and a
// visible note so it never pretends to be the full assistant.

const { extract } = require('./ruleExtractor');
const { BY_NAME } = require('./tools');

const BASIC_NOTE = "(I'm in basic mode right now, so I matched keywords from your message.)";

function describe(c) {
  const bits = [];
  if (c.genres_include) bits.push(c.genres_include.filter(g => !g.includes('&')).join('/').toLowerCase());
  bits.push(c.media_type === 'tv' ? 'series' : c.media_type === 'movie' ? 'movies' : 'titles');
  if (c.languages) bits.push(`in ${c.languages.join('/')}`);
  if (c.platforms) bits.push(`on ${c.platforms.join('/')}`);
  if (c.max_runtime) bits.push(`under ${c.max_runtime} min`);
  if (c.era_from) bits.push(`from ${c.era_from}${c.era_to ? `-${c.era_to}` : '+'}`);
  return bits.filter(Boolean).join(' ');
}

async function runFallbackTurn(userText, ctx, emit) {
  const c = extract(userText);
  let result;
  emit({ type: 'tool.status', id: 'fallback_search', name: 'search_titles', phase: 'start' });
  try {
    result = await BY_NAME.search_titles.execute(c, ctx);
  } catch (err) {
    emit({ type: 'tool.status', id: 'fallback_search', name: 'search_titles', phase: 'error', error: err.message });
    const text = `${BASIC_NOTE} I couldn't reach the catalog either. Please try again shortly.`;
    emit({ type: 'text', delta: text });
    return { text };
  }
  emit({ type: 'tool.status', id: 'fallback_search', name: 'search_titles', phase: 'end' });
  const picks = (ctx.turn.lastResults || []).slice(0, Math.min(c.count || 3, 5));
  for (const it of picks) {
    ctx.turn.surfaced.push(it.key);
    await ctx.ui.dispatch('surface_recommendation_card', { key: it.key, reason: '', item: it }, { awaitResult: false });
  }
  let text;
  if (picks.length) {
    const topPick = picks[0];
    text = `${BASIC_NOTE} I shortlisted ${picks.length} ${describe(c)} and picked **${topPick.title}** as the top recommendation: ${picks.map(p => `**${p.title}**${p.year ? ` (${p.year})` : ''}`).join(', ')}.`;
  } else {
    text = `${BASIC_NOTE} I couldn't find ${describe(c)}${result && result.relaxation_hint ? ` (${result.relaxation_hint})` : ''}. Try loosening a filter.`;
  }
  emit({ type: 'text', delta: text });
  return { text, constraints: c };
}

module.exports = { runFallbackTurn, BASIC_NOTE };
