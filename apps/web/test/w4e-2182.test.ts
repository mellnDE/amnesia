import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { setLanguage } from '@vault/shared';

const toasts: { message: string; kind?: string; action?: { label: string; run: () => void } }[] = [];
vi.mock('../src/lib/store', () => ({ toast: (message: string, kind?: string, _ms?: number, action?: { label: string; run: () => void }) => void toasts.push({ message, kind, action }) }));

import { adjacentDailyNote, parseDailyName } from '../src/workspace/daily-nav';
import { closeImageView, useImageView, viewImageAt } from '../src/workspace/image-view';
import { uploadAnchor, type AnchorDoc } from '../src/workspace/upload-anchor';
import { formatDate } from '../src/lib/date-format';
import { setTimeZone } from '../src/lib/time';
import type { WorkspaceStore } from '../src/workspace/store';

/** Wave 4, W4-E (2.18.2): client fixes Q-135 (host), Q-143, Q-144. */

beforeAll(() => setLanguage('de'));
beforeEach(() => void (toasts.length = 0));

describe('Q-135: links of an upload whose editor was closed go into the note', () => {
  function note(text: string, o: { readOnly?: boolean; canWrite?: boolean } = {}) {
    const ydoc = new Y.Doc();
    const ytext = ydoc.getText('content');
    ytext.insert(0, text);
    const doc: AnchorDoc = { text: ytext, readOnly: !!o.readOnly, unavailable: false };
    const held = { acquired: 0, released: 0 };
    const copied: string[] = [];
    const deps = {
      acquire: () => (held.acquired++, doc),
      release: () => void held.released++,
      path: () => 'Ordner/Notiz.md',
      canWrite: () => o.canWrite ?? true,
      copy: async (t: string) => (copied.push(t), true),
    };
    return { ytext, deps, held, copied };
  }

  it('at the remembered place, moved along with edits made meanwhile; the document is held until then', () => {
    const n = note('Hallo Welt');
    const done = uploadAnchor(n.deps, 5);
    expect(n.held).toEqual({ acquired: 1, released: 0 });
    // Typed elsewhere in the note during the upload (other device or tab).
    n.ytext.insert(0, '# Titel\n');
    n.ytext.insert(n.ytext.length, '!');
    done(['![[a.png]]']);
    expect(n.ytext.toString()).toBe('# Titel\nHallo ![[a.png]] Welt!');
    expect(n.held).toEqual({ acquired: 1, released: 1 });
    expect(toasts[0]).toMatchObject({ message: 'Link in „Notiz“ eingefügt', kind: 'success' });
    // Only once.
    done(['![[a.png]]']);
    expect(n.held.released).toBe(1);
  });

  it('nothing orphaned (the editor took the links): only released', () => {
    const n = note('x');
    uploadAnchor(n.deps, 1)([]);
    expect(n.ytext.toString()).toBe('x');
    expect(n.held.released).toBe(1);
    expect(toasts).toHaveLength(0);
  });

  it('the document was destroyed meanwhile (vault switched, signed out): no success, the links are offered', () => {
    const n = note('Hallo');
    const done = uploadAnchor(n.deps, 5);
    n.ytext.doc!.destroy();
    done(['![[a.png]]']);
    expect(toasts.map((x) => x.kind)).toEqual(['info']);
    expect(toasts[0].action?.label).toBe('Link kopieren');
    expect(n.held.released).toBe(1);
  });

  it('write-protected meanwhile: the note stays as it is, a notice offers the links for the clipboard', async () => {
    for (const o of [{ readOnly: true }, { canWrite: false }]) {
      toasts.length = 0;
      const n = note('Hallo', o);
      uploadAnchor(n.deps, 5)(['![[a.png]]', '[[b.pdf]]']);
      expect(n.ytext.toString()).toBe('Hallo');
      expect(n.held.released).toBe(1);
      expect(toasts[0]).toMatchObject({ message: 'Hochgeladen, aber nicht in „Notiz“ verlinkt.', action: { label: 'Link kopieren' } });
      toasts[0].action!.run();
      await Promise.resolve();
      expect(n.copied).toEqual(['![[a.png]]\n[[b.pdf]]']);
    }
  });
});

