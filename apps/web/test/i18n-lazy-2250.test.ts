/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { EN, englishReady, loadEnglish, setLanguage, t } from '@vault/shared';

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '../../..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e: fs.Dirent) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

describe('English texts on demand (R3-P06, 2.25)', () => {
  it('the shared index does not import the dictionary statically', () => {
    for (const f of ['packages/shared/src/i18n.ts', 'packages/shared/src/index.ts']) expect(read(f), f).not.toMatch(/^\s*(?:import|export)\s[^;]*from\s+'\.\/i18n-en(?:\.js)?'/m);
    expect(read('packages/shared/src/i18n.ts')).toContain("import('./i18n-en.js')");
  });

  it('only the standalone export runtime imports the dictionary statically in the web client', () => {
    const hits = files(path.join(ROOT, 'apps/web/src')).filter((f) => /from\s+'[^']*i18n-en'/.test(fs.readFileSync(f, 'utf8')));
    expect(hits.map((f) => path.relative(ROOT, f))).toEqual(['apps/web/src/screens/ai/ui/export-runtime.ts']);
  });

  it('the first render waits for the English texts', () => {
    expect(read('apps/web/src/main.tsx')).toMatch(/englishPending\(\)[\s\S]*\.then\(mount\)/);
    expect(read('apps/web/src/App.tsx')).toMatch(/useEnglishReady/);
    expect(read('apps/web/src/lib/settings.ts')).toMatch(/lang === 'en' && !englishReady\(\) \? 'de' : lang/);
  });

  it('translates once registered (test setup), loading again is a no-op', async () => {
    expect(englishReady()).toBe(true);
    const size = Object.keys(EN).length;
    expect(size).toBeGreaterThan(1000);
    await loadEnglish();
    expect(Object.keys(EN).length).toBe(size);
    setLanguage('en');
    expect(t('Abbrechen')).toBe('Cancel');
    setLanguage('de');
    expect(t('Abbrechen')).toBe('Abbrechen');
  });
});
