// Pure chat-state reducer: (state, event) -> new state. No DOM, no network.
// The widget renders whatever this returns; the transcript is persisted as-is.

export const TOOL_LABELS = {
  search_titles: 'Searching the catalog',
  get_taste_summary: 'Checking your taste',
  get_title_details: 'Looking up details',
  find_similar: 'Finding similar titles',
  apply_filters: 'Applying filters',
  navigate: 'Opening page',
  trigger_decider_spin: 'Spinning the decider',
  surface_recommendation_card: 'Picking titles',
  open_title_detail: 'Opening details',
  add_to_interested: 'Updating your list',
  mark_watched: 'Updating your list',
};

export function initialState() {
  return { messages: [], running: null, lastError: null };
}

function botFor(state, runId) {
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const m = state.messages[i];
    if (m.role === 'bot' && m.runId === runId) return i;
  }
  return -1;
}

function updateBot(state, runId, fn) {
  let i = botFor(state, runId);
  const messages = [...state.messages];
  if (i < 0) {
    messages.push({ role: 'bot', runId, text: '', chips: [], cards: [], streaming: true });
    i = messages.length - 1;
  }
  messages[i] = fn({ ...messages[i], chips: [...messages[i].chips], cards: [...messages[i].cards] });
  return { ...state, messages };
}

export function reduce(state, ev) {
  switch (ev.type) {
    case 'user_send':
      return { ...state, lastError: null, messages: [...state.messages, { role: 'user', text: ev.text, ts: ev.ts || Date.now() }] };

    case 'chat.start':
      return updateBot({ ...state, running: ev.payload.run_id }, ev.payload.run_id, (m) => m);

    case 'chat.delta':
      return updateBot(state, ev.payload.run_id, (m) => ({ ...m, text: m.text + ev.payload.text }));

    case 'tool.status': {
      const { run_id: runId, id, name, phase } = ev.payload;
      if (name === 'surface_recommendation_card') return state;
      return updateBot(state, runId, (m) => {
        const idx = m.chips.findIndex(c => c.id === id);
        const chip = { id, name, label: TOOL_LABELS[name] || name, phase };
        if (idx >= 0) m.chips[idx] = chip; else m.chips.push(chip);
        return m;
      });
    }

    case 'card':
      return updateBot(state, ev.runId, (m) => (m.cards.some(c => c.key === ev.card.key) ? m : { ...m, cards: [...m.cards, ev.card] }));

    case 'confirm.request':
      return updateBot(state, ev.payload.run_id, (m) => ({ ...m, confirm: { ...ev.payload, answered: null } }));

    case 'confirm_answered':
      return {
        ...state,
        messages: state.messages.map(m => (m.confirm && m.confirm.confirm_id === ev.confirmId ? { ...m, confirm: { ...m.confirm, answered: ev.yes } } : m)),
      };

    case 'chat.end':
      return updateBot({ ...state, running: null }, ev.payload.run_id, (m) => ({
        ...m,
        text: ev.payload.text || m.text,
        streaming: false,
        fallback: Boolean(ev.payload.fallback),
        chips: m.chips.map(c => (c.phase === 'start' ? { ...c, phase: 'end' } : c)),
      }));

    case 'chat.error': {
      const err = { code: ev.payload.code, message: ev.payload.message, retryable: ev.payload.retryable };
      if (ev.payload.code === 'busy' || ev.payload.code === 'rate_limited' || !ev.payload.run_id) {
        return { ...state, lastError: err };
      }
      return updateBot({ ...state, lastError: err }, ev.payload.run_id, (m) => ({ ...m, error: err }));
    }

    case 'reset':
      return initialState();

    default:
      return state;
  }
}

// The text of the last user message (for "retry").
export function lastUserText(state) {
  for (let i = state.messages.length - 1; i >= 0; i--) if (state.messages[i].role === 'user') return state.messages[i].text;
  return null;
}
