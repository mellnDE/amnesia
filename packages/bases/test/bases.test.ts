import { describe, expect, it } from 'vitest';
import {
  BaseContext,
  DateValue,
  DurationValue,
  FileValue,
  LinkValue,
  ListValue,
  NullValue,
  ObjectValue,
  PrimitiveValue,
  RelativeDateValue,
  TagValue,
  UrlValue,
  Value,
  allGroups,
  buildCondition,
  canMoveBetweenGroups,
  editBase,
  evaluate,
  fromPropertyId,
  frontmatterBlock,
  groupValueFor,
  kanbanColumns,
  newItemDefaults,
  parseBase,
  parseCondition,
  parseExpression,
  runView,
  setViewKey,
  summaryOptions,
  summaryValue,
  toFrontmatter,
  toPropertyId,
  type BaseFile,
} from '../src/index.js';

/*
 * Expected values follow Obsidian 1.14 (behaviour reverse engineered from app.js; see docs/BASES.md).
 */

const NOW = new Date(2025, 4, 15, 12, 0, 0).getTime();
const day = 86400_000;

const files: BaseFile[] = [
  { path: 'Bücher/Dune.md', size: 120, ctime: NOW - 10 * day, mtime: NOW - day, props: { autor: 'Herbert', seiten: 600, gelesen: true, bewertung: 5, datum: '2025-05-01', tags: ['buch', 'scifi'], reihe: '[[Dune Reihe]]', web: 'https://dune.example', ort: '52.5, 13.4' }, tags: ['buch', 'scifi'], links: ['Dune Reihe.md'] },
  { path: 'Bücher/Faust.md', size: 80, ctime: NOW - 100 * day, mtime: NOW - 50 * day, props: { autor: 'Goethe', seiten: 200, gelesen: false, bewertung: 4, datum: '2024-12-24' }, tags: ['buch', 'klassiker'], links: [] },
  { path: 'Bücher/Momo.md', size: 50, ctime: NOW - 5 * day, mtime: NOW - 2 * day, props: { autor: 'Ende', seiten: '300', gelesen: true }, tags: ['buch/kinder'], links: ['Bücher/Dune.md'] },
  { path: 'Dune Reihe.md', size: 10, ctime: NOW, mtime: NOW, props: {}, tags: [], links: [] },
  { path: 'Bilder/cover.png', size: 9999, ctime: NOW, mtime: NOW },
];

const ctx = new BaseContext(files, { now: NOW, formulas: { proSeite: 'bewertung / seiten * 100', doppelt: 'formula.proSeite * 2', kaputt: 'gibtsnicht()' }, thisPath: 'Dune Reihe.md' });
const row = (path: string) => ctx.row(ctx.byPath.get(path)!);
const ev = (expr: string, path = 'Bücher/Dune.md') => evaluate(expr, row(path));

/** Plain JS form of a value for assertions. */
function js(v: Value): unknown {
  if (v instanceof NullValue) return null;
  if (v instanceof ListValue) return v.items().map(js);
  if (v instanceof PrimitiveValue && !(v instanceof LinkValue)) return v.data;
  return v.toString();
}
const val = (expr: string, path?: string) => js(ev(expr, path));

describe('expression parser', () => {
  it('respects precedence and associativity', () => {
    expect(val('1 + 2 * 3')).toBe(7);
    expect(val('(1 + 2) * 3')).toBe(9);
    expect(val('10 - 4 - 3')).toBe(3);
    expect(val('!false && 1 < 2 || false')).toBe(true);
    expect(val('-seiten + 1')).toBe(-599);
  });
  it('reports syntax errors', () => {
    expect(() => parseExpression('1 +')).toThrow(/unvollständig|erwartet/);
    expect(() => parseExpression('"offen')).toThrow(/nicht abgeschlossen/);
  });
  it('accepts only Obsidian\'s grammar (no ternary, objects, ===, unary +, backticks)', () => {
    for (const bad of ['a ? 1 : 2', '{a: 1}', '1 === 1', '+1', '`x`', '1 !== 2']) expect(() => parseExpression(bad), bad).toThrow();
    expect(val('-(2 * 3)')).toBe(-6);
    expect(val("'it\\'s'")).toBe("it's");
  });
  it('parses regex literals and division', () => {
    expect(val('/^Her/.matches(autor)')).toBe(true);
    expect(val('seiten / 2')).toBe(300);
  });
});

