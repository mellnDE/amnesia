import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLOSE_DELAY,
  OPEN_DELAY,
  createHoverIntent,
  createLongPress,
  createLru,
  createTextCache,
  depsHold,
  linkAtOffset,
  mayPreview,
  pathLabel,
  placePopover,
  previewKind,
  previewMarkdown,
  rectAt,
  renderTracked,
  textKey,
} from '../src/workspace/page-preview';

describe('page preview (2.19, U-H): when it opens', () => {
  it('opens on hover in the reading view, in the editor and in lists only with Ctrl/Cmd (Obsidian default)', () => {
    expect(mayPreview({ source: 'reading', mod: false, enabled: true })).toBe(true);
    expect(mayPreview({ source: 'popover', mod: false, enabled: true })).toBe(true);
    expect(mayPreview({ source: 'editor', mod: false, enabled: true })).toBe(false);
    expect(mayPreview({ source: 'editor', mod: true, enabled: true })).toBe(true);
    expect(mayPreview({ source: 'panel', mod: false, enabled: true })).toBe(false);
    expect(mayPreview({ source: 'panel', mod: true, enabled: true })).toBe(true);
  });

  it('never opens when turned off in the settings', () => {
    for (const source of ['reading', 'popover', 'editor', 'panel'] as const) expect(mayPreview({ source, mod: true, enabled: false })).toBe(false);
  });
});

describe('page preview: what it shows', () => {
  const files = new Set(['Holzarten.md', 'Finanzen/Budget 2026.md', 'bild.png', 'plan.pdf']);
  const locks = new Set(['Finanzen/Budget 2026.md']);
  const deps = { exists: (p: string) => files.has(p), locked: (p: string) => locks.has(p) };

  it('a read-locked note only as a notice, never as a note', () => {
    expect(previewKind({ path: 'Finanzen/Budget 2026.md', target: 'Budget 2026' }, deps)).toBe('locked');
    locks.delete('Finanzen/Budget 2026.md');
    expect(previewKind({ path: 'Finanzen/Budget 2026.md', target: 'Budget 2026' }, deps)).toBe('note');
    locks.add('Finanzen/Budget 2026.md');
  });

  it('a link not created yet as "Noch nicht erstellt", attachments without preview open nothing', () => {
    expect(previewKind({ path: null, target: 'Fundament' }, deps)).toBe('missing');
    expect(previewKind({ path: null, target: 'Version v1.2' }, deps)).toBe('missing');
    // Resolved by the link index but gone from the tree meanwhile.
    expect(previewKind({ path: 'Weg.md', target: 'Weg' }, deps)).toBe('missing');
    expect(previewKind({ path: null, target: 'fehlt.png' }, deps)).toBeNull();
    expect(previewKind({ path: 'plan.pdf', target: 'plan.pdf' }, deps)).toBeNull();
    expect(previewKind({ path: 'bild.png', target: 'bild.png' }, deps)).toBe('image');
    expect(previewKind({ path: 'Holzarten.md', target: 'Holzarten' }, deps)).toBe('note');
  });

  const note = ['---', 'tags: [holz]', '---', '# Holzarten', 'Vergleich.', '', '## Lärche', 'Harzreich. ^harz', '', '### Preis', '18 €', '', '## Douglasie', 'Weicher.', ''].join('\n');

  it('the section of #Heading (with its subheadings), the block of #^id, else the whole note', () => {
    expect(previewMarkdown(note).md).toBe(note);
    const section = previewMarkdown(note, 'Lärche');
    expect(section.sectionMissing).toBe(false);
    expect(section.md).toContain('## Lärche');
    expect(section.md).toContain('18 €');
    expect(section.md).not.toContain('Douglasie');
    expect(previewMarkdown(note, 'Holzarten#Lärche#Preis').md.trim()).toBe('### Preis\n18 €');
    expect(previewMarkdown(note, '^harz').md).toContain('Harzreich.');
    expect(previewMarkdown(note, '^harz').md).not.toContain('Douglasie');
    const gone = previewMarkdown(note, 'Eiche');
    expect(gone.sectionMissing).toBe(true);
    expect(gone.md).toBe(note);
  });

  it('cuts long notes at a line', () => {
    const long = Array.from({ length: 5000 }, (_, i) => `Zeile ${i}`).join('\n');
    const r = previewMarkdown(long, undefined, 1000);
    expect(r.clipped).toBe(true);
    expect(r.md.length).toBeLessThanOrEqual(1000);
    expect(long.startsWith(r.md)).toBe(true);
    expect(long[r.md.length]).toBe('\n');
    expect(previewMarkdown('kurz', undefined, 1000).clipped).toBe(false);
  });

  it('names the path in the head', () => {
    expect(pathLabel('Gartenhaus/Holzarten.md')).toBe('Gartenhaus / Holzarten');
    expect(pathLabel('bild.png')).toBe('bild.png');
  });
});

