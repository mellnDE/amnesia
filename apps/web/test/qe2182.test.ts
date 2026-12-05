/// <reference types="node" />
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { setLanguage, type SearchHit, type UserDTO } from '@vault/shared';

vi.mock('../src/lib/connection', () => ({ IS_NATIVE: false, api: { baseUrl: 'http://server', syncToken: '', rawPath: (id: string, p: string) => `/vaults/${id}/raw?path=${encodeURIComponent(p)}`, url: (p: string) => `http://server/api/v1${p}` } }));

import { useApp } from '../src/lib/store';
import { loadLastSearch, PLACES_PER_NOTE, saveLastSearch, searchRows } from '../src/workspace/search-dialog';
import { historyDiff } from '../src/workspace/history-diff';
import { pageTitle, protectionMarkers, workspaceTitle } from '../src/lib/doc-title';
import { selectionStatLabel } from '../src/workspace/word-stats';
import { adjacentDailyNote, lastFormatPart, parseDailyName } from '../src/workspace/daily-nav';
import { appLink, copyLinkMenu, headingAt, headingOfLine, internalLink } from '../src/workspace/copy-link';
import { EditorState } from '@codemirror/state';
import { markdown } from '@codemirror/lang-markdown';
import { imagesIn, openImageView, useImageView } from '../src/workspace/image-view';
import { AssetUrls } from '../src/lib/assets';

/** Paket QE (2.18.2, Welle 3): quality of life in editor and workspace. */

const SRC = path.resolve(new URL('.', import.meta.url).pathname, '../src');
const source = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8');

function fakeStorage() {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), removeItem: (k: string) => void m.delete(k), clear: () => m.clear(), key: (i: number) => [...m.keys()][i] ?? null, get length() {
    return m.size;
  } };
}

beforeAll(() => setLanguage('de'));
beforeEach(() => vi.stubGlobal('localStorage', fakeStorage()));
afterEach(() => {
  setLanguage('de');
  vi.unstubAllGlobals();
});

describe('Q-74: vault search keeps the query, unfolds more places, explains the operators', () => {
  const hit = (n: number, p = 'A.md'): SearchHit => ({ path: p, title: p, snippet: 's0', matches: Array.from({ length: n }, (_, i) => ({ snippet: `s${i}`, nth: i })), total: n });

  it(`lists ${PLACES_PER_NOTE} places per note and one row for the rest, which unfolds them`, () => {
    const rows = searchRows([hit(7), hit(2, 'B.md')], new Set());
    expect(rows.map((r) => (r.kind === 'more' ? `more ${r.more}` : `${r.hit.path} ${r.snippet}`))).toEqual(['A.md s0', 'A.md s1', 'A.md s2', 'A.md s3', 'A.md s4', 'more 2', 'B.md s0', 'B.md s1']);
    expect(searchRows([hit(7)], new Set(['A.md'])).filter((r) => r.kind === 'place')).toHaveLength(7);
    // A hit without places (tag search, operators only) is one row.
    expect(searchRows([{ path: 'T.md', title: 'T', snippet: '' }], new Set())).toMatchObject([{ kind: 'place', first: true, total: 1 }]);
  });

  it('remembers the last query per vault and per user', () => {
    useApp.getState().setUser({ id: 'anna' } as UserDTO);
    saveLastSearch('v1', 'apfel path:projekte');
    saveLastSearch('v2', 'birne');
    expect(loadLastSearch('v1')).toBe('apfel path:projekte');
    expect(loadLastSearch('v2')).toBe('birne');
    useApp.getState().setUser({ id: 'bernd' } as UserDTO);
    expect(loadLastSearch('v1')).toBe('');
  });

  it('the dialog opens with the last query selected and names the operators', () => {
    const src = source('workspace/Modals.tsx');
    const dialog = src.slice(src.indexOf('function SearchDialog'), src.indexOf('function VaultSettings'));
    expect(dialog).toContain('initial || loadLastSearch(vaultId)');
    expect(dialog).toContain('inputRef.current?.select()');
    expect(dialog).toContain("<code>{t('path:ordner')}</code>");
    expect(dialog).toContain("<code>{t('-wort')}</code>");
    expect(dialog).not.toContain('slice(0, PLACES_PER_NOTE)');
  });
});

