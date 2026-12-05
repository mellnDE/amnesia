/// <reference types="node" />
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { resolveVaultSettings, setLanguage, type VaultDTO } from '@vault/shared';
import { parseRoute, routeHref } from '../src/lib/router';

/**
 * 2.18.3, Q-170: app shortcuts "Heutige Notiz" (#/today) and "Neue Notiz" (#/new) go to the vault opened last and run
 * there; without one the start page opens. Readers get a hint instead of a new note.
 */

const api = vi.hoisted(() => ({ vaults: vi.fn() }));
const nav = vi.hoisted(() => ({ navigate: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/store', () => ({ toast, toastError: vi.fn() }));
vi.mock('../src/lib/router', async (orig) => ({ ...(await orig<typeof import('../src/lib/router')>()), navigate: nav.navigate }));
vi.mock('../src/workspace/store', () => ({}));

const { applyShortcutAction, dropShortcutAction, lastOpenedVault, runAppShortcut, shortcutVaultLoading, takeShortcutAction } = await import('../src/workspace/app-shortcuts');

const vault = (id: string, lastOpenedAt: string | null, archived = false) => ({ id, name: `Vault ${id}`, lastOpenedAt, archived }) as VaultDTO;

beforeEach(() => {
  api.vaults.mockReset();
  nav.navigate.mockReset();
  toast.mockReset();
  takeShortcutAction('a');
  takeShortcutAction('b');
  setLanguage('de');
});

describe('Q-170: routes without a vault id', () => {
  it('#/today and #/new', () => {
    expect(parseRoute('#/today')).toEqual({ name: 'shortcut', action: 'today' });
    expect(parseRoute('#/new')).toEqual({ name: 'shortcut', action: 'new' });
    expect(routeHref({ name: 'shortcut', action: 'today' })).toBe('#/today');
    expect(routeHref({ name: 'shortcut', action: 'new' })).toBe('#/new');
    expect(parseRoute('#/today/x')).toEqual({ name: 'home' });
  });

  it('the manifest offers them first, in the app’s language like the others', () => {
    const m = JSON.parse(fs.readFileSync(path.resolve(new URL('.', import.meta.url).pathname, '../public/manifest.webmanifest'), 'utf8'));
    expect(m.shortcuts.slice(0, 2).map((s: { name: string; url: string }) => [s.name, s.url])).toEqual([
      ['Heutige Notiz', './#/today'],
      ['Neue Notiz', './#/new'],
    ]);
  });
});

describe('Q-170: resolving the shortcut', () => {
  it('the last opened vault, archived ones left out', () => {
    expect(lastOpenedVault([vault('a', '2026-10-20T10:00:00Z'), vault('b', '2026-10-21T10:00:00Z'), vault('c', '2026-10-22T10:00:00Z', true), vault('d', null)])?.id).toBe('b');
    expect(lastOpenedVault([vault('d', null)])).toBeNull();
  });

  it('goes to the last opened vault in place of the shortcut’s entry; the vault takes the action once', async () => {
    api.vaults.mockResolvedValue([vault('a', '2026-10-20T10:00:00Z'), vault('b', '2026-10-21T10:00:00Z')]);
    await runAppShortcut('today');
    expect(nav.navigate).toHaveBeenCalledWith({ name: 'vault', vaultId: 'b', path: null }, true);
    expect(takeShortcutAction('a')).toBeNull();
    expect(takeShortcutAction('b')).toBe('today');
    expect(takeShortcutAction('b')).toBeNull();
  });

  it('strict mode runs it twice: one request, one action', async () => {
    api.vaults.mockResolvedValue([vault('a', '2026-10-20T10:00:00Z')]);
    await Promise.all([runAppShortcut('new'), runAppShortcut('new')]);
    expect(api.vaults).toHaveBeenCalledTimes(1);
    expect(takeShortcutAction('a')).toBe('new');
  });

  it('without a last vault, or when the list fails: the start page', async () => {
    api.vaults.mockResolvedValue([vault('a', null), vault('b', '2026-10-21T10:00:00Z', true)]);
    await runAppShortcut('new');
    expect(nav.navigate).toHaveBeenLastCalledWith({ name: 'home' }, true);
    api.vaults.mockRejectedValue(new Error('offline'));
    await runAppShortcut('today');
    expect(nav.navigate).toHaveBeenLastCalledWith({ name: 'home' }, true);
    expect(takeShortcutAction('a')).toBeNull();
    expect(takeShortcutAction('b')).toBeNull();
  });

  it('the time limit counts from loading the vault, not from the redirect', async () => {
    api.vaults.mockResolvedValue([vault('a', '2026-10-20T10:00:00Z')]);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(0);
    await runAppShortcut('new');
    vi.useRealTimers();
    // Long after the redirect (login, slow start): loading only starts now.
    shortcutVaultLoading('a', 500_000);
    expect(takeShortcutAction('a', 500_000 + 59_000)).toBe('new');
  });

  it('a waiting action lapses when the loaded vault does not get its tree soon; strict mode does not restart it', async () => {
    api.vaults.mockResolvedValue([vault('a', '2026-10-20T10:00:00Z')]);
    await runAppShortcut('new');
    shortcutVaultLoading('a', 1_000);
    shortcutVaultLoading('a', 50_000);
    expect(takeShortcutAction('a', 1_000 + 61_000)).toBeNull();
  });

  it('a failed load drops the action: opening the vault by hand later runs nothing', async () => {
    api.vaults.mockResolvedValue([vault('a', '2026-10-20T10:00:00Z')]);
    await runAppShortcut('today');
    shortcutVaultLoading('a');
    dropShortcutAction('b');
    dropShortcutAction('a');
    expect(takeShortcutAction('a')).toBeNull();
  });

  it('the workspace runs the action once its tree is there', () => {
    const src = fs.readFileSync(path.resolve(new URL('.', import.meta.url).pathname, '../src/workspace/Workspace.tsx'), 'utf8');
    const tree = src.slice(src.indexOf('// Wait for the tree'), src.indexOf('} catch (e) {', src.indexOf('// Wait for the tree')));
    expect(tree).toContain('const shortcut = takeShortcutAction(vaultId);');
    expect(tree).toContain('if (shortcut) void applyShortcutAction(s, shortcut);');
    // The limit starts with loading; a failed load drops the action.
    expect(src.indexOf('shortcutVaultLoading(vaultId);')).toBeGreaterThan(-1);
    expect(src.indexOf('shortcutVaultLoading(vaultId);')).toBeLessThan(src.indexOf('await api.vault(vaultId)'));
    expect(src).toMatch(/\} catch \(e\) \{\s*if \(disposed\) return;\s*\/\/[^\n]*\n\s*dropShortcutAction\(vaultId\);/);
    const app = fs.readFileSync(path.resolve(new URL('.', import.meta.url).pathname, '../src/App.tsx'), 'utf8');
    const navSrc = fs.readFileSync(path.resolve(new URL('.', import.meta.url).pathname, '../src/lib/navigation.ts'), 'utf8');
    expect(app).toContain("else if (route.name === 'shortcut') screen = <AppShortcut action={route.action} />;");
    // One choice of the last vault: the start page setting uses it too.
    expect(navSrc).toContain('const last = lastOpenedVault(await api.vaults());');
    expect(app).not.toContain('.filter((v) => v.lastOpenedAt && !v.archived)');
  });
});

describe('Q-170: the action in the vault', () => {
  const store = (write: boolean, files: string[] = []) => {
    const s = {
      perms: { write },
      vault: { id: 'a', name: 'Notizen' },
      vaultSettings: resolveVaultSettings({ dailyNotes: { folder: 'Tag', format: 'YYYY-MM-DD', template: '' } } as never),
      entries: new Map(files.map((p) => [p, {}])),
      dailyNote: vi.fn(async () => undefined),
      createNote: vi.fn(async () => 'Unbenannt.md'),
      openFile: vi.fn(),
    };
    return { s, store: { getState: () => s } as never };
  };
  const today = () => {
    const d = new Date();
    return `Tag/${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.md`;
  };

  it('writers: today’s note and a new note', async () => {
    const a = store(true);
    await applyShortcutAction(a.store, 'today');
    expect(a.s.dailyNote).toHaveBeenCalledOnce();
    await applyShortcutAction(a.store, 'new');
    expect(a.s.createNote).toHaveBeenCalledOnce();
  });

  it('readers: no new note but a hint; today’s note only when it exists', async () => {
    const r = store(false);
    await applyShortcutAction(r.store, 'new');
    expect(r.s.createNote).not.toHaveBeenCalled();
    expect(toast).toHaveBeenLastCalledWith('Keine neue Notiz möglich – in „Notizen“ hast du nur Lesezugriff.', 'info');
    await applyShortcutAction(r.store, 'today');
    expect(r.s.dailyNote).not.toHaveBeenCalled();
    expect(toast).toHaveBeenLastCalledWith('Die heutige Notiz gibt es noch nicht – in „Notizen“ hast du nur Lesezugriff.', 'info');
    const withNote = store(false, [today()]);
    await applyShortcutAction(withNote.store, 'today');
    expect(withNote.s.openFile).toHaveBeenCalledWith(today());
  });
});