describe('page preview: the link in the editor source under the pointer', () => {
  const line = 'Siehe [[Holzarten#Lärche|Holz]] und [Plan](Projekt%20Plan.md#^abc) oder https://x.de [w](https://x.de) ![[Bild.png]]';
  const at = (s: string) => line.indexOf(s);

  it('wikilinks with heading and alias, Markdown links into the vault', () => {
    expect(linkAtOffset(line, at('[[Holz'))).toEqual({ target: 'Holzarten', heading: 'Lärche' });
    expect(linkAtOffset(line, at('|Holz') + 2)).toEqual({ target: 'Holzarten', heading: 'Lärche' });
    expect(linkAtOffset(line, at('Plan]'))).toEqual({ target: 'Projekt Plan.md', heading: '^abc' });
    expect(linkAtOffset(line, at('![[Bild'))).toEqual({ target: 'Bild.png' });
    expect(linkAtOffset('[[#Teil]]', 3)).toEqual({ target: '', heading: 'Teil' });
  });

  it('nothing beside links and for web links', () => {
    expect(linkAtOffset(line, 0)).toBeNull();
    expect(linkAtOffset(line, at(' und'))).toBeNull();
    expect(linkAtOffset(line, at('https://x.de'))).toBeNull();
    expect(linkAtOffset(line, at('[w]'))).toBeNull();
    expect(linkAtOffset(line, line.length)).toBeNull();
  });
});

describe('page preview: placement', () => {
  const vp = { w: 1280, h: 800 };
  it('below the link, a little left of the pointer', () => {
    const p = placePopover({ left: 200, right: 280, top: 100, bottom: 120 }, 240, { w: 450, h: 300 }, vp);
    expect(p).toMatchObject({ left: 216, top: 126, above: false });
  });
  it('above when it does not fit below', () => {
    const p = placePopover({ left: 200, right: 280, top: 700, bottom: 720 }, 240, { w: 450, h: 300 }, vp);
    expect(p.above).toBe(true);
    expect(p.top).toBe(700 - 6 - 300);
  });
  it('kept inside the viewport (right edge, phone width) and never taller than the room', () => {
    const p = placePopover({ left: 1200, right: 1270, top: 100, bottom: 120 }, 1260, { w: 450, h: 300 }, vp);
    expect(p.left + 450).toBeLessThanOrEqual(1280 - 8);
    const small = placePopover({ left: 10, right: 60, top: 200, bottom: 220 }, 30, { w: 450, h: 400 }, { w: 375, h: 420 });
    expect(small.left).toBe(8);
    expect(small.top).toBeGreaterThanOrEqual(8);
    expect(small.top + Math.min(400, small.maxHeight)).toBeLessThanOrEqual(420 - 8);
  });
  it('the box of a wrapped link under the pointer', () => {
    const rects = [{ left: 500, right: 700, top: 100, bottom: 120 }, { left: 20, right: 90, top: 120, bottom: 140 }];
    expect(rectAt(rects, 50, 130)).toBe(rects[1]);
    expect(rectAt(rects, 600, 110)).toBe(rects[0]);
    expect(rectAt([], 0, 0)).toBeNull();
  });
});

