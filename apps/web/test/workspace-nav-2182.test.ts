/// <reference types="node" />
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { EN, setLanguage, tn, type TreeEntry } from '@vault/shared';
import { blockedByBrowser, browserReserved, DEFAULT_HOTKEYS, effectiveHotkey, eventToSpec, normalizeSpec, platformHotkeys, setKeyboardLayout } from '../src/lib/hotkeys';
import { HISTORY_LIMIT, initialSidebars, leaveFor, loadRecent, remapHistory, remapRecent, saveRecent, saveSidebars, step, switcherDefaultOrder, touchRecentList } from '../src/workspace/nav-history';
import { newNoteProblem, switcherNotePath } from '../src/workspace/switcher';
import { keepRowInView, paletteMove, paletteOptionId } from '../src/workspace/palette-keys';
import { fileDropGuard } from '../src/workspace/drop-guard';
import { isMac } from '../src/lib/util';
import { vaultStatLabel, wordStatLabel } from '../src/workspace/word-stats';

/** Paket W (2.18.2): workspace navigation, shortcuts, palettes, drops. */

// The signed-in user (user-storage keys `<base>@<userId>`).
const app = vi.hoisted(() => ({ user: { id: 'u1' } as { id: string } | null }));
vi.mock('../src/lib/store', () => ({ useApp: Object.assign(() => undefined, { getState: () => app }), toast: vi.fn(), toastError: vi.fn() }));

const SRC = path.resolve(new URL('.', import.meta.url).pathname, '../src');
const source = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8');

beforeAll(() => setLanguage('de'));
afterEach(() => {
  setLanguage('de');
  vi.unstubAllGlobals();
});