describe('Q-75: version history shows the changes', () => {
  it('marks removed and added words and folds long unchanged stretches', () => {
    const lines = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}${i}`).join('\n');
    const older = `${lines(10, 'a')}\nalter Satz hier\n${lines(10, 'b')}`;
    const newer = `${lines(10, 'a')}\nneuer Satz hier\n${lines(10, 'b')}`;
    const { parts, changes } = historyDiff(older, newer);
    expect(changes).toBe(1);
    expect(parts.filter((p) => p.type === 'del' || p.type === 'ins')).toEqual([
      { type: 'del', text: 'alter' },
      { type: 'ins', text: 'neuer' },
    ]);
    // Two lines of context on each side, the rest folded.
    expect(parts[0]).toEqual({ type: 'skip', lines: 8 });
    expect(parts[1]).toEqual({ type: 'same', text: 'a8\na9\n' });
    expect(parts[parts.length - 1]).toEqual({ type: 'skip', lines: 8 });
    expect(historyDiff('gleich', 'gleich')).toEqual({ parts: [{ type: 'same', text: 'gleich' }], changes: 0 });
    expect(historyDiff(lines(5, 'x'), lines(5, 'x')).parts).toEqual([{ type: 'skip', lines: 5 }]);
    expect(historyDiff('', 'neu').parts).toEqual([{ type: 'ins', text: 'neu' }]);
  });

  it('the dialog has the third view and compares against the current text or the version before', () => {
    const src = source('workspace/Modals.tsx');
    expect(src).toContain("{ value: 'changes', label: t('Änderungen') }");
    expect(src).toContain("against === 'current' ? historyDiff(content, other) : historyDiff(other, content)");
    const css = source('styles.css');
    expect(css).toMatch(/\.history-diff-del \{[^}]*var\(--danger\)[^}]*var\(--text\)/);
    expect(css).toMatch(/\.history-diff-ins \{[^}]*var\(--success\)[^}]*var\(--text\)/);
  });
});

describe('Q-77: browser tab title', () => {
  const open = { write: false, read: false, applying: [] };
  it('names the note and the vault, only the vault for protected notes', () => {
    expect(workspaceTitle('Projekte', 'Ordner/Plan.md', open)).toBe('Plan – Projekte – Vault');
    expect(workspaceTitle('Projekte', 'Bilder/x.png', open)).toBe('x.png – Projekte – Vault');
    expect(workspaceTitle('Projekte', null, null)).toBe('Projekte – Vault');
    expect(workspaceTitle('Projekte', 'Tresor/Geheim.md', { write: true, read: true, applying: [{ lockRead: true }] })).toBe('Projekte – Vault');
    expect(workspaceTitle('Projekte', 'Tresor/Geheim.md', { write: true, read: false, applying: [{}] })).toBe('Projekte – Vault');
    // Unlocked, but its content is read-protected: the title stays out of the browser history.
    expect(workspaceTitle('Projekte', 'Tresor/Geheim.md', { write: false, read: false, applying: [{ lockRead: true }] })).toBe('Projekte – Vault');
    // Before the list of protections has loaded, the tree's markers count: a marked note stays unnamed.
    expect(workspaceTitle('Projekte', 'Tresor/Geheim.md', open, [{ lockRead: false }])).toBe('Projekte – Vault');
    expect(workspaceTitle('Projekte', 'Tresor/Geheim.md', { write: false, read: false, applying: [{}] }, [{ lockRead: false }])).toBe('Geheim – Projekte – Vault');
    expect(workspaceTitle('Projekte', 'Tresor/Geheim.md', { write: false, read: false, applying: [{}] }, [{ lockRead: true }])).toBe('Projekte – Vault');
    const entries = new Map([['Tresor', { protection: { lockRead: true } }], ['Tresor/Geheim.md', {}]]);
    expect(protectionMarkers(entries, 'Tresor/Geheim.md')).toEqual([{ lockRead: true }]);
    expect(protectionMarkers(entries, 'Offen.md')).toEqual([]);
    expect(pageTitle('Mein Chat', 'Ask AI')).toBe('Mein Chat – Ask AI – Vault');
    expect(pageTitle(null, 'Ask AI')).toBe('Ask AI – Vault');
  });
  it('the workspace and the AI mode set it', () => {
    expect(source('workspace/Workspace.tsx')).toContain('protectionMarkers(entriesForTitle, activeTitlePath)');
    expect(source('screens/ai/ChatScreen.tsx')).toContain("pageTitle(chat && chat.id === chatId ? chat.title : null, 'Ask AI')");
  });
});

describe('Q-78: words of the selection in the status bar', () => {
  it('reads "x von y Wörtern"', () => {
    expect(selectionStatLabel(12, 340)).toBe('12 von 340 Wörtern');
    expect(selectionStatLabel(1, 1)).toBe('1 von 1 Wort');
    setLanguage('en');
    expect(selectionStatLabel(3, 1200)).toBe('3 of 1,200 words');
  });
  it('the editor publishes the selection and the status bar shows it', () => {
    const view = source('workspace/ViewArea.tsx');
    expect(view).toContain('if (u.selectionSet) notifySelection();');
    // A new selection counts only the selection, the note's counts stay (Prüfer).
    const sel = view.slice(view.indexOf('function publishSelection'), view.indexOf('/** The selected text of an editor'));
    expect(sel).toContain('textStats(selected');
    expect(sel).not.toContain('textStats(text');
    expect(view).toContain('if (viewRef.current === view) publishSelection(selectedText(view.state));');
    expect(source('workspace/StatusBar.tsx')).toContain('selWords > 0 ? selectionStatLabel(selWords, words)');
  });
});

describe('Q-80: previous and next daily note', () => {
  const files = ['Tagebuch/2026-10-18.md', 'Tagebuch/2026-10-20.md', 'Tagebuch/2026-09-30.md', 'Tagebuch/Notiz.md', 'Tagebuch/Alt/2026-10-19.md', 'Anderes/2026-10-19.md', 'Tagebuch/bild.png'];
  const opts = (current: string | null, dir: -1 | 1) => ({ folder: 'Tagebuch/', format: 'YYYY-MM-DD', current, today: 20261021, dir });
  it('reads names in the daily-note format', () => {
    expect(parseDailyName('2026-10-20', 'YYYY-MM-DD')).toBe(20261020);
    expect(parseDailyName('20.10.2026', 'DD.MM.YYYY')).toBe(20261020);
    expect(parseDailyName('Dienstag, 20. Oktober 2026', 'dddd, D. MMMM YYYY')).toBe(20261020);
    expect(parseDailyName('[Tag] 2026-10-20', '[[Tag]] YYYY-MM-DD')).toBe(20261020);
    expect(parseDailyName('Notiz', 'YYYY-MM-DD')).toBeNull();
    expect(parseDailyName('2026-13-01', 'YYYY-MM-DD')).toBeNull();
  });
  it('steps through the daily notes of the folder by date', () => {
    // Like Obsidian also in subfolders of the daily-note folder.
    expect(adjacentDailyNote(files, opts('Tagebuch/2026-10-20.md', -1))).toBe('Tagebuch/Alt/2026-10-19.md');
    expect(adjacentDailyNote(files, opts('Tagebuch/Alt/2026-10-19.md', -1))).toBe('Tagebuch/2026-10-18.md');
    expect(adjacentDailyNote(files, opts('Tagebuch/2026-10-18.md', -1))).toBe('Tagebuch/2026-09-30.md');
    expect(adjacentDailyNote(files, opts('Tagebuch/2026-10-18.md', 1))).toBe('Tagebuch/Alt/2026-10-19.md');
    expect(adjacentDailyNote(files, opts('Tagebuch/2026-10-20.md', 1))).toBeNull();
    // Not on a daily note: from today.
    expect(adjacentDailyNote(files, opts('Anderes/2026-10-19.md', -1))).toBe('Tagebuch/2026-10-20.md');
    expect(adjacentDailyNote(files, opts(null, 1))).toBeNull();
  });
  it('formats with folders (YYYY/MM/YYYY-MM-DD): the name is read with the last part', () => {
    expect(lastFormatPart('YYYY/MM/YYYY-MM-DD')).toBe('YYYY-MM-DD');
    expect(lastFormatPart('[a/b] YYYY')).toBe('[a/b] YYYY');
    const nested = ['Journal/2026/10/2026-10-20.md', 'Journal/2026/09/2026-09-30.md', 'Journal/2025/12/2025-12-31.md'];
    const o = { folder: 'Journal', format: 'YYYY/MM/YYYY-MM-DD', today: 20261021 };
    expect(adjacentDailyNote(nested, { ...o, current: 'Journal/2026/10/2026-10-20.md', dir: -1 })).toBe('Journal/2026/09/2026-09-30.md');
    expect(adjacentDailyNote(nested, { ...o, current: 'Journal/2026/09/2026-09-30.md', dir: -1 })).toBe('Journal/2025/12/2025-12-31.md');
    expect(adjacentDailyNote(nested, { ...o, current: null, dir: -1 })).toBe('Journal/2026/10/2026-10-20.md');
  });
  it('are commands of the palette and the shortcut catalog', () => {
    const src = source('workspace/commands.ts');
    const catalog = source('lib/command-catalog.ts');
    expect(catalog).toContain("{ id: 'note.daily.prev', name: t('Vorherige Tagesnotiz öffnen') }");
    expect(src).toContain("run: () => void s.dailyNoteStep(1)");
  });
});

describe('Q-81: copying links', () => {
  const o = { from: 'Ordner/Quelle.md', allPaths: ['Ordner/Ziel.md', 'Ordner/Quelle.md', 'A/bild.png', 'B/bild.png'], linkFormat: 'shortest' as const, useWikilinks: true };
  it('internal link in the vault format, to a heading too', () => {
    expect(internalLink('Ordner/Ziel.md', o)).toBe('[[Ziel]]');
    expect(internalLink('Ordner/Ziel.md', { ...o, heading: 'Teil eins' })).toBe('[[Ziel#Teil eins]]');
    expect(internalLink('A/bild.png', o)).toBe('![[A/bild.png]]');
    expect(internalLink('Ordner/Ziel.md', { ...o, useWikilinks: false })).toBe('[Ziel](Ziel.md)');
    expect(internalLink('Ordner/Ziel.md', { ...o, useWikilinks: false, heading: 'Teil eins' })).toBe('[Ziel > Teil eins](Ziel.md#Teil%20eins)');
    expect(internalLink('Ordner/Ziel.md', { ...o, linkFormat: 'absolute' })).toBe('[[Ordner/Ziel]]');
  });
  it('headings of the parsed Markdown only (not in code or frontmatter)', () => {
    const doc = '---\n# kein: titel\n---\n## Teil eins\n```\n# Code\n```\nText';
    const state = EditorState.create({ doc, extensions: [markdown()] });
    const at = (needle: string) => headingAt(state, doc.indexOf(needle) + 1);
    expect(at('## Teil')).toBe('Teil eins');
    expect(at('# kein')).toBeNull();
    expect(at('# Code')).toBeNull();
    expect(at('Text')).toBeNull();
  });
  it('headings of a line, without the characters a link cannot hold', () => {
    expect(headingOfLine('## Teil [eins] #')).toBe('Teil eins');
    expect(headingOfLine('#Tag kein Titel')).toBeNull();
    expect(headingOfLine('Text')).toBeNull();
  });
  it('app link and one submenu in tree, tab and note header', () => {
    vi.stubGlobal('location', { href: 'https://vault.example/#/vault/v1' });
    expect(appLink('v1', 'Ordner/Ziel.md')).toBe('https://vault.example/#/vault/v1/Ordner%2FZiel.md');
    for (const f of ['workspace/FileTree.tsx', 'workspace/TabBar.tsx', 'workspace/ViewArea.tsx', 'workspace/bases/ValueView.tsx']) expect(source(f)).toContain('copyLinkMenu(store, ');
    // A folder has no app address or internal link: only its path.
    const store = { getState: () => ({ vault: { id: 'v1' } }) } as unknown as Parameters<typeof copyLinkMenu>[0];
    expect(copyLinkMenu(store, 'Ordner', { folder: true })).toMatchObject({ label: 'Pfad kopieren' });
    expect(copyLinkMenu(store, 'Ordner', { folder: true })).not.toHaveProperty('items');
    expect(copyLinkMenu(store, 'Ordner/Ziel.md').items?.filter(Boolean).map((i) => (i as { label: string }).label)).toEqual(['Pfad', 'Interner Link', 'App-Link']);
    expect(source('workspace/EditorMenu.tsx')).toContain("tr('Link zur Überschrift kopieren')");
  });
});

