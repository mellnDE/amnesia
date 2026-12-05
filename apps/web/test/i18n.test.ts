/// <reference types="node" />
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseAst } from 'rolldown/parseAst';
import { AI_PROVIDER_LABELS, CAPABILITY_LABELS, EN, hasTranslation, locale, MODULE_PERMISSION_TEXT, pickLanguage, setLanguage, t, tn } from '@vault/shared';
import { CONDITION_OPS } from '@vault/bases';
import { formatShortcut } from '../src/lib/util';
import { formatDate } from '../src/lib/date-format';

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '../../..');
const SOURCES = ['apps/web/src', 'packages/editor/src', 'packages/bases/src', 'packages/markdown/src', 'packages/api-client/src'];

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e: fs.Dirent) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : [];
  });
}

/** Literal keys of t('…'), tr('…') (alias), tn(n, '…', '…') and tx('…', '…') calls. */
function translationKeys(): Map<string, string> {
  const keys = new Map<string, string>();
  const walk = (n: any, file: string) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach((c) => walk(c, file));
    if (n.type === 'CallExpression' && n.callee?.type === 'Identifier' && ['t', 'tr', 'tn'].includes(n.callee.name)) {
      const args = n.callee.name === 'tn' ? n.arguments.slice(1, 3) : n.arguments.slice(0, 1);
      for (const a of args) if (a?.type === 'Literal' && typeof a.value === 'string') keys.set(a.value, file);
    }
    // tx('Kontext', 'Text') (2.18.2, Q-129): the entry "Kontext|Text" must exist (the plain one is no proof).
    if (n.type === 'CallExpression' && n.callee?.type === 'Identifier' && n.callee.name === 'tx') {
      const [c, x] = n.arguments;
      if (c?.type === 'Literal' && x?.type === 'Literal') keys.set(`${c.value}|${x.value}`, file);
    }
    for (const k in n) if (k !== 'start' && k !== 'end') walk(n[k], file);
  };
  for (const dir of SOURCES)
    for (const file of sourceFiles(path.join(ROOT, dir))) {
      const src = fs.readFileSync(file, 'utf8');
      walk(parseAst(src, { lang: file.endsWith('x') ? 'tsx' : 'ts' }, file), path.relative(ROOT, file));
    }
  return keys;
}

beforeEach(() => setLanguage('de'));
afterEach(() => setLanguage('de'));

describe('translations', () => {
  it('has an English text for every t() key of the clients', () => {
    const keys = translationKeys();
    expect(keys.size).toBeGreaterThan(1000);
    const missing = [...keys].filter(([k]) => !hasTranslation(k)).map(([k, f]) => `${f}: ${k}`);
    expect(missing).toEqual([]);
  });

  it('has English translations for shared provider, capability, module permission, and base filter tables', () => {
    const tableKeys = [
      ...Object.values(AI_PROVIDER_LABELS),
      ...Object.values(CAPABILITY_LABELS),
      ...Object.values(MODULE_PERMISSION_TEXT).flatMap((v) => (v.warn ? [v.label, v.desc, v.warn] : [v.label, v.desc])),
      ...CONDITION_OPS.map((o) => o.label).filter((l) => l.length > 2 && l !== 'linksTo'),
    ];
    setLanguage('de');
    const missing = tableKeys.filter((k) => !hasTranslation(k));
    expect(missing).toEqual([]);
  });

  it('keeps the placeholders of every entry', () => {
    // Widget placeholders have English aliases ({vorname} = {firstname} …).
    const ALIAS: Record<string, string> = { vorname: 'firstname', datum: 'date', uhrzeit: 'time', wochentag: 'weekday' };
    const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => ALIAS[m[1]] ?? m[1]).sort();
    const broken = Object.entries(EN).filter(([de, en]) => vars(de).join() !== vars(en).join());
    expect(broken).toEqual([]);
  });

  it('translates with placeholders, plural and fallback', () => {
    expect(t('Neuer Vault')).toBe('Neuer Vault');
    setLanguage('en');
    expect(t('Neuer Vault')).toBe('New vault');
    expect(t('„{name}“ archiviert', { name: 'X' })).toBe('“X” archived');
    expect(tn(1, '{n} Notiz', '{n} Notizen')).toBe('1 note');
    expect(tn(3, '{n} Notiz', '{n} Notizen')).toBe('3 notes');
    expect(t('Gibt es nicht')).toBe('Gibt es nicht');
    expect(locale()).toBe('en-US');
  });

  it('picks the language from the setting or the browser', () => {
    expect(pickLanguage('de', 'en-US')).toBe('de');
    expect(pickLanguage('auto', 'de-AT')).toBe('de');
    expect(pickLanguage('auto', 'fr-FR')).toBe('en');
  });

  it('formats shortcuts and dates in the current language', () => {
    expect(formatShortcut('Mod+Shift+F', false)).toBe('Strg+Umschalt+F');
    setLanguage('en');
    expect(formatShortcut('Mod+Shift+F', false)).toBe('Ctrl+Shift+F');
    expect(formatDate(new Date(2026, 9, 6, 9, 5), t('dddd, D. MMMM YYYY'))).toBe('Tuesday, October 6, 2026');
  });
});