describe('Q-20: default shortcuts the browser lets through', () => {
  const HOME_ONLY = new Set(['vault.new', 'group.new', 'home.search']);

  it('in the browser no default is a key the browser keeps (⌘N, ⌘W, ⇧⌘T …)', () => {
    for (const mac of [true, false]) {
      const reserved = new Set(browserReserved(mac));
      const defaults = { ...DEFAULT_HOTKEYS, ...platformHotkeys({ native: false, mac }) };
      const bad = Object.entries(defaults).filter(([, spec]) => reserved.has(normalizeSpec(spec)));
      expect(bad).toEqual([]);
    }
  });

  it('the browser build (tests run outside Tauri) shows the shortcuts that work there', () => {
    const browser = platformHotkeys({ native: false, mac: isMac() });
    for (const id of Object.keys(browser)) expect(DEFAULT_HOTKEYS[id], id).toBe(browser[id]);
    expect(DEFAULT_HOTKEYS['note.new']).toBe('Mod+Alt+N');
    expect(DEFAULT_HOTKEYS['tab.restore']).toBe('Mod+Alt+Shift+T');
  });

  it('browser defaults avoid keys of the desktop and Safari (review)', () => {
    const pc = platformHotkeys({ native: false, mac: false });
    const mac = platformHotkeys({ native: false, mac: true });
    // Ubuntu/GNOME: Strg+Alt+T opens a terminal, Strg+Alt+←/→ switch workspaces.
    expect(Object.values(pc).map(normalizeSpec)).not.toContain('Mod+Alt+T');
    expect(Object.values(pc).map(normalizeSpec)).not.toContain('Mod+Alt+ArrowLeft');
    expect(pc['nav.back']).toBe('Alt+ArrowLeft');
    // Safari: ⌥⌘W closes the other tabs.
    expect(mac['tab.close']).toBe('Mod+Ctrl+W');
    expect(browserReserved(true)).toContain('Mod+Alt+W');
  });

  it('the settings flag a shortcut the browser intercepts – never in the app', () => {
    expect(blockedByBrowser('Mod+W', false, false)).toBe(true);
    expect(blockedByBrowser('Shift+Mod+t', false, true)).toBe(true);
    expect(blockedByBrowser('Mod+W', true, false)).toBe(false);
    expect(blockedByBrowser('Mod+Alt+N', false, false)).toBe(false);
    const src = fs.readFileSync(path.join(SRC, 'screens/SettingsDialog.tsx'), 'utf8');
    expect(src).toMatch(/blockedByBrowser\(hk\)/);
    expect(src).toMatch(/t\('Im Browser belegt'\)/);
  });

  it('AltGr is no shortcut: Ctrl+Alt+key that types a character stays text (Windows/Linux)', () => {
    const ev = (init: Partial<KeyboardEvent> & { altGraph?: boolean }) =>
      ({ key: 'n', code: 'KeyN', metaKey: false, ctrlKey: true, altKey: true, shiftKey: false, getModifierState: (m: string) => m === 'AltGraph' && !!init.altGraph, ...init }) as unknown as KeyboardEvent;
    expect(eventToSpec(ev({}), false)).toBe('Mod+Alt+N');
    // Polish AltGr+N = ń, Hungarian AltGr+W = |, German AltGr+Q = @.
    expect(eventToSpec(ev({ key: 'ń' }), false)).toBeNull();
    expect(eventToSpec(ev({ key: '|', code: 'KeyW' }), false)).toBeNull();
    expect(eventToSpec(ev({ key: '@', code: 'KeyQ' }), false)).toBeNull();
    // AltGraph is not trusted (Chrome/Windows reports it for left Ctrl+Alt on German layouts): the letter decides.
    expect(eventToSpec(ev({ key: 'n', altGraph: true }), false)).toBe('Mod+Alt+N');
    expect(eventToSpec(ev({ key: 'ń', altGraph: true }), false)).toBeNull();
    // A layout whose letter for that key is not Latin (Cyrillic N = т) keeps the shortcut.
    setKeyboardLayout(new Map([['KeyN', 'т']]));
    expect(eventToSpec(ev({ key: 'т' }), false)).toBe('Mod+Alt+N');
    setKeyboardLayout(null);
    // macOS: Option characters are mapped as before.
    expect(eventToSpec(ev({ ctrlKey: false, metaKey: true, key: '˜' }), true)).toBe('Mod+Alt+N');
    expect(eventToSpec(ev({ key: 'ArrowLeft', code: 'ArrowLeft' }), false)).toBe('Mod+Alt+ArrowLeft');
  });

  it('back/forward with Alt+←/→ leave the editor its cursor keys', () => {
    expect(source('workspace/commands.ts')).toMatch(/e\.defaultPrevented && \(c\.id === 'nav\.back' \|\| c\.id === 'nav\.forward'\)/);
  });

  it('the native app keeps Obsidian’s ⌘N, ⌘W, ⇧⌘T and ⌥⌘←/→', () => {
    expect(platformHotkeys({ native: true, mac: true })).toEqual({ 'note.new': 'Mod+N', 'tab.close': 'Mod+W', 'tab.restore': 'Mod+Shift+T', 'nav.back': 'Mod+Alt+ArrowLeft', 'nav.forward': 'Mod+Alt+ArrowRight' });
    // Browser on macOS: ⌥⌘←/→ switch browser tabs, so back/forward take ⌃⌘←/→; elsewhere Alt+←/→ (the browser's own back keys).
    expect(platformHotkeys({ native: false, mac: true })['nav.back']).toBe('Mod+Ctrl+ArrowLeft');
    expect(platformHotkeys({ native: false, mac: false })['nav.forward']).toBe('Alt+ArrowRight');
    expect(platformHotkeys({ native: false, mac: false })['tab.close']).toBe('Mod+Alt+W');
  });

  it('the new defaults collide with no other workspace or global shortcut', () => {
    for (const mac of [true, false])
      for (const native of [true, false]) {
        const all = { ...DEFAULT_HOTKEYS, ...platformHotkeys({ native, mac }) };
        for (const id of Object.keys(platformHotkeys({ native, mac }))) {
          const same = Object.entries(all).filter(([other, spec]) => other !== id && !HOME_ONLY.has(other) && normalizeSpec(spec) === normalizeSpec(all[id]));
          expect(same, `${id} (${native ? 'app' : 'browser'}, ${mac ? 'mac' : 'pc'})`).toEqual([]);
        }
      }
  });

  it('a shortcut the user set stays (only the defaults differ)', () => {
    expect(effectiveHotkey('note.new', DEFAULT_HOTKEYS['note.new'], { 'note.new': 'Mod+N' })).toBe('Mod+N');
    expect(effectiveHotkey('tab.close', DEFAULT_HOTKEYS['tab.close'], { 'tab.close': null })).toBeNull();
  });
});