describe('page preview: timing', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = () => {
    const log: string[] = [];
    const intent = createHoverIntent<string>({ onOpen: (l, k) => log.push(`open ${l} ${k}`), onClose: (l) => log.push(`close ${l}`) });
    const link = (key: string, level = 0) => ({ key, level, data: key });
    return { log, intent, link };
  };

  it('passing over a link opens nothing; resting on it opens after the delay', () => {
    const { log, intent, link } = setup();
    intent.at({ level: -1, link: link('A') });
    vi.advanceTimersByTime(OPEN_DELAY - 50);
    intent.at({ level: -1, link: null });
    vi.advanceTimersByTime(1000);
    expect(log).toEqual([]);
    intent.at({ level: -1, link: link('A') });
    // Moving on the same link does not restart the delay (no work per mouse movement).
    vi.advanceTimersByTime(OPEN_DELAY - 50);
    intent.at({ level: -1, link: link('A') });
    vi.advanceTimersByTime(50);
    expect(log).toEqual(['open 0 A']);
  });

  it('stays open on the way from the link into the window, closes after leaving both', () => {
    const { log, intent, link } = setup();
    intent.at({ level: -1, link: link('A') });
    vi.advanceTimersByTime(OPEN_DELAY);
    intent.at({ level: -1, link: null });
    vi.advanceTimersByTime(CLOSE_DELAY - 50);
    intent.at({ level: 0, link: null });
    vi.advanceTimersByTime(1000);
    expect(intent.open()).toEqual(['A']);
    intent.at({ level: -1, link: null });
    vi.advanceTimersByTime(CLOSE_DELAY);
    expect(log).toEqual(['open 0 A', 'close 0']);
    expect(intent.open()).toEqual([]);
  });

  it('a nested window from a link in the window keeps the first; leaving it closes only it, leaving all closes all', () => {
    const { log, intent, link } = setup();
    intent.at({ level: -1, link: link('A') });
    vi.advanceTimersByTime(OPEN_DELAY);
    intent.at({ level: 0, link: link('B', 1) });
    vi.advanceTimersByTime(OPEN_DELAY);
    expect(intent.open()).toEqual(['A', 'B']);
    intent.at({ level: 1, link: null });
    // Back into the first window: the nested one closes.
    intent.at({ level: 0, link: null });
    vi.advanceTimersByTime(CLOSE_DELAY);
    expect(intent.open()).toEqual(['A']);
    intent.at({ level: 0, link: link('B', 1) });
    vi.advanceTimersByTime(OPEN_DELAY);
    intent.at({ level: 1, link: null });
    intent.at({ level: -1, link: null });
    vi.advanceTimersByTime(CLOSE_DELAY);
    expect(intent.open()).toEqual([]);
    expect(log).toEqual(['open 0 A', 'open 1 B', 'close 1', 'open 1 B', 'close 0']);
  });

  it('only one nesting level', () => {
    const { intent, link } = setup();
    intent.at({ level: -1, link: link('A') });
    vi.advanceTimersByTime(OPEN_DELAY);
    intent.at({ level: 0, link: link('B', 1) });
    vi.advanceTimersByTime(OPEN_DELAY);
    intent.at({ level: 1, link: link('C', 2) });
    vi.advanceTimersByTime(OPEN_DELAY * 3);
    expect(intent.open()).toEqual(['A', 'B']);
  });

  it('another link replaces the window; Escape closes everything at once', () => {
    const { log, intent, link } = setup();
    intent.at({ level: -1, link: link('A') });
    vi.advanceTimersByTime(OPEN_DELAY);
    intent.at({ level: -1, link: link('B') });
    vi.advanceTimersByTime(OPEN_DELAY + CLOSE_DELAY);
    expect(intent.open()).toEqual(['B']);
    intent.at({ level: -1, link: link('C') });
    intent.closeAll();
    vi.advanceTimersByTime(OPEN_DELAY * 2);
    expect(intent.open()).toEqual([]);
    expect(log).toEqual(['open 0 A', 'close 0', 'open 0 B', 'close 0']);
  });
});