describe('Q-143: the large view opened from a picture that cannot take the focus', () => {
  const g = globalThis as any;
  let active: unknown = null;
  class El {
    isConnected = true;
    focusable = false;
    attrs = new Set<string>();
    private tab = -1;
    /** Like the DOM: setting it adds the attribute (programmatically focusable from then on). */
    get tabIndex() {
      return this.tab;
    }
    set tabIndex(v: number) {
      this.tab = v;
      this.attrs.add('tabindex');
    }
    classList: { contains: (c: string) => boolean };
    constructor(
      readonly name: string,
      cls: string[] = [],
    ) {
      this.classList = { contains: (c) => cls.includes(c) };
    }
    focus() {
      if (this.focusable || this.attrs.has('tabindex') || this.tabIndex >= 0) active = this;
    }
    hasAttribute(a: string) {
      return this.attrs.has(a);
    }
    removeAttribute(a: string) {
      this.attrs.delete(a);
    }
    blurs: (() => void)[] = [];
    addEventListener(type: string, fn: () => void) {
      if (type === 'blur') this.blurs.push(fn);
    }
    querySelector(): null {
      return null;
    }
  }
  beforeEach(() => {
    g.HTMLElement = El;
    g.document = {
      get activeElement() {
        return active;
      },
      body: null,
    };
  });
  afterEach(() => {
    delete g.HTMLElement;
    delete g.document;
    active = null;
  });
  const store = { getState: () => ({ assets: { pathOf: (src: string) => src.replace('blob:', ''), get: (p: string) => `blob:${p}` } }) } as unknown as WorkspaceStore;

  /** A picture in the live preview: the img (tabIndex -1) in its resize frame (tabindex -1) in the editor. */
  function editorPicture(editable: boolean) {
    const editor = new El('editor', ['cm-editor']);
    const content = new El('content', ['cm-content']);
    content.focusable = editable;
    const frame = new El('frame');
    frame.attrs.add('tabindex');
    const img = Object.assign(new El('img'), {
      src: 'blob:a.png',
      getAttribute: () => 'blob:a.png',
      closest: (sel: string) => (sel === '.cm-editor' ? editor : null),
      parentElement: { closest: (sel: string) => (sel === '[tabindex]' ? frame : null) },
    });
    Object.assign(editor, { querySelector: (sel: string) => (sel === '.cm-content' ? content : null), contains: (el: unknown) => el === frame || el === content });
    const root = Object.assign(editor, { querySelectorAll: () => [img] });
    return { editor, content, frame, img, root };
  }

  it('Escape puts the focus back into the editor text, not on the page (the menu entry is gone)', () => {
    const p = editorPicture(true);
    // The context menu had the focus when "Großansicht" was chosen; it is removed right after.
    const menuItem = new El('menu item');
    menuItem.focusable = true;
    active = menuItem;
    expect(viewImageAt(store, p.root as unknown as ParentNode, p.img as unknown as HTMLImageElement, 'img')).toBe(true);
    menuItem.isConnected = false;
    active = null;
    closeImageView();
    expect(useImageView.getState().view).toBeNull();
    expect(active).toBe(p.content);
  });

  it('read-only editor (its text takes no focus): the picture’s frame', () => {
    const p = editorPicture(false);
    viewImageAt(store, p.root as unknown as ParentNode, p.img as unknown as HTMLImageElement, 'img');
    closeImageView();
    expect(active).toBe(p.frame);
  });

  it('the frame redrawn meanwhile: the editor itself (programmatically focusable), never nothing', () => {
    const p = editorPicture(false);
    viewImageAt(store, p.root as unknown as ParentNode, p.img as unknown as HTMLImageElement, 'img');
    p.frame.isConnected = false;
    closeImageView();
    expect(active).toBe(p.editor);
    expect(p.editor.tabIndex).toBe(-1);
    // Out of the focusable elements again once the focus moves on (K5).
    p.editor.blurs.forEach((fn) => fn());
    expect(p.editor.hasAttribute('tabindex')).toBe(false);
  });

  it('touch or narrow: the picture’s frame before the text (no on-screen keyboard)', () => {
    g.window = { matchMedia: (q: string) => ({ matches: q.includes('pointer: coarse') }) };
    try {
      const p = editorPicture(true);
      viewImageAt(store, p.root as unknown as ParentNode, p.img as unknown as HTMLImageElement, 'img');
      closeImageView();
      expect(active).toBe(p.frame);
    } finally {
      delete g.window;
    }
  });

  it('the menu entries undo/redo check read-only at the click (Q-131)', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync(new URL('../src/workspace/EditorMenu.tsx', import.meta.url), 'utf8');
    expect(src).toContain('onClick: () => void (!view.state.readOnly && undoManager.undo())');
    expect(src).toContain('onClick: () => void (!view.state.readOnly && undoManager.redo())');
  });
});

