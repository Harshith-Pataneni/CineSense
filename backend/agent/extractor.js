// Mood -> Constraint extractor (isolated LLM call with a JSON schema).
// Evaluated on evals/extractor_gold.jsonl against the rule-based baseline.

const { CONSTRAINT_SCHEMA, normalize } = require('./constraints');

const EXTRACTOR_PROMPT_VERSION = 'extractor.v1';
const SYSTEM = `You convert a request for something to watch into JSON constraints. Output only JSON matching the schema.
Rules:
- media_type: "movie" for films, "tv" for shows/series, "any" if both or unclear. Omit if not mentioned.
- genres_include / genres_exclude: genre names (e.g. "Comedy", "Thriller", "Science Fiction", "Horror", "Romance"). "nothing too gory/scary" -> exclude Horror. Moods are not genres unless they clearly imply one ("funny" -> Comedy, "scary" -> Horror).
- min_rating: TMDB 0-10 scale. "highly rated"/"acclaimed"/"best" -> 7.5. Only when asked.
- max_runtime / min_runtime: minutes. "under 2 hours" -> 120. "short" -> 100.
- era_from / era_to: years. "90s" -> 1990-1999. "recent" -> current year minus 3 onward.
- languages: language names ("Hindi", "Tamil", "Korean"). "not Hollywood" -> Indian and other non-English languages.
- platforms: platform names ("Netflix", "Prime Video", "JioHotstar", "SonyLIV", "Zee5").
- vibe_text: the feel/mood in a few words (e.g. "cozy feel-good", "slow burn psychological"). Always include.
- count: only if a number of picks is requested.
Omit every field that the request does not mention.`;

async function extractWithLLM(provider, text, { signal } = {}) {
  const res = await provider.chat({
    system: SYSTEM,
    messages: [{ role: 'user', text }],
    tools: [],
    temperature: 0,
    maxTokens: 300,
    stream: false,
    signal,
    responseSchema: CONSTRAINT_SCHEMA,
  });
  let parsed;
  try {
    parsed = JSON.parse(String(res.text).replace(/^```(json)?|```$/g, '').trim());
  } catch (e) {
    return { valid: false, raw: res.text, constraints: null, usage: res.usage };
  }
  return { valid: true, raw: res.text, constraints: normalize(parsed), usage: res.usage };
}

module.exports = { extractWithLLM, EXTRACTOR_PROMPT_VERSION, SYSTEM };