describe('page preview: long press on touch', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('fires after holding still, then the click on lifting is to be prevented (Q-204)', () => {
    const fire = vi.fn();
    const lp = createLongPress<string>({ ms: 450, fire });
    lp.start(10, 10, 'A');
    vi.advanceTimersByTime(449);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledWith('A', { x: 10, y: 10 });
    expect(lp.end()).toBe(true);
    // A short tap follows the link as before.
    lp.start(10, 10, 'A');
    vi.advanceTimersByTime(200);
    expect(lp.end()).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(fire).toHaveBeenCalledTimes(1);
  });

  it('moving the finger (scrolling) cancels; the browser\'s contextmenu fires it at once, only once', () => {
    const fire = vi.fn();
    const lp = createLongPress<string>({ ms: 450, fire });
    lp.start(10, 10, 'A');
    lp.move(10, 40);
    vi.advanceTimersByTime(1000);
    expect(fire).not.toHaveBeenCalled();
    lp.start(10, 10, 'B');
    expect(lp.active()).toBe(true);
    expect(lp.fireNow()).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(lp.fireNow()).toBe(false);
    expect(fire).toHaveBeenCalledTimes(1);
    expect(lp.end()).toBe(true);
  });
});

describe('page preview: render cache', () => {
  it('forgets the oldest entries', () => {
    const lru = createLru<string>(2);
    lru.set('a', '1');
    lru.set('b', '2');
    lru.get('a');
    lru.set('c', '3');
    expect(lru.get('b')).toBeUndefined();
    expect(lru.get('a')).toBe('1');
    expect(lru.size).toBe(2);
  });
});

