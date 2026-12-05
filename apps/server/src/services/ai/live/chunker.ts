import { openToneTag, speakableText } from '@vault/shared';

/**
 * Cuts the streamed text of an answer into pieces that are spoken one after the other. The first piece is cut
 * early (also at a comma) so speech starts soon; later pieces are whole sentences. Code blocks are not spoken.
 */
export class SentenceChunker {
  private buf = '';
  /** Inside a code fence: its fence (``` / ~~~ run) and whether it is a view/mini app (null: info line not read yet). */
  private code: { fence: string; view: boolean | null } | null = null;
  private emitted = 0;

  constructor(private readonly opts = { firstMin: 18, firstComma: 24, min: 50, max: 240 }) {}

  /** New text; returns the pieces that are complete. */
  push(delta: string): string[] {
    this.buf += delta;
    const out: string[] = [];
    for (;;) {
      const piece = this.next(false);
      if (piece === null) break;
      if (piece) out.push(piece);
    }
    return out;
  }

  /** End of the answer: the rest. */
  flush(): string[] {
    const out: string[] = [];
    for (;;) {
      const piece = this.next(true);
      if (piece === null) break;
      if (piece) out.push(piece);
    }
    return out;
  }

  private next(final: boolean): string | null {
    // Code fences: everything inside is skipped (a short note instead of reading code aloud).
    if (this.code) return this.skipCode(final);
    const fence = this.buf.indexOf('```');
    // Views and mini apps (2.20) may also be fenced with ~~~.
    const tilde = /(^|\n)[ \t]{0,3}(~{3,})[ \t]*vault-(?:ui|app)\b/i.exec(this.buf);
    const at = tilde && (fence < 0 || tilde.index + tilde[1].length < fence) ? tilde.index + tilde[1].length : fence;
    if (at >= 0) {
      const run = tilde && at !== fence ? tilde[2] : /^`+/.exec(this.buf.slice(at))![0];
      const before = this.buf.slice(0, at);
      this.buf = this.buf.slice(at + run.length);
      this.code = { fence: run, view: run[0] === '~' ? true : null };
      return this.spoken(before);
    }
    const cut = this.cutAt(final);
    if (cut < 0) return null;
    const piece = this.buf.slice(0, cut);
    this.buf = this.buf.slice(cut);
    return this.spoken(piece);
  }

  /** In a code fence: drop it up to its end (null: wait for more). */
  private skipCode(final: boolean): string | null {
    const code = this.code!;
    if (code.view === null) {
      const nl = this.buf.indexOf('\n');
      const info = nl < 0 ? this.buf : this.buf.slice(0, nl);
      // ```code``` on one line, or a fence that is no view: as before, up to the next ```.
      if (info.includes('```') || (nl >= 0 && !/^[ \t]*vault-(?:ui|app)\b/i.test(info))) code.view = false;
      else if (nl >= 0) code.view = true;
      else {
        if (final) this.drop();
        return null;
      }
    }
    if (!code.view) {
      const fence = this.buf.indexOf('```');
      if (fence < 0) {
        if (final) this.drop();
        return null;
      }
      this.buf = this.buf.slice(fence + 3).replace(/^[^\n]*\n?/, '');
      this.code = null;
      return '';
    }
    // A view ends only at a fence of its own on a line of its own (JSON strings or scripts may hold ```).
    const ch = code.fence[0] === '~' ? '~' : '`';
    const close = new RegExp(`\\n[ \\t]{0,3}${ch}{${code.fence.length},}[ \\t]*(?:\\n|$)`).exec(this.buf);
    if (!close || (!final && !close[0].endsWith('\n'))) {
      if (final) this.drop();
      // Nothing of it is spoken: keep only the last line (where the closing fence may begin).
      else this.buf = this.buf.slice(Math.max(0, this.buf.lastIndexOf('\n')));
      return null;
    }
    this.buf = this.buf.slice(close.index + close[0].length);
    this.code = null;
    return '';
  }

  private drop() {
    this.buf = '';
    this.code = null;
  }

  private spoken(raw: string): string {
    const text = speakableText(raw);
    if (text) this.emitted++;
    return text;
  }

