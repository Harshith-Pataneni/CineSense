// Grounding enforcement: the agent may only mention titles a tool returned this turn.
//
// The prompt asks the model to bold every title (**Title**). This filter sits on the
// streamed text: ordinary text passes straight through, a bold span is held back until
// it closes, then checked against the retrieved titles. Ungrounded spans are dropped
// (replaced by a neutral phrase) and recorded as violations. Streaming stays real-time
// except for the few characters inside an open bold span.

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/\(\d{4}\)/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isGrounded(span, titles) {
  const n = norm(span);
  if (!n) return true;
  for (const t of titles) {
    const tn = norm(t);
    if (!tn) continue;
    if (n === tn || n.startsWith(tn) || tn.startsWith(n)) return true;
  }
  return false;
}

// Bold text that is clearly not a title (emphasis like **really**) is allowed.
function looksLikeTitle(span) {
  const words = span.trim().split(/\s+/);
  if (!words[0]) return false;
  const capitalized = words.filter(w => /^[A-Z0-9]/.test(w)).length;
  return capitalized >= Math.ceil(words.length / 2);
}

class GroundingFilter {
  constructor(getTitles, emit) {
    this.getTitles = getTitles;  // () => iterable of retrieved titles
    this.emit = emit;            // (text) => void
    this.buf = '';
    this.inBold = false;
    this.violations = [];
  }

  push(delta) {
    this.buf += delta;
    let out = '';
    for (;;) {
      const i = this.buf.indexOf('**');
      if (i < 0) {
        if (this.inBold) break;
        // Keep a trailing "*" in case it is the first half of "**".
        const keep = this.buf.endsWith('*') ? 1 : 0;
        out += this.buf.slice(0, this.buf.length - keep);
        this.buf = this.buf.slice(this.buf.length - keep);
        break;
      }
      if (!this.inBold) {
        out += this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 2);
        this.inBold = true;
      } else {
        const span = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 2);
        this.inBold = false;
        out += this.check(span);
      }
    }
    if (out) this.emit(out);
  }

  check(span) {
    if (!looksLikeTitle(span) || isGrounded(span, this.getTitles())) return `**${span}**`;
    this.violations.push({ type: 'text', span });
    return 'another title';
  }

  end() {
    let out = this.buf;
    if (this.inBold) out = this.check(this.buf);  // unclosed bold at end of stream
    this.buf = '';
    this.inBold = false;
    if (out) this.emit(out);
  }
}

module.exports = { GroundingFilter, isGrounded, norm, looksLikeTitle };