describe('Q-26: history of a tab', () => {
  const entries = (list: [string, string?][]) => new Map<string, TreeEntry>(list.map(([p, id]) => [p, { path: p, type: 'file', id } as TreeEntry]));

  it('leaving a file puts it on the back stack and clears forward; back and forward step through it', () => {
    let h = leaveFor({}, { path: 'A.md', id: 'a' });
    expect(h).toEqual({ back: [{ path: 'A.md', id: 'a' }], forward: [] });
    h = leaveFor(h, { path: 'B.md' });
    const back = step(h, { path: 'C.md' }, 'back')!;
    expect(back.to.path).toBe('B.md');
    expect(back.history).toEqual({ back: [{ path: 'A.md', id: 'a' }], forward: [{ path: 'C.md' }] });
    const fwd = step(back.history, back.to, 'forward')!;
    expect(fwd.to.path).toBe('C.md');
    expect(fwd.history.back.map((e) => e.path)).toEqual(['A.md', 'B.md']);
    expect(step({}, { path: 'A.md' }, 'back')).toBeNull();
    // A new file after going back drops the forward stack (like a browser).
    expect(leaveFor(back.history, back.to).forward).toEqual([]);
  });

  it('keeps at most HISTORY_LIMIT steps', () => {
    let h = {};
    for (let i = 0; i < HISTORY_LIMIT + 10; i++) h = leaveFor(h, { path: `${i}.md` });
    expect((h as { back: unknown[] }).back).toHaveLength(HISTORY_LIMIT);
  });

  it('follows renames by file id and forgets deleted files; neighbours that became one collapse', () => {
    const now = entries([['Neu.md', 'a'], ['C.md', 'c']]);
    const byId = new Map([['a', 'Neu.md'], ['c', 'C.md']]);
    const h = { back: [{ path: 'A.md', id: 'a' }, { path: 'Weg.md', id: 'w' }, { path: 'A.md', id: 'a' }], forward: [{ path: 'C.md', id: 'c' }] };
    expect(remapHistory(h, 'X.md', now, byId)).toEqual({ back: [{ path: 'Neu.md', id: 'a' }], forward: [{ path: 'C.md', id: 'c' }] });
    // The step next to the current file must lead somewhere else.
    expect(remapHistory({ back: [{ path: 'C.md', id: 'c' }] }, 'C.md', now, byId)).toEqual({ back: [], forward: [] });
    expect(remapHistory({}, 'C.md', now, byId)).toEqual({});
  });
});