describe('page preview: notes and rendered windows (review U-H)', () => {
  /** A vault: texts with a stamp each, read locks, a counter of reads. */
  function vault(files: Record<string, string>) {
    const stamps: Record<string, number> = Object.fromEntries(Object.keys(files).map((p) => [p, 1]));
    const locks = new Set<string>();
    const reads: string[] = [];
    const resolvers: (() => void)[] = [];
    let hold = false;
    const src = {
      readText: (p: string) => {
        reads.push(p);
        if (locks.has(p)) return Promise.reject(new Error('locked'));
        const text = files[p];
        return hold ? new Promise<string>((r) => resolvers.push(() => r(text))) : Promise.resolve(text);
      },
      stamp: (p: string) => (p in stamps ? String(stamps[p]) : null),
      locked: (p: string) => locks.has(p),
    };
    return {
      src,
      locks,
      reads,
      write(p: string, text: string) {
        files[p] = text;
        stamps[p]++;
      },
      hold(on: boolean) {
        hold = on;
      },
      release: () => resolvers.splice(0).forEach((r) => r()),
    };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('a locked note is never read nor kept', async () => {
    const v = vault({ 'Geheim.md': 'GEHEIM' });
    v.locks.add('Geheim.md');
    const cache = createTextCache(v.src);
    const onLoad = vi.fn();
    expect(cache.read('Geheim.md', onLoad)).toBeNull();
    await flush();
    expect(v.reads).toEqual([]);
    expect(cache.size()).toBe(0);
  });

  it('read once per file version; a new version is read again', async () => {
    const v = vault({ 'A.md': '- [ ] offen' });
    const cache = createTextCache(v.src);
    const onLoad = vi.fn();
    expect(cache.read('A.md', onLoad)).toBeNull();
    await flush();
    expect(onLoad).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 5; i++) expect(cache.read('A.md', onLoad)).toBe('- [ ] offen');
    expect(v.reads).toEqual(['A.md']);
    v.write('A.md', '- [x] offen');
    // The old text while the new one loads, then the new one.
    expect(cache.read('A.md', onLoad)).toBe('- [ ] offen');
    await flush();
    expect(cache.read('A.md', onLoad)).toBe('- [x] offen');
    expect(v.reads).toEqual(['A.md', 'A.md']);
  });

  it('keeps no more than its budget: a big note goes as soon as the next one comes', async () => {
    const v = vault({ 'Gross.md': 'x'.repeat(5000), 'A.md': 'a', 'B.md': 'b' });
    const cache = createTextCache(v.src, { maxChars: 1000, maxEntries: 10 });
    cache.read('Gross.md', () => {});
    await flush();
    expect(cache.read('Gross.md', () => {})).toHaveLength(5000);
    cache.read('A.md', () => {});
    await flush();
    expect(cache.chars()).toBe(1);
    const few = createTextCache(v.src, { maxEntries: 1 });
    few.read('A.md', () => {});
    await flush();
    few.read('B.md', () => {});
    await flush();
    expect(few.size()).toBe(1);
  });

  it('a failed read stays failed for that version: re-rendering on the callback asks no more (review N2)', async () => {
    const v = vault({ 'A.md': 'a' });
    v.locks.add('A.md');
    // The server refuses (500), the client does not know of a lock.
    const src = { ...v.src, locked: () => false };
    const cache = createTextCache(src);
    // Like the host: the callback renders again, which reads again.
    let renders = 0;
    const onLoad = () => {
      if (++renders < 50) cache.read('A.md', onLoad);
    };
    expect(cache.read('A.md', onLoad)).toBeNull();
    for (let i = 0; i < 10; i++) await flush();
    expect(v.reads).toEqual(['A.md']);
    expect(cache.failed('A.md')).toBe(true);
    expect(renders).toBe(1);
    // A new window tries again (once); a new version too.
    v.locks.delete('A.md');
    cache.retryFailed();
    cache.read('A.md', () => {});
    await flush();
    expect(cache.read('A.md', () => {})).toBe('a');
    expect(v.reads).toEqual(['A.md', 'A.md']);
    v.locks.add('A.md');
    v.write('A.md', 'b');
    cache.read('A.md', () => {});
    await flush();
    expect(cache.failed('A.md')).toBe(true);
    expect(v.reads).toEqual(['A.md', 'A.md', 'A.md']);
  });

  it('locked again: the text read while it was unlocked is dropped (review N1)', async () => {
    const v = vault({ 'Geheim.md': 'GEHEIM', 'Offen.md': 'offen' });
    const cache = createTextCache(v.src);
    cache.read('Geheim.md', () => {});
    cache.read('Offen.md', () => {});
    await flush();
    expect(cache.size()).toBe(2);
    v.locks.add('Geheim.md');
    cache.forgetLocked();
    expect(cache.size()).toBe(1);
    expect(cache.chars()).toBe('offen'.length);
  });

  it('the same length is another text (`[ ]` → `[x]`): the render cache key changes', () => {
    expect(textKey('- [ ] Aufgabe')).not.toBe(textKey('- [x] Aufgabe'));
    expect(textKey('abc')).toBe(textKey('abc'));
  });

  it('a render with an embedded note still loading is not complete (not cached); a cached one is checked against the embeds', async () => {
    const v = vault({ 'Eingebettet.md': 'EINGEBETTET' });
    const cache = createTextCache(v.src);
    const read = (p: string) => cache.read(p, () => {});
    const render = (r: (p: string) => string | null) => `ZIEL ${r('Eingebettet.md') ?? '[link]'}`;
    const first = renderTracked(read, render);
    expect(first).toMatchObject({ html: 'ZIEL [link]', complete: false });
    await flush();
    const second = renderTracked(read, render);
    expect(second).toMatchObject({ html: 'ZIEL EINGEBETTET', complete: true });
    expect(depsHold(second.deps, read)).toBe(true);
    v.write('Eingebettet.md', 'GEÄNDERT!!!');
    read('Eingebettet.md');
    await flush();
    expect(depsHold(second.deps, read)).toBe(false);
    // Locked meanwhile: the cached render does not hold either.
    v.locks.add('Eingebettet.md');
    expect(depsHold(second.deps, read)).toBe(false);
  });
});
