import { UI_FENCE, UI_LIMITS } from '@vault/shared';

/**
 * Views in notes (2.20, extra 1): the state of a ```vault-ui block is kept in its own JSON as `"state"`. Only that value
 * is replaced (compact JSON), the rest of the block keeps its formatting, so the note stays a normal code block for
 * Obsidian and an edit by someone else elsewhere in the block survives.
 */

export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

/** Opening fence of a view block on a line: any indentation (lists), no quote marks. */
const OPEN = /^[ \t]*(`{3,}|~{3,})[ \t]*([^\s`]+)[ \t]*\r?$/;

/** Offsets of the body of the fenced block that opens on `line` (0-based), or null (no such block, not closed). */
export function fencedBodyAt(text: string, line: number, lang = UI_FENCE): { from: number; to: number } | null {
  if (line < 0) return null;
  let pos = 0;
  for (let i = 0; i < line; i++) {
    const nl = text.indexOf('\n', pos);
    if (nl < 0) return null;
    pos = nl + 1;
  }
  const lineEnd = text.indexOf('\n', pos);
  if (lineEnd < 0) return null;
  const m = OPEN.exec(text.slice(pos, lineEnd));
  if (!m || m[2].toLowerCase() !== lang) return null;
  const close = new RegExp(`^[ \\t]*${m[1][0] === '`' ? '`' : '~'}{${m[1].length},}[ \\t]*\\r?$`);
  const from = lineEnd + 1;
  let at = from;
  while (at <= text.length) {
    const nl = text.indexOf('\n', at);
    const end = nl < 0 ? text.length : nl;
    if (close.test(text.slice(at, end))) return { from, to: Math.max(from, at - 1) };
    if (nl < 0) return null;
    at = nl + 1;
  }
  return null;
}

const WS = /\s/;

/** End of the JSON value starting at `i` (strings and nesting respected), or -1. */
function valueEnd(s: string, i: number): number {
  const c = s[i];
  if (c === '"') {
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === '"') return j + 1;
    }
    return -1;
  }
  if (c === '{' || c === '[') {
    let depth = 0;
    for (let j = i; j < s.length; j++) {
      const d = s[j];
      if (d === '"') {
        const e = valueEnd(s, j);
        if (e < 0) return -1;
        j = e - 1;
      } else if (d === '{' || d === '[') depth++;
      else if (d === '}' || d === ']') {
        if (--depth === 0) return j + 1;
      }
    }
    return -1;
  }
  let j = i;
  while (j < s.length && !/[\s,}\]]/.test(s[j])) j++;
  return j > i ? j : -1;
}

/**
 * Where the top-level object of `json` keeps "state": the value's range, or where a new member goes. Null when the
 * text is no object (an array of components, broken JSON while someone types).
 */
function stateSlot(json: string): { from: number; to: number } | { insertAt: number; empty: boolean; indent: string | null } | null {
  let i = 0;
  const skip = () => {
    while (i < json.length && WS.test(json[i])) i++;
  };
  skip();
  if (json[i] !== '{') return null;
  const open = i;
  i++;
  skip();
  if (json[i] === '}') return { insertAt: open + 1, empty: true, indent: null };
  let firstKey = -1;
  for (;;) {
    skip();
    if (json[i] === '}') break;
    if (json[i] !== '"') return null;
    const keyEnd = valueEnd(json, i);
    if (keyEnd < 0) return null;
    if (firstKey < 0) firstKey = i;
    let key: unknown;
    try {
      key = JSON.parse(json.slice(i, keyEnd));
    } catch {
      return null;
    }
    i = keyEnd;
    skip();
    if (json[i] !== ':') return null;
    i++;
    skip();
    const end = valueEnd(json, i);
    if (end < 0) return null;
    if (key === 'state') return { from: i, to: end };
    i = end;
    skip();
    if (json[i] === ',') {
      i++;
      continue;
    }
    if (json[i] === '}') break;
    return null;
  }
  // Indentation of the first member when it starts a line of its own.
  const lineStart = json.lastIndexOf('\n', firstKey - 1);
  const lead = lineStart >= open ? json.slice(lineStart + 1, firstKey) : null;
  return { insertAt: open + 1, empty: false, indent: lead !== null && /^[ \t]*$/.test(lead) ? lead : null };
}

/** Whether `json` is an object as the view parser reads it (trailing commas allowed outside strings). */
function parsesAsObject(json: string): boolean {
  const ok = (s: string) => {
    try {
      const v: unknown = JSON.parse(s);
      return !!v && typeof v === 'object' && !Array.isArray(v);
    } catch {
      return null;
    }
  };
  const first = ok(json);
  if (first !== null) return first;
  let out = '';
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (c === '"') {
      const e = valueEnd(json, i);
      if (e < 0) return false;
      out += json.slice(i, e);
      i = e - 1;
    } else if (c !== ',' || !/^\s*[\]}]/.test(json.slice(i + 1))) out += c;
  }
  return ok(out) ?? false;
}

/**
 * The edit that keeps `state` in the ```vault-ui block opening on `line` (0-based) of `text`: replaces the value of
 * "state" (or adds the member). Null when there is nothing to do or it cannot be done safely (no such block, the JSON
 * is broken or no object, the state too large).
 */
export function viewStateEdit(text: string, line: number, state: Record<string, unknown>): TextEdit | null {
  const body = fencedBodyAt(text, line);
  if (!body) return null;
  const json = text.slice(body.from, body.to);
  let value: string;
  try {
    value = JSON.stringify(state);
  } catch {
    return null;
  }
  if (!value || value.length > UI_LIMITS.state) return null;
  if (!parsesAsObject(json)) return null;
  const slot = stateSlot(json);
  if (!slot) return null;
  if ('from' in slot) {
    if (json.slice(slot.from, slot.to) === value) return null;
    return { from: body.from + slot.from, to: body.from + slot.to, insert: value };
  }
  const member = `"state": ${value}`;
  const nl = json.includes('\r\n') ? '\r\n' : '\n';
  const insert = slot.empty ? member : slot.indent !== null ? `${nl}${slot.indent}${member},` : `${member}, `;
  return { from: body.from + slot.insertAt, to: body.from + slot.insertAt, insert };
}

/** `text` with the edit applied (tests, server-side callers). */
export const applyTextEdit = (text: string, e: TextEdit) => text.slice(0, e.from) + e.insert + text.slice(e.to);