describe('Q-23: recently opened files in the quick switcher', () => {
  it('without a query: recent files first, then the rest alphabetically, the open file last', () => {
    const files = ['A.md', 'B.md', 'C.md', 'D.md', 'E.md'];
    expect(switcherDefaultOrder(files, ['D.md', 'gone.md', 'B.md', 'C.md'], 'C.md')).toEqual(['D.md', 'B.md', 'A.md', 'E.md', 'C.md']);
    expect(switcherDefaultOrder(files, [], null)).toEqual(files);
    // The open file stays in the list even when it is long.
    const many = Array.from({ length: 80 }, (_, i) => `n${String(i).padStart(2, '0')}.md`);
    const list = switcherDefaultOrder(many, [], 'n70.md');
    expect(list).toHaveLength(50);
    expect(list.at(-1)).toBe('n70.md');
  });

  it('an opened file moves to the front; the list is kept per user and vault and survives broken storage', () => {
    expect(touchRecentList([{ path: 'A.md' }, { path: 'B.md', id: 'b' }], { path: 'B.md', id: 'b' })).toEqual([{ path: 'B.md', id: 'b' }, { path: 'A.md' }]);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    app.user = { id: 'u1' };
    saveRecent('v1', [{ path: 'A.md', id: 'a' }]);
    expect(store.get('vault.recent.v1@u1')).toBeDefined();
    expect(loadRecent('v1')).toEqual([{ path: 'A.md', id: 'a' }]);
    app.user = { id: 'u2' };
    expect(loadRecent('v1')).toEqual([]);
    // A per-browser value (key without user) may belong to another user: it is deleted, not taken over (Q-10).
    store.set('vault.recent.v2', JSON.stringify(['B.md']));
    expect(loadRecent('v2')).toEqual([]);
    expect(store.has('vault.recent.v2')).toBe(false);
    // Plain paths (first version on this branch) are still read under the user's key.
    store.set('vault.recent.v3@u2', JSON.stringify(['C.md']));
    expect(loadRecent('v3')).toEqual([{ path: 'C.md' }]);
    app.user = { id: 'u1' };
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(loadRecent('v1')).toEqual([]);
    expect(() => saveRecent('v1', [{ path: 'A.md' }])).not.toThrow();
  });

  it('follows renames by id and forgets deleted files', () => {
    const entries = new Map<string, TreeEntry>([['Neu.md', { path: 'Neu.md', type: 'file', id: 'a' } as TreeEntry], ['B.md', { path: 'B.md', type: 'file', id: 'b' } as TreeEntry]]);
    const byId = new Map([['a', 'Neu.md'], ['b', 'B.md']]);
    expect(remapRecent([{ path: 'A.md', id: 'a' }, { path: 'Weg.md', id: 'w' }, { path: 'B.md', id: 'b' }, { path: 'Neu.md', id: 'a' }], entries, byId)).toEqual([{ path: 'Neu.md', id: 'a' }, { path: 'B.md', id: 'b' }]);
  });
});

