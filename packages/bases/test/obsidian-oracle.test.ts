import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { applyEdit, removeProperty, setProperty, updateFrontmatter } from '@vault/markdown';
import * as E from '../src/edits.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BaseContext, ObjectValue, buildCondition, frontmatterBlock, groupValueFor, kanbanColumns, mapConfig, mapMarkers, newItemDefaults, operatorLabel, operatorsFor, parseBase, propertyWidgets, formulaWidgets, runView, summaryValue, widgetOf, type BaseFile, type Value } from '../src/index.js';
const F = fileURLToPath(new URL('./fixtures/obsidian-1.14.4/', import.meta.url));
/**
 * Regression test against Obsidian 1.14.4 itself: the expected values were measured in the real app
 * (scripts/obsidian-oracle, see docs/BASES.md) – every formula on every file, all views (order, groups,
 * kanban columns, counts), summaries, search and new items must match exactly.
 */
it('matches Obsidian 1.14.4 on the oracle vault', () => {
  const files = JSON.parse(readFileSync(F + 'files.json', 'utf8'));
  const oracle = JSON.parse(readFileSync(F + 'obsidian.json', 'utf8'));
  const { config, error } = parseBase(readFileSync(F + 'Oracle.base', 'utf8'));
  if (error) throw new Error(error);
  const show = (v: Value | null) => (v == null ? { t: 'Null', s: 'null' } : { t: v.typeName, s: v.toString() });
  const diffs: unknown[] = [];
  const r1 = runView(config, 0, files, { thisPath: 'Oracle.base' });
  const ctx = r1.context;
  for (const [path, vals] of Object.entries<any>(oracle.files)) {
    const f = ctx.byPath.get(path);
    if (!f) { diffs.push({ path, missing: true }); continue; }
    const row = ctx.row(f);
    for (const [k, exp] of Object.entries<any>(vals)) {
      let got: any;
      try { got = show(row.getValue('formula.' + k)); } catch (e) { got = { err: (e as Error).message }; }
      if (exp.t === 'JSnull') exp.t = 'Null', exp.s = 'null';
      const same = exp.err || got.err ? !!exp.err === !!got.err : exp.t === got.t && (exp.t === 'Error' || exp.s === got.s);
      if (!same) diffs.push({ path, k, expr: config.formulas[k], exp, got });
    }
  }
  config.views.forEach((v, i) => {
    const r = runView(config, i, files, { thisPath: 'Oracle.base' });
    const o = oracle.views[v.name];
    if (!o) return;
    const rows = r.rows.map((x) => x.file.path);
    if (JSON.stringify(rows) !== JSON.stringify(o.rows)) diffs.push({ view: v.name, rows, exp: o.rows });
    const groups = r.grouped ? r.groups.map((g) => ({ key: show(g.key), rows: g.rows.map((x) => x.file.path) })) : [{ key: null, rows }];
    if (JSON.stringify(groups) !== JSON.stringify(o.groups)) diffs.push({ view: v.name, groups, exp: o.groups });
    if (r.total !== o.count) diffs.push({ view: v.name, count: r.total, exp: o.count });
    if (o.columns) {
      const cols = kanbanColumns(r).map((g) => ({ key: show(g.key), rows: g.rows.map((x) => x.file.path) }));
      if (JSON.stringify(cols) !== JSON.stringify(o.columns)) diffs.push({ view: v.name, cols, exp: o.columns });
    }
    if (o.summaries) for (const [key, exp] of Object.entries<any>(o.summaries)) {
      const [prop, name] = key.split(':');
      const got = show(summaryValue(config, r.context, r.rows, prop, name));
      const e2 = exp.t === 'JSnull' ? { t: 'Null', s: 'null' } : exp;
      if (!(e2.t === got.t && e2.s === got.s)) diffs.push({ view: v.name, summary: key, exp, got });
    }
  });
  for (const [q, exp] of Object.entries<any>(oracle.search)) {
    const rows = runView(config, 0, files, { thisPath: 'Oracle.base', search: q }).rows.map((x) => x.file.path);
    if (JSON.stringify(rows) !== JSON.stringify(exp)) diffs.push({ search: q, rows, exp });
  }
  for (const [name, exp] of Object.entries<any>(oracle.newItems)) {
    const i = config.views.findIndex((v) => v.name === name);
    const d = newItemDefaults(config, config.views[i], ctx, {});
    const got = { path: d.folder + '/Unbenannt.md', content: frontmatterBlock(d.frontmatter) };
    if (JSON.stringify(got) !== JSON.stringify(exp)) diffs.push({ newItem: name, got, exp });
  }
  expect(diffs).toEqual([]);
});