describe('Q-144: daily notes in every moment.js format, strict like Obsidian', () => {
  it('ordinals (Do), short weekdays (dd), weekday names that fit the date', () => {
    expect(parseDailyName('5th January 2024', 'Do MMMM YYYY')).toBe(20240105);
    expect(parseDailyName('1st January 2024', 'Do MMMM YYYY')).toBe(20240101);
    expect(parseDailyName('5. Januar 2024', 'Do MMMM YYYY')).toBe(20240105);
    expect(parseDailyName('2024-01-05 Fr', 'YYYY-MM-DD dd')).toBe(20240105);
    expect(parseDailyName('2024-01-05 Fri', 'YYYY-MM-DD ddd')).toBe(20240105);
    expect(parseDailyName('Friday, January 5, 2024', 'dddd, MMMM D, YYYY')).toBe(20240105);
    // 2024-01-05 was a Friday, not a Monday.
    expect(parseDailyName('Montag, 5. Januar 2024', 'dddd, D. MMMM YYYY')).toBeNull();
    expect(parseDailyName('2024-01-05 Xy', 'YYYY-MM-DD dd')).toBeNull();
  });

  it('month names in German and English, whatever the interface language', () => {
    setLanguage('en');
    try {
      expect(parseDailyName('5. Januar 2024', 'D. MMMM YYYY')).toBe(20240105);
      expect(parseDailyName('5. März 2024', 'D. MMMM YYYY')).toBe(20240305);
      expect(parseDailyName('Mär 2024-01', 'MMM YYYY-DD')).toBe(20240301);
    } finally {
      setLanguage('de');
    }
    expect(parseDailyName('5 March 2024', 'D MMMM YYYY')).toBe(20240305);
    expect(parseDailyName('Okt. 5, 2024', 'MMM D, YYYY')).toBe(20241005);
    expect(parseDailyName('Oct 5, 2024', 'MMM D, YYYY')).toBe(20241005);
  });

  it('days that do not exist are no daily notes', () => {
    expect(parseDailyName('2024-02-31', 'YYYY-MM-DD')).toBeNull();
    expect(parseDailyName('2023-02-29', 'YYYY-MM-DD')).toBeNull();
    expect(parseDailyName('2024-02-29', 'YYYY-MM-DD')).toBe(20240229);
    expect(parseDailyName('31.04.2024', 'DD.MM.YYYY')).toBeNull();
    expect(parseDailyName('2024-366', 'YYYY-DDDD')).toBe(20241231);
    expect(parseDailyName('2023-366', 'YYYY-DDDD')).toBeNull();
  });

  it('ISO weeks (GGGG-[W]WW) give their Monday, or the weekday in the name; week 53 only where it exists', () => {
    expect(parseDailyName('2024-W01', 'GGGG-[W]WW')).toBe(20240101);
    expect(parseDailyName('2025-W01', 'GGGG-[W]WW')).toBe(20241230);
    expect(parseDailyName('2020-W53', 'GGGG-[W]WW')).toBe(20201228);
    expect(parseDailyName('2023-W53', 'GGGG-[W]WW')).toBeNull();
    expect(parseDailyName('2024-W01-5', 'GGGG-[W]WW-E')).toBe(20240105);
    expect(parseDailyName('2024-W01 Fr', 'GGGG-[W]WW dd')).toBe(20240105);
  });

  it('weeks of the language (gggg-ww): ISO in German, US weeks in English', () => {
    expect(parseDailyName('2024-01', 'gggg-ww')).toBe(20240101);
    setLanguage('en');
    try {
      expect(parseDailyName('2024-01', 'gggg-ww')).toBe(20231231);
    } finally {
      setLanguage('de');
    }
  });

  it('single letters still read as text where this app wrote them so (no brackets)', () => {
    expect(parseDailyName('Tagebuch 2024-01-05', 'Tagebuch YYYY-MM-DD')).toBe(20240105);
    expect(parseDailyName('69-01-05', 'YY-MM-DD')).toBe(19690105);
    expect(parseDailyName('24-01-05', 'YY-MM-DD')).toBe(20240105);
  });

  it('steps through weekly notes in date order', () => {
    const files = ['W/2024-W02.md', 'W/2023-W52.md', 'W/2024-W01.md', 'W/2023-W53.md'];
    const o = { folder: 'W', format: 'GGGG-[W]WW', today: 20240110 };
    expect(adjacentDailyNote(files, { ...o, current: 'W/2024-W01.md', dir: -1 })).toBe('W/2023-W52.md');
    expect(adjacentDailyNote(files, { ...o, current: 'W/2024-W01.md', dir: 1 })).toBe('W/2024-W02.md');
  });
});

