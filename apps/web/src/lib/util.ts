import { api, IS_NATIVE } from './connection';
import { timeZone } from './time';

import { t, locale } from '@vault/shared';
const COLORS = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#3b82f6', '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16'];

/**
 * Avatar backgrounds (2.18.2, Q-91): the same hue per user as `COLORS` (live cursors), one or two steps darker so the
 * white initials keep ≥ 4.5:1 (the bright tones reached only 2–4:1).
 */
export const AVATAR_COLORS = ['#dc2626', '#c2410c', '#a16207', '#15803d', '#0f766e', '#2563eb', '#7c3aed', '#db2777', '#0e7490', '#4d7c0f'];

const colorIndex = (id: string) => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % COLORS.length;
};

/** The user's colour for live cursors and presence (bright, on the editor background). */
export function colorFor(id: string): string {
  return COLORS[colorIndex(id)];
}

/** The user's avatar background (white initials on it). */
export function avatarColor(id: string): string {
  return AVATAR_COLORS[colorIndex(id)];
}

/**
 * A label split into plain text and quoted names („…“, “…”, "…") – the form labels are in capitals, the names in them
 * keep their spelling (2.18.2, Q-92). The quotes belong to the name part.
 */
export function quotedParts(text: string): { text: string; name: boolean }[] {
  const parts: { text: string; name: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(/„[^“”]*[“”]|“[^”]*”|"[^"]*"/g)) {
    if (m.index > last) parts.push({ text: text.slice(last, m.index), name: false });
    parts.push({ text: m[0], name: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), name: false });
  return parts;
}

/** Up to two initials: the first letter or digit of the first two words – brackets, quotes and the like never (Q-91). */
export function initials(name: string): string {
  // Marks belong to their letter (Devanagari vowel signs, "é" written as e + accent), apostrophes to the word ("D'Angelo").
  const parts = name.normalize('NFC').split(/[^\p{L}\p{M}\p{N}'’]+/u).filter((p) => /[\p{L}\p{N}]/u.test(p));
  // The first letter or digit of a word with its marks ("रा", not "र" alone).
  const first = (s: string | undefined) => /[\p{L}\p{N}]\p{M}*/u.exec(s ?? '')?.[0] ?? '';
  return ((first(parts[0]) || '?') + first(parts[1])).toUpperCase();
}

const rtfCache = new Map<string, Intl.RelativeTimeFormat>();
const relFormat = () => {
  const l = locale();
  if (!rtfCache.has(l)) rtfCache.set(l, new Intl.RelativeTimeFormat(l, { numeric: 'auto' }));
  return rtfCache.get(l)!;
};

export function relativeTime(iso: string): string {
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  const rtf = relFormat();
  if (abs < 60) return rtf.format(Math.round(diff), 'second');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), 'day');
  return new Date(iso).toLocaleDateString(locale(), { timeZone: timeZone() });
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Opens a URL outside the app (system browser in the native apps). */
export function openExternal(url: string) {
  // Links from notes and AI answers: only web and mail addresses leave the app (no javascript:, file: …).
  if (!/^(https?:|mailto:)/i.test(url.trim())) return;
  const tauri = (window as any).__TAURI_INTERNALS__;
  if (IS_NATIVE && tauri?.invoke) {
    void tauri.invoke('plugin:opener|open_url', { url });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/** Downloads an authenticated API resource as a file. */
export async function download(apiPath: string, fallbackName = 'download') {
  if (IS_NATIVE) {
    // WebViews cannot save blob downloads: hand a one-time ticket URL to the system browser.
    const { url } = await api.request<{ url: string }>('POST', '/downloads', { path: `/api/v1${apiPath}` });
    openExternal(api.baseUrl + url);
    return;
  }
  const { blob, filename } = await api.blob(apiPath);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename ?? fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Apple platform (macOS, iOS, iPadOS): ⌘ instead of Strg. */
export function isMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || navigator.userAgent;
  return /mac|iphone|ipad|ipod|ios/i.test(platform);
}

export function modKey(): string {
  return isMac() ? '⌘' : t('Strg');
}

const MAC_SYMBOLS: Record<string, string> = { ctrl: '⌃', alt: '⌥', shift: '⇧', mod: '⌘', meta: '⌘' };
const MAC_ORDER = ['ctrl', 'alt', 'shift', 'mod', 'meta'];
const PC_NAMES: Record<string, string> = { mod: 'Strg', ctrl: 'Strg', meta: 'Win', alt: 'Alt', shift: 'Umschalt' };
const PC_ORDER = ['mod', 'ctrl', 'meta', 'alt', 'shift'];
const KEY_NAMES: Record<string, [mac: string, pc: string]> = {
  enter: ['↩', 'Enter'],
  escape: ['⎋', 'Esc'],
  backspace: ['⌫', 'Rücktaste'],
  delete: ['⌦', 'Entf'],
  tab: ['⇥', 'Tab'],
  arrowup: ['↑', '↑'],
  arrowdown: ['↓', '↓'],
  arrowleft: ['←', '←'],
  arrowright: ['→', '→'],
  space: ['␣', 'Leertaste'],
};

/**
 * Shows a shortcut like "Mod+Shift+F" in the style of the platform:
 * macOS "⇧⌘F" (symbols, fixed order, no plus), Windows/Linux "Strg+Umschalt+F".
 */
export function formatShortcut(spec: string, mac = isMac()): string {
  const parts = spec.split('+').map((p) => p.trim()).filter(Boolean);
  const key = parts.pop() ?? '';
  const mods = parts.map((p) => p.toLowerCase());
  const named = KEY_NAMES[key.toLowerCase()];
  const keyLabel = named ? (mac ? named[0] : t(named[1])) : key.length === 1 ? key.toUpperCase() : key;
  if (mac) return MAC_ORDER.filter((m) => mods.includes(m)).map((m) => MAC_SYMBOLS[m]).join('') + keyLabel;
  return [...PC_ORDER.filter((m) => mods.includes(m)).map((m) => t(PC_NAMES[m])), keyLabel].join('+');
}

/** Value for aria-keyshortcuts ("Meta+F" on Apple platforms, "Control+F" elsewhere). */
export function ariaShortcut(spec: string, mac = isMac()): string {
  return spec
    .split('+')
    .map((p) => {
      const l = p.trim().toLowerCase();
      if (l === 'mod') return mac ? 'Meta' : 'Control';
      if (l === 'ctrl') return 'Control';
      return l.length === 1 ? p.trim().toUpperCase() : p.trim()[0].toUpperCase() + p.trim().slice(1);
    })
    .join('+');
}

export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function debounce<T extends (...args: any[]) => void>(fn: T, ms: number): T & { cancel(): void } {
  let t: ReturnType<typeof setTimeout> | null = null;
  const d = ((...args: any[]) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  }) as T & { cancel(): void };
  d.cancel = () => t && clearTimeout(t);
  return d;
}
