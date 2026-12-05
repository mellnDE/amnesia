import { formatShortcut, isMac } from './util';
import { settingsNow, useSettings } from './settings';
import { IS_NATIVE } from './connection';

/**
 * Keyboard shortcuts as specs like "Mod+Shift+K" (Mod = ⌘ on macOS, Strg elsewhere).
 * Used for app commands, editor commands and the shortcut recorder in the settings.
 */

/**
 * Physical key → character of the user's keyboard layout (Chromium: `navigator.keyboard.getLayoutMap()`),
 * loaded once. Only needed when a modifier (Alt/Option on macOS) turns `e.key` into a special character.
 */
let layoutMap: Map<string, string> | null = null;
export function setKeyboardLayout(map: Map<string, string> | null) {
  layoutMap = map;
}
if (typeof navigator !== 'undefined') {
  const kb = (navigator as Navigator & { keyboard?: { getLayoutMap?: () => Promise<Map<string, string>> } }).keyboard;
  kb?.getLayoutMap?.()
    .then((m) => setKeyboardLayout(new Map(m)))
    .catch(() => undefined);
}

/** Key of an event as used in specs (letters upper case, digits, named keys). */
function keyOf(e: KeyboardEvent): string {
  const k = e.key;
  // The character of the layout (QWERTZ: the key labelled Z gives "Z", not its QWERTY position "Y") – like CodeMirror.
  if (/^[a-zA-Z0-9]$/.test(k)) return k.toUpperCase();
  // With Alt (macOS) or Shift on a digit e.key is a special character: map the physical key through the layout.
  if (/^(Key[A-Z]|Digit\d)$/.test(e.code)) {
    const c = layoutMap?.get(e.code);
    if (c && /^[a-zA-Z0-9]$/.test(c)) return c.toUpperCase();
    return e.code.startsWith('Key') ? e.code.slice(3) : e.code.slice(5);
  }
  if (k.length === 1) return k.toUpperCase();
  return k;
}

/** A printable character that is not the key's own letter/digit of the layout: AltGr typed it (Q-20 review). */
function typedWithAltGr(e: KeyboardEvent): boolean {
  const k = e.key;
  if (k.length !== 1 || /^[a-zA-Z0-9]$/.test(k)) return false;
  const own = layoutMap?.get(e.code);
  if (own && own.toLowerCase() === k.toLowerCase()) return false;
  // Not getModifierState('AltGraph'): Chrome on Windows reports it for left Ctrl+left Alt as well on AltGr layouts
  // (German), which would silence every Ctrl+Alt shortcut. When AltGr types a character, e.key is that character.
  return true;
}

/**
 * Spec of a key event, or null for a bare modifier / key without modifier (except F-keys). With `bare` (shortcuts
 * of a view without text input, like the vault graph) a key alone counts too, the space bar as "Space".
 */
