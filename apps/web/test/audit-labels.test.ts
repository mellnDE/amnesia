/// <reference types="node" />
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { AUDIT_AREA_NAMES, AUDIT_AREA_SHORT, AUDIT_LABELS, hasTranslation, setLanguage } from '@vault/shared';
import { auditDetailNode, auditDetails, auditLabel } from '../src/screens/audit-labels';

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '../../..');

function serverFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e: fs.Dirent) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? serverFiles(p) : /\.ts$/.test(e.name) ? [p] : [];
  });
}

afterEach(() => setLanguage('de'));

describe('audit log labels (2.18.1, U-7)', () => {
  it('has a readable name for every action the server logs', () => {
    const actions = new Set<string>();
    for (const file of serverFiles(path.join(ROOT, 'apps/server/src')))
      for (const m of fs.readFileSync(file, 'utf8').matchAll(/\.audit\([^,()]*(?:\([^()]*\))?[^,()]*,\s*'([a-zA-Z_.-]+)'/g)) actions.add(m[1]);
    expect(actions.size).toBeGreaterThan(50);
    expect([...actions].filter((a) => auditLabel(a) === a)).toEqual([]);
  });

  it('has an English text for every action and area name (2.25: the names live in @vault/shared)', () => {
    const names = [...Object.values(AUDIT_LABELS), ...Object.values(AUDIT_AREA_NAMES), ...Object.values(AUDIT_AREA_SHORT)];
    expect(names.filter((n) => !hasTranslation(n))).toEqual([]);
  });

  it('shows the code of unknown actions and translates known ones', () => {
    expect(auditLabel('vault.create')).toBe('Vault erstellt');
    expect(auditLabel('something.new')).toBe('something.new');
    setLanguage('en');
    expect(auditLabel('vault.create')).toBe('Vault created');
  });

  it('turns the details into one compact line', () => {
    expect(auditDetails(null)).toBe('');
    expect(auditDetails(undefined)).toBe('');
    expect(auditDetails({ name: 'Garten', by: 'ai', skipped: undefined, empty: '', list: [] })).toBe('name: Garten · by: ai');
    expect(auditDetails({ lockRead: true, vaults: ['a', 'b'] })).toBe('lockRead: ja · vaults: a, b');
    // R3-U08: nested values without JSON quotes
    expect(auditDetails({ nested: { a: 1 } })).toBe('nested: (a: 1)');
    expect(auditDetails({ scope: { kind: 'vaults', vaultIds: ['v1', 'v2'] } })).toBe('scope: (kind: vaults, vaultIds: v1, v2)');
    expect(auditDetails('plain')).toBe('plain');
    const long = auditDetails({ path: 'x'.repeat(300) });
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long.endsWith('…')).toBe(true);
    expect(auditDetails(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`key${i}`, 'value value value'])))).toHaveLength(200);
  });
});

describe('unfolded details (R3-U08, 2.25)', () => {
  it('shows nested objects as key/value lists instead of JSON text', () => {
    expect(auditDetailNode({ kind: 'vaults', vaultIds: ['v1', 'v2'], empty: '', gone: undefined })).toEqual({
      kind: 'map',
      rows: [
        ['kind', { kind: 'text', text: 'vaults' }],
        ['vaultIds', { kind: 'text', text: 'v1, v2' }],
      ],
    });
    expect(auditDetailNode({ scope: { kind: 'all' } })).toEqual({ kind: 'map', rows: [['scope', { kind: 'map', rows: [['kind', { kind: 'text', text: 'all' }]] }]] });
  });

  it('lists arrays of objects, keeps plain values as text', () => {
    expect(auditDetailNode([{ a: 1 }, { b: false }])).toEqual({
      kind: 'list',
      items: [
        { kind: 'map', rows: [['a', { kind: 'text', text: '1' }]] },
        { kind: 'map', rows: [['b', { kind: 'text', text: 'nein' }]] },
      ],
    });
    expect(auditDetailNode(true)).toEqual({ kind: 'text', text: 'ja' });
    expect(auditDetailNode(null)).toEqual({ kind: 'text', text: '–' });
    expect(auditDetailNode([])).toEqual({ kind: 'text', text: '–' });
    expect(auditDetailNode({})).toEqual({ kind: 'text', text: '–' });
    expect(auditDetailNode('x'.repeat(500))).toEqual({ kind: 'text', text: 'x'.repeat(500) });
  });

  it('falls back to compact JSON only below four levels', () => {
    const deep = { a: { b: { c: { d: { e: 1 } } } } };
    const node = auditDetailNode(deep);
    let n = node;
    for (let i = 0; i < 4; i++) n = (n as { kind: 'map'; rows: [string, typeof n][] }).rows[0][1];
    expect(n).toEqual({ kind: 'text', text: '{"e":1}' });
  });

  it('has no JSON text block left in the panel', () => {
    const src = fs.readFileSync(path.join(ROOT, 'apps/web/src/screens/AdminAudit.tsx'), 'utf8');
    expect(src).not.toMatch(/JSON\.stringify\(v, null/);
    expect(src).toContain('pl-det-sub');
  });
});