/** Writes measured in Obsidian: .base changes through its config API, cell edits/kanban moves, maps plugin. */
it('writes .base files, frontmatter and map configs like Obsidian 1.14.4 (+ Maps 0.2.2)', () => {
  const o = JSON.parse(readFileSync(F + 'obsidian-writes.json', 'utf8'));
  const T0 = readFileSync(F + 'T0.base', 'utf8');
  const diffs: unknown[] = [];
  for (const w of o.writes) {
    const op = w.op;
    let ours = '';
    switch (op.op) {
      case 'sort': ours = E.editSort(T0, op.view, op.prop, op.dir); break;
      case 'groupBy': ours = E.editGroupBy(T0, op.view, op.g); break;
      case 'groupOrder': ours = E.editGroupOrder(T0, op.view, op.values); break;
      case 'order': ours = E.editOrder(T0, op.view, op.ids); break;
      case 'summary': ours = E.editSummary(T0, op.view, op.prop, op.name); break;
      case 'limit': ours = E.editLimit(T0, op.view, op.limit); break;
      case 'viewFilters': ours = E.editViewFilters(T0, op.view, op.filters ?? undefined); break;
      case 'globalFilters': ours = E.editGlobalFilters(T0, op.filters ?? undefined); break;
      case 'formula': ours = E.editFormula(T0, op.name, op.expr); break;
      case 'removeFormula': ours = E.editRemoveFormula(T0, op.name); break;
      case 'addView': ours = E.editAddView(T0, op.type, op.name); break;
      case 'duplicateView': ours = E.editDuplicateView(T0, op.view, op.name); break;
      case 'deleteView': ours = E.editDeleteView(T0, op.view); break;
      case 'moveView': ours = E.editMoveView(T0, op.from, op.to); break;
      case 'renameView': ours = E.editRenameView(T0, op.view, op.name); break;
      case 'viewOption': ours = E.editViewOption(T0, op.view, op.key, op.value); break;
      case 'displayName': ours = E.editDisplayName(T0, op.prop, op.name); break;
    }
    const a = parse(ours), b = parse(w.text);
    if (JSON.stringify(a) !== JSON.stringify(b)) diffs.push({ op, ours: a, obsidian: b });
  }
  // frontmatter writes
  const files: BaseFile[] = JSON.parse(readFileSync(F + 'files-maps.json', 'utf8'));
  const ctx = new BaseContext(files);
  for (const f of o.fm) {
    const s = f.s;
    const props = parse((/^---\n([\s\S]*?)\n---/.exec(s.content) ?? [, ''])[1]) ?? {};
    let key: string, after: unknown;
    if (s.kind === 'cell') ({ key, after } = E.cellWrite(props, s.key, s.value));
    else {
      const k = ObjectValue.fromFrontMatter(ctx, null, { [s.prop]: s.to }).get(s.prop);
      const inferred: Record<string, string> = Array.isArray(props[s.prop]) ? { [s.prop]: 'multitext' } : {};
      ({ key, after } = E.cellWrite(props, s.prop, groupValueFor(k, 'note.' + s.prop, ctx, '', inferred), true));
    }
    const edit = updateFrontmatter(s.content, (doc) => (after === undefined ? removeProperty(doc, key) : setProperty(doc, key, after)));
    const ours = edit ? applyEdit(s.content, edit) : s.content;
    if (ours !== f.content) diffs.push({ fm: s, ours, obsidian: f.content });
  }
  // maps
  const { config } = parseBase(readFileSync(F + 'Karten.base', 'utf8'));
  config.views.forEach((v, i) => {
    const r = runView(config, i, files, { thisPath: 'Karten.base' });
    const cfg = mapConfig(v, r.context, false);
    const exp = o.maps[v.name];
    const c2 = { coordinatesProp: cfg.coordinatesProp, markerIconProp: cfg.markerIconProp, markerColorProp: cfg.markerColorProp, mapHeight: cfg.mapHeight, defaultZoom: cfg.defaultZoom, center: cfg.center, maxZoom: cfg.maxZoom, minZoom: cfg.minZoom, mapTiles: cfg.mapTiles, mapTilesDark: cfg.mapTilesDark };
    const { currentTileSetId, ...e2 } = exp.cfg;
    if (JSON.stringify(c2) !== JSON.stringify(e2)) diffs.push({ map: v.name, cfg: c2, exp: e2 });
    if (cfg.coordinatesProp) {
      const m = mapMarkers(r.rows, cfg).map((x) => ({ path: x.row.file.path, at: x.at, icon: x.icon, color: x.color ?? 'var(--bases-map-marker-background)' }));
      const em = [...exp.markers].sort((a: any, b: any) => a.path.localeCompare(b.path));
      m.sort((a, b) => a.path.localeCompare(b.path));
      if (JSON.stringify(m) !== JSON.stringify(em)) diffs.push({ map: v.name, markers: m, exp: em });
    }
  });
  expect(diffs).toEqual([]);
});