  /** End of the next piece in `buf`, or -1 (wait for more). */
  private cutAt(final: boolean): number {
    const b = this.buf;
    if (!b.trim()) {
      if (final) this.buf = '';
      return -1;
    }
    const first = this.emitted === 0;
    const min = first ? this.opts.firstMin : this.opts.min;
    // A paragraph ends a piece.
    const para = b.indexOf('\n\n');
    if (para >= 0 && b.slice(0, para).trim().length > 0) return para + 2;
    let m: RegExpExecArray | null;
    // The first piece: also at a comma, so speech starts soon (whichever comes first).
    let early = -1;
    if (first) {
      const comma = /[,;:–—](?=\s)/g;
      while ((m = comma.exec(b)))
        if (m.index + 1 >= this.opts.firstComma) {
          early = m.index + 1;
          break;
        }
    }
    // A sentence end after enough text (not an abbreviation or a number like "3.5").
    const re = /[.!?…]+["“”'»)]*(?=\s)/g;
    while ((m = re.exec(b))) {
      const end = m.index + m[0].length;
      if (end < min) continue;
      if (early >= 0 && early < end) return early;
      const word = b.slice(0, m.index).split(/\s/).pop() ?? '';
      if (/^(z|d|u|s|bzw|ca|vgl|usw|etc|evtl|ggf|inkl|Dr|Prof|Hr|Fr|Nr|Str|bspw|zB|Mio|Mrd|Jh|e\.g|i\.e|vs|Mr|Mrs|Ms)$/i.test(word.replace(/\.$/, '')) || /\d$/.test(word)) continue;
      return end;
    }
    // A line break (list items).
    const line = b.indexOf('\n');
    if (line >= min && (early < 0 || line < early)) return line + 1;
    if (early >= 0) return early;
    // Too long: cut at the last space.
    if (b.length > this.opts.max) {
      const sp = b.lastIndexOf(' ', this.opts.max);
      return sp > min ? sp + 1 : this.opts.max;
    }
    return final ? b.length : -1;
  }
}

/**
 * The text that was heard of an answer: the pieces played completely plus the share of the piece playing when
 * the user interrupted (by time, cut at a word).
 */
export function heardText(pieces: { text: string; ms: number }[], playedSeq: number, playedMs: number): string {
  const done = pieces.slice(0, Math.max(0, playedSeq)).map((p) => p.text);
  const cur = pieces[playedSeq];
  if (cur && playedMs > 0) {
    const share = cur.ms > 0 ? Math.min(1, playedMs / cur.ms) : 0;
    const words = cur.text.split(/\s+/);
    const n = Math.floor(words.length * share);
    if (n > 0) done.push(words.slice(0, n).join(' '));
  }
  return done.join(' ').trim();
}

/**
 * Holds back the start of a streamed answer until its `<ton>…</ton>` (the tone the model chose for its voice) is
 * complete or clearly absent; passes everything else through. `tone` is set once the tag is read.
 */
const HELD_TAGS = ['ton', 'stimme', 'erkennung', 'kamerabild', 'ansicht'];

/** Where an unfinished `<ton>`/`<stimme>`… starts at the end of the text (-1: none). */
function held(t: string): number {
  const low = t.toLowerCase();
  // Inside one that has not ended yet.
  let at = -1;
  for (const tag of HELD_TAGS) {
    const open = low.search(new RegExp(`<${tag}(?=[\\s>]|$)(?![\\s\\S]*</${tag}>)`));
    if (open >= 0 && (at < 0 || open < at)) at = open;
  }
  if (at >= 0) return at;
  // "<", "<st": maybe the start of one.
  const last = /<([a-zäöü]*)$/.exec(low);
  return last && HELD_TAGS.some((tag) => tag.startsWith(last[1])) ? last.index : -1;
}

export class ToneFilter {
  tone: string | null = null;
  private head = '';
  private decided = false;
  /** Later text that may be the start of another `<ton>` (after a tool call or a nudge the model starts anew; L-20). */
  private tail = '';

  push(delta: string): string {
    if (this.decided) return this.strip(delta);
    this.head += delta;
    const t = this.head.trimStart();
    const start = t.slice(0, 5).toLowerCase();
    if (!'<ton>'.startsWith(start)) return this.release(this.head);
    if (t.length < 5) return '';
    const end = t.toLowerCase().indexOf('</ton>');
    if (end < 0) return t.length < 200 ? '' : this.release(this.head);
    this.tone = t.slice(5, end).replace(/\s+/g, ' ').trim().slice(0, 120) || null;
    return this.release(t.slice(end + 6).replace(/^\s+/, ''));
  }

  /**
   * End of the answer: what is still held back. An unfinished `<ton>` is dropped (L-56) – unless the model forgot to
   * close it before whole sentences, then those are spoken without the tag and its tone words (never the tone
   * itself). Any other unfinished tag (`<stimme` …, or just "<") is dropped too, as speakableText would.
   */
  flush(): string {
    const rest = (this.decided ? this.tail : this.head).trimStart();
    this.tail = '';
    this.head = '';
    this.decided = true;
    return openToneTag(rest)?.text ?? '';
  }

  private release(text: string): string {
    this.decided = true;
    this.head = '';
    return this.strip(text);
  }

  /**
   * Takes out a later `<ton>…</ton>` and hints of the question a model repeats (`<stimme>…</stimme>`, beta.5), also
   * split over deltas; text that may start one waits.
   */
  private strip(delta: string): string {
    let t = (this.tail + delta).replace(/<ton>[\s\S]*?<\/ton>\s*/gi, '').replace(/<(stimme|erkennung|kamerabild|ansicht)\b[^>]*>[\s\S]*?<\/\1>\s*/gi, '');
    this.tail = '';
    const open = held(t);
    if (open >= 0 && t.length - open < 400) {
      this.tail = t.slice(open);
      t = t.slice(0, open);
    }
    return t;
  }
}
