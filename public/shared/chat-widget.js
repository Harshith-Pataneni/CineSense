// CineSense chat widget (Stage 10). Shared ES module loaded on every page:
//   <link rel="stylesheet" href="../public/shared/chat.css">
//   <script src="../public/shared/reco.js"></script>
//   <script type="module" src="../public/shared/chat-widget.js"></script>
//
// Renders with textContent only (TMDB text is untrusted). Transcript and session
// survive page navigation via sessionStorage + the server's resume window.

import { AgentClient } from './agent-client.js';
import { reduce, initialState, lastUserText } from './chat-state.js';
import { execute as executeAction, currentPage } from './ui-actions.js';

const SS_TRANSCRIPT = 'cs_transcript';
const SS_OPEN = 'cs_chat_open';
const STARTERS = [
  'Something light and funny under 2 hours on Netflix',
  'A gripping Hindi thriller series',
  'Movies like Interstellar',
  'Just pick one for me',
];

function load(key, fallback) {
  try { const v = sessionStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
}
function save(key, value) {
  try { sessionStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* ignore */ }
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

// Minimal markdown: **bold** only, everything else literal text.
function richText(text) {
  const frag = document.createDocumentFragment();
  String(text || '').split(/(\*\*[^*]+\*\*)/g).forEach(part => {
    if (/^\*\*[^*]+\*\*$/.test(part)) frag.appendChild(el('strong', null, part.slice(2, -2)));
    else if (part) frag.appendChild(document.createTextNode(part));
  });
  return frag;
}

class ChatWidget {
  constructor() {
    this.state = load(SS_TRANSCRIPT, initialState());
    this.state.running = null;  // a reload never resumes "typing" state; the server replays if needed
    this.client = new AgentClient();
    this.build();
    this.render();
    this.wire();
    if (load(SS_OPEN, false)) this.open(false);
    this.client.connect();
  }

  // ---------------- DOM ----------------
  build() {
    this.launcher = el('button', 'cs-launcher');
    this.launcher.type = 'button';
    this.launcher.setAttribute('aria-expanded', 'false');
    this.launcher.setAttribute('aria-controls', 'cs-panel');
    this.launcher.append(el('span', null, '💬'), el('span', null, 'Ask CineSense'));

    this.panel = el('section', 'cs-panel');
    this.panel.id = 'cs-panel';
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-label', 'CineSense assistant');

    const header = el('div', 'cs-header');
    header.append(el('span', null, '🎬'), el('span', 'cs-title', 'CineSense'));
    this.statusEl = el('span', 'cs-status');
    this.dot = el('span', 'cs-dot');
    this.statusText = el('span', null, 'connecting');
    this.statusEl.append(this.dot, this.statusText);
    this.newBtn = el('button', 'cs-icon-btn', '⟲');
    this.newBtn.title = 'New conversation';
    this.newBtn.setAttribute('aria-label', 'Start a new conversation');
    this.closeBtn = el('button', 'cs-icon-btn', '×');
    this.closeBtn.setAttribute('aria-label', 'Close chat');
    header.append(this.statusEl, this.newBtn, this.closeBtn);

    this.body = el('div', 'cs-body');
    this.log = el('div');
    this.log.setAttribute('aria-live', 'polite');
    this.log.setAttribute('aria-relevant', 'additions text');
    this.log.style.display = 'flex';
    this.log.style.flexDirection = 'column';
    this.log.style.gap = '12px';
    this.body.append(this.log);

    this.form = el('form', 'cs-footer');
    const label = el('label', 'cs-sr', 'Message');
    label.htmlFor = 'cs-input';
    this.input = el('input', 'cs-input');
    this.input.id = 'cs-input';
    this.input.maxLength = 1000;
    this.input.autocomplete = 'off';
    this.input.placeholder = 'Describe a mood, a genre, a vibe…';
    this.sendBtn = el('button', 'cs-send', 'Send');
    this.sendBtn.type = 'submit';
    this.cancelBtn = el('button', 'cs-cancel', 'Stop');
    this.cancelBtn.type = 'button';
    this.form.append(label, this.input, this.cancelBtn, this.sendBtn);

    this.panel.append(header, this.body, this.form);
    document.body.append(this.launcher, this.panel);
  }

  wire() {
    this.launcher.addEventListener('click', () => this.open(true));
    this.closeBtn.addEventListener('click', () => this.close());
    this.newBtn.addEventListener('click', () => this.reset());
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.panel.classList.contains('cs-open')) this.close();
    });
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.sendText(this.input.value);
    });
    this.cancelBtn.addEventListener('click', () => this.client.send('chat.cancel', {}));

    this.client.addEventListener('status', (e) => this.setStatus(e.detail));
    this.client.addEventListener('session_reset', () => { /* keep transcript; server context is new */ });
    this.client.addEventListener('frame', (e) => this.onFrame(e.detail));
    this.client.addEventListener('auth.ok', () => this.reportState());

    // Pages announce what is visible: debounce into ui.state frames.
    let t = null;
    window.addEventListener('cinesense:ui-state', () => { clearTimeout(t); t = setTimeout(() => this.reportState(), 400); });
  }

  open(focus) {
    this.panel.classList.add('cs-open');
    this.launcher.setAttribute('aria-expanded', 'true');
    save(SS_OPEN, true);
    if (focus) setTimeout(() => this.input.focus(), 30);
    this.scroll();
  }

  close() {
    this.panel.classList.remove('cs-open');
    this.launcher.setAttribute('aria-expanded', 'false');
    save(SS_OPEN, false);
    this.launcher.focus();
  }

  reset() {
    this.dispatch({ type: 'reset' });
    try { sessionStorage.removeItem('cs_session_id'); sessionStorage.removeItem('cs_last_seq'); } catch (e) { /* ignore */ }
    this.client.close();
    this.client = new AgentClient();
    this.client.addEventListener('status', (e) => this.setStatus(e.detail));
    this.client.addEventListener('frame', (e) => this.onFrame(e.detail));
    this.client.addEventListener('auth.ok', () => this.reportState());
    this.client.connect();
  }

  setStatus(s) {
    this.dot.dataset.s = s;
    this.statusText.textContent = { online: 'online', connecting: 'connecting…', offline: 'offline · retrying', login_required: 'log in to chat' }[s] || s;
    this.render();
  }

  reportState() {
    const ui = window.CineSenseUI;
    const st = ui && ui.getState ? ui.getState() : {};
    this.client.send('ui.state', { page: currentPage(), ...(st.filters ? { filters: st.filters } : {}),
      ...(st.visible_keys ? { visible_keys: st.visible_keys.slice(0, 50) } : {}) });
  }

  sendText(raw) {
    const text = String(raw || '').trim();
    if (!text || this.state.running) return;
    if (this.client.status === 'login_required') {
      this.dispatch({ type: 'chat.error', payload: { code: 'login', message: 'Please log in to use the assistant.', retryable: false } });
      return;
    }
    this.dispatch({ type: 'user_send', text });
    this.input.value = '';
    this.client.send('chat.send', { text });
  }

  // ---------------- frames ----------------
  async onFrame(frame) {
    const t = frame.type;
    if (['chat.start', 'chat.delta', 'tool.status', 'chat.end', 'chat.error', 'confirm.request'].includes(t)) {
      this.dispatch(frame);
      if (t === 'chat.end') {
        const lastMsg = this.state.messages[this.state.messages.length - 1];
        if (lastMsg && lastMsg.cards && lastMsg.cards.length > 0 && !lastMsg.autoSpotlighted) {
          lastMsg.autoSpotlighted = true;
          const topCard = lastMsg.cards[0];
          const ui = window.CineSenseUI;
          if (ui && ui.showSpotlight) {
            ui.showSpotlight(topCard, lastMsg.cards, topCard.reason || 'Top match for your search');
          }
        }
      }
    } else if (t === 'ui.action') {
      const runId = frame.payload.run_id;
      const result = await executeAction(frame, { renderCard: (args) => this.dispatch({ type: 'card', runId, card: { ...(args.item || {}), key: args.key, reason: args.reason } }) });
      // Duplicates after a resume are acknowledged again; the server ignores repeats.
      this.client.send('ui.result', { action_id: frame.payload.action_id, ...(result || { ok: true, data: { duplicate: true } }) });
      if (frame.payload.name === 'apply_filters') this.reportState();
    }
    this.client.ack(frame);
  }

  dispatch(ev) {
    this.state = reduce(this.state, ev);
    const persisted = { ...this.state, messages: this.state.messages.slice(-60) };
    save(SS_TRANSCRIPT, persisted);
    this.render();
  }

  // ---------------- render ----------------
  render() {
    const s = this.state;
    this.form.classList.toggle('cs-running', Boolean(s.running));
    this.log.replaceChildren();
    if (!s.messages.length) this.log.append(this.welcome());
    for (const m of s.messages) this.log.append(m.role === 'user' ? el('div', 'cs-msg cs-msg-user', m.text) : this.botMessage(m));
    if (s.lastError) this.log.append(this.errorRow(s.lastError));
    this.scroll();
  }

  welcome() {
    const w = el('div', 'cs-welcome');
    w.append(el('h4', null, 'What are you in the mood for?'),
      el('p', null, 'Describe a vibe and I\'ll find something streaming in India, explain why, and set up the filters for you.'));
    const chips = el('div', 'cs-starters');
    for (const sText of STARTERS) {
      const b = el('button', 'cs-chip-btn', sText);
      b.type = 'button';
      b.addEventListener('click', () => this.sendText(sText));
      chips.append(b);
    }
    w.append(chips);
    return w;
  }

  botMessage(m) {
    const box = el('div', 'cs-msg cs-msg-bot');
    if (m.chips.length) {
      const tools = el('div', 'cs-tools');
      for (const c of m.chips) { const chip = el('span', 'cs-tool', c.label); chip.dataset.phase = c.phase; tools.append(chip); }
      box.append(tools);
    }
    if (m.fallback) box.append(el('span', 'cs-basic', 'Basic mode'));
    const text = m.fallback ? m.text.replace(/^\(I'm in basic mode[^)]*\)\s*/, '') : m.text;
    if (text) box.append(richText(text));
    else if (m.streaming) {
      const typing = el('span', 'cs-typing');
      typing.setAttribute('aria-label', 'Assistant is typing');
      typing.append(el('span'), el('span'), el('span'));
      box.append(typing);
    }
    if (m.cards.length) {
      const cards = el('div', 'cs-cards');
      m.cards.forEach(c => cards.append(this.card(c)));
      box.append(cards);
    }
    if (m.confirm) box.append(this.confirmBox(m.confirm));
    if (m.error) box.append(this.errorRow(m.error));
    return box;
  }

  card(c) {
    const R = window.CineSenseReco;
    const card = el('article', 'cs-card');
    const img = el('img');
    img.src = R ? R.posterUrl(c.poster_path) : '';
    img.alt = '';
    img.loading = 'lazy';
    img.onerror = () => { if (R) img.src = R.FALLBACK_POSTER; };
    const info = el('div');
    info.append(el('div', 'cs-card-title', c.title || c.key));
    const meta = [c.year, c.rating != null ? `⭐ ${Number(c.rating).toFixed(1)}` : null, c.media_type === 'tv' ? 'Series' : c.media_type === 'movie' ? 'Movie' : null].filter(Boolean).join(' · ');
    info.append(el('div', 'cs-card-meta', meta));
    if (c.platforms && c.platforms.length) {
      const pills = el('div', 'cs-pills');
      c.platforms.forEach(p => { const pill = el('span', 'cs-pill', (R && R.PLATFORM_NAMES[p]) || p); if (R) pill.style.borderColor = R.PLATFORM_COLORS[p]; pills.append(pill); });
      info.append(pills);
    }
    const reason = c.reason || (R && c.reasons && c.reasons[0] ? R.reasonText(c.reasons[0]) : '');
    if (reason) info.append(el('div', 'cs-reason', reason));
    const actions = el('div', 'cs-card-actions');
    const btn = (label, fn) => { const b = el('button', 'cs-btn', label); b.type = 'button'; b.addEventListener('click', () => fn(b)); actions.append(b); return b; };
    btn('🎯 Spotlight', () => {
      const ui = window.CineSenseUI;
      if (ui && ui.showSpotlight) {
        ui.showSpotlight(c, [c], c.reason || 'Selected from chat');
      } else if (ui && ui.openDetail) {
        ui.openDetail(c.key);
      }
    });
    btn('Details', () => {
      const ui = window.CineSenseUI;
      if (ui && ui.openDetail) ui.openDetail(c.key);
    });
    btn('+ Interested', (b) => { this.libraryToggle('interested', c); b.classList.add('cs-on'); b.textContent = '★ Interested'; });
    btn('Watched', (b) => { this.libraryToggle('watched', c); b.classList.add('cs-on'); b.textContent = '✓ Watched'; });
    btn('Another one', () => this.sendText(`Another one like ${c.title || 'that'}, please`));
    info.append(actions);
    card.append(img, info);
    return card;
  }

  libraryToggle(which, c) {
    const R = window.CineSenseReco;
    const A = window.UserAdapter;
    const item = R ? R.toLegacyItem({ ...c, platforms: c.platforms || [] }) : { id: Number(c.key.split(':')[1]), type: c.key.split(':')[0], title: c.title };
    if (A) {
      const has = which === 'watched' ? A.isWatched(item.id) : A.isInterested(item.id);
      if (!has) (which === 'watched' ? A.toggleWatched(item) : A.toggleInterested(item));
    } else if (R) {
      R.logInteraction(c.key, which);
    }
  }

  confirmBox(conf) {
    const box = el('div', 'cs-confirm');
    box.append(el('div', null, `${conf.label || 'Confirm'}: ${conf.title || conf.key}?`));
    if (conf.answered === null || conf.answered === undefined) {
      const row = el('div', 'cs-confirm-actions');
      const yes = el('button', 'cs-btn cs-on', 'Yes');
      const no = el('button', 'cs-btn', 'No');
      yes.type = 'button'; no.type = 'button';
      yes.addEventListener('click', () => this.answer(conf.confirm_id, true));
      no.addEventListener('click', () => this.answer(conf.confirm_id, false));
      row.append(yes, no);
      box.append(row);
    } else {
      box.append(el('div', 'cs-card-meta', conf.answered ? 'Confirmed.' : 'Cancelled.'));
    }
    return box;
  }

  answer(confirmId, yes) {
    this.client.send('confirm', { confirm_id: confirmId, yes });
    this.dispatch({ type: 'confirm_answered', confirmId, yes });
  }

  errorRow(err) {
    const row = el('div', 'cs-error', err.message || 'Something went wrong.');
    if (err.retryable && err.code !== 'cancelled') {
      const b = el('button', 'cs-btn', 'Retry');
      b.type = 'button';
      b.addEventListener('click', () => {
        const t = lastUserText(this.state);
        this.state = { ...this.state, lastError: null };
        if (t) { this.dispatch({ type: 'user_send', text: t }); this.client.send('chat.send', { text: t }); }
      });
      row.append(b);
    }
    return row;
  }

  scroll() {
    requestAnimationFrame(() => { this.body.scrollTop = this.body.scrollHeight; });
  }
}

if (!window.__cinesenseChat) {
  const start = () => { window.__cinesenseChat = new ChatWidget(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
}
