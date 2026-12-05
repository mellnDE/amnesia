import { z } from 'zod';
import { speakableText } from './ai-live.js';
import { noteTitle } from './paths.js';

/*
 * 2.19 (KI-N): the AI for notes – tags and a title suggested for a note (K5), reading aloud with the voices of the
 * live mode (K8) and the daily review on the start page (K6). Own module: `ai.ts` only imports from here.
 */

/* ---------------- tags and title (K5) ---------------- */

/** Suggestions for a whole note: runs over `/ai/transform` like the text actions, with the note's text. */
export const AI_SUGGEST_ACTIONS = ['tags', 'title'] as const;
export type AiSuggestAction = (typeof AI_SUGGEST_ACTIONS)[number];
/** At most this many tags are offered. */
export const AI_TAG_SUGGESTIONS_MAX = 6;
/** The beginning of the note that goes to the model (about 2 000 words). */
export const AI_SUGGEST_TEXT_MAX = 12_000;
/** The vault's tags given to the model as the preferred choice (most used first). */
export const AI_SUGGEST_VAULT_TAGS_MAX = 300;

/** A suggested tag; `known`: the vault uses it already (in its spelling). */
export interface AiTagSuggestion {
  tag: string;
  known: boolean;
}

/** A tag as Obsidian writes it: without '#', no spaces, letters/digits/_/-/ and at least one character not a digit. */
export function normalizeTag(raw: string): string | null {
  const tag = raw
    .trim()
    .replace(/^[#\s]+/, '')
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_\-/]/gu, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/')
    .slice(0, 60);
  return tag && /[^\d/]/.test(tag) ? tag : null;
}

/**
 * The tags of a model's answer: a list separated by commas or lines (with or without '#', bullets, quotes, a lead-in
 * like "Tags:"). A tag the vault knows takes the vault's spelling; tags the note has already and repeats go.
 */
export function parseTagSuggestions(out: string, vaultTags: string[], noteTags: string[]): AiTagSuggestion[] {
  const known = new Map(vaultTags.map((t) => [t.replace(/^#/, '').toLowerCase(), t.replace(/^#/, '')]));
  const have = new Set(noteTags.map((t) => t.replace(/^#/, '').toLowerCase()));
  const seen = new Set<string>();
  const result: AiTagSuggestion[] = [];
  const text = out.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^\s*(tags?|schlagwörter)\s*:/i, '');
  for (const part of text.split(/[,;\n]|\s(?=#)/)) {
    const raw = part
      .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '')
      .replace(/["'`„“”«»[\]]/g, '')
      .trim();
    // A sentence is no tag ("Hier sind passende Tags").
    if (!raw || raw.split(/\s+/).length > 3) continue;
    const tag = normalizeTag(raw);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key) || have.has(key)) continue;
    seen.add(key);
    const spelled = known.get(key);
    result.push({ tag: spelled ?? tag, known: !!spelled });
    if (result.length >= AI_TAG_SUGGESTIONS_MAX) break;
  }
  return result;
}

/** Characters a note name must not have (file systems, links: [[a#b]], [[a^b]], [[a|b]]). */
const BAD_NAME = /[\\/:*?"<>|#^[\]]/g;

/** The title of a model's answer as a note name: the first line, without quotes, "Titel:", Markdown or a full stop. */
export function cleanTitleSuggestion(out: string): string {
  const line =
    out
      .replace(/<think>[\s\S]*?<\/think>/g, '')
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) ?? '';
  let title = line
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(titel|title|vorschlag)\s*:\s*/i, '')
    // Emphasis, quotes and a full stop around it, in any order ("„Titel“." or "**Titel.**").
    .replace(/^[\s*_"'„“”«».。]+|[\s*_"'„“”«».。,;:–-]+$/g, '')
    .replace(BAD_NAME, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (title.length > 80) {
    const cut = title.slice(0, 80);
    const space = cut.lastIndexOf(' ');
    title = (space > 40 ? cut.slice(0, space) : cut).trim();
  }
  return title;
}

/** A note name the app gives new notes ("Unbenannt", "Unbenannt 3", "Untitled 2"): worth a title suggestion. */
export const isUntitledName = (title: string) => /^(unbenannt|untitled|neue notiz|new note)(\s+\d+)?$/i.test(title.trim());

/* ---------------- reading aloud (K8) ---------------- */

/** Personal setting "Stimme zum Vorlesen": the voices of the live mode (if set up) or the browser's. */
export const READ_ALOUD_VOICES = ['live', 'browser'] as const;
export type ReadAloudVoice = (typeof READ_ALOUD_VOICES)[number];
/** Speeds offered for reading aloud. */
export const READ_ALOUD_RATES = [0.8, 1, 1.25, 1.5] as const;
/** Longest text of one piece sent to the speech output (`POST /ai/speak`). */
export const READ_ALOUD_PIECE_MAX = 600;

/**
 * What of a note or an answer is read: links by their text (`[[Notiz|Alias]]` → "Alias", `[Text](url)` → "Text"),
 * embeds, bare addresses, footnote marks, code and the frontmatter not at all.
 */
export function readAloudText(md: string): string {
  return md
    .replace(/^---\r?\n[\s\S]*?\r?\n---(\r?\n|$)/, '')
    .replace(/```[\s\S]*?(```|$)/g, '\n')
    .replace(/!\[\[[^\]\n]{0,500}\]\]/g, ' ')
    .replace(/\[\[([^\]|\n]{1,500})\|([^\]\n]{1,500})\]\]/g, '$2')
    .replace(/\[\[([^\]\n]{1,500})\]\]/g, (_, target: string) => target.replace(/#\^?/g, ' ').trim())
    .replace(/\[\^[^\]\n]{1,100}\]/g, '')
    .replace(/<https?:\/\/[^>\s]{1,2000}>/g, ' ')
    .replace(/(^|[\s(])(https?:\/\/|www\.)[^\s)]{1,2000}/g, '$1')
    .replace(/%%[\s\S]*?%%/g, ' ')
    .replace(/\$\$[\s\S]*?\$\$/g, ' ');
}

/**
 * Pieces to speak one after the other, like the live mode (sentence by sentence, the first one short so the voice
 * starts at once): Markdown, emojis and links are not read (`speakableText`), every heading, list item or paragraph
 * ends a sentence; pieces collect whole sentences up to `max` characters.
 */
export function readAloudChunks(md: string, opts: { first?: number; max?: number } = {}): string[] {
  const first = opts.first ?? 140;
  const max = Math.min(opts.max ?? 300, READ_ALOUD_PIECE_MAX);
  const sentences: string[] = [];
  for (const block of readAloudText(md).split(/\n/)) {
    const line = speakableText(block);
    if (!line || !/[\p{L}\p{N}]/u.test(line)) continue;
    const ended = /[.?…:;]$/.test(line) ? line : `${line}.`;
    for (const s of ended.split(/(?<=[.?…:;])\s+(?=\S)/)) sentences.push(...splitLong(s.trim(), max));
  }
  const pieces: string[] = [];
  let cur = '';
  for (const s of sentences) {
    const limit = pieces.length === 0 ? first : max;
    if (cur && cur.length + 1 + s.length > limit) {
      pieces.push(cur);
      cur = s;
    } else cur = cur ? `${cur} ${s}` : s;
    // The first piece is a single sentence: the voice starts as soon as it is there.
    if (pieces.length === 0 && cur.length >= Math.min(first, 40)) {
      pieces.push(cur);
      cur = '';
    }
  }
  if (cur) pieces.push(cur);
  return pieces;
}

/** A sentence longer than `max`: cut at a comma or a space before it. */
function splitLong(s: string, max: number): string[] {
  const out: string[] = [];
  let rest = s;
  while (rest.length > max) {
    const part = rest.slice(0, max);
    const at = Math.max(part.lastIndexOf(', '), part.lastIndexOf(' – '));
    const cut = at > max / 3 ? at + 1 : part.lastIndexOf(' ') > max / 3 ? part.lastIndexOf(' ') : max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

export const aiSpeakSchema = z.object({ text: z.string().trim().min(1).max(READ_ALOUD_PIECE_MAX), voice: z.string().max(100).optional() });
export type AiSpeakInput = z.infer<typeof aiSpeakSchema>;

/* ---------------- daily review (K6) ---------------- */

/** Which changes the review sums up: since midnight, or since the start of yesterday. */
export const AI_REVIEW_SINCE = ['today', 'yesterday'] as const;
export type AiReviewSince = (typeof AI_REVIEW_SINCE)[number];
/** At most this many changed notes go to the model (newest first), and this many characters of changes in all. */
export const AI_REVIEW_NOTES_MAX = 25;
export const AI_REVIEW_BUDGET = 14_000;
/** Characters of one note's changes. */
export const AI_REVIEW_NOTE_MAX = 1_600;

export const aiDailyReviewSchema = z.object({
  since: z.enum(AI_REVIEW_SINCE).default('today'),
  /** The browser's time zone when the personal setting is "auto". */
  timeZone: z.string().max(64).optional(),
  /** Language of the review (the interface's). */
  language: z.enum(['de', 'en']).optional(),
});
export type AiDailyReviewInput = z.infer<typeof aiDailyReviewSchema>;

/** A line of the review: what changed in a note (linked), or a sentence without a note. */
export interface AiReviewItem {
  note: { vaultId: string; vaultName: string; path: string; title: string } | null;
  text: string;
}

export interface AiDailyReviewDTO {
  /** The day (YYYY-MM-DD in the user's time zone) and the range it covers. */
  day: string;
  since: AiReviewSince;
  items: AiReviewItem[];
  /** Notes changed in the range (readable ones) and protected ones left out (counted, never read). */
  changed: number;
  protected: number;
  model: string;
  createdAt: string;
}

/**
 * A line of the review as plain text: no links, pictures, embeds or HTML – a picture or link to an address the model
 * wrote could carry note contents out when the section is shown in a note (K2 of the 2.19 review).
 */
export function plainReviewText(line: string): string {
  return line
    .replace(/!\[[^\]\n]{0,1000}\]\([^)\n]{0,2000}\)?/g, ' ')
    .replace(/!\[\[[^\]\n]{0,1000}\]\]/g, ' ')
    .replace(/\[([^\]\n]{1,1000})\]\([^)\n]{0,2000}\)?/g, '$1')
    .replace(/\[\[([^\]|\n]{1,300})\|([^\]\n]{1,300})\]\]/g, '$2')
    .replace(/\[\[([^\]\n]{1,300})\]\]/g, '$1')
    .replace(/<\/?[a-zA-Z!][^>\n]{0,1000}>?/g, ' ')
    .replace(/(^|[\s(])(https?:\/\/|www\.)[^\s)]{1,2000}/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/[<>]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** GET /ai/daily-review: the stored review of the day (or none) and whether notes changed since it was made. */
export interface AiDailyReviewState {
  review: AiDailyReviewDTO | null;
  /** Notes changed in the range now (without protected ones), protected ones. */
  changed: number;
  protected: number;
  /** The stored review does not cover the latest changes. */
  stale: boolean;
}

/** The day and its start (ms) in a time zone; `daysBack` 1 = the start of yesterday. */
export function dayStartIn(timeZone: string | undefined, now: number, daysBack = 0): { day: string; start: number } {
  const zone = (() => {
    try {
      if (timeZone && timeZone !== 'auto') return new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone;
    } catch {
      /* unknown zone: UTC */
    }
    return 'UTC';
  })();
  const parts = (at: number) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
        .formatToParts(at)
        .map((x) => [x.type, x.value]),
    );
    return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
  };
  const offsetAt = (at: number) => {
    const p = parts(at);
    return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(at / 1000) * 1000;
  };
  const today = parts(now);
  const day = `${today.y}-${String(today.m).padStart(2, '0')}-${String(today.d).padStart(2, '0')}`;
  const midnightUtc = Date.UTC(today.y, today.m - 1, today.d - daysBack);
  // The offset at that midnight (a day with a change of summer time has another one than now).
  let start = midnightUtc - offsetAt(now);
  start = midnightUtc - offsetAt(start);
  return { day, start };
}