describe('values like Obsidian', () => {
  it('note properties: bare name, note.x, note["x"], case-insensitive', () => {
    expect(val('autor')).toBe('Herbert');
    expect(val('AUTOR')).toBe('Herbert');
    expect(val('note.seiten')).toBe(600);
    expect(val('note["gelesen"]')).toBe(true);
    expect(val('fehlt')).toBe(null);
  });
  it('converts frontmatter strings: [[links]], URLs, dates; tags become tags', () => {
    expect(ev('reihe')).toBeInstanceOf(LinkValue);
    expect(ev('web')).toBeInstanceOf(UrlValue);
    expect(ev('datum')).toBeInstanceOf(DateValue);
    expect((ev('datum') as DateValue).time).toBe(false);
    expect(ev('tags').toString()).toBe('#buch, #scifi');
    expect(ev('tags')).toBeInstanceOf(ListValue);
    expect((ev('tags') as ListValue).get(0)).toBeInstanceOf(TagValue);
    // Numbers in text stay text (Obsidian does not use the property type here).
    expect(val('seiten', 'Bücher/Momo.md')).toBe('300');
  });
  it('file fields', () => {
    expect(val('file.name')).toBe('Dune');
    expect(val('file.name', 'Bilder/cover.png')).toBe('cover.png');
    expect(val('file.basename')).toBe('Dune');
    expect(val('file.fullname')).toBe('Dune.md');
    expect(val('file.folder')).toBe('Bücher');
    expect(val('file.folder', 'Dune Reihe.md')).toBe('/');
    expect(val('file.ext')).toBe('md');
    expect(val('file.size')).toBe(120);
    expect(ev('file.mtime')).toBeInstanceOf(DateValue);
    expect(val('file.tags')).toEqual(['#buch', '#scifi']);
    expect(ev('file')).toBeInstanceOf(FileValue);
    expect(val('file.properties.autor')).toBe('Herbert');
  });
  it('file methods: hasTag (nested), inFolder, hasLink, hasProperty', () => {
    expect(val('file.hasTag("scifi")')).toBe(true);
    expect(val('file.hasTag("buch")', 'Bücher/Momo.md')).toBe(true); // #buch/kinder
    expect(val('file.hasTag("kinder")', 'Bücher/Momo.md')).toBe(false);
    expect(val('file.hasTag("roman", "#klassiker")', 'Bücher/Faust.md')).toBe(true);
    expect(val('file.inFolder("Bücher")')).toBe(true);
    expect(val('file.inFolder("/Bücher/")')).toBe(true);
    expect(val('file.inFolder("Bilder")')).toBe(false);
    expect(val('file.hasLink("Dune")', 'Bücher/Momo.md')).toBe(true);
    expect(val('file.hasLink(link("Dune Reihe"))')).toBe(true);
    // hasProperty is case-sensitive in Obsidian.
    expect(val('file.hasProperty("autor")')).toBe(true);
    expect(val('file.hasProperty("Autor")')).toBe(false);
  });
  it('links, backlinks and link comparison', () => {
    expect(val('file.links.length')).toBe(1);
    expect(val('file.backlinks.length', 'Dune Reihe.md')).toBe(1);
    expect(val('reihe.asFile().name')).toBe('Dune Reihe');
    expect(val('reihe == link("Dune Reihe")')).toBe(true);
    expect(val('reihe == "Dune Reihe"')).toBe(true);
    expect(val('reihe == "[[Dune Reihe]]"')).toBe(true);
    expect(val('reihe.linksTo(file("Dune Reihe"))')).toBe(true);
    expect(val('reihe.toString()')).toBe('[[Dune Reihe]]');
  });
  it('this refers to the base file (or the embedding note)', () => {
    expect(val('this.file.name')).toBe('Dune Reihe');
    expect(val('reihe == this')).toBe(true);
    expect(val('list(reihe).contains(this)')).toBe(true);
    expect(val('file.hasLink(this.file)')).toBe(true);
  });
  it('formulas use other formulas; errors become error values; loops are detected', () => {
    expect(val('formula.doppelt')).toBeCloseTo((5 / 600) * 100 * 2);
    expect(row('Bücher/Dune.md').getValue('formula.kaputt').toString()).toMatch(/^Error: .*gibtsnicht/);
    expect(() => ev('formula.kaputt + 1')).toThrow(/gibtsnicht/);
    const c = new BaseContext(files, { formulas: { a: 'formula.b', b: 'formula.a' } });
    expect(c.row(files[0]).getValue('formula.a').toString()).toMatch(/Endlosschleife/);
  });
});