describe('Q-73 (Prüfer): backlinks are not fetched on every keystroke', () => {
  it('a new note soon, edits only after a pause', () => {
    const src = source('workspace/RightPanel.tsx');
    expect(src).toContain('export const LINKS_REFRESH_MS = 2000;');
    // 2.19.1 (B-5, K2): the pause is LINKS_REFRESH_MS unless a change elsewhere has waited for long (right-panel-2191).
    expect(src).toContain('const same = linksFor.current === `${vaultId}\\0${path}`;');
    expect(src).toContain('const delay = same ? linksRefreshDelay(linksSources.current.since, Date.now()) : 300;');
  });
});

describe('Q-72: large view and menu of embedded pictures', () => {
  it('maps image URLs back to vault paths', () => {
    vi.stubGlobal('location', { href: 'http://server/' });
    const a = new AssetUrls('v1');
    expect(a.pathOf('http://server/api/v1/vaults/v1/raw?path=Bilder%2Fa%20b.png')).toBe('Bilder/a b.png');
    expect(a.pathOf('http://server/api/v1/vaults/v2/raw?path=x.png')).toBeNull();
    expect(a.pathOf('https://example.com/x.png')).toBeNull();
    // Same route on another server: not ours.
    expect(a.pathOf('https://evil.example/api/v1/vaults/v1/raw?path=x.png')).toBeNull();
  });
  it('collects the pictures of a note in order and opens each picture once', () => {
    const img = (src: string) => ({ src, getAttribute: () => src }) as unknown as HTMLImageElement;
    const els = [img('u1'), img('u2'), img('u1'), img('fremd')];
    const root = { querySelectorAll: () => els } as unknown as ParentNode;
    const paths: Record<string, string> = { u1: 'a.png', u2: 'b.png' };
    const found = imagesIn(root, 'img', (s) => paths[s] ?? null);
    expect(found.map((f) => f.path)).toEqual(['a.png', 'b.png', 'a.png']);
    openImageView(found, 2);
    expect(useImageView.getState().view).toMatchObject({ items: [{ path: 'a.png' }, { path: 'b.png' }], index: 0 });
  });
  it('click in the reading view, Mod+click in the editor; the menus know pictures', () => {
    const view = source('workspace/ViewArea.tsx');
    expect(view).toContain("t.closest<HTMLImageElement>('img.embed-image')");
    expect(view).toMatch(/mousedown\(e, v\) \{\s*const img = e\.button === 0 && \(e\.metaKey \|\| e\.ctrlKey\)/);
    const menu = source('workspace/EditorMenu.tsx');
    expect(menu).toContain("embeddedImage(store, target, 'img.cm-embed-image', view.dom)");
    expect(menu).toContain("embeddedImage(store, target, 'img.embed-image'");
    const iv = source('workspace/image-view.tsx');
    for (const label of ['In neuem Tab öffnen', 'Im Dateibaum zeigen', 'Bild kopieren', 'Herunterladen']) expect(iv).toContain(`t('${label}')`);
    expect(source('workspace/Modals.tsx')).toContain('<ImageView store={store} />');
    // Keyboard and touch: pictures take the focus (Enter/Space), double tap in the editor, focus trap and return.
    expect(view).toContain("if (!img.closest('a')) img.tabIndex = 0;");
    expect(view).toContain("if ((e.key !== 'Enter' && e.key !== ' ')");
    expect(view).toMatch(/dblclick\(e, v\) \{\s*const img = \(e\.target as HTMLElement\)\.closest\?\.\('img\.cm-embed-image'\)/);
    expect(iv).toContain('trapTarget(list.indexOf(document.activeElement as HTMLElement), list.length, e.shiftKey)');
    expect(iv).toContain('if (!el.isConnected) continue;');
    // Tester/Prüfer: Mod+click on any picture never sets a second cursor (web pictures open their address), and a
    // right click on a picture leaves the cursor where it is (the source would open).
    expect(view).toMatch(/if \(!img\) return false;\s*\/\/[^\n]*\n\s*e\.preventDefault\(\);\s*if \(!viewImageAt\([^\n]*openExternal\(/);
    expect(view).toContain("const onImage = !!(e.target as HTMLElement).closest?.('img.cm-embed-image');");
    expect(view).toContain('if (!onImage && pos !== null');
  });
});

describe('Q-83: PWA shortcuts', () => {
  it('Ask AI and the start page, with the app icon', () => {
    const m = JSON.parse(fs.readFileSync(path.resolve(SRC, '../public/manifest.webmanifest'), 'utf8'));
    // 2.18.3 (Q-170): today's and a new note in the last opened vault come first.
    expect(m.shortcuts.map((s: { url: string }) => s.url)).toEqual(['./#/today', './#/new', './#/ai', './#/']);
    for (const s of m.shortcuts) expect(s.icons[0].src).toBe('icon-192.png');
  });
});