/**
 * What changed in a note, line by line (set comparison; enough for a summary and linear): lines that are new and lines
 * that are gone, the new ones first, within `max` characters.
 */
export function noteChanges(before: string | null, after: string, max = AI_REVIEW_NOTE_MAX): string {
  const clip = (s: string) => (s.length > max ? `${s.slice(0, max)} …` : s);
  const body = (s: string) => s.replace(/^---\r?\n[\s\S]*?\r?\n---(\r?\n|$)/, '');
  if (before === null) return clip(body(after).trim());
  const was = new Set(before.split('\n').map((l) => l.trim()));
  const now = new Set(after.split('\n').map((l) => l.trim()));
  const added = [...now].filter((l) => l && !was.has(l));
  const removed = [...was].filter((l) => l && !now.has(l));
  const out = [...added.map((l) => `+ ${l}`), ...removed.map((l) => `- ${l}`)].join('\n');
  return clip(out);
}

/**
 * The lines of the model's review: `- [[Titel]]: was neu ist`. A link names one of the notes given (by title,
 * case-insensitive; a title twice in different vaults takes them in order); other lines stay text without a note.
 */
export function parseReviewItems(out: string, notes: { vaultId: string; vaultName: string; path: string; title: string }[]): AiReviewItem[] {
  const used = new Set<string>();
  const items: AiReviewItem[] = [];
  const text = out.replace(/<think>[\s\S]*?<\/think>/g, '');
  for (const raw of text.split('\n')) {
    let line = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim();
    if (!line || /^#{1,6}\s/.test(line)) continue;
    let note: AiReviewItem['note'] = null;
    const link = /\[\[([^\]|#\n]{1,300})(?:[#|][^\]\n]*)?\]\]/.exec(line);
    if (link) {
      const want = link[1].trim().replace(/\.md$/i, '').toLowerCase();
      const fits = (n: (typeof notes)[number]) => n.title.toLowerCase() === want || n.path.replace(/\.md$/i, '').toLowerCase() === want;
      const hit = notes.find((n) => fits(n) && !used.has(`${n.vaultId}:${n.path}`)) ?? notes.find(fits);
      if (hit) {
        used.add(`${hit.vaultId}:${hit.path}`);
        note = hit;
        // The link at the start is the item's link; the rest is what changed.
        if (line.startsWith(link[0])) line = line.slice(link[0].length).replace(/^\s*(?:[:–—-]|\*\*:?\*\*)\s*/, '');
      }
    }
    line = plainReviewText(line);
    // A lead-in ("Hier ist dein Rückblick:") is no item.
    if (!note && (!line || /:$/.test(line))) continue;
    items.push({ note, text: line });
    if (items.length >= 40) break;
  }
  return items;
}

/* ---------------- the review in a daily note (K6) ---------------- */

/** Headings the section is found by (both languages: a note keeps its section when the language changes). */
export const REVIEW_HEADINGS = { de: 'Tagesrückblick (KI)', en: 'Daily review (AI)' } as const;

/**
 * The review as a Markdown section for a note of `vaultId`: notes of that vault as [[links]] (the path when the name
 * is not unique in the vault, like Obsidian's shortest link), notes of other vaults as text with the vault; every
 * text as plain text (`plainReviewText`).
 */
export function reviewSection(review: Pick<AiDailyReviewDTO, 'items'>, vaultId: string, paths: string[], heading: string): string {
  const titles = new Map<string, number>();
  for (const p of paths) if (p.toLowerCase().endsWith('.md')) titles.set(noteTitle(p).toLowerCase(), (titles.get(noteTitle(p).toLowerCase()) ?? 0) + 1);
  const safe = (s: string) => plainReviewText(s).replace(/[[\]|]/g, ' ').trim();
  const lines = review.items.map((item) => {
    const text = plainReviewText(item.text);
    const n = item.note;
    if (!n) return `- ${text}`;
    const name =
      n.vaultId !== vaultId ? `${safe(n.title)} (${safe(n.vaultName)})` : (titles.get(n.title.toLowerCase()) ?? 0) > 1 ? `[[${n.path.replace(/\.md$/i, '')}|${safe(n.title)}]]` : `[[${n.title}]]`;
    return text ? `- ${name}: ${text}` : `- ${name}`;
  });
  return `## ${heading}\n\n${lines.join('\n')}\n`;
}

/**
 * Where the section goes in a note's text (computed on the live text when it is applied): an earlier review section
 * (`reviewSectionRange`: only what the review wrote, text below it stays) is replaced, else it goes at the end after
 * a blank line.
 */
export function reviewSectionEdit(content: string, section: string): { from: number; to: number; insert: string } {
  const found = reviewSectionRange(content);
  // Without trailing blank lines (an empty review grew by two on every insert).
  const body = section.replace(/\s+$/, '');
  if (found) {
    // Text right below the old section keeps a blank line to the new one.
    const next = content.slice(found.to, content.indexOf('\n', found.to) < 0 ? content.length : content.indexOf('\n', found.to));
    return { from: found.from, to: found.to, insert: next.trim() ? `${body}\n\n` : `${body}\n` };
  }
  const trimmed = content.replace(/\s+$/, '');
  return { from: trimmed.length, to: content.length, insert: trimmed ? `\n\n${body}\n` : `${body}\n` };
}

/**
 * Where an earlier review section is in a note's text, or null: in the format `reviewSection` writes – its heading
 * (outside code blocks), blank lines, the `- ` lines right after (B-6 M1 of 2.19.1: up to the next heading took
 * along what the user wrote below the section; a second "In Tagesnotiz" deleted it). Lines may end in CRLF.
 */
function reviewSectionRange(content: string): { from: number; to: number } | null {
  const lines = content.split('\n').map((l) => l.replace(/\r$/, ''));
  const starts: number[] = [];
  let at = 0;
  for (const l of content.split('\n')) {
    starts.push(at);
    at += l.length + 1;
  }
  const headings = Object.values(REVIEW_HEADINGS) as string[];
  let fence: string | null = null;
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i]);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && !lines[i].trim().slice(f[1].length).trim()) fence = null;
      continue;
    }
    if (fence) continue;
    const m = /^##[ \t]+(.*)$/.exec(lines[i]);
    if (m && headings.includes(m[1].trim())) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  // The heading, then blank lines and the list (with indented lines in it: a sub-item the user added); it ends after
  // the list's last line. Without a list (an empty review) it takes the blank lines below the heading.
  let last = start;
  let i = start + 1;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i < lines.length && /^- /.test(lines[i])) {
    while (i < lines.length && (/^- /.test(lines[i]) || /^[ \t]+\S/.test(lines[i]))) last = i++;
  } else last = i - 1;
  return { from: starts[start], to: last + 1 < lines.length ? starts[last + 1] : content.length };
}

/**
 * The note's text without its review section (B-6, 2.19.1): what the review itself wrote is no change of the note –
 * neither counted nor sent to the model again.
 */
export function withoutReviewSection(content: string): string {
  const found = reviewSectionRange(content);
  return found ? content.slice(0, found.from) + content.slice(found.to) : content;
}

/** The note's text with the section (`reviewSectionEdit` applied). */
export function withReviewSection(content: string, section: string): string {
  const e = reviewSectionEdit(content, section);
  return content.slice(0, e.from) + e.insert + content.slice(e.to);
}

export const aiReviewInsertSchema = z.object({
  vaultId: z.string().min(1).max(64),
  /** Today's daily note of the vault (its name follows the vault's format, made by the client). */
  path: z.string().min(1).max(1000),
  since: z.enum(AI_REVIEW_SINCE).default('today'),
  timeZone: z.string().max(64).optional(),
  language: z.enum(['de', 'en']).optional(),
  /** The text of a new daily note (its template or date heading) when it does not exist yet. */
  create: z.string().max(200_000).optional(),
});
export type AiReviewInsertInput = z.infer<typeof aiReviewInsertSchema>;