describe('operators', () => {
  it('== is loose, null-safe; comparisons with null are null', () => {
    expect(val('seiten == "600"')).toBe(true);
    expect(val('gelesen == 1')).toBe(true);
    expect(val('fehlt == null')).toBe(true);
    expect(val('fehlt == ""')).toBe(false);
    expect(val('fehlt > 3')).toBe(null);
    expect(val('!fehlt')).toBe(null);
    expect(val('datum == "2025-05-01"')).toBe(true);
    expect(val('[1] == 1')).toBe(true);
  });
  it('&& and || always give booleans', () => {
    expect(val('autor && seiten')).toBe(true);
    expect(val('fehlt || 0')).toBe(false);
  });
  it('arithmetic: strings concatenate, numbers divide to infinity, wrong types fail', () => {
    expect(val('"a" + 1')).toBe('a1');
    expect(val('fehlt + "x"')).toBe('x');
    expect(val('1 / 0')).toBe(Infinity);
    expect(val('fehlt + 1')).toBe(null);
    expect(() => ev('true + 1')).toThrow(/Ungültiger Operator/);
    expect(val('[1] + [2]')).toEqual([1, 2]);
  });
  it('dates and durations', () => {
    expect(val('datum.format("DD.MM.YYYY")')).toBe('01.05.2025');
    expect(val('datum.year')).toBe(2025);
    expect(val('(datum + "1M").format("YYYY-MM-DD")')).toBe('2025-06-01');
    expect(val('(datum + "2 weeks").format("YYYY-MM-DD")')).toBe('2025-05-15');
    expect(val('(datum - duration("1d")).format("YYYY-MM-DD")')).toBe('2025-04-30');
    expect(val('(datum + "1d").toString()')).toBe('2025-05-02');
    expect(val('(datum + "1h").toString()')).toBe('2025-05-01T01:00:00');
    expect(ev('today() - datum')).toBeInstanceOf(DurationValue);
    expect(val('(today() - datum).days')).toBe(14);
    expect(val('datum < today()')).toBe(true);
    expect(val('datum > "2025-01-01"')).toBe(true);
    expect(val('file.mtime > now() - "1 week"')).toBe(true);
    // Only one unit per duration text (like Obsidian): "1 day 2 hours" is not a duration.
    expect(val('duration("1 day 2 hours")')).toBe(null);
    expect(ev('datum.relative()')).toBeInstanceOf(RelativeDateValue);
    expect(val('date("2025-02-30")')).not.toBe(null);
    expect(val('date("nope")')).toBe(null);
    expect(val('date("20250102").toString()')).toBe('2025-01-02');
    expect(val('datum.isEmpty()')).toBe(false);
  });
});

