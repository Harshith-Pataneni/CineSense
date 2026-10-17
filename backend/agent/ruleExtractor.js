// Rule-based mood -> Constraint extractor. Used (a) as the agent's "basic mode"
// when the LLM is unavailable and (b) as a baseline the LLM extractor must beat.

const { GENRE_SYNONYMS, PLATFORM_SYNONYMS, LANGUAGE_SYNONYMS, normalize } = require('./constraints');

const NEGATORS = /\b(no|not|nothing|without|avoid|skip|except|but not|isn'?t|non)\b/;

function escape(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function findTerms(text, dict) {
  // Longest synonyms first so "science fiction" wins over "fiction".
  const hits = [];
  for (const term of Object.keys(dict).sort((a, b) => b.length - a.length)) {
    const re = new RegExp(`(^|[^a-z0-9])${escape(term)}($|[^a-z0-9])`, 'g');
    let m;
    while ((m = re.exec(text))) {
      const start = m.index + m[1].length;
      if (!hits.some(h => start < h.end && start + term.length > h.start)) hits.push({ term, start, end: start + term.length });
    }
  }
  return hits.sort((a, b) => a.start - b.start);
}

function negated(text, start) {
  const window = text.slice(Math.max(0, start - 25), start);
  const clause = window.split(/[,.;!?]| but | and /).pop();
  return NEGATORS.test(clause);
}

function extract(raw) {
  const text = ` ${String(raw || '').toLowerCase()} `;
  const c = { genres_include: [], genres_exclude: [], platforms: [], languages: [] };

  if (/\b(series|show|shows|tv|season|binge|episodes?)\b/.test(text)) c.media_type = 'tv';
  if (/\b(movie|movies|film|films)\b/.test(text)) c.media_type = c.media_type === 'tv' ? 'any' : 'movie';

  for (const h of findTerms(text, GENRE_SYNONYMS)) {
    (negated(text, h.start) ? c.genres_exclude : c.genres_include).push(h.term);
  }
  for (const h of findTerms(text, PLATFORM_SYNONYMS)) if (!negated(text, h.start)) c.platforms.push(h.term);
  for (const h of findTerms(text, LANGUAGE_SYNONYMS)) if (!negated(text, h.start)) c.languages.push(h.term);
  if (/\bnot hollywood\b|\bno hollywood\b|\bnon[- ]hollywood\b/.test(text)) c.languages.push('hindi', 'tamil', 'telugu', 'malayalam', 'korean');

  let m;
  if ((m = text.match(/\b(under|less than|below|max|at most|within|shorter than)\s+(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/))) {
    const n = parseFloat(m[2]);
    c.max_runtime = /^h/.test(m[3]) ? Math.round(n * 60) : Math.round(n);
  } else if ((m = text.match(/\b(under|less than|below)\s+(an?|one)\s+hour\b/))) {
    c.max_runtime = 60;
  } else if (/\b(short|quick)\b/.test(text)) {
    c.max_runtime = 100;
  }
  if ((m = text.match(/\b(over|more than|at least|longer than)\s+(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?)\b/))) {
    const n = parseFloat(m[2]);
    c.min_runtime = /^h/.test(m[3]) ? Math.round(n * 60) : Math.round(n);
  }

  if ((m = text.match(/\b(?:19|20)?(\d0)'?s\b/))) {
    const d = parseInt(m[1], 10);
    const decade = m[0].startsWith('20') || d < 30 ? 2000 + d : 1900 + d;
    c.era_from = decade; c.era_to = decade + 9;
  }
  if ((m = text.match(/\b(after|since|post)\s+((?:19|20)\d{2})\b/))) c.era_from = parseInt(m[2], 10);
  if ((m = text.match(/\b(before|pre)\s+((?:19|20)\d{2})\b/))) c.era_to = parseInt(m[2], 10) - 1;
  if (/\b(recent|new|latest)\b/.test(text)) c.era_from = c.era_from || new Date().getFullYear() - 3;
  if (/\b(classic|old school|oldies)\b/.test(text)) c.era_to = c.era_to || 1990;

  if ((m = text.match(/\b(?:rated|rating|imdb)\s*(?:above|over|>=?|at least)?\s*(\d(?:\.\d)?)\b/))) c.min_rating = parseFloat(m[1]);
  else if (/\b(highly rated|top rated|acclaimed|best|masterpiece|must[- ]watch|critically)\b/.test(text)) c.min_rating = 7.5;

  if ((m = text.match(/\b(\d{1,2}|one|two|three|four|five)\s+(?:[a-z-]+\s+){0,3}?(movies|films|shows|series|picks|options|titles|recommendations)\b/))) {
    const words = { one: 1, two: 2, three: 3, four: 4, five: 5 };
    c.count = words[m[1]] || parseInt(m[1], 10);
  }

  c.vibe_text = String(raw || '').trim().slice(0, 300);
  return normalize(c);
}

module.exports = { extract };
