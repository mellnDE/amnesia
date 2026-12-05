import { describe, expect, it } from 'vitest';
import { MODULE_FRAME_LIMITS, MODULE_THEME_TOKENS, type ModuleInfo } from '@vault/shared';
import { FrameHost, safeModulePath, type FrameHostContext } from '../src/modules/frame-host';
import { allModules, installedDef } from '../src/modules/registry';
import { MODULE_ICONS, moduleIcon } from '../src/modules/icons';
import { Puzzle } from 'lucide-react';

/** 2.36 C: the app side of a module frame (messages, register entries, symbols). */

function host(over: Partial<FrameHostContext> = {}) {
  const calls: { method: string; args: unknown }[] = [];
  const paths: string[] = [];
  let gone = 0;
  const h = new FrameHost({
    call: async (method, args) => {
      calls.push({ method, args });
      return { echo: method };
    },
    navigate: (p) => paths.push(p),
    onGone: () => gone++,
    ...over,
  });
  return { h, calls, paths, gone: () => gone };
}

describe('frame host', () => {
  it('forwards known host calls with their arguments; the module id never comes from the message', async () => {
    const { h, calls } = host();
    expect(await h.handle({ id: 1, method: 'vaults.list' })).toEqual({ type: 'reply', id: 1, ok: true, result: { echo: 'vaults.list' } });
    expect(await h.handle({ id: 2, method: 'storage.set', args: { key: 'a', value: 1 } })).toMatchObject({ ok: true });
    expect(calls).toEqual([
      { method: 'vaults.list', args: {} },
      { method: 'storage.set', args: { key: 'a', value: 1 } },
    ]);
    // An extra field (a module id of its own choosing) is refused.
    expect(await h.handle({ id: 3, method: 'vaults.list', moduleId: 'other' })).toMatchObject({ ok: false, error: { code: 'bad_request' } });
  });

  it('ignores what cannot be answered and refuses unknown methods, prototype keys and big messages', async () => {
    const { h, calls } = host();
    for (const raw of [null, 'x', 42, {}, { id: -1, method: 'vaults.list' }, { id: 1.5, method: 'vaults.list' }, { id: 'a', method: 'x' }]) expect(await h.handle(raw)).toBeNull();
    for (const m of ['evil', '__proto__', 'constructor', 'toString', 'hasOwnProperty']) expect(await h.handle({ id: 4, method: m })).toMatchObject({ ok: false, error: { code: 'unknown_method' } });
    const big = { id: 5, method: 'storage.set', args: { key: 'k', value: 'x'.repeat(MODULE_FRAME_LIMITS.messageBytes) } };
    expect(await h.handle(big)).toMatchObject({ ok: false, error: { code: 'too_large' } });
    // A cycle cannot be measured: refused, not thrown.
    const cyc: Record<string, unknown> = { id: 6, method: 'vaults.list' };
    cyc.args = cyc;
    expect(await h.handle(cyc)).toMatchObject({ ok: false, error: { code: 'too_large' } });
    expect(calls).toEqual([]);
  });

  it('navigate: only plain sub-paths of the module', async () => {
    let t = 0;
    const { h, paths } = host({ now: () => (t += 1000) });
    expect(await h.handle({ id: 1, method: 'navigate', args: { path: '/list/3/' } })).toMatchObject({ ok: true });
    expect(await h.handle({ id: 2, method: 'navigate', args: { path: '' } })).toMatchObject({ ok: true });
    for (const p of ['../admin', 'a/../../b', 'javascript:alert(1)', 'a b', '#/admin', 'x'.repeat(201), 5]) expect(await h.handle({ id: 3, method: 'navigate', args: { path: p } })).toMatchObject({ ok: false });
    expect(paths).toEqual(['list/3', '']);
  });

  it('server errors come back as errors; only "module_gone" makes the app ask for its list again (C-04)', async () => {
    let code = 'not_found';
    const { h, gone } = host({
      call: async () => {
        throw Object.assign(new Error('Nicht gefunden'), { status: 404, code });
      },
    });
    expect(await h.handle({ id: 1, method: 'notes.read', args: { vaultId: 'v', path: 'x.md' } })).toEqual({ type: 'reply', id: 1, ok: false, error: { code: 'not_found', message: 'Nicht gefunden', status: 404 } });
    expect(gone()).toBe(0);
    code = 'module_gone';
    await h.handle({ id: 2, method: 'vaults.list' });
    expect(gone()).toBe(1);
  });

  it('navigate: the same path changes nothing; at most 5 changes a second (C-06)', async () => {
    let t = 0;
    let current = '';
    const { h, paths } = host({ now: () => t, currentPath: () => current });
    expect(await h.handle({ id: 1, method: 'navigate', args: { path: '' } })).toMatchObject({ ok: true });
    expect(paths).toEqual([]);
    for (let i = 0; i < 5; i++) expect(await h.handle({ id: 2, method: 'navigate', args: { path: `p${i}` } })).toMatchObject({ ok: true });
    expect(await h.handle({ id: 3, method: 'navigate', args: { path: 'p9' } })).toMatchObject({ ok: false, error: { code: 'busy' } });
    t = 1500;
    current = 'p4';
    expect(await h.handle({ id: 4, method: 'navigate', args: { path: 'p9' } })).toMatchObject({ ok: true });
    expect(paths).toHaveLength(6);
  });

  it('a path from the hash reaches the module only when it is a plain sub-path (C-09)', () => {
    expect(safeModulePath('list/3/')).toBe('list/3');
    expect(safeModulePath(null)).toBe('');
    for (const p of ['../x', '%2e%2e', 'a b', 'x'.repeat(201)]) expect(safeModulePath(p)).toBe('');
  });

  it('at most MODULE_FRAME_LIMITS.pending calls wait at once', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { h } = host({ call: () => gate.then(() => 1) });
    const waiting = Array.from({ length: MODULE_FRAME_LIMITS.pending }, (_, i) => h.handle({ id: i, method: 'learn.stats' }));
    expect(await h.handle({ id: 99, method: 'learn.stats' })).toMatchObject({ ok: false, error: { code: 'busy' } });
    release();
    expect((await Promise.all(waiting)).every((r) => r?.ok)).toBe(true);
    expect(await h.handle({ id: 100, method: 'learn.stats' })).toMatchObject({ ok: true });
  });

  it('theme tokens are app variables only', () => {
    for (const k of MODULE_THEME_TOKENS) expect(k.startsWith('--')).toBe(true);
  });
});