describe('functions', () => {
  it('global functions', () => {
    expect(val('if(gelesen, "ja", "nein")')).toBe('ja');
    expect(val('if(false, 1)')).toBe(null);
    expect(val('max(1, 5, 3)')).toBe(5);
    expect(val('number("3.5")')).toBe(3.5);
    expect(() => ev('number("abc")')).toThrow();
    expect(val('list("x")')).toEqual(['x']);
    expect(val('escapeHTML("<b>")')).toBe('&lt;b&gt;');
    expect(val('link("Faust").asFile().basename')).toBe('Faust');
    expect(val('file("Bücher/Faust.md").name')).toBe('Faust');
    expect(ev('link("https://x.org")')).toBeInstanceOf(UrlValue);
  });
  it('strings', () => {
    expect(val('autor.lower()')).toBe('herbert');
    expect(val('"hallo WELT".title()')).toBe('Hallo Welt');
    expect(val('autor.contains("ERB")')).toBe(true);
    expect(val('autor.contains("")')).toBe(false);
    expect(val('autor.containsAny("x", "her")')).toBe(true);
    expect(val('"a,b,c".split(",")')).toEqual(['a', 'b', 'c']);
    expect(val('"a-b-c".replace("-", "+")')).toBe('a+b+c');
    expect(val('"a-b-c".replace(/-/, "+")')).toBe('a+b-c');
    expect(val('autor.slice(0, 3)')).toBe('Her');
    expect(val('autor.length')).toBe(7);
    expect(val('autor[0]')).toBe('H');
    expect(() => ev('autor.contains(5)')).toThrow(/Typfehler/);
  });
  it('numbers', () => {
    expect(val('(10 / 3).round(2)')).toBe(3.33);
    expect(val('(2.5).toFixed(2)')).toBe('2.50');
    expect(val('(-3).abs()')).toBe(3);
  });
  it('lists with lambdas', () => {
    expect(val('[1, 2, 3, 4].filter(value > 2)')).toEqual([3, 4]);
    expect(val('[1, 2, 3].map(value * index)')).toEqual([0, 2, 6]);
    expect(val('[1, 2, 3].reduce(acc + value, 10)')).toBe(16);
    expect(val('[3, 1, 2].sort()')).toEqual([1, 2, 3]);
    expect(val('["a", "b", "a"].unique()')).toEqual(['a', 'b']);
    expect(val('[[1], [2, 3]].flat()')).toEqual([1, 2, 3]);
    expect(val('[1, 2, 3].mean()')).toBe(2);
    expect(val('[1, "x", 3].sum()')).toBe(4);
    expect(val('[1, 2].containsAll(1, 2)')).toBe(true);
    expect(val('[1, 2].containsAny([5, 2])')).toBe(true);
    expect(val('tags.contains("scifi")')).toBe(true);
    expect(val('tags.join(" | ")')).toBe('#buch | #scifi');
    expect(() => ev('tags.join()')).toThrow(/zu wenige/);
    expect(val('fehlt.contains("x")')).toBe(null);
    expect(val('[1, 2, 3][-1]')).toBe(3);
  });
  it('objects', () => {
    expect(val('file.properties.keys().contains("autor")')).toBe(true);
    expect(val('file.properties.filter(key == "autor").values()')).toEqual(['Herbert']);
  });
  it('isType walks the type chain', () => {
    expect(val('seiten.isType("number")')).toBe(true);
    expect(val('reihe.isType("link")')).toBe(true);
    expect(val('reihe.isType("string")')).toBe(true);
    expect(val('tags.isType("list")')).toBe(true);
    expect(val('fehlt.isType("null")')).toBe(true);
    expect(val('fehlt.isEmpty()')).toBe(true);
    expect(val('"".isTruthy()')).toBe(false);
    expect(val('seiten.toString()')).toBe('600');
  });
  it('unknown functions give clear errors', () => {
    expect(() => ev('gibtsnicht()')).toThrow(/nicht gefunden/);
    expect(() => ev('autor.gibtsnicht()')).toThrow(/gibt es für den Typ String nicht/);
    expect(() => ev('autor.feld')).toThrow(/gibt es beim Typ String nicht/);
  });
});

const BASE = `
# Meine Bücher
filters:
  and:
    - file.inFolder("Bücher")
    - 'file.ext == "md"'
formulas:
  proSeite: "bewertung / seiten"
properties:
  note.autor:
    displayName: Autor:in
summaries:
  doppelteSumme: "values.reduce(acc + number(value), 0) * 2"
views:
  - type: table
    name: Alle
    order:
      - file.name
      - autor
      - seiten
      - formula.proSeite
    sort:
      - property: seiten
        direction: DESC
    summaries:
      seiten: Sum
      note.bewertung: Average
  - type: cards
    name: Gelesen
    filters:
      or:
        - gelesen == true
        - not:
            - autor == "Goethe"
    groupBy:
      property: gelesen
      direction: DESC
    limit: 10
    summaries:
      seiten: doppelteSumme
`;