describe('Q-30: sidebars are remembered', () => {
  it('as the user left them (per user), the first time left open and right only on wide windows; on phones closed', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    app.user = { id: 'u1' };
    expect(initialSidebars(false, 1400)).toEqual({ left: true, right: true });
    expect(initialSidebars(false, 1000)).toEqual({ left: true, right: false });
    saveSidebars({ left: false, right: true });
    expect(store.get('vault.sidebars@u1')).toBe(JSON.stringify({ left: false, right: true }));
    expect(initialSidebars(false, 1000)).toEqual({ left: false, right: true });
    app.user = { id: 'u2' };
    expect(initialSidebars(false, 1000)).toEqual({ left: true, right: false });
    app.user = { id: 'u1' };
    expect(initialSidebars(true, 400)).toEqual({ left: false, right: false });
  });

  it('labels go through t(): "Vault-Hauptordner", "Vault-Einstellungen"', () => {
    expect(source('workspace/Modals.tsx')).not.toMatch(/\|\| 'Vault-Hauptordner'/);
    expect(source('workspace/commands.ts')).not.toMatch(/name: 'Vault-Einstellungen'/);
  });

  it('the vault statistics say "1 Anhang", not "1 Anhänge" (German and English)', () => {
    expect(['notes', 'words', 'chars', 'minutes', 'attachments'].map((k) => vaultStatLabel(k as never, 1))).toEqual(['Notiz', 'Wort', 'Zeichen', 'Minute Lesezeit', 'Anhang']);
    expect(['notes', 'words', 'chars', 'minutes', 'attachments'].map((k) => vaultStatLabel(k as never, 2))).toEqual(['Notizen', 'Wörter', 'Zeichen', 'Minuten Lesezeit', 'Anhänge']);
    expect(vaultStatLabel('attachments', 0)).toBe('Anhänge');
    setLanguage('en');
    expect(['notes', 'words', 'chars', 'minutes', 'attachments'].map((k) => vaultStatLabel(k as never, 1))).toEqual(['Note', 'Word', 'Character', 'Minute reading time', 'Attachment']);
    expect(['notes', 'words', 'chars', 'minutes', 'attachments'].map((k) => vaultStatLabel(k as never, 3))).toEqual(['Notes', 'Words', 'Characters', 'Minutes reading time', 'Attachments']);
    // English labels start with a capital letter; no trick with an empty {n} (review).
    expect(EN['Zeichen (1)']).toBe('Character');
    expect(EN['{n} Zeichen']).toBeUndefined();
    expect(source('workspace/word-stats.ts')).not.toMatch(/\{ n: '' \}/);
    setLanguage('de');
    const src = source('workspace/RightPanel.tsx');
    expect(src).not.toMatch(/tr\('Anhänge'\)/);
    expect(src).toMatch(/vaultStatLabel\('attachments', stats\.attachments\)/);
  });

  it('the status bar says "1 Wort", not "1 Wörter"', () => {
    expect(wordStatLabel('words', 1, 5, 200)).toBe('1 Wort');
    expect(wordStatLabel('words', 2, 5, 200)).toBe('2 Wörter');
    expect(wordStatLabel('chars', 1, 5, 200)).toBe('5 Zeichen · 1 Wort');
    expect(wordStatLabel('time', 1, 5, 200)).toBe('≈ 1 min Lesezeit · 1 Wort');
    expect(wordStatLabel('chars', 1, 1, 200)).toBe('1 Zeichen · 1 Wort');
    setLanguage('en');
    expect(wordStatLabel('chars', 1, 1, 200)).toBe('1 character · 1 word');
    expect(wordStatLabel('chars', 2, 7, 200)).toBe('7 characters · 2 words');
    expect(wordStatLabel('words', 1, 5, 200)).toBe('1 word');
    expect(wordStatLabel('words', 3, 5, 200)).toBe('3 words');
  });
});