export function eventToSpec(e: KeyboardEvent, mac = isMac(), bare = false): string | null {
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Dead', 'Unidentified'].includes(e.key)) return null;
  // Windows/Linux: AltGr arrives as Ctrl+Alt. A character typed with it (Polish AltGr+N = ń, Hungarian AltGr+W = |)
  // is text, not a shortcut. Plain Ctrl+Alt+letter gives the letter itself (or the layout's letter for that key).
  if (!mac && e.ctrlKey && e.altKey && typedWithAltGr(e)) return null;
  const parts: string[] = [];
  const mod = mac ? e.metaKey : e.ctrlKey;
  if (mod) parts.push('Mod');
  if (mac && e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  const key = keyOf(e) === ' ' && bare ? 'Space' : keyOf(e);
  if (!parts.length && !bare && !/^F\d{1,2}$/.test(key)) return null;
  if (key === '+' || key === ' ') return null;
  return [...parts, key].join('+');
}

/** Normalized spec (same order of modifiers, upper-case letter) for comparing. */
export function normalizeSpec(spec: string): string {
  const parts = spec.split('+').filter(Boolean);
  const key = parts.pop() ?? '';
  const order = ['Mod', 'Ctrl', 'Alt', 'Shift'];
  const mods = order.filter((m) => parts.includes(m));
  return [...mods, key.length === 1 ? key.toUpperCase() : key].join('+');
}

export function matchesSpec(e: KeyboardEvent, spec: string, mac = isMac(), bare = false): boolean {
  const s = eventToSpec(e, mac, bare);
  return !!s && normalizeSpec(s) === normalizeSpec(spec);
}

/** Effective shortcut of a command: the user's override (null = none) or the default. */
export function effectiveHotkey(id: string, fallback: string | undefined, overrides: Record<string, string | null>): string | null {
  if (id in overrides) return overrides[id] || null;
  return fallback || null;
}

/**
 * Keys the browser keeps for itself (2.18.2, Q-20): Chrome, Edge, Firefox and Safari never hand them to the page
 * (new window, new/closed tab, close tab/window, quit; on macOS also ⌥⌘←/→ = previous/next browser tab, and Safari
 * ⌥⌘W = close the other tabs).
 */
export function browserReserved(mac = isMac()): string[] {
  const keys = ['Mod+N', 'Mod+Shift+N', 'Mod+T', 'Mod+Shift+T', 'Mod+W', 'Mod+Shift+W', 'Mod+Q', 'Mod+Tab', 'Mod+Shift+Tab', 'Mod+PageUp', 'Mod+PageDown'];
  return (mac ? [...keys, 'Mod+Alt+ArrowLeft', 'Mod+Alt+ArrowRight', 'Mod+Alt+W'] : keys).map(normalizeSpec);
}

/**
 * Defaults that depend on where the app runs (2.18.2, Q-20). In the native app (Tauri) like Obsidian: ⌘N, ⌘W, ⇧⌘T,
 * ⌥⌘←/→. In the browser those never reach the page (browserReserved), so there:
 * - Neue Notiz ⌥⌘N / Strg+Alt+N: used by no browser and no desktop (macOS, Windows, GNOME, KDE).
 * - Tab schließen: macOS ⌃⌘W (Safari takes ⌥⌘W for "close other tabs"), elsewhere Strg+Alt+W.
 * - Tab wiederherstellen ⌥⇧⌘T / Strg+Alt+Umschalt+T (Strg+Alt+T opens a terminal on Ubuntu/GNOME).
 * - Zurück/Vor: macOS ⌃⌘←/→ (⌥⌘←/→ switch browser tabs); elsewhere Alt+←/→, the browser's own back keys
 *   (Strg+Alt+←/→ switch workspaces on GNOME and rotate the screen with some Windows graphics drivers). In the editor
 *   Alt+←/→ keep moving the cursor (CodeMirror handles them first), see useShortcuts.
 * Shortcuts the user set stay as they are (settings.hotkeys); only the defaults differ.
 */
export function platformHotkeys(o: { native: boolean; mac: boolean }): Record<string, string> {
  if (o.native) return { 'note.new': 'Mod+N', 'tab.close': 'Mod+W', 'tab.restore': 'Mod+Shift+T', 'nav.back': 'Mod+Alt+ArrowLeft', 'nav.forward': 'Mod+Alt+ArrowRight' };
  return {
    'note.new': 'Mod+Alt+N',
    'tab.close': o.mac ? 'Mod+Ctrl+W' : 'Mod+Alt+W',
    'tab.restore': 'Mod+Alt+Shift+T',
    'nav.back': o.mac ? 'Mod+Ctrl+ArrowLeft' : 'Alt+ArrowLeft',
    'nav.forward': o.mac ? 'Mod+Ctrl+ArrowRight' : 'Alt+ArrowRight',
  };
}

/**
 * Whether F2 ("Aktuelle Datei umbenennen", Q-121) may act now (K-4): not in a text field outside the editor (search,
 * settings, a rename field), and not while a dialog is open – a second prompt would replace a password prompt and
 * leave its promise hanging. In the editor (CodeMirror's contenteditable) it renames the open file, like Obsidian.
 */
export function renameKeyAllowed(target: EventTarget | null, dialogOpen: boolean): boolean {
  if (dialogOpen) return false;
  const el = target as { closest?: (selector: string) => unknown } | null;
  if (!el || typeof el.closest !== 'function') return true;
  return !el.closest('input, textarea, select, [contenteditable="true"]') || !!el.closest('.cm-content');
}

/** The browser intercepts this shortcut (settings: a hint at the chip). Never in the native app. */
export const blockedByBrowser = (spec: string, native = IS_NATIVE, mac = isMac()): boolean => !native && browserReserved(mac).includes(normalizeSpec(spec));

/** Default shortcuts of the app commands (editor commands bring their own). */
export const DEFAULT_HOTKEYS: Record<string, string> = {
  palette: 'Mod+P',
  'settings.open': 'Mod+,',
  // Differs between the app and the browser (Q-20): see platformHotkeys.
  ...platformHotkeys({ native: IS_NATIVE, mac: isMac() }),
  switcher: 'Mod+O',
  find: 'Mod+F',
  search: 'Mod+Shift+F',
  'mode.toggle': 'Mod+E',
  // Like Obsidian (Q-121). In the file tree F2 renames the focused row instead (FileTree handles it first).
  'file.rename': 'F2',
  'base.new': 'Mod+Alt+B',
  'vault.new': 'Mod+Alt+N',
  'group.new': 'Mod+Alt+G',
  'home.search': 'Mod+F',
  'search.global': 'Mod+Shift+K',
  'ai.open': 'Mod+Alt+A',
  'ai.panel': 'Mod+J',
  // AI mode (2.18.2, Q-53; like ChatGPT): new chat, into the input, ↑ in the empty input edits the last question.
  'ai.new': 'Mod+Shift+O',
  'ai.focus': 'Shift+Escape',
  'ai.editLast': 'ArrowUp',
  'graph.global': 'Mod+Shift+G',
  // Bookmarks (2.19): Obsidian has no default; Mod+D selects the next match in the editor (CodeMirror).
  'bookmark.toggle': 'Mod+Shift+D',
  'graph.rotate': 'Space',
};

/** Commands of the open vault graph: their shortcuts may be a key alone (see `eventToSpec`). */
export const BARE_HOTKEYS = new Set(['graph.rotate', 'ai.editLast']);

/** Event on `window` (detail: command id) for shortcuts typed where the page's listeners cannot see them (custom widget frame). */
export const HOTKEY_EVENT = 'vault-hotkey';

/** A spec as plain key data, for frames that match keys themselves (the widget sandbox): key as in specs, modifiers as event flags. */
export function specKeys(spec: string, mac = isMac()): { key: string; meta: boolean; ctrl: boolean; alt: boolean; shift: boolean } {
  const parts = normalizeSpec(spec).split('+');
  const key = parts.pop() ?? '';
  const mod = parts.includes('Mod');
  return { key, meta: mac && mod, ctrl: mac ? parts.includes('Ctrl') : mod, alt: parts.includes('Alt'), shift: parts.includes('Shift') };
}

/** Effective shortcut of an app command right now (outside React). */
export const hotkeyNow = (id: string): string | null => effectiveHotkey(id, DEFAULT_HOTKEYS[id], settingsNow().hotkeys);

let recording = false;
/** The settings record a new shortcut: global shortcuts stay quiet meanwhile. */
export const setRecordingHotkey = (on: boolean) => {
  recording = on;
};

/**
 * The shortcut of a global command was pressed. Not while a shortcut is recorded, and not when the user gave the
 * same keys to another command (their own choice wins over a default).
 */
export function globalHotkeyPressed(e: KeyboardEvent, id: string): boolean {
  if (recording) return false;
  const spec = hotkeyNow(id);
  if (!spec || !matchesSpec(e, spec, isMac(), BARE_HOTKEYS.has(id))) return false;
  const own = settingsNow().hotkeys;
  return !Object.entries(own).some(([other, s]) => other !== id && !!s && normalizeSpec(s) === normalizeSpec(spec));
}

/** Effective shortcut of an app command; re-renders when the user changes it. */
export function useHotkey(id: string, fallback = DEFAULT_HOTKEYS[id]): string | null {
  const overrides = useSettings((s) => s.settings.hotkeys);
  return effectiveHotkey(id, fallback, overrides);
}

/** Display label (⌘F / Strg+F) of a command's effective shortcut, '' without one. */
export function useHotkeyLabel(id: string, fallback?: string): string {
  const spec = useHotkey(id, fallback);
  return spec ? formatShortcut(spec) : '';
}

/** Labels of several commands at once ('' for an empty id or no shortcut) – for lists such as the module pill. */
export function useHotkeyLabels(ids: readonly string[]): string[] {
  const overrides = useSettings((s) => s.settings.hotkeys);
  return ids.map((id) => {
    const spec = id ? effectiveHotkey(id, DEFAULT_HOTKEYS[id], overrides) : null;
    return spec ? formatShortcut(spec) : '';
  });
}

/** "Name (⌘F)" for titles and tooltips. */
export const withHotkey = (name: string, label: string) => (label ? `${name} (${label})` : name);

/** Display label of a command's effective shortcut right now (menus built on demand), '' without one. */
export function hotkeyLabelNow(id: string, fallback = DEFAULT_HOTKEYS[id]): string {
  const spec = effectiveHotkey(id, fallback, settingsNow().hotkeys);
  return spec ? formatShortcut(spec) : '';
}

/**
 * Two commands with the same keys clash (settings → Tastenkürzel): in the same place, a global one with anything, and
 * the AI shortcuts with the vault's, since the vault's AI panel uses them too (2.18.2, package K). The start page and
 * a vault never run at the same time.
 */
export function hotkeyScopesClash(a: string, b: string): boolean {
  if (a === b || a === 'global' || b === 'global') return true;
  return (a === 'ai' && b === 'vault') || (a === 'vault' && b === 'ai');
}

/** Esc alone ends recording a shortcut; with a modifier (⇧Esc) it is the shortcut. */
export const cancelsRecording = (e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>) => e.key === 'Escape' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;

/** Bare keys that would take typing away: ↑ to edit the last question may become another key, not a letter or Space. */
const NO_PRINTABLE_BARE = new Set(['ai.editLast']);
/** Whether a recorded spec may be the shortcut of `id`. */
export function acceptsRecorded(id: string, spec: string): boolean {
  if (!NO_PRINTABLE_BARE.has(id)) return true;
  const parts = normalizeSpec(spec).split('+');
  const key = parts.pop() ?? '';
  // A character typed alone or with Shift (a capital) would no longer reach the input.
  return !(parts.every((m) => m === 'Shift') && (key.length === 1 || key === 'Space'));
}