/** Expressions written by Obsidian's filter editor and which operators it offers per property type. */
it('builds filter conditions like Obsidian\'s filter editor', () => {
  const o = JSON.parse(readFileSync(F + 'obsidian-filters.json', 'utf8'));
  const types = { bewertung: 'number', gelesen: 'checkbox', datum: 'date', zeit: 'text', liste: 'multitext', autor: 'text', reihe: 'text', Kategorie: 'text' };
  const map: Record<string, string> = { '==': 'is', '!=': 'isNot', '>': 'gt', '>=': 'gte', '<': 'lt', '<=': 'lte', contains: 'contains', startswith: 'startsWith', endswith: 'endsWith', isempty: 'empty', containsany: 'containsAny', containsall: 'containsAll', hastag: 'hasTag', infolder: 'inFolder', haslink: 'linksTo', hasproperty: 'hasProperty' };
  const NOT: Record<string, string> = { contains: 'notContains', startsWith: 'notStartsWith', endsWith: 'notEndsWith', empty: 'notEmpty', containsAny: 'notContainsAny', containsAll: 'notContainsAll', hasTag: 'notHasTag', inFolder: 'notInFolder', linksTo: 'notLinksTo', hasProperty: 'notHasProperty' };
  const diffs: unknown[] = [];
  for (const [prop, op, inv, val, exp] of o) {
    let ours = map[op]; if (inv) ours = NOT[ours];
    const offered = operatorsFor(prop, widgetOf(prop, types)).includes(ours);
    if (String(exp).startsWith('ERR')) { if (offered) diffs.push({ prop, op, offered }); continue; }
    if (!offered) diffs.push({ prop, op, notOffered: true });
    const value = Array.isArray(val) ? val.join(', ') : val === null ? '' : String(val);
    const got = buildCondition({ property: prop, op: ours, value }, types);
    if (got !== exp) diffs.push({ prop, op, inv, got, exp });
  }
  expect(diffs).toEqual([]);
});

describe('kanban column drag measured in Obsidian 1.14.4 (scripts/obsidian-oracle/ui/coldrag.js)', () => {
  it('writes groupOrder like Obsidian (before "order", "Keine" as an empty item)', async () => {
    const { readFileSync } = await import('node:fs');
    const { editGroupOrder } = await import('../src/edits.js');
    const dir = new URL('./fixtures/obsidian-1.14.4/', import.meta.url);
    const before = readFileSync(new URL('UI-before-coldrag.base', dir), 'utf8');
    const after = readFileSync(new URL('UI-after-coldrag.base', dir), 'utf8');
    // "Gelesen" dragged in front of "Keine" (null), "In Arbeit", "Offen".
    expect(editGroupOrder(before, 3, ['Gelesen', null, 'In Arbeit', 'Offen'])).toBe(after);
  });
});