describe('installed modules in the register', () => {
  const info: ModuleInfo = { id: 'dash', version: '1.0.0', name: 'Dashboard', icon: 'layout-dashboard', builtin: false, order: 30, i18n: { en: { name: 'Dash' } }, entry: 'module-files/dash/' + 'a'.repeat(32) + '/index.html' };

  it('become entries with their route, symbol and name; stable while unchanged', () => {
    const d = installedDef(info);
    expect(d.route).toEqual({ name: 'module', id: 'dash', path: null });
    expect(d.match({ name: 'module', id: 'dash', path: 'x' })).toBe(true);
    expect(d.match({ name: 'module', id: 'other', path: null })).toBe(false);
    expect(d.inPill).toBe(true);
    expect(d.icon).toBe(MODULE_ICONS['layout-dashboard']);
    expect(d.label()).toBe('Dashboard');
    expect(installedDef({ ...info })).toBe(d);
    expect(installedDef({ ...info, version: '1.0.1' })).not.toBe(d);
  });

  it('sit in order among the built-in ones; without nav no pill entry; a built-in id is never taken over', () => {
    const ids = allModules([{ ...info, order: 15 }, { ...info, id: 'quiet', order: null }, { ...info, id: 'ai', order: 99 }]).map((m) => m.manifest.id);
    expect(ids).toEqual(['home', 'ai', 'dash', 'learn', 'quiet']);
    expect(allModules([{ ...info, id: 'quiet', order: null }]).find((m) => m.manifest.id === 'quiet')?.inPill).toBe(false);
  });

  it('unknown symbols show the puzzle piece (no prototype keys)', () => {
    expect(moduleIcon('nope')).toBe(Puzzle);
    expect(moduleIcon('constructor')).toBe(Puzzle);
    expect(moduleIcon(undefined)).toBe(Puzzle);
  });
});
