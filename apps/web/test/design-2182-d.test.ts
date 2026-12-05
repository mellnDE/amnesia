/// <reference types="node" />
import { beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { setLanguage } from '@vault/shared';
import { contrastRatio, mix, parseHex, textOn, toHex } from '../src/lib/color-contrast';

/** 2.18.2, package D wave 3: contrast and consistency findings Q-84 … Q-95. */

vi.mock('../src/lib/connection', () => ({ api: {}, IS_NATIVE: false }));

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const CSS = read('src/styles.css');
const flat = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');
const FLAT = flat(CSS);

/** Declarations of the first rule with exactly this selector (after `from`). */
function block(selector: string, from = 0): string[] {
  const at = CSS.indexOf(`${selector} {`, from);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  const open = CSS.indexOf('{', at);
  return flat(CSS.slice(open + 1, CSS.indexOf('}', open)))
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean);
}
const tokens = (decls: string[]): Record<string, string> =>
  Object.fromEntries(decls.filter((d) => d.startsWith('--')).flatMap((d) => d.split(/;\s*/)).map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]));

const dark = tokens(block(':root'));
const light = { ...dark, ...tokens(block(":root[data-theme='light']")) };
const THEMES = [
  ['dark', dark],
  ['light', light],
] as const;

type Rgb = [number, number, number];
/** `rgba(r, g, b, a)` over a solid background, as the browser paints it. */
function over(rgba: string, bg: string): string {
  const m = /rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/.exec(rgba);
  expect(m, rgba).not.toBeNull();
  const [r, g, b, a] = m!.slice(1).map(Number);
  return toHex(mix([r, g, b], parseHex(bg) as Rgb, a));
}
/** `color-mix(in srgb, fg p%, transparent)` over a solid background. */
const tint = (fg: string, p: number, bg: string) => toHex(mix(parseHex(fg) as Rgb, parseHex(bg) as Rgb, p));
/** `filter: brightness(f)` on a solid colour. */
const brighter = (c: string, f: number) => toHex((parseHex(c) as Rgb).map((v) => Math.min(255, v * f)) as Rgb);

beforeAll(() => setLanguage('de'));

describe('Q-84: filled accent surfaces in the dark theme', () => {
  it('white on --accent-strong reaches 4.5:1 in both themes, also brightened on hover', () => {
    for (const [name, th] of THEMES) {
      expect(contrastRatio(th['--accent-contrast'], th['--accent-strong']), name).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio('#ffffff', brighter(th['--accent-strong'], 1.1)), `${name} hover`).toBeGreaterThanOrEqual(4.5);
    }
    // Before: #8b5cf6 = 4.23:1. The default accent goes the same way as a custom one (textOn picks white).
    expect(dark['--accent-strong']).toBe('#7c3aed');
    expect(textOn(dark['--accent-strong'])).toBe('#ffffff');
  });

  it('uses --accent-strong only as a filled surface with --accent-contrast on it, never as text on the page', () => {
    expect(FLAT).not.toMatch(/(?<![-\w])color: var\(--accent-strong\)/);
    expect(FLAT).not.toMatch(/accent-color: var\(--accent-strong\)/);
    for (const m of FLAT.matchAll(/([^{}]+)\{([^{}]*background: var\(--accent-strong\)[^{}]*)\}/g)) expect(m[2], m[1].trim()).toContain('color: var(--accent-contrast)');
  });
});