describe('views', () => {
  const { config, error } = parseBase(BASE);
  it('parses and normalizes property ids', () => {
    expect(error).toBeNull();
    expect(config.views.map((v) => v.name)).toEqual(['Alle', 'Gelesen']);
    expect(config.views[0].sort).toEqual([{ property: 'note.seiten', direction: 'DESC' }]);
    expect(config.views[0].order).toEqual(['file.name', 'note.autor', 'note.seiten', 'formula.proSeite']);
    expect(toPropertyId('file')).toBe('file.file');
    expect(fromPropertyId('note.seiten')).toBe('seiten');
    expect(fromPropertyId('note.file.x')).toBe('note.file.x');
  });
  it('reports structural errors like Obsidian', () => {
    expect(parseBase('views: 3').error).toMatch(/Liste/);
    expect(parseBase('views:\n  - type: table').error).toMatch(/Name/);
    expect(parseBase('views:\n  - name: x').error).toMatch(/type/);
    expect(parseBase('filters:\n  and: x\n').error).toMatch(/Liste/);
    expect(parseBase('filters:\n  and: []\n  or: []\n').error).toMatch(/nur eines der folgenden Schlüsselwörter/);
    expect(parseBase('').error).toBeNull();
    expect(parseBase('').config.views).toEqual([{ type: 'table', name: 'Sicht' }]); // like Obsidian's default view
  });
  it('filters, sorts (nulls last) and summarizes a table', () => {
    const r = runView(config, 0, files, { now: NOW });
    expect(r.errors).toEqual([]);
    // Momo has seiten "300" (text): number vs. text compares as text ("600" > "300" > "200").
    expect(r.rows.map((x) => x.file.path)).toEqual(['Bücher/Dune.md', 'Bücher/Momo.md', 'Bücher/Faust.md']);
    expect(js(r.rows[0].getValue('formula.proSeite'))).toBeCloseTo(5 / 600);
    expect(js(summaryValue(config, r.context, r.rows, 'note.bewertung', 'Average'))).toBe(3);
    expect(js(summaryValue(config, r.context, r.rows, 'note.seiten', 'Empty'))).toBe(0);
    expect(js(summaryValue(config, r.context, r.rows, 'note.bewertung', 'Filled'))).toBe(2);
    expect(summaryOptions(config, r.rows, 'note.gelesen')).toContain('Checked');
    expect(js(summaryValue(config, r.context, r.rows, 'note.gelesen', 'Checked'))).toBe(2);
    expect(js(summaryValue(config, r.context, r.rows, 'note.seiten', 'doppelteSumme'))).toBe(2200);
  });
  it('view filters with or/not, grouping and limits', () => {
    const r = runView(config, 1, files, { now: NOW });
    expect(r.rows.length).toBe(2);
    expect(r.groups.map((g) => g.label)).toEqual(['true']);
  });
  it('without sort: by file name; nulls last in both directions', () => {
    const { config: c } = parseBase('views:\n  - type: table\n    name: x\n    sort:\n      - property: bewertung\n        direction: ASC\n');
    expect(runView(c, 0, files).rows.slice(0, 2).map((r) => r.file.path)).toEqual(['Bücher/Faust.md', 'Bücher/Dune.md']);
    const { config: d } = parseBase('views:\n  - type: table\n    name: x\n    sort:\n      - property: bewertung\n        direction: DESC\n');
    const rows = runView(d, 0, files).rows.map((r) => r.file.path);
    expect(rows.slice(0, 2)).toEqual(['Bücher/Dune.md', 'Bücher/Faust.md']);
    const { config: e } = parseBase('views:\n  - type: table\n    name: x\n');
    // file.name: "cover.png" sorts before "Dune" (natural, case-insensitive).
    expect(runView(e, 0, files).rows.map((r) => r.file.path).slice(0, 2)).toEqual(['Bilder/cover.png', 'Bücher/Dune.md']);
  });
  it('search filters by the shown properties', () => {
    const r = runView(config, 0, files, { search: 'goe' });
    expect(r.rows.map((x) => x.file.path)).toEqual(['Bücher/Faust.md']);
    expect(r.total).toBe(3);
  });
  it('filter errors exclude the file and are reported', () => {
    const { config: c } = parseBase('filters: "gibtsnicht()"\nviews:\n  - type: table\n    name: x');
    const r = runView(c, 0, files);
    expect(r.rows.length).toBe(0);
    expect(r.errors[0]).toMatch(/gibtsnicht/);
  });
  it('keeps comments and unknown keys when editing', () => {
    const out = editBase(BASE, (doc) => setViewKey(doc, 0, 'limit', 5));
    expect(out).toContain('# Meine Bücher');
    expect(out).toContain('limit: 5');
    expect(parseBase(out).config.views[0].limit).toBe(5);
    const out2 = editBase(out, (doc) => setViewKey(doc, 0, 'limit', undefined));
    expect(out2).not.toContain('limit: 5');
  });
});