describe('filter editor operators measured in Obsidian 1.14.4 (scripts/obsidian-oracle/ui/fops3.js)', () => {
  const dir = new URL('./fixtures/obsidian-1.14.4/', import.meta.url);
  // The same vault through our server (/base-data), taken together with the Obsidian measurement.
  const files = JSON.parse(readFileSync(new URL('files-widgets.json', dir), 'utf8'));
  const list: BaseFileLike[] = Array.isArray(files) ? files : files.files;
  type BaseFileLike = { path?: string; props?: Record<string, unknown> };
  it('infers property widgets like Obsidian', () => {
    const obs: Record<string, string> = JSON.parse(readFileSync(new URL('obsidian-property-widgets.json', dir), 'utf8'));
    const ours = propertyWidgets(list);
    const diffs = Object.entries(obs).filter(([k, w]) => ours[k] !== w).map(([k, w]) => ({ k, obsidian: w, ours: ours[k] }));
    expect(diffs).toEqual([]);
  });
  it('offers the same operators, in the same order, with the same labels', () => {
    const obs: Record<string, string[]> = JSON.parse(readFileSync(new URL('obsidian-filter-operators.json', dir), 'utf8'));
    const widgets = propertyWidgets(list);
    const FN: Record<string, string> = { '==': 'is', '!=': 'isNot', '<': 'lt', '<=': 'lte', '>': 'gt', '>=': 'gte', haslink: 'linksTo', infolder: 'inFolder', hastag: 'hasTag', hasproperty: 'hasProperty', startswith: 'startsWith', endswith: 'endsWith', isempty: 'empty', contains: 'contains', containsany: 'containsAny', containsall: 'containsAll' };
    const NOT: Record<string, string> = { linksTo: 'notLinksTo', inFolder: 'notInFolder', hasTag: 'notHasTag', hasProperty: 'notHasProperty', startsWith: 'notStartsWith', endsWith: 'notEndsWith', empty: 'notEmpty', contains: 'notContains', containsAny: 'notContainsAny', containsAll: 'notContainsAll' };
    const diffs: unknown[] = [];
    for (const [prop, items] of Object.entries(obs)) {
      // Measured as "<!>key=label" (key: ==, !=, <, <=, >, >= or a function name, "!" = negated function).
      const expected = items.map((it) => {
        let key: string;
        let label: string;
        if (['==', '!=', '<=', '>='].includes(it.slice(0, 2)) && it[2] === '=') [key, label] = [it.slice(0, 2), it.slice(3)];
        else if (it[0] === '<' || it[0] === '>') [key, label] = [it[0], it.slice(2)];
        else [key, label] = [it.slice(0, it.indexOf('=')), it.slice(it.indexOf('=') + 1)];
        const op = key.startsWith('!') && key !== '!=' ? NOT[FN[key.slice(1)]] : FN[key];
        return `${op}=${label}`;
      });
      const widget = widgetOf(prop, widgets);
      const got = operatorsFor(prop, widget).map((op) => `${op}=${operatorLabel(op, widget)}`);
      if (JSON.stringify(got) !== JSON.stringify(expected)) diffs.push({ prop, widget, got, expected });
    }
    expect(diffs).toEqual([]);
  });
  it('types formula columns like Obsidian (formula evaluated on a mock note)', () => {
    const obs: Record<string, string[]> = JSON.parse(readFileSync(new URL('obsidian-formula-operators.json', dir), 'utf8'));
    const { config } = parseBase(readFileSync(new URL('Oracle.base', dir), 'utf8'));
    const widgets = { ...propertyWidgets(list), ...formulaWidgets(config.formulas, propertyWidgets(list), list as BaseFile[]) };
    const diffs: unknown[] = [];
    for (const [prop, items] of Object.entries(obs)) {
      const widget = widgetOf(prop, widgets);
      const got = operatorsFor(prop, widget).map((op) => operatorLabel(op, widget));
      const expLabels = items.map((it) => (/^(==|!=|<=|>=)=/.test(it) ? it.slice(3) : /^[<>]=/.test(it) ? it.slice(2) : it.slice(it.indexOf('=') + 1)));
      if (JSON.stringify(got) !== JSON.stringify(expLabels)) diffs.push({ prop, expr: config.formulas[prop.slice(8)], widget, got: got.join(' | '), expected: expLabels.join(' | ') });
    }
    expect(diffs).toEqual([]);
  });
});