describe('Q-22/Q-28: new note from the quick switcher', () => {
  it('a plain name goes to the folder for new notes, a name with a path counts from the vault root', () => {
    expect(switcherNotePath('Plan', 'Inbox')).toBe('Inbox/Plan.md');
    expect(switcherNotePath('  Plan  ', '')).toBe('Plan.md');
    expect(switcherNotePath('Projekte/Plan', 'Inbox')).toBe('Projekte/Plan.md');
    expect(switcherNotePath('/Projekte//Plan.md', 'Inbox')).toBe('Projekte/Plan.md');
    // A typed extension in any case: no "Plan.MD.md".
    expect(switcherNotePath('Plan.MD', 'Inbox')).toBe('Inbox/Plan.md');
    expect(switcherNotePath('A/Plan.Md', '')).toBe('A/Plan.md');
  });

  it('invalid or taken names give a hint before the server is asked', () => {
    expect(newNoteProblem('Inbox/Plan.md', ['Inbox/Alt.md'])).toBeNull();
    expect(newNoteProblem('Inbox/Wer?.md', [])).toMatch(/Zeichen/);
    expect(newNoteProblem('Inbox/a:b.md', [])).toMatch(/Zeichen/);
    expect(newNoteProblem('.geheim.md', [])).toMatch(/Punkt beginnen/);
    // The rules are the file tree's (tree-rename newNameProblem): folder parts of a typed path count as folder names.
    expect(newNoteProblem('Alt./Plan.md', [])).toMatch(/Punkt enden/);
    expect(newNoteProblem('Pro?jekte/Plan.md', [])).toMatch(/Zeichen/);
    expect(newNoteProblem('Projekte/Plan.md', ['Projekte'])).toBeNull();
    expect(newNoteProblem('Plan..md', [])).toBeNull();
    expect(newNoteProblem('Inbox/plan.md', ['Inbox/Plan.md'])).toBe('„Plan“ gibt es in diesem Ordner schon.');
  });

  it('the switcher uses them and keeps itself open on a problem', () => {
    expect(source('workspace/switcher.ts')).toMatch(/newNameProblem\(/);
    const src = source('workspace/Modals.tsx');
    expect(src).toMatch(/switcherNotePath\(q, store\.getState\(\)\.newNoteFolder\(\)\)/);
    expect(src).toMatch(/if \(item\.problem\) return;/);
    expect(src).not.toMatch(/createNote\('', item\.path\)/);
    // Q-60: the hint sits under the name and the field points at it.
    // The search is valid (no aria-invalid); described only while the create row is chosen; a polite live region announces it.
    expect(src).not.toMatch(/aria-invalid=\{problem/);
    expect(src).toMatch(/const describe = !!problem && results\[sel\] === problemRow;/);
    expect(src).toMatch(/aria-describedby=\{describe \? problemId : undefined\}/);
    expect(src).toMatch(/<div className="sr-only" role="status" aria-live="polite">\s*\{problem \?\? ''\}/);
    expect(src).toMatch(/<span className="palette-problem" id=\{problemId\}>/);
    const css = fs.readFileSync(path.join(SRC, 'styles.css'), 'utf8');
    expect(css).toMatch(/\.palette-create \{ display: flex; flex-direction: column;/);
    expect(css).toMatch(/\.palette-problem \{[^}]*overflow-wrap: anywhere/);
    expect(css).not.toMatch(/\.palette-item \.detail\.error-text/);
  });
});

describe('Q-21: palettes keep the chosen row in view', () => {
  it('arrow keys move the selection within the list', () => {
    expect(paletteMove(0, 3, 'ArrowDown')).toBe(1);
    expect(paletteMove(2, 3, 'ArrowDown')).toBe(2);
    expect(paletteMove(0, 3, 'ArrowUp')).toBe(0);
    expect(paletteMove(1, 3, 'a')).toBeNull();
  });

  it('scrolls the selected row just into view (block: nearest), also in lists without an id', () => {
    const row = { scrollIntoView: vi.fn() };
    const list = { querySelector: (sel: string) => (sel === '[aria-selected="true"]' ? row : null) };
    expect(keepRowInView({ getElementById: (id) => (id === 'L' ? list : null), activeElement: null }, 'L')).toBe(true);
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    const modal = { querySelector: (sel: string) => (sel === '.palette-list [aria-selected="true"]' ? row : null) };
    expect(keepRowInView({ getElementById: () => null, activeElement: { closest: (s: string) => (s === '.modal' ? modal : null) } }, 'X')).toBe(true);
    expect(keepRowInView({ getElementById: () => null, activeElement: null }, 'X')).toBe(false);
    expect(paletteOptionId('L', 3)).toBe('L-opt-3');
  });

  it('the palettes use it and name the active option for screen readers', () => {
    const src = source('workspace/Modals.tsx');
    expect(src).toMatch(/keepRowInView\(document, listId\)/);
    for (const fn of ['QuickSwitcher', 'CommandPalette', 'SearchDialog', 'MoveDialog', 'TemplatePicker']) {
      const body = src.slice(src.indexOf(`function ${fn}(`), src.indexOf('\n}\n', src.indexOf(`function ${fn}(`)));
      expect(body, fn).toMatch(/\{\.\.\.inputAria\}/);
      expect(body, fn).toMatch(/role="listbox" id=\{listId\}/);
      expect(body, fn).toMatch(/id=\{optionId\(i\)\}/);
    }
  });
});

describe('Q-18: files dropped outside the tree and the editor', () => {
  const el = (match: string[]) => ({ closest: (sel: string) => (match.includes(sel) ? {} : null) });

  it('are refused instead of being opened by the browser (tab bar, ribbon, tree for readers …)', () => {
    expect(fileDropGuard({ types: ['Files'], defaultPrevented: false, target: el([]), canWrite: true })).toBe('block');
    expect(fileDropGuard({ types: ['Files'], defaultPrevented: false, target: el(['[data-drop-upload]']), canWrite: false })).toBe('block');
    // "Datei wird geladen", locked notes and unviewable files share the class .welcome but take no uploads.
    expect(fileDropGuard({ types: ['Files'], defaultPrevented: false, target: el(['.welcome']), canWrite: true })).toBe('block');
    // A text node: its element decides.
    expect(fileDropGuard({ types: ['Files'], defaultPrevented: false, target: { parentElement: el([]) }, canWrite: true })).toBe('block');
    expect(fileDropGuard({ types: ['Files'], defaultPrevented: false, target: null, canWrite: true })).toBe('block');
  });

  it('leave the tree, the editor and drags inside the app alone; on the empty view they upload', () => {
    expect(fileDropGuard({ types: ['Files'], defaultPrevented: true, target: el([]), canWrite: true })).toBe('leave');
    expect(fileDropGuard({ types: ['Files'], defaultPrevented: false, target: el(['[contenteditable="true"]']), canWrite: true })).toBe('leave');
    expect(fileDropGuard({ types: ['application/x-vault-path', 'text/plain'], defaultPrevented: false, target: el([]), canWrite: true })).toBe('leave');
    expect(fileDropGuard({ types: ['Files'], defaultPrevented: false, target: el(['.welcome', '[data-drop-upload]']), canWrite: true })).toBe('upload');
    // Only the empty view carries the marker.
    expect((source('workspace/ViewArea.tsx').match(/data-drop-upload/g) ?? []).length).toBe(1);
  });

  it('the workspace guards the whole window', () => {
    const src = source('workspace/Workspace.tsx');
    expect(src).toMatch(/window\.addEventListener\('dragover', over\)/);
    expect(src).toMatch(/window\.addEventListener\('drop', drop\)/);
    expect(src).toMatch(/fileDropGuard\(/);
    // Q-59: addresses from before a rename resolve through the store (urlTarget, in whenKnown); Q-160: an unknown
    // note is followed once the tree has it (await-path-q160.test.ts).
    expect(src).toMatch(/return whenKnown\(store, initialPath, \(\) => \{/);
    expect(src).toMatch(/tn\(n, '\{n\} Datei hochgeladen', '\{n\} Dateien hochgeladen'\)/);
  });
});

describe('Q-62: counts in singular and plural (each count of a sentence on its own)', () => {
  it('lib/counts gives both forms in German and English', async () => {
    const c = await import('../src/lib/counts');
    setLanguage('de');
    expect([c.countNotes(1), c.countFiles(1), c.countFolders(1), c.countFoldersDative(1), c.countLinks(1), c.countEdges(1), c.countVaults(1)]).toEqual(['1 Notiz', '1 Datei', '1 Ordner', '1 Ordner', '1 Link', '1 Verbindung', '1 Vault']);
    expect([c.countNotes(2), c.countFiles(2), c.countFolders(2), c.countFoldersDative(2), c.countLinks(2), c.countEdges(2), c.countVaults(2)]).toEqual(['2 Notizen', '2 Dateien', '2 Ordner', '2 Ordnern', '2 Links', '2 Verbindungen', '2 Vaults']);
    setLanguage('en');
    expect([c.countNotes(1), c.countFiles(1), c.countFolders(1), c.countLinks(1), c.countEdges(1), c.countVaults(1)]).toEqual(['1 note', '1 file', '1 folder', '1 link', '1 link', '1 vault']);
    expect([c.countFolders(3), c.countFoldersDative(3), c.countEdges(3)]).toEqual(['3 folders', '3 folders', '3 links']);
    setLanguage('de');
  });

  it('the sentences fill in the counts', () => {
    const { t } = { t: (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]) };
    expect(t('{files} aus {folders} hochladen?', { files: '1 Datei', folders: '1 Ordner' })).toBe('1 Datei aus 1 Ordner hochladen?');
    const uses: [string, RegExp][] = [
      ['workspace/GraphView.tsx', /\{countNotes\(notes\)\} · \{countEdges\(connections\)\}/],
      ['components/VaultGalaxy.tsx', /countVaults\(shownData\.vaults\.length\)\} · \$\{countNotes\(notes\)/],
      ['workspace/VaultConfigTabs.tsx', /countFolders\(Object\.keys\(order\)\.length\)/],
      ['screens/VaultListScreen.tsx', /importSummary\(r\.vault\.name, r\.notes, r\.files\)/],
      ['workspace/bases/BaseView.tsx', /links: countLinks\(count\), files: countFiles\(notes\)/],
      ['workspace/FileTree.tsx', /files: countFiles\(d\.files\.length\), folders: countFoldersDative\(d\.folders\.length\)/],
    ];
    for (const [file, re] of uses) expect(source(file), file).toMatch(re);
    expect(source('workspace/FileTree.tsx')).not.toMatch(/Datei\(en\)/);
  });
});

describe('Q-62 review', () => {
  it('no orphaned key for the galaxy count; the map hint follows the total', () => {
    expect(EN['{vaults} Vaults · {notes} Notizen']).toBeUndefined();
    const one = '{missing} von {total} Notiz ohne Koordinaten in „{prop}“ (Format: „lat, lng“ oder Liste [lat, lng]).';
    const many = '{missing} von {total} Notizen ohne Koordinaten in „{prop}“ (Format: „lat, lng“ oder Liste [lat, lng]).';
    expect(tn(1, one, many, { missing: 1, total: 1, prop: 'Ort' })).toMatch(/^1 von 1 Notiz ohne/);
    expect(tn(3, one, many, { missing: 1, total: 3, prop: 'Ort' })).toMatch(/^1 von 3 Notizen ohne/);
    setLanguage('en');
    expect(tn(1, one, many, { missing: 1, total: 1, prop: 'Ort' })).toMatch(/^1 of 1 note without/);
    setLanguage('de');
    expect(source('workspace/bases/MapView.tsx')).toMatch(/tn\(result\.rows\.length, '\{missing\} von \{total\} Notiz ohne/);
  });
});

describe('Q-98/Q-99', () => {
  it('Q-99: the import toast counts only the files besides the notes (the server counts all files)', async () => {
    const { importSummary } = await import('../src/lib/counts');
    expect(importSummary('V', 1, 2)).toBe('„V“ importiert: 1 Notiz, 1 weitere Datei');
    expect(importSummary('V', 3, 3)).toBe('„V“ importiert: 3 Notizen');
    expect(importSummary('V', 2, 5)).toBe('„V“ importiert: 2 Notizen, 3 weitere Dateien');
    setLanguage('en');
    expect(importSummary('V', 1, 2)).toBe('“V” imported: 1 note, 1 other file');
    setLanguage('de');
  });

  it('Q-98 (since 2.20 a tab instead of the dialog): the counts bottom right, the mouse hint not on phones', () => {
    const css = fs.readFileSync(path.join(SRC, 'styles.css'), 'utf8');
    // The dialog's canvas height is gone with the dialog; the tab's canvas fills the stage.
    expect(css).not.toMatch(/\.graph-canvas \{/);
    expect(css).toMatch(/\.gv-stage canvas \{[^}]*position: absolute; inset: 0;/);
    const src = source('workspace/GraphView.tsx');
    expect(src).toMatch(/<div className="gv-status" id="gv-status">/);
    expect(src).toMatch(/<span className="gv-keyhint hide-mobile">\{t\('Mausrad zoomt · Ziehen verschiebt · \? Tasten'\)\}<\/span>/);
  });
});
