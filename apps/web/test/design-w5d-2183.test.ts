/// <reference types="node" />
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLanguage, t } from '@vault/shared';
import { contrastRatio } from '../src/lib/color-contrast';

/** 2.18.3, package W5-D: design, consistency and phones (Q-180 … Q-190). */

vi.mock('../src/lib/connection', () => ({ api: { baseUrl: '', syncToken: '' }, IS_NATIVE: false, isRemoteMode: () => false }));

const { useApp } = await import('../src/lib/store');
const { SaveErrorBadge, showSaveError } = await import('../src/workspace/save-error');
const { versionAuthor } = await import('../src/workspace/version-author');
const { VersionListbox, listboxKey, loadLatest } = await import('../src/workspace/version-list');
const { deletedHint } = await import('../src/workspace/trash-list');
const { visibleToasts, withNewToasts, MAX_TOASTS, MAX_TOASTS_PHONE } = await import('../src/components/ui');
const { DocHandle, saveErrorIsNew } = await import('../src/lib/sync');
const { contrastRatio: ratio, mix, parseHex, toHex } = await import('../src/lib/color-contrast');

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const CSS = read('src/styles.css');
const flat = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');

/** Declarations of the last rule with exactly this selector (the 2.18.3 rules sit at the end). */
function block(selector: string): string[] {
  const at = CSS.lastIndexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  const open = CSS.indexOf('{', at);
  return flat(CSS.slice(open + 1, CSS.indexOf('}', open)))
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean);
}
/** The body of the last `@media <query> { … }` (nested rules included). */
function media(query: string): string {
  const at = CSS.lastIndexOf(`@media ${query} {`);
  expect(at, query).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = CSS.indexOf('{', at); i < CSS.length; i++) {
    if (CSS[i] === '{') depth++;
    else if (CSS[i] === '}' && --depth === 0) return flat(CSS.slice(CSS.indexOf('{', at) + 1, i));
  }
  throw new Error(query);
}
const tokens = (decls: string[]): Record<string, string> => Object.fromEntries(decls.filter((d) => d.startsWith('--')).map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]));
function rootBlock(selector: string): string[] {
  const at = CSS.indexOf(`${selector} {`);
  const open = CSS.indexOf('{', at);
  return flat(CSS.slice(open + 1, CSS.indexOf('}', open))).split(';').map((d) => d.trim()).filter(Boolean);
}
const dark = tokens(rootBlock(':root'));
const light = { ...dark, ...tokens(rootBlock(":root[data-theme='light']")) };

const MSG = 'Speichern fehlgeschlagen – die Änderungen sind noch nicht in der Datei';
const section = (src: string, from: string, to: string) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));

beforeEach(() => {
  setLanguage('de');
  for (const x of useApp.getState().toasts) useApp.getState().dismiss(x.id);
});

