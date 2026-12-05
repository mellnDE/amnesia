import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLanguage, type InvalidNameEntry } from '@vault/shared';

/** 2.19, Q-205 follow-up: names the app does not allow, listed in the vault settings (Files & links). */

vi.mock('../src/lib/connection', () => ({ api: { baseUrl: '', syncToken: '' }, IS_NATIVE: false, isRemoteMode: () => false }));

const { InvalidNamesList, invalidNameText, invalidNamesCount } = await import('../src/workspace/VaultConfigTabs');

const entries: InvalidNameEntry[] = [
  { path: 'A: Termin.md', type: 'file', reason: 'chars', chars: ':' },
  { path: 'Ordner.', type: 'folder', reason: 'end' },
  { path: 'Projekt/a<b>?.md', type: 'file', reason: 'chars', chars: '<>?' },
];

afterEach(() => setLanguage('de'));

describe('Q-205 follow-up: hidden names in the vault settings', () => {
  it('count, path and reason per entry; folders with a slash', () => {
    setLanguage('de');
    const html = renderToStaticMarkup(createElement(InvalidNamesList, { found: { entries, total: 3 } }));
    // Files and a folder: "entries".
    expect(html).toContain('3 Einträge mit Namen, die hier nicht gehen, sind ausgeblendet');
    expect(html).toContain('<code>A: Termin.md</code>');
    expect(html).toContain('<code>Ordner./</code>');
    expect(html).toContain('<code>Projekt/a&lt;b&gt;?.md</code>');
    expect(html).toContain('Nicht erlaubte Zeichen: &lt; &gt; ?');
    expect(html).toContain('Ordner samt Inhalt · Endet mit Punkt oder Leerzeichen');
    expect(html).not.toContain('weitere');
    // The icon is decoration only.
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
  });

  it('more than the server lists: "… and n more"; one entry in the singular', () => {
    setLanguage('de');
    expect(renderToStaticMarkup(createElement(InvalidNamesList, { found: { entries, total: 503 } }))).toContain('… und 500 weitere');
    expect(renderToStaticMarkup(createElement(InvalidNamesList, { found: { entries: entries.slice(0, 1), total: 1 } }))).toContain('1 Datei mit einem Namen, der hier nicht geht, ist ausgeblendet');
    expect(renderToStaticMarkup(createElement(InvalidNamesList, { found: { entries, total: 503 } }))).toContain('503 Einträge');
  });

  it('the count names files or folders when the list holds only one kind', () => {
    setLanguage('de');
    const files = entries.filter((e) => e.type === 'file');
    expect(invalidNamesCount({ entries: files, total: 2 })).toBe('2 Dateien mit Namen, die hier nicht gehen, sind ausgeblendet');
    expect(invalidNamesCount({ entries: [entries[1]!], total: 1 })).toBe('1 Ordner mit einem Namen, der hier nicht geht, ist ausgeblendet');
    // Not all listed (over 500): what the rest is, is unknown.
    expect(invalidNamesCount({ entries: files, total: 600 })).toBe('600 Einträge mit Namen, die hier nicht gehen, sind ausgeblendet');
    setLanguage('en');
    expect(invalidNamesCount({ entries: [entries[1]!, entries[1]!], total: 2 })).toBe('2 folders with names that do not work here are hidden');
    expect(invalidNamesCount({ entries: files, total: 2 })).toBe('2 files with names that do not work here are hidden');
  });

  it('in English', () => {
    setLanguage('en');
    const html = renderToStaticMarkup(createElement(InvalidNamesList, { found: { entries, total: 3 } }));
    expect(html).toContain('3 entries with names that do not work here are hidden');
    expect(html).toContain('They are still in the vault folder');
    expect(invalidNameText(entries[1])).toBe('Folder with all its contents · Ends with a dot or space');
    expect(invalidNameText({ path: 'x', type: 'file', reason: 'long' })).toBe('Name longer than 255 characters');
  });
});

describe('Q-200: search stopped at its text bound', () => {
  it('the hint in the search over all vaults and in the vault search, German and English', async () => {
    const { SearchTruncatedHint } = await import('../src/screens/VaultListScreen');
    setLanguage('de');
    expect(renderToStaticMarkup(createElement(SearchTruncatedHint))).toBe('<p class="hint" role="status">Nicht alle Notizen durchsucht – Suche eingrenzen</p>');
    setLanguage('en');
    expect(renderToStaticMarkup(createElement(SearchTruncatedHint))).toContain('Not all notes searched – narrow the search');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const root = path.resolve(new URL('.', import.meta.url).pathname, '..');
    const list = fs.readFileSync(path.join(root, 'src/screens/VaultListScreen.tsx'), 'utf8');
    expect(list).toContain('.searchVaultsWithInfo(query, archive');
    expect(list).toContain('{results !== null && truncated && <SearchTruncatedHint />}');
    const modals = fs.readFileSync(path.join(root, 'src/workspace/Modals.tsx'), 'utf8');
    expect(modals).toContain('.searchWithInfo(vaultId, q)');
    expect(modals).toContain("{t('Nicht alle Notizen durchsucht – Suche eingrenzen')}");
  });
});
