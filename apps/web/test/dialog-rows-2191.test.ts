/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/** 2.19.1, B-25 … B-28: rows with a role select and long names stay inside their dialog or page. */

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const CSS = read('src/styles.css').replace(/\/\*[\s\S]*?\*\//g, '');

const rule = (selector: string) => {
  const at = CSS.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return CSS.slice(at, CSS.indexOf('}', at));
};
/** a,b,c specificity for the simple selectors used here (classes and element names). */
const specificity = (selector: string) => {
  const classes = selector.match(/\.[\w-]+/g)?.length ?? 0;
  const elements = selector.replace(/\.[\w-]+/g, ' ').trim().split(/\s+/).filter(Boolean).length;
  return classes * 100 + elements;
};

describe('role select in list rows (B-25)', () => {
  it('its width beats "select.input { width: 100% }"', () => {
    expect(CSS).toContain('select.input');
    expect(CSS).not.toMatch(/(^|\n)\.role-select \{/);
    expect(specificity('.input.role-select')).toBeGreaterThan(specificity('select.input'));
    expect(rule('.input.role-select')).toContain('width: 140px');
  });
  it('wraps below the name on phones', () => {
    expect(rule('.list-item:has(> .role-select)')).toContain('flex-wrap: wrap');
  });
  it('long names break instead of pushing the row wider', () => {
    expect(rule('.list-item > .flex-fill')).toContain('overflow-wrap: anywhere');
  });
});

describe('invite vault rows (B-26)', () => {
  it('the role select keeps its own width against the wide setting rule further down', () => {
    const own = '.setting-item.wide .setting-control .invite-vault .input.auto-width';
    const wide = '.setting-item.wide .setting-control .input';
    expect(specificity(own)).toBeGreaterThan(specificity(wide));
    expect(rule(own)).toContain('width: auto');
    expect(rule(own)).toContain('flex: none');
    expect(rule(wide)).toContain('width: 100%');
    expect(rule('.invite-vault > .flex-fill')).toContain('overflow-wrap: anywhere');
  });
});

describe('long names on pages (B-27, B-28)', () => {
  it('the group detail column can shrink and its head wraps', () => {
    expect(rule('.groups-layout')).toContain('minmax(0, 1fr)');
    expect(CSS).not.toContain('.groups-layout { grid-template-columns: 1fr; }');
    expect(rule('.groups-detail-head')).toContain('flex-wrap: wrap');
    expect(rule('.groups-detail-head .admin-list-title')).toContain('overflow-wrap: anywhere');
  });
  it('a vault card title breaks', () => {
    expect(rule('.vault-card h3')).toContain('overflow-wrap: anywhere');
  });
  it('the model table scrolls in its own box', () => {
    expect(read('src/screens/AdminAi.tsx')).toMatch(/<div className="table-scroll">\s*<table className="table ai-models">/);
  });
});