describe('Q-180: a failed save does not push the note name out of the header', () => {
  it('shows a short hint; the sentence is the tooltip, not the text', () => {
    const html = renderToStaticMarkup(createElement(SaveErrorBadge, { message: MSG, iconOnlyOnPhones: true }));
    expect(html).toContain('>Nicht gespeichert<');
    expect(html).toContain(`title="${MSG}"`);
    expect(html).toContain('aria-label="Nicht gespeichert"');
    expect(html).toContain('class="hide-mobile"');
    expect(html.replace(/title="[^"]*"/, '')).not.toContain('Speichern fehlgeschlagen');
  });

  it('the header and the status bar use it instead of the sentence', () => {
    const view = read('src/workspace/ViewArea.tsx');
    expect(view).not.toContain('<span className="error-text">{handle.saveError}</span>');
    expect(view).toContain('<SaveErrorBadge message={handle.saveError} iconOnlyOnPhones />');
    const bar = read('src/workspace/StatusBar.tsx');
    expect(bar).toContain('<SaveErrorBadge message={saveError} />');
    expect(bar).not.toContain('{saveError}</span>');
  });

  it('a click opens the sentence as a notice – once while it is on screen', () => {
    showSaveError(MSG);
    showSaveError(MSG);
    expect(useApp.getState().toasts.map((x) => [x.message, x.kind])).toEqual([[MSG, 'error']]);
  });

  it('the name keeps room, other notices stay on one line', () => {
    expect(block('.view-header .breadcrumbs')).toContain('min-width: min(30%, 160px)');
    expect(block('.view-header .error-text')).toEqual(expect.arrayContaining(['min-width: 0', 'overflow: hidden', 'text-overflow: ellipsis', 'white-space: nowrap']));
  });

  it('one notice per failure of a note: not for a second window of it, but for another note (K2)', () => {
    expect(saveErrorIsNew(null, MSG, [])).toBe(true);
    expect(saveErrorIsNew(MSG, MSG, [])).toBe(false);
    expect(saveErrorIsNew(null, null, [])).toBe(false);
    // Another window of the same note reports it already.
    expect(saveErrorIsNew(null, MSG, [{ saveError: MSG }])).toBe(false);
    expect(saveErrorIsNew(null, MSG, [{ saveError: null }])).toBe(true);
    // Two different notes (not open in the same window set): both are news.
    const changed: boolean[] = [];
    const handle = (docName: string) => Object.assign(Object.create(DocHandle.prototype), { saveError: null, listeners: new Set(), docName, sync: { saveErrorChanged: (_h: unknown, first: boolean) => changed.push(first) } });
    const set = (h: object, m: string | null) => (h as unknown as { setSaveError(m: string | null): void }).setSaveError(m);
    const a = handle('a');
    set(a, MSG);
    set(handle('b'), MSG);
    set(a, MSG);
    expect(changed).toEqual([true, true]);
  });

  it('the hint reads (≥ 4.5:1) in both themes, on the status bar, the editor and on hover (K4)', () => {
    for (const th of [dark, light]) {
      const text = toHex(mix(parseHex(th['--danger']) as [number, number, number], parseHex(th['--text']) as [number, number, number], 0.75));
      for (const bg of ['--bg-secondary', '--bg']) {
        expect(ratio(text, th[bg]), bg).toBeGreaterThanOrEqual(4.5);
        const hover = toHex(mix(parseHex(th['--danger']) as [number, number, number], parseHex(th[bg]) as [number, number, number], 0.08));
        expect(ratio(text, hover), `${bg} hover`).toBeGreaterThanOrEqual(4.5);
      }
    }
    // Plain --danger was 4.47:1 on the light status bar.
    expect(ratio(light['--danger'], light['--bg-secondary'])).toBeLessThan(4.5);
    expect(block('\n.save-error-badge')).toContain('color: color-mix(in srgb, var(--danger) 75%, var(--text))');
    expect(block('.save-error-badge:hover, .save-error-badge:focus-visible')).toEqual(['background: color-mix(in srgb, var(--danger) 8%, transparent)']);
  });
});

describe('Q-181: the vault name keeps its room in the tree header', () => {
  it('"Alle einklappen" shows on hover/focus of the header only, and is in the header menu', () => {
    const tree = read('src/workspace/FileTree.tsx');
    const header = section(tree, 'export function SidebarHeader', 'export function FileTree');
    expect(header).toContain('className="icon-btn tree-collapse-all"');
    expect(header).toContain("<div className=\"sidebar-header\" onContextMenu={headerMenu} {...longPress(headerMenu)}>");
    expect(header).toMatch(/label: t\('Alle einklappen'\)[^\n]*onClick: collapseTree/);
    // 2.24 (variant A): in its own reserved place, no longer over the end of the name; with a mouse invisible but
    // focusable until hover/focus, on touch and phones always there.
    const mouse = media('(hover: hover) and (pointer: fine) and (min-width: 821px)');
    expect(CSS).not.toContain('margin-left: -30px');
    // No reordering: the button follows the name in the markup, so Tab order = what is seen (WCAG 2.4.3).
    expect(mouse).not.toContain('order:');
    expect(header.indexOf('tree-collapse-all')).toBeGreaterThan(header.indexOf('className="vault-name"'));
    expect(header.indexOf('tree-collapse-all')).toBeLessThan(header.indexOf("t('Neue Notiz')"));
    expect(mouse).toContain('.sidebar-header:not(:hover):not(:focus-within) > :is(.tree-collapse-all, .tree-sort) { opacity: 0; pointer-events: none; }');
    expect(mouse).not.toContain('display: none');
    expect(CSS).not.toContain('.sidebar-header > .tree-collapse-all { display: none; }');
    expect(CSS).not.toContain('.sidebar-header:not(:hover):not(:focus-within) .tree-collapse-all { display: none; }');
  });
});

describe('Q-182: search operator examples are translated', () => {
  it('keeps the operators, translates the sample words', () => {
    const modals = read('src/workspace/Modals.tsx');
    expect(modals).not.toContain('<code>path:ordner</code>');
    expect(modals).toContain("<code>{t('path:ordner')}</code>");
    setLanguage('en');
    expect(['path:ordner', 'file:name', '-wort', '"genaue Wortfolge"', 'tag:projekt'].map((k) => t(k))).toEqual(['path:folder', 'file:name', '-word', '"exact phrase"', 'tag:project']);
  });
});

describe('Q-183: authors the server writes are translated', () => {
  it('system authors in the language of the user, user names as they are', () => {
    setLanguage('en');
    expect(versionAuthor('Sicherung: Speichern fehlgeschlagen')).toBe('Backup: saving failed');
    expect(versionAuthor('Externe Änderung')).toBe('External change');
    expect(versionAuthor(null)).toBe('Unknown');
    expect(versionAuthor('Bernd')).toBe('Bernd');
    const modals = read('src/workspace/Modals.tsx');
    expect(modals).not.toMatch(/v\.author \?\?/);
    expect(modals.match(/versionAuthor\(v\.author\)/g)).toHaveLength(2);
  });
});

describe('Q-184: an invalid name in the inline title is marked', () => {
  it('a red underline that wins over the borderless inline title', () => {
    expect(block('.inline-title.inline-rename-input[aria-invalid="true"]')).toEqual(['box-shadow: inset 0 -2px 0 var(--danger)']);
  });
});

describe('Q-185: the toolbar of the version history stays put', () => {
  it('the comparison choice is part of the "Änderungen" view, not of the toolbar', () => {
    const modals = read('src/workspace/Modals.tsx');
    const dialog = section(modals, 'function HistoryDialog', 'function HistoryChanges');
    const toolbar = section(dialog, '<div className="row split-toolbar">', '</div>\n              {view');
    expect(toolbar).not.toContain('Vergleichen mit');
    expect(toolbar).not.toContain("view === 'changes'");
    const changes = section(modals, 'function HistoryChanges', 'function ExportDialog');
    expect(changes).toContain("label={t('Vergleichen mit')}");
  });
});

describe('Q-186: faint text on a chosen palette row', () => {
  it('turns muted (≥ 4.5:1 on the selection in both themes)', () => {
    expect(block('.palette-item.selected .faint, .palette-item.selected .detail')).toEqual(['color: var(--text-muted)']);
    for (const th of [dark, light]) expect(contrastRatio(th['--text-muted'], th['--bg-active'])).toBeGreaterThanOrEqual(4.5);
  });
});

describe('Q-187: versions and deleted files as a listbox', () => {
  it('one tab stop, the chosen row selected', () => {
    const html = renderToStaticMarkup(
      createElement(VersionListbox<string>, { label: 'Gelöschte Dateien', items: ['a', 'b', 'c'], selected: 1, onSelect: () => {}, keyOf: (x: string) => x, children: (x: string) => x }),
    );
    expect(html).toContain('role="listbox" aria-label="Gelöschte Dateien"');
    const options = [...html.matchAll(/<button[^>]*role="option"[^>]*>/g)].map((m) => m[0]);
    expect(options).toHaveLength(3);
    expect(options.map((o) => /aria-selected="true"/.test(o))).toEqual([false, true, false]);
    expect(options.map((o) => /tabindex="(-?\d)"/.exec(o)![1])).toEqual(['-1', '0', '-1']);
    expect(html).not.toContain('aria-pressed');
  });

  it('arrows, Home and End choose and move the focus; other keys go on', () => {
    const seen: string[] = [];
    const key = (k: string, at: number) => listboxKey({ key: k, preventDefault: () => seen.push('prevent') }, at, 4, (i) => seen.push(`select ${i}`), (i) => seen.push(`focus ${i}`));
    expect(key('ArrowDown', 1)).toBe(true);
    expect(key('ArrowUp', 1)).toBe(true);
    expect(key('End', 1)).toBe(true);
    expect(key('Home', 3)).toBe(true);
    expect(key('a', 1)).toBe(false);
    expect(seen).toEqual(['prevent', 'select 2', 'focus 2', 'prevent', 'select 0', 'focus 0', 'prevent', 'select 3', 'focus 3', 'prevent', 'select 0', 'focus 0']);
  });

  it('the dialogs use it, a long name stands once', () => {
    const modals = read('src/workspace/Modals.tsx');
    expect(modals.match(/<VersionListbox /g)).toHaveLength(2);
    expect(modals).not.toContain('aria-pressed={row?.key === r.key}');
    const ago = () => 'vor 1 Minute';
    const item = { name: 'x', path: 'Ein sehr langer Name.png', type: 'file' as const, files: 1, deletedAt: '2026-10-22T10:00:00Z', by: null, versionIds: [] };
    expect(deletedHint({ kind: 'trash', key: 't:x', at: item.deletedAt, item } as never, ago)).toBe('Papierkorb · vor 1 Minute');
    expect(deletedHint({ kind: 'trash', key: 't:x', at: item.deletedAt, item: { ...item, path: 'Ordner/Ein sehr langer Name.png' } } as never, ago)).toBe('Ordner · Papierkorb · vor 1 Minute');
    const file = { id: 1, path: 'Notizen/Lang.md', createdAt: '2026-10-22T10:00:00Z', size: 1, author: null, versions: 2 };
    expect(deletedHint({ kind: 'history', key: 'h:1', at: file.createdAt, file } as never, ago)).toBe('Notizen · 2 Versionen · vor 1 Minute');
  });

  it('a late answer for an earlier row does not replace the newer one (K5)', async () => {
    const shown: string[] = [];
    const later: ((v: string) => void)[] = [];
    const load = () => new Promise<string>((r) => later.push(r));
    const stop1 = loadLatest(load, (v) => shown.push(v), () => {});
    stop1(); // the next row was chosen
    loadLatest(load, (v) => shown.push(v), () => {});
    later[1]('Version 2');
    later[0]('Version 1');
    await new Promise((r) => setTimeout(r, 0));
    expect(shown).toEqual(['Version 2']);
    expect(read('src/workspace/Modals.tsx').match(/loadLatest\(\(\) => api\.version\(vaultId, selected\.id\)/g)).toHaveLength(2);
  });

  it('phones: the version history shares one dialog height too – toolbar reachable without scrolling the dialog', () => {
    const modals = read('src/workspace/Modals.tsx');
    expect(section(modals, 'function HistoryDialog', 'function HistoryChanges')).toContain("className={versions?.length !== 0 ? 'history-modal' : undefined}");
    const phone = media('(max-width: 600px)');
    for (const rule of [
      '.modal.history-modal { display: flex; flex-direction: column; height: 80vh; overflow: hidden; }',
      '.history-modal > .split-dialog { flex: 1 1 auto; min-height: 0; flex-direction: column; flex-wrap: nowrap; }',
      '.history-modal .split-list { flex: 1 1 0; min-height: 0; max-height: none; }',
      '.history-modal .split-detail { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; }',
      '.history-modal .split-detail > :not(.diff-preview) { flex: none; }',
      '.history-modal .split-detail > .diff-preview { flex: 1 1 0; min-height: 0; max-height: none; margin: 0; overflow: auto; }',
    ])
      expect(phone).toContain(rule);
  });

  it('phones: list and detail share the dialog (the list was a third high)', () => {
    const phone = media('(max-width: 600px)');
    expect(phone).toContain('.deleted-files-modal .split-list { flex: 1 1 0; max-height: none; }');
  });
});

describe('Q-188: touch targets and the number of notices', () => {
  it('at most three notices (two on phones): those to be seen first, then the newest others', () => {
    expect([MAX_TOASTS, MAX_TOASTS_PHONE]).toEqual([3, 2]);
    const info = [1, 2, 3, 4, 5].map((id) => ({ id, kind: 'info' }));
    expect(visibleToasts(info).map((x) => x.id)).toEqual([3, 4, 5]);
    const mixed = [
      { id: 1, kind: 'info' },
      { id: 2, kind: 'success', action: {} },
      { id: 3, kind: 'info' },
      { id: 4, kind: 'error' },
      { id: 5, kind: 'success', action: {} },
      { id: 6, kind: 'info' },
    ];
    // Undo and errors are kept (the oldest first), in their order on screen; plain ones fill what is left.
    expect(visibleToasts(mixed).map((x) => x.id)).toEqual([2, 4, 5]);
    expect(visibleToasts(mixed, 2).map((x) => x.id)).toEqual([2, 4]);
    expect(visibleToasts(mixed.slice(0, 3)).map((x) => x.id)).toEqual([1, 2, 3]);
  });

  it('a repeat is merged in toast() and its time starts over; one to be seen waits unseen with its time stopped', () => {
    vi.useFakeTimers();
    try {
      const a = useApp.getState().toast('Gespeichert');
      vi.advanceTimersByTime(3000);
      expect(useApp.getState().toast('Gespeichert')).toBe(a);
      vi.advanceTimersByTime(3000);
      expect(useApp.getState().toasts.map((x) => x.message)).toEqual(['Gespeichert']);
      vi.advanceTimersByTime(1500);
      expect(useApp.getState().toasts).toEqual([]);
      // An undo nobody saw yet does not run out; once shown it gets its full time.
      const undo = useApp.getState().toast('Gelöscht', 'success', undefined, { label: 'Rückgängig', run: () => {} });
      const err = useApp.getState().toast('Kaputt', 'error');
      vi.advanceTimersByTime(60_000);
      expect(useApp.getState().toasts.map((x) => x.id)).toEqual([undo, err]);
      useApp.getState().shown(undo);
      vi.advanceTimersByTime(14_000);
      expect(useApp.getState().toasts.map((x) => x.id)).toEqual([undo, err]);
      vi.advanceTimersByTime(1_000);
      expect(useApp.getState().toasts.map((x) => x.id)).toEqual([err]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('held: what was on screen stays, new ones come below, notices hidden before stay away', () => {
    const shown = [{ id: 3 }, { id: 4 }, { id: 5 }];
    const known = new Set([1, 2, 3, 4, 5]);
    // 1 and 2 were hidden when holding began; 6 is new.
    expect(withNewToasts(shown, [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }, { id: 6 }], known).map((x) => x.id)).toEqual([3, 4, 5, 6]);
    expect(withNewToasts(shown, [{ id: 1 }, { id: 5 }], known)).toBe(shown);
  });

  it('touch screens get at least 32 px, mostly 36 px', () => {
    const coarse = media('(pointer: coarse)');
    for (const rule of [
      '.toast-action { min-height: 36px;',
      '.toast-close { width: 36px; height: 36px;',
      '.image-view .ai-lightbox-head .icon-btn { width: 40px; height: 40px;',
      '.image-view .ai-lightbox-actions .btn.small { height: 36px; }',
      '.split-toolbar .btn.small { height: 36px; }',
      '.reading-find .icon-btn { width: 36px; height: 36px; }',
      '.segmented button { min-height: 32px; }',
    ])
      expect(coarse).toContain(rule);
  });
});

describe('Q-189: offline and failed saves are readable on phones', () => {
  it('a word next to the dot, the save hint with its text', () => {
    const bar = read('src/workspace/StatusBar.tsx');
    expect(bar).toContain("{status === 'offline' && <span className=\"mobile-only\">{t('Offline')}</span>}");
    // The status bar's hint has no hide-mobile (only the header shows the symbol alone on phones).
    expect(renderToStaticMarkup(createElement(SaveErrorBadge, { message: MSG }))).not.toContain('hide-mobile');
  });
});

describe('Q-190: restoring looks the same in both dialogs', () => {
  it('primary button, the version still asks; loading with a spinner; "image" in English', () => {
    const modals = read('src/workspace/Modals.tsx');
    const dialog = section(modals, 'function HistoryDialog', 'function HistoryChanges');
    expect(dialog).toContain('className="btn small primary"');
    expect(dialog).toContain("title: t('Version wiederherstellen?')");
    expect(dialog).toContain("{versions === null && <EmptyState compact icon={<Loader2 size={20} className=\"spin\" />} title={t('Lädt …')} />}");
    setLanguage('en');
    expect([t('Vorheriges Bild'), t('Nächstes Bild')]).toEqual(['Previous image', 'Next image']);
  });
});

describe('Q-203: property chips with a long value', () => {
  it('grow with the wrapped text instead of a fixed 24 px; one line looks as before', () => {
    const chip = block('\n.chip');
    expect(chip).not.toContain('height: 24px');
    expect(chip).toEqual(expect.arrayContaining(['min-height: 24px', 'max-width: 100%', 'border-radius: min(calc(12px * var(--rs)), 28px)']));
    const label = block('\n.chip-label');
    expect(label).toEqual(expect.arrayContaining(['white-space: normal', 'overflow-wrap: anywhere', 'min-height: 24px', 'line-height: 18px']));
    expect(label).not.toContain('height: 100%');
  });

  it('touch screens: 32 px chips, 28 px remove button', () => {
    const coarse = media('(pointer: coarse)');
    // 2.34: radii follow the corner-radius setting (factor --rs).
    expect(coarse).toContain('.chip { min-height: 32px; border-radius: min(calc(16px * var(--rs)), 28px); }');
    expect(coarse).toContain('.chip > .chip-x { width: 28px; height: 28px;');
  });
});

describe('T5-A: the full vault name, the compact history toolbar on phones, a bare size as alt text', () => {
  it('the vault name button names the whole vault in its tooltip (it is cut off in the sidebar)', async () => {
    const state = { vault: { id: 'v', name: 'Ein sehr langer Vault-Name', icon: null }, vaultSettings: { structure: { sort: 'alpha' } }, perms: { write: true }, createNote: () => {}, createFolder: () => {}, upload: async () => [], setModal: () => {}, setLeft: () => {} };
    vi.doMock('../src/workspace/store', async (orig) => ({
      ...(await orig<object>()),
      useWorkspace: (sel: (s: typeof state) => unknown) => sel(state),
      useWorkspaceStore: () => ({ getState: () => state }),
    }));
    const { SidebarHeader } = await import('../src/workspace/FileTree');
    const html = renderToStaticMarkup(createElement(SidebarHeader));
    expect(html).toContain('class="vault-name" title="Ein sehr langer Vault-Name – Vault-Einstellungen"');
    setLanguage('en');
    expect(renderToStaticMarkup(createElement(SidebarHeader))).toContain('title="Ein sehr langer Vault-Name – Vault settings"');
    vi.doUnmock('../src/workspace/store');
  });

  it('history on phones: toolbar and comparison stay one line each; the restore button keeps its name', () => {
    const phone = media('(max-width: 600px)');
    expect(phone).toContain('.history-modal .split-toolbar, .history-modal .history-diff-head { flex-wrap: nowrap; }');
    expect(phone).toContain('.history-modal .split-toolbar .btn-label { display: none; }');
    expect(phone).toContain('.history-modal .history-diff-caption { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }');
    const modals = read('src/workspace/Modals.tsx');
    const dialog = section(modals, 'function HistoryDialog', 'function HistoryChanges');
    expect(dialog).toContain("aria-label={t('Wiederherstellen')}");
    expect(dialog).toContain(`<span className="btn-label">{t('Wiederherstellen')}</span>`);
    expect(section(modals, 'function HistoryChanges', 'function ExportDialog')).toContain('className="hint history-diff-caption" title={caption}');
    // Desktop unchanged: the rules sit in the phone block only.
    expect(CSS.slice(0, CSS.lastIndexOf('@media (max-width: 600px) {'))).not.toContain('.btn-label { display: none; }');
  });
});