describe('Q-145: daily notes are named with the same moment.js tokens they are read with', () => {
  const FORMATS = [
    'YYYY-MM-DD',
    'Do MMMM YYYY',
    'dddd, Do MMMM YYYY',
    'YYYY-MM-DD dd',
    'YYYY-MM-DD ddd',
    'MMM Do, YYYY',
    'YYYY-DDDD',
    'YYYY-DDDo',
    'YY-Mo-D',
    'Qo [Quartal] YYYY-MM-DD',
    'GGGG-[W]WW-E',
    'GGGG-[W]W dddd',
    'GG-[W]Wo-E',
    'gggg-[w]ww-e',
    'gggg [w]wo d',
    'YYYY-MM-DD [Woche] W',
  ];
  const DAYS: [number, number, number][] = [
    [2020, 12, 31], [2021, 1, 1], [2021, 1, 3], [2024, 2, 29], [2024, 12, 29], [2024, 12, 30], [2026, 10, 21],
    [2027, 1, 1], [2015, 1, 11], [2015, 3, 22], [2015, 3, 23], [2012, 1, 1],
  ];
  afterEach(() => {
    setTimeZone(undefined);
    setLanguage('de');
  });

  it('parseDailyName(formatDate(day, format), format) is the day, in German and English', () => {
    setTimeZone('UTC');
    for (const lang of ['de', 'en'] as const) {
      setLanguage(lang);
      for (const fmt of FORMATS)
        for (const [y, m, d] of DAYS) {
          const name = formatDate(new Date(Date.UTC(y, m - 1, d, 12)), fmt);
          expect(parseDailyName(name, fmt), `${lang} ${fmt} → ${name}`).toBe(y * 10_000 + m * 100 + d);
        }
    }
  });

  it('writes the tokens like moment.js', () => {
    setTimeZone('UTC');
    const at = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d, 12));
    setLanguage('en');
    expect(formatDate(at(2024, 1, 1), 'Do MMMM YYYY')).toBe('1st January 2024');
    expect(formatDate(at(2024, 1, 12), 'Do dd')).toBe('12th Fr');
    expect(formatDate(at(2024, 1, 23), 'Do [Q]Q')).toBe('23rd Q1');
    // US weeks in English: 2023-12-31 (a Sunday) starts week 1 of 2024.
    expect(formatDate(at(2023, 12, 31), 'gggg-ww-e')).toBe('2024-01-0');
    setLanguage('de');
    expect(formatDate(at(2024, 1, 5), 'Do MMMM YYYY, dd')).toBe('5. Januar 2024, Fr');
    expect(formatDate(at(2021, 1, 3), 'GGGG-[W]WW-E')).toBe('2020-W53-7');
    expect(formatDate(at(2024, 12, 31), 'GGGG-[W]WW, DDDD, DDDo')).toBe('2025-W01, 366, 366.');
    expect(formatDate(at(2023, 12, 31), 'gggg-ww-e d')).toBe('2023-52-6 0');
  });

  it('letters inside words stay text as before 2.18.2 (new tokens only where no letter is next to them)', () => {
    setTimeZone('UTC');
    const day = new Date(Date.UTC(2026, 9, 21, 12));
    expect(formatDate(day, 'Tagebuch YYYY-MM-DD')).toBe('Tagebuch 2026-10-21');
    expect(formatDate(day, 'YYYY-MM-DD Notizen')).toBe('2026-10-21 Notizen');
    expect(formatDate(day, 'dddd, der D. MMMM')).toBe('Mittwoch, der 21. Oktober');
    expect(formatDate(day, 'Woche ww')).toBe('Woche 43');
    // Brackets, digits and punctuation are no letters: the tokens apply.
    expect(formatDate(day, 'GGGG-[W]WW, KW W, Do MMMM, dd')).toBe('2026-W43, KW 43, 21. Oktober, Mi');
    // The classic tokens work as before, also next to letters.
    expect(formatDate(day, 'DDMMYYYYx')).toBe('21102026x');
    for (const fmt of ['Tagebuch YYYY-MM-DD', 'YYYY-MM-DD Notizen', 'dddd, der D. MMMM YYYY', 'Woche ww [Tag] E, gggg'])
      for (const lang of ['de', 'en'] as const) {
        setLanguage(lang);
        const name = formatDate(day, fmt);
        expect(parseDailyName(name, fmt), `${lang} ${fmt} → ${name}`).toBe(20261021);
      }
  });
});