describe('groups and kanban', () => {
  const tasks: BaseFile[] = [
    { path: 'A.md', size: 1, ctime: NOW, mtime: NOW, props: { status: 'Offen' } },
    { path: 'B.md', size: 1, ctime: NOW, mtime: NOW, props: { status: 'Erledigt' } },
    { path: 'C.md', size: 1, ctime: NOW, mtime: NOW, props: { status: 'In Arbeit' } },
    { path: 'D.md', size: 1, ctime: NOW, mtime: NOW, props: {} },
  ];
  const base = (extra: string, type = 'kanban') => parseBase(`views:\n  - type: ${type}\n    name: Board\n    groupBy:\n      property: status\n      direction: ASC\n${extra}`).config;

  it('groups sorted by key, files without a value last ("Keine")', () => {
    expect(runView(base('', 'table'), 0, tasks).groups.map((g) => g.label)).toEqual(['Erledigt', 'In Arbeit', 'Offen', 'Keine']);
  });
  it('kanban puts the "no value" column first', () => {
    const r = runView(base(''), 0, tasks);
    expect(kanbanColumns(r).map((g) => g.label)).toEqual(['Keine', 'Erledigt', 'In Arbeit', 'Offen']);
  });
  it('manual group order shows only listed groups; kanban keeps empty columns', () => {
    const c = base('    groupOrder:\n      - Offen\n      - Review\n      - Erledigt\n');
    const r = runView(c, 0, tasks);
    expect(r.total).toBe(2);
    expect(r.groups.map((g) => `${g.label}:${g.rows.length}`)).toEqual(['Offen:1', 'Erledigt:1']);
    expect(kanbanColumns(r).map((g) => `${g.label}:${g.rows.length}`)).toEqual(['Offen:1', 'Review:0', 'Erledigt:1']);
    const all = allGroups(r, tasks);
    expect(all.filter((g) => g.visible).map((g) => g.label)).toEqual(['Offen', 'Review', 'Erledigt']);
    expect(all.filter((g) => !g.visible).map((g) => g.label).sort()).toEqual(['In Arbeit', 'Keine']);
  });
  it('knows which groupings allow moving cards and converts values for frontmatter', () => {
    expect(canMoveBetweenGroups('status')).toBe(true);
    expect(canMoveBetweenGroups('note.status')).toBe(true);
    expect(canMoveBetweenGroups('file.folder')).toBe(true);
    expect(canMoveBetweenGroups('file.ext')).toBe(false);
    expect(canMoveBetweenGroups('formula.x')).toBe(false);
    const r = runView(base(''), 0, tasks);
    const offen = r.groups.find((g) => g.label === 'Offen')!;
    expect(groupValueFor(offen.key, 'note.status', r.context, '', {})).toBe('Offen');
    expect(groupValueFor(offen.key, 'note.status', r.context, '', { status: 'multitext' })).toEqual(['Offen']);
    expect(groupValueFor(r.groups.find((g) => g.label === 'Keine')!.key, 'note.status', r.context, '')).toBe(null);
    expect(toFrontmatter(row('Bücher/Dune.md').getValue('reihe'), ctx)).toBe('[[Dune Reihe]]');
    expect(toFrontmatter(new ObjectValue({ a: 1 }), ctx)).toEqual({ a: 1 });
  });
});

