/// <reference types="node" />
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import path from 'node:path';
import { resolveUserSettings, resolveVaultSettings, setLanguage } from '@vault/shared';

/**
 * 2.18.3, E5: settings decided by the user (Variante B).
 * Q-167: "Speicherort für neue Notizen/Anhänge" and "Statusleiste" are segmented controls with short labels, the long
 * wording as tooltip. Q-169: the switch "Eingefügtes HTML in Markdown umwandeln" (on by default).
 */

vi.mock('../src/lib/connection', () => ({ api: {}, IS_NATIVE: false, isRemoteMode: () => false }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError: vi.fn(), useApp: Object.assign(() => null, { getState: () => ({ info: null, user: null }) }) }));

const vaultState = { vault: { id: 'v1' }, vaultSettings: resolveVaultSettings({}), perms: { settings: true, write: true }, order: {} };
vi.mock('../src/workspace/store', () => ({
  useWorkspace: (sel: (s: typeof vaultState) => unknown) => sel(vaultState),
  useWorkspaceStore: () => ({ getState: () => vaultState }),
}));

const { FilesTab } = await import('../src/workspace/VaultConfigTabs');
const { EditorSection, WordStatsSection } = await import('../src/screens/SettingsDialog');

// German texts (the keys); the tests' browser language would pick English.
beforeEach(() => setLanguage('de'));

/** The radio group of a setting: its options as [label, tooltip, checked]. */
function group(html: string, name: string): [string, string | null, boolean][] {
  const at = html.indexOf(`role="radiogroup" aria-label="${name}"`);
  expect(at, name).toBeGreaterThan(-1);
  const end = html.indexOf('</div>', at);
  return [...html.slice(at, end).matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map(([, attrs, label]) => [label, /title="([^"]*)"/.exec(attrs)?.[1] ?? null, /aria-checked="true"/.test(attrs)]);
}

describe('Q-167: short labels with the long wording as tooltip', () => {
  it('vault settings: locations of new notes and attachments', () => {
    const html = renderToStaticMarkup(createElement(FilesTab));
    expect(group(html, 'Speicherort für neue Notizen')).toEqual([
      ['Hauptordner', 'Vault-Hauptordner', true],
      ['Neben Notiz', 'Ordner der aktuellen Notiz', false],
      ['Ordner …', 'In diesem Ordner …', false],
    ]);
    expect(group(html, 'Speicherort für neue Anhänge')).toEqual([
      ['Neben Notiz', 'Im Ordner der Notiz', true],
      ['Unterordner', 'In einem Unterordner der Notiz', false],
      ['Ordner …', 'In diesem Ordner …', false],
    ]);
    expect(html).not.toContain('<select');
  });

  it('the field of the third choice stays below', () => {
    vaultState.vaultSettings = resolveVaultSettings({ files: { newNoteLocation: 'folder', attachmentLocation: 'subfolder' } } as never);
    const html = renderToStaticMarkup(createElement(FilesTab));
    expect(html).toContain('Ordner für neue Notizen');
    expect(html).toContain('Name des Unterordners');
    vaultState.vaultSettings = resolveVaultSettings({});
  });

  it('word statistics: status bar', () => {
    const html = renderToStaticMarkup(createElement(WordStatsSection));
    expect(group(html, 'Statusleiste')).toEqual([
      ['Lesezeit', 'Lesezeit und Wörter', false],
      ['Wörter', null, true],
      ['Zeichen', 'Zeichen und Wörter', false],
      ['Aus', null, false],
    ]);
  });
});

describe('Q-169: "Eingefügtes HTML in Markdown umwandeln"', () => {
  it('on by default; a stored value is kept, a broken one heals to the default', () => {
    expect(resolveUserSettings({}).editor.pasteHtmlToMarkdown).toBe(true);
    expect(resolveUserSettings({ editor: { pasteHtmlToMarkdown: false } }).editor.pasteHtmlToMarkdown).toBe(false);
    expect(resolveUserSettings({ editor: { pasteHtmlToMarkdown: 'nein' } }).editor.pasteHtmlToMarkdown).toBe(true);
  });

  it('a switch in "Verhalten" right after "Klammern automatisch schließen"', () => {
    // Server rendering reads the settings store's initial state: the defaults.
    const html = renderToStaticMarkup(createElement(EditorSection));
    const brackets = html.indexOf('Klammern automatisch schließen');
    const paste = html.indexOf('Eingefügtes HTML in Markdown umwandeln');
    const pair = html.indexOf('Markdown-Zeichen um die Auswahl setzen');
    expect(brackets).toBeGreaterThan(html.indexOf('Verhalten'));
    expect(paste).toBeGreaterThan(brackets);
    expect(paste).toBeLessThan(pair);
    // The plain-text shortcut is named like elsewhere in the app (platform keys), not a fixed "Cmd".
    expect(html).toMatch(/(⇧⌘V|Strg\+Umschalt\+V|Strg\+Shift\+V) fügt in beiden Fällen reinen Text ein/);
    const row = html.slice(paste, pair);
    expect(row).toMatch(/role="switch"/);
    expect(row).toMatch(/checked=""/);
  });

  it('reaches the editor prefs (ViewArea.editorPrefsOf)', () => {
    const src = fs.readFileSync(path.resolve(new URL('.', import.meta.url).pathname, '../src/workspace/ViewArea.tsx'), 'utf8');
    expect(src).toContain('pasteHtmlToMarkdown: e.pasteHtmlToMarkdown,');
  });
});