describe('Q-85: faint text on hover and selection surfaces', () => {
  it('faint text is too weak there, muted text reads (≥ 4.5:1) in both themes', () => {
    for (const [name, th] of THEMES)
      for (const bg of ['--bg-hover', '--bg-active']) {
        expect(contrastRatio(th['--text-faint'], th[bg]), `${name} faint on ${bg}`).toBeLessThan(4.5);
        expect(contrastRatio(th['--text-muted'], th[bg]), `${name} muted on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
  });

  it('switches the faint texts to muted on those surfaces', () => {
    expect(block('.tree-item:hover .ext, .tree-item.active .ext')).toEqual(['color: var(--text-muted)']);
    expect(block('.tree-item.tree-unlock:hover, .tree-item.tree-unlock.active')).toEqual(['color: var(--text-muted)']);
    expect(block('.version-item:hover .hint, .version-item.selected .hint, .version-item:hover .faint, .version-item.selected .faint')).toEqual(['color: var(--text-muted)']);
    expect(block('.ai-chat-item:hover .ai-hit-date, .ai-chat-item:focus-visible .ai-hit-date, .ai-chat-item.active .ai-hit-date')).toEqual(['color: var(--text-muted)']);
  });
});

describe('Q-86 / Q-90: text on marks', () => {
  it('reads the match in a chat search snippet on every surface of the column (≥ 4.5:1)', () => {
    for (const [name, th] of THEMES)
      for (const bg of ['--bg-secondary', '--bg-hover', '--bg-active']) {
        const mark = over(th['--highlight'], th[bg]);
        expect(contrastRatio(th['--highlight-text'], mark), `${name} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    expect(block('.ai-hit-snippet mark, .ai-search-hit .ai-chat-title mark')).toContain('color: var(--highlight-text)');
  });

  it('marks the find places of the reading view like the editor search, the current one readable', () => {
    const editor = fs.readFileSync(path.resolve(ROOT, '../../packages/editor/src/index.ts'), 'utf8');
    expect(editor).toContain("'.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--accent) 35%, transparent) !important'");
    expect(editor).toContain("backgroundColor: 'color-mix(in srgb, var(--accent) 60%, transparent) !important'");
    // All places: --text, also over links (accent text on the accent tint would fall below 4.5:1).
    expect(block('::highlight(note-find)')).toEqual(['background-color: color-mix(in srgb, var(--accent) 35%, transparent)', 'color: var(--text)']);
    expect(editor).toContain("'.cm-searchMatch, .cm-searchMatch *': { color: 'var(--text) !important' }");
    // (A link – the accent as text – on the 35 % tint: too weak, hence one text colour.)
    expect(contrastRatio(dark['--accent'], tint(dark['--accent'], 0.35, dark['--bg']))).toBeLessThan(4.5);
    // The current place: its own token, the default accent falls back to --highlight-text.
    expect(block('::highlight(note-find-current)')).toEqual(['background-color: color-mix(in srgb, var(--accent) 60%, transparent)', 'color: var(--find-current-text)']);
    expect(dark['--find-current-text']).toBe('var(--find-current-text-dark, var(--highlight-text))');
    expect(light['--find-current-text']).toBe('var(--find-current-text-light, var(--highlight-text))');
    expect(FLAT.match(/--find-current-text: var\(--find-current-text-light, var\(--highlight-text\)\)/g)).toHaveLength(2);
    for (const [name, th] of THEMES) {
      expect(contrastRatio(th['--text'], tint(th['--accent'], 0.35, th['--bg'])), `${name} all`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(th['--highlight-text'], tint(th['--accent'], 0.6, th['--bg'])), `${name} current`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('a custom accent gets its own readable text on the current place, per theme', async () => {
    const { FIND_SURFACE, findCurrentText } = await import('../src/lib/color-contrast');
    expect(FIND_SURFACE).toEqual({ dark: dark['--bg'], light: light['--bg'] });
    for (const accent of ['#fde047', '#a3e635', '#0ea5e9', '#1e3a8a', '#ef4444', '#ffffff', '#000000'])
      for (const [name, bg] of Object.entries(FIND_SURFACE)) {
        const text = findCurrentText(accent, bg)!;
        expect(contrastRatio(text, tint(accent, 0.6, bg)), `${accent} ${name}`).toBeGreaterThanOrEqual(4.5);
      }
    expect(findCurrentText('rot', FIND_SURFACE.dark)).toBeNull();
    const settings = read('src/lib/settings.ts');
    expect(settings).toContain("'--find-current-text-dark': a.accent ? findCurrentText(a.accent, FIND_SURFACE.dark) : null");
    expect(settings).toContain("'--find-current-text-light': a.accent ? findCurrentText(a.accent, FIND_SURFACE.light) : null");
  });

  it('gives the current match of the editor search readable text (dark: --text only 3.98:1)', () => {
    const editor = fs.readFileSync(path.resolve(ROOT, '../../packages/editor/src/index.ts'), 'utf8');
    expect(editor).toContain("color: 'var(--find-current-text, var(--text)) !important'");
    expect(contrastRatio(dark['--text'], tint(dark['--accent'], 0.6, dark['--bg']))).toBeLessThan(4.5);
  });

  it('reads the match in the snippets of the command palette, the search and the backlinks (also on the selected row)', () => {
    expect(block('.palette-item .snippet mark')).toContain('color: var(--highlight-text)');
    expect(block('.search-hit-snippet mark')).toContain('color: var(--highlight-text)');
    expect(block('button.backlink-place mark')).toContain('color: var(--highlight-text)');
    for (const [name, th] of THEMES)
      for (const bg of ['--bg-elevated', '--bg-active']) {
        const mark = over(th['--highlight'], th[bg]);
        expect(contrastRatio(th['--highlight-text'], mark), `${name} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
  });

  it('keeps the find field still: fixed counter width, digits of one width, no second "×"', () => {
    const count = block('.reading-find-count');
    expect(count).toContain('width: 7em');
    expect(count).toContain('flex: none');
    expect(count).toContain('font-variant-numeric: tabular-nums');
    expect(count.join(';')).not.toMatch(/min-width/);
    expect(block('.reading-find .input::-webkit-search-cancel-button')).toContain('display: none');
  });
});

describe('Q-88 / Q-89: rename field and notices', () => {
  it('gives the rename field of the tree a red border when the name is refused', () => {
    expect(FLAT).toContain('.inline-rename-input[aria-invalid="true"] { border-color: var(--danger); }');
  });

  it('places the notices on phones with a margin on both sides, above the status bar', () => {
    const at = CSS.indexOf('@media (max-width: 600px) {\n  .toasts');
    expect(at).toBeGreaterThan(0);
    const toasts = block('.toasts', at);
    expect(toasts).toContain('left: 16px');
    expect(toasts).toContain('bottom: calc(27px + 12px + var(--safe-bottom))');
    expect(block('.toast', at)).toEqual(['max-width: none']);
    // The status bar: 26 px plus its border line.
    expect(block('.statusbar').join(';')).toMatch(/height: 26px.*border-top: 1px/);
  });
});

describe('Q-91: avatars', () => {
  it('has white initials with ≥ 4.5:1 on every avatar colour, the same hue per user as the live colour', async () => {
    const { AVATAR_COLORS, avatarColor, colorFor } = await import('../src/lib/util');
    expect(AVATAR_COLORS).toHaveLength(10);
    for (const c of AVATAR_COLORS) expect(contrastRatio('#ffffff', c), c).toBeGreaterThanOrEqual(4.5);
    expect(block('.avatar')).toContain('color: #fff');
    // The same index: the user keeps the hue (red stays red, a step darker).
    for (const id of ['u1', 'anna', 'b2c3']) {
      const [live, avatar] = [parseHex(colorFor(id))!, parseHex(avatarColor(id))!];
      expect(avatar.reduce((a, b) => a + b, 0)).toBeLessThan(live.reduce((a, b) => a + b, 0));
    }
    expect(read('src/components/ui.tsx')).toContain('background: avatarColor(id)');
  });

  it('takes only letters and digits as initials', async () => {
    const { initials } = await import('../src/lib/util');
    expect(initials('Lisa (Test)')).toBe('LT');
    expect(initials('(Lisa)')).toBe('L');
    expect(initials('max.mustermann')).toBe('MM');
    expect(initials('Anna-Lena Müller')).toBe('AL');
    expect(initials('  ölaf  ')).toBe('Ö');
    expect(initials('42 Team')).toBe('4T');
    expect(initials('„“ ()')).toBe('?');
    expect(initials('')).toBe('?');
    expect(initials('😀 Zoe')).toBe('Z');
    // Marks stay with their letter, apostrophes with their word, decomposed input is composed first.
    expect(initials('राम कुमार')).toBe('राकु');
    expect(initials('Rene\u0301e')).toBe('R');
    expect(initials('\u0301e\u0301mile Zola')).toBe('ÉZ');
    expect(initials('D\'Angelo Smith')).toBe('DS');
    expect(initials('’ Anna')).toBe('A');
  });
});

describe('Q-92: names in capitalised form labels', () => {
  it('splits quoted names off so they keep their spelling', async () => {
    const { quotedParts } = await import('../src/lib/util');
    expect(quotedParts('Kennwort für „Tresor/“')).toEqual([
      { text: 'Kennwort für ', name: false },
      { text: '„Tresor/“', name: true },
    ]);
    expect(quotedParts('Password for “Safe/” now')).toEqual([
      { text: 'Password for ', name: false },
      { text: '“Safe/”', name: true },
      { text: ' now', name: false },
    ]);
    expect(quotedParts('Name')).toEqual([{ text: 'Name', name: false }]);
  });

  it('renders them in a span without capitals in the prompt label', () => {
    expect(read('src/components/ui.tsx')).toMatch(/quotedParts\(current\.label\)[\s\S]{0,120}className="label-name"/);
    expect(block('.field > label .label-name')).toEqual(['text-transform: none', 'letter-spacing: normal']);
  });
});

describe('Q-87: "Gelöschte Dateien" does not jump', () => {
  it('chooses the newest entry once loaded, keeps a chosen one that is still there', async () => {
    const { initialRow } = await import('../src/workspace/trash-list');
    const a = { kind: 'history', key: 'h:1', at: '2', file: {} } as never;
    const b = { kind: 'history', key: 'h:2', at: '1', file: {} } as never;
    expect(initialRow([a, b], null)).toBe(a);
    expect(initialRow([a, b], { ...(b as object), key: 'h:2' } as never)).toBe(b);
    expect(initialRow([a], b)).toBe(a);
    expect(initialRow([], null)).toBeNull();
  });

  it('gives the detail column one height and a placeholder when nothing is chosen', () => {
    const src = read('src/workspace/Modals.tsx');
    const dialog = src.slice(src.indexOf('function DeletedFilesDialog'), src.indexOf('function TemplatePicker'));
    expect(dialog).toContain('setRow((current) => initialRow(list, current))');
    expect(dialog).toContain('split-dialog deleted-files');
    // Loading shows a loading state, "Datei wählen" only once loaded and nothing is chosen.
    expect(dialog).toContain("{rows === null && <EmptyState compact icon={<Loader2 size={20} className=\"spin\" />} title={t('Lädt …')} />}");
    expect(dialog).toContain("{rows !== null && !row && <EmptyState compact icon={<FileIcon size={20} />} title={t('Datei wählen')} />}");
    expect(dialog).toContain("className={rows?.length !== 0 ? 'deleted-files-modal' : undefined}");
    expect(block('.deleted-files .split-detail')).toContain('height: calc(min(45vh, 380px) + 38px)');
    expect(block('.deleted-files .split-detail > .diff-preview, .deleted-files .split-detail > .empty-state')).toContain('flex: 1 1 0');
  });

  it('on phones scrolls only the list and the preview, not the dialog as well', () => {
    const at = CSS.indexOf('.modal.deleted-files-modal {');
    expect(CSS.slice(CSS.lastIndexOf('@media (max-width: 600px) {', at), at)).not.toMatch(/\n}\n/);
    expect(block('.modal.deleted-files-modal', at - 1)).toEqual(['display: flex', 'flex-direction: column', 'height: 80vh', 'overflow: hidden']);
    expect(block('.deleted-files-modal .split-list', at)).toContain('max-height: 33%');
    expect(block('.deleted-files-modal .split-detail', at)).toEqual(['flex: 1 1 0', 'height: auto', 'min-height: 0']);
  });
});

describe('Q-93: few choices as a segmented control', () => {
  it('uses Segmented for the short choices of the vault settings and the widget width', () => {
    const vault = read('src/workspace/VaultConfigTabs.tsx');
    for (const name of ['Format neuer Links', 'Gelöschte Dateien', 'Einträge als', 'Sicherung höchstens alle']) expect(vault, name).toMatch(new RegExp(`<SegmentedSetting\\s+name=\\{tr\\('${name}'\\)\\}`));
    // 2.18.3 (Q-167): the locations, too – short labels, the long wording as tooltip (settings-e5-2183.test.ts).
    for (const name of ['Speicherort für neue Notizen', 'Speicherort für neue Anhänge']) expect(vault, name).toMatch(new RegExp(`<SegmentedSetting\\s+name=\\{tr\\('${name}'\\)\\}`));
    const widgets = read('src/screens/overview/WidgetSettings.tsx');
    expect(widgets).toMatch(/<Segmented\s+label=\{t\('Breite'\)\}/);
    expect(widgets).not.toMatch(/<select[^>]*aria-label=\{t\('Breite'\)\}/);
  });
});

describe('Q-95: the rename hint', () => {
  it('toast() returns the id that dismissToast() takes away', async () => {
    vi.useFakeTimers();
    const { toast, dismissToast, useApp } = await import('../src/lib/store');
    const id = toast('Der Name darf …', 'error');
    expect(useApp.getState().toasts.some((x) => x.id === id)).toBe(true);
    dismissToast(id);
    expect(useApp.getState().toasts.some((x) => x.id === id)).toBe(false);
    dismissToast(null);
    vi.useRealTimers();
  });

  it('goes when the field is closed with Escape or the name was taken over; one hint at a time', () => {
    const rename = read('src/workspace/InlineRename.tsx');
    expect(rename).toMatch(/action === 'cancel'\) \{[\s\S]{0,200}dismissRenameHint\(\);/);
    expect(rename).toMatch(/if \(r\.state === 'reverted'\) setValue\(title\);[\s\S]{0,120}else dismissRenameHint\(\);/);
    const store = read('src/workspace/store.ts');
    expect(store).toMatch(/dismissRenameHint\(\);\s*if \(problem\) \{\s*renameHint = toast\(problem, 'error'\);/);
    expect(store).toContain('renameHint = toastError(e);');
  });

  it('keeps the list of forbidden characters together (no-break spaces)', async () => {
    const { FORBIDDEN_LIST, renameProblem } = await import('../src/workspace/tree-rename');
    expect(FORBIDDEN_LIST).not.toContain(' ');
    expect(FORBIDDEN_LIST.split(' ')).toEqual(['\\', '<', '>', ':', '"', '|', '?', '*', '/']);
    expect(renameProblem('Plan.md', 'a/b', 'note', [])).toContain(`: ${FORBIDDEN_LIST}.`);
  });
});

describe('Q-109: narrow screens', () => {
  it('lets the icon row of the vault settings shrink to the dialog', () => {
    expect(block('.icon-picker')).toEqual(expect.arrayContaining(['min-width: 0', 'width: 100%']));
    expect(block('.setting-item.wide .setting-control')).toContain('width: 100%');
  });
  it('puts toasts above the bottom bar of the open file drawer', () => {
    expect(FLAT).toContain('body:has(.sidebar.open .sidebar-footer) .toasts { bottom: calc(61px + 12px + var(--safe-bottom)); }');
  });
});

describe('Q-128: the interrupted notice', () => {
  it('lays out its text and buttons like the other answer notices (gap, wraps on phones)', () => {
    expect(FLAT).toContain('.ai-tool-limit, .ai-truncated, .ai-context-trimmed, .ai-interrupted { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }');
  });
});

describe('Ask AI: the resize grip of the chat list', () => {
  it('lies above the positioned main column (drop zone, Q-45)', () => {
    expect(FLAT).toContain('.ai-sidebar { z-index: 1; }');
  });
});