describe('new items', () => {
  it('derive frontmatter and folder from the filters', () => {
    const { config } = parseBase(
      'filters:\n  and:\n    - file.inFolder("Projekte")\n    - status == "offen"\n    - file.hasTag("projekt")\n    - \'!kunde.isEmpty()\'\n    - prio >= 2\n    - not:\n        - archiv == true\nviews:\n  - type: table\n    name: x\n    order: [file.name, status, frist]\n',
    );
    const d = newItemDefaults(config, config.views[0], ctx);
    expect(d.folder).toBe('Projekte');
    expect(d.frontmatter).toEqual({ status: 'offen', tags: ['projekt'], kunde: '', prio: 2, frist: null });
    expect(frontmatterBlock({ a: 1, b: null, tags: ['x'] })).toBe('---\na: 1\nb:\ntags:\n  - x\n---\n');
  });
});

describe('filter editor conditions', () => {
  it('round-trips conditions', () => {
    const cases = [
      { property: 'note.status', op: 'is', value: 'erledigt' },
      { property: 'note.seiten', op: 'gt', value: '100' },
      { property: 'note.Mein Feld', op: 'contains', value: 'x"y' },
      { property: 'note.autor', op: 'notContains', value: 'a' },
      { property: 'note.autor', op: 'notStartsWith', value: 'a' },
      { property: 'note.tags', op: 'empty', value: '' },
      { property: 'note.tags', op: 'notEmpty', value: '' },
      { property: 'note.tags', op: 'containsAny', value: 'a, b' },
      { property: 'file.file', op: 'hasTag', value: 'buch' },
      { property: 'file.file', op: 'notHasTag', value: 'buch' },
      { property: 'file.file', op: 'inFolder', value: 'Bücher' },
      { property: 'file.file', op: 'linksTo', value: 'Dune' },
      { property: 'file.file', op: 'hasProperty', value: 'autor' },
      { property: 'file.mtime', op: 'gte', value: '2025-01-01' },
      { property: 'note.reihe', op: 'is', value: '[[Dune Reihe]]' },
    ];
    for (const c of cases) expect(parseCondition(buildCondition(c))).toEqual(c);
    expect(buildCondition({ property: 'note.Mein Feld', op: 'is', value: '5' })).toBe('note["Mein Feld"] == 5');
    expect(buildCondition({ property: 'note.autor', op: 'notStartsWith', value: 'a' })).toBe('!autor.startsWith("a")');
    expect(parseCondition('file.hasTag("a") && x')).toBeNull();
  });
  it('generated conditions evaluate', () => {
    expect(val(buildCondition({ property: 'note.seiten', op: 'gt', value: '500' }))).toBe(true);
    expect(val(buildCondition({ property: 'file.mtime', op: 'gte', value: '2025-01-01' }))).toBe(true);
    expect(val(buildCondition({ property: 'note.reihe', op: 'is', value: '[[Dune Reihe]]' }))).toBe(true);
    expect(val(buildCondition({ property: 'file.file', op: 'notHasTag', value: 'buch' }))).toBe(false);
  });
});

describe('column header click (Obsidian setSortProperty TOGGLE)', () => {
  it('goes none → ASC → DESC → none and puts the property first', async () => {
    const { editSort } = await import('../src/edits.js');
    let text = 'views:\n  - type: table\n    name: T\n    sort:\n      - property: a\n        direction: ASC\n';
    text = editSort(text, 0, 'note.b', 'TOGGLE');
    expect(text).toContain('sort:\n      - property: b\n        direction: ASC\n      - property: a\n');
    text = editSort(text, 0, 'note.b', 'TOGGLE');
    expect(text).toContain('- property: b\n        direction: DESC');
    text = editSort(text, 0, 'note.b', 'TOGGLE');
    expect(text).not.toContain('property: b');
    expect(text).toContain('- property: a\n        direction: ASC');
  });
});
