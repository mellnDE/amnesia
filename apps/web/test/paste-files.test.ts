/// <reference types="node" />
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { setLanguage } from '@vault/shared';
import { copyProblem, copySteps, foldPath, MAX_NAME_BYTES, MAX_UPLOAD_BYTES, pastedFileName, pasteStamp, rememberCopied, safeFileName, treePasteSource } from '../src/workspace/paste-files';

/** A-4 (2.18.2): names for pasted files and copying a vault entry into a folder. */

const SRC = path.resolve(new URL('.', import.meta.url).pathname, '../src');
const source = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8');

beforeAll(() => setLanguage('de'));

// 2026-10-20 12:03:05 UTC = 14:03:05 in Berlin (CEST).
const NOW = new Date(Date.UTC(2026, 9, 20, 12, 3, 5));

describe('pasted file names', () => {
  it('stamp: wall time of the interface time zone, file-safe (no ":" or "/")', () => {
    expect(pasteStamp(NOW, 'Europe/Berlin')).toBe('2026-10-20 14.03.05');
    expect(pasteStamp(NOW, 'America/New_York')).toBe('2026-10-20 08.03.05');
  });

  it('nameless pastes (planPaste drops "image.png", "Pasted Graphic n", "blob") and ".png" get "Eingefügtes Bild <time>"', () => {
    expect(pastedFileName({ name: '', type: 'image/png' }, NOW, 'Europe/Berlin')).toBe('Eingefügtes Bild 2026-10-20 14.03.05.png');
    expect(pastedFileName({ name: '', type: 'image/jpeg' }, NOW, 'Europe/Berlin')).toBe('Eingefügtes Bild 2026-10-20 14.03.05.jpg');
    expect(pastedFileName({ name: '.png', type: 'image/png' }, NOW, 'Europe/Berlin')).toBe('Eingefügtes Bild 2026-10-20 14.03.05.png');
    expect(pastedFileName({ name: '', type: 'image/svg+xml' }, NOW, 'Europe/Berlin')).toBe('Eingefügtes Bild 2026-10-20 14.03.05.svg');
    expect(pastedFileName({ name: '', type: 'application/pdf' }, NOW, 'Europe/Berlin')).toBe('Eingefügt 2026-10-20 14.03.05.pdf');
  });

  it('a dropped file keeps its name, also "image.png" (K-9: generic names only for pastes)', () => {
    expect(pastedFileName({ name: 'image.png', type: 'image/png' }, NOW, 'Europe/Berlin')).toBe('image.png');
  });

  it('K-9: byte limit with extension and whole characters, end dots, Windows names, invisible characters', () => {
    const long = safeFileName('€'.repeat(300) + '.png');
    expect(new TextEncoder().encode(long).length).toBeLessThanOrEqual(MAX_NAME_BYTES);
    expect(long.endsWith('€.png')).toBe(true);
    const emoji = safeFileName('😀'.repeat(100) + '.png');
    expect(new TextEncoder().encode(emoji).length).toBeLessThanOrEqual(MAX_NAME_BYTES);
    expect(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(emoji)).toBe(false);
    expect(emoji.endsWith('.png')).toBe(true);
    expect(safeFileName('Notiz. . .png')).toBe('Notiz.png');
    expect(safeFileName('Ende...')).toBe('Ende');
    expect(safeFileName('CON.png')).toBe('CON_.png');
    expect(safeFileName('nul')).toBe('nul_');
    expect(safeFileName('lpt1.tar.gz')).toBe('lpt1_.tar.gz');
    expect(safeFileName('Rechnung\u202Egnp.exe')).toBe('Rechnunggnp.exe');
    expect(safeFileName('a\u200bb\ufeff.png')).toBe('ab.png');
    expect(safeFileName('.png')).toBe('');
  });

  it('English interface: "Pasted image <time>"', () => {
    setLanguage('en');
    try {
      expect(pastedFileName({ name: '', type: 'image/png' }, NOW, 'Europe/Berlin')).toBe('Pasted image 2026-10-20 14.03.05.png');
    } finally {
      setLanguage('de');
    }
  });

  it('real names stay, unsafe characters and hidden dots go', () => {
    expect(pastedFileName({ name: 'Bildschirmfoto 2026-10-20 um 14.03.05.png', type: 'image/png' }, NOW, undefined)).toBe('Bildschirmfoto 2026-10-20 um 14.03.05.png');
    expect(pastedFileName({ name: 'Foto', type: 'image/jpeg' }, NOW, undefined)).toBe('Foto.jpg');
    expect(safeFileName('a/b:c?.png')).toBe('a-b-c-.png');
    expect(safeFileName('..versteckt.png')).toBe('versteckt.png');
  });

  it('the upload and the AI composer use it (no UTC ISO time any more)', () => {
    const store = source('workspace/store.ts');
    expect(store).toContain('pastedFileName(f, new Date(), timeZone())');
    expect(store).not.toContain("f.name !== 'image.png'");
    // K-6: the server's upload limit is checked before sending.
    expect(store).toContain('if (f.size > MAX_UPLOAD_BYTES)');
    expect(source('screens/ai/Composer.tsx')).toContain('pastedFileName(f, new Date(), timeZone())');
  });
});

describe('copy a vault entry into a folder', () => {
  const entries = new Map<string, { type: 'file' | 'folder' }>([
    ['Bilder', { type: 'folder' }],
    ['Bilder/a.png', { type: 'file' }],
    ['Bilder/Unter', { type: 'folder' }],
    ['Bilder/Unter/b.md', { type: 'file' }],
    ['Ziel', { type: 'folder' }],
    ['Ziel/a.png', { type: 'file' }],
    ['v1.2', { type: 'folder' }],
  ]);

  it('a file gets a free name when taken', () => {
    expect(copySteps(entries, 'Bilder/a.png', 'Ziel')).toEqual([{ from: 'Bilder/a.png', to: 'Ziel/a 1.png', type: 'file' }]);
    expect(copySteps(entries, 'Bilder/a.png', '')).toEqual([{ from: 'Bilder/a.png', to: 'a.png', type: 'file' }]);
  });

  it('a folder with everything inside, parents first', () => {
    expect(copySteps(entries, 'Bilder', 'Ziel')).toEqual([
      { from: null, to: 'Ziel/Bilder', type: 'folder' },
      { from: 'Bilder/a.png', to: 'Ziel/Bilder/a.png', type: 'file' },
      { from: null, to: 'Ziel/Bilder/Unter', type: 'folder' },
      { from: 'Bilder/Unter/b.md', to: 'Ziel/Bilder/Unter/b.md', type: 'file' },
    ]);
  });

  it('a taken folder name gets " 1" at the end, also with dots', () => {
    expect(copySteps(entries, 'v1.2', '')[0].to).toBe('v1.2 1');
  });

  it('never into itself; unknown sources do nothing', () => {
    expect(copySteps(entries, 'Bilder', 'Bilder/Unter')).toEqual([]);
    expect(copySteps(entries, 'Bilder', 'Bilder')).toEqual([]);
    expect(copySteps(entries, 'nope.png', 'Ziel')).toEqual([]);
  });
});

describe('file tree: Mod+V on a folder', () => {
  const clip = (o: { items?: File[]; text?: string; html?: string }) => ({
    files: [],
    items: (o.items ?? []).map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })),
    types: [],
    getData: (t: string) => (t === 'text/plain' ? (o.text ?? '') : t === 'text/html' ? (o.html ?? '') : ''),
  });
  const shot = new File([new Uint8Array(3)], 'image.png', { type: 'image/png' });
  const all = () => true;

  it('clipboard files (screenshot only in items) are uploaded, before a tree copy', () => {
    rememberCopied('Bilder/a.png');
    const got = treePasteSource(clip({ items: [shot] }), all) as { files: File[] };
    expect(got.files.map((f) => [f.name, f.type])).toEqual([['', 'image/png']]);
  });

  it('an entry copied in the tree is duplicated while the clipboard still holds its path', () => {
    rememberCopied('Bilder/a.png');
    expect(treePasteSource(clip({ text: 'Bilder/a.png' }), all)).toEqual({ path: 'Bilder/a.png' });
    expect(treePasteSource(null, all)).toEqual({ path: 'Bilder/a.png' });
    expect(treePasteSource(clip({ text: 'other text copied later' }), all)).toBeNull();
    // Writing the path to the clipboard failed: the tree copy wins over older text.
    rememberCopied('Bilder/a.png', false);
    expect(treePasteSource(clip({ text: 'older text' }), all)).toEqual({ path: 'Bilder/a.png' });
  });

  it('nothing without a copy, or when the copied entry is gone or locked', () => {
    rememberCopied(null);
    expect(treePasteSource(clip({ text: 'x' }), all)).toBeNull();
    rememberCopied('weg.png');
    expect(treePasteSource(clip({ text: 'weg.png' }), () => false)).toBeNull();
  });

  it('FileTree: one key handler on the tree, not while renaming, write access, menu entries', () => {
    const tree = source('workspace/FileTree.tsx');
    expect(tree.match(/onKeyDown=\{/g)?.length).toBe(1);
    expect(tree).toMatch(/key === 'v'\) && !renaming/);
    expect(tree).toMatch(/onPaste=\{\(e\) => \{\s*if \(renaming/);
    expect(tree).toContain('if (!st.perms.write) return false;');
    // A locked target folder: a hint instead of silence (Q-115).
    expect(tree).toContain("if (folder && st.lockOf(folder).write) return toast(lockedFolderHint(), 'error'), true;");
    expect(tree.match(/t\('Einfügen'\)/g)?.length).toBe(2);
    expect(tree).toContain("t('Kopieren')");
  });
});

describe('copy checks before the first step (Q-3, K-7)', () => {
  const entries = new Map<string, { type: 'file' | 'folder' }>([
    ['Privat', { type: 'folder' }],
    ['Privat/a.md', { type: 'file' }],
    ['Privat/Unter', { type: 'folder' }],
    ['Mix', { type: 'folder' }],
    ['Mix/geheim.md', { type: 'file' }],
    ['Mix/offen.md', { type: 'file' }],
    ['Offen', { type: 'folder' }],
    ['Offen/b.png', { type: 'file' }],
  ]);
  const protections = [
    { path: 'Privat', isFolder: true, unlocked: true, lockRead: true },
    { path: 'Mix/geheim.md', isFolder: false, unlocked: true, lockRead: true },
  ];
  const open = { read: () => false, write: () => false };
  const PROTECTED = 'Geschützte Notizen lassen sich nur innerhalb ihres Schutzes kopieren.';

  it('a folder into itself → hint (K-7)', () => {
    expect(copyProblem(entries, [], 'Offen', 'Offen', open)).toBe('Ein Ordner kann nicht in sich selbst kopiert werden.');
  });

  it('protected content only within its protection', () => {
    expect(copyProblem(entries, protections, 'Privat/a.md', 'Privat/Unter', open)).toBeNull();
    expect(copyProblem(entries, protections, 'Privat/a.md', 'Privat', open)).toBeNull(); // = Duplizieren
    expect(copyProblem(entries, protections, 'Privat/a.md', 'Offen', open)).toBe(PROTECTED);
    expect(copyProblem(entries, protections, 'Privat/a.md', '', open)).toBe(PROTECTED);
    expect(copyProblem(entries, protections, 'Privat', 'Offen', open)).toBe(PROTECTED); // the protected folder itself
    expect(copyProblem(entries, protections, 'Mix/geheim.md', 'Mix', open)).toBe(PROTECTED); // file protection is bound to its path
    expect(copyProblem(entries, protections, 'Mix', 'Offen', open)).toBe(PROTECTED); // folder with something protected inside
    expect(copyProblem(entries, protections, 'Mix/offen.md', 'Offen', open)).toBeNull();
    expect(copyProblem(entries, protections, 'Offen/b.png', 'Privat', open)).toBeNull(); // into a protection is fine
  });

  it('locked sources or targets are refused up front', () => {
    expect(copyProblem(entries, [], 'Offen', 'Mix', { read: (p) => p === 'Offen/b.png', write: () => false })).toBe('Enthält gesperrte Inhalte – bitte zuerst entsperren.');
    expect(copyProblem(entries, [], 'Offen/b.png', 'Mix', { read: () => false, write: (p) => p === 'Mix' })).toBe('Der Zielordner ist gesperrt – bitte zuerst entsperren.');
    expect(copyProblem(entries, [], 'weg.md', 'Mix', open)).toBe('Die kopierte Datei gibt es nicht mehr.');
  });

  it('store: paste and "Duplizieren" check first, text files as text, only files count', () => {
    const store = source('workspace/store.ts');
    const paste = store.slice(store.indexOf('async pasteIntoFolder('), store.indexOf('async dailyNote('));
    expect(paste.indexOf('copyProblem(')).toBeLessThan(paste.indexOf('copySteps('));
    expect(paste).toContain('isTextFile(step.from!)');
    expect(paste).toContain("if (step.type === 'file') files.push(step.to);");
    const dup = store.slice(store.indexOf('async duplicate('));
    expect(dup.indexOf('copyProblem(')).toBeLessThan(dup.indexOf('api.readText('));
  });

  it('FileTree: fallback checks the focus again (K-11); EditorMenu pastes with the same rules (Q-2)', () => {
    expect(source('workspace/FileTree.tsx')).toContain("if (!active || !treeEl.contains(active) || active.closest('input, textarea, [contenteditable=\"true\"]')) return;");
    const menu = source('workspace/EditorMenu.tsx');
    expect(menu).toContain('const data = await readClipboard();');
    expect(menu).toContain('pasteClipboard(view, data)');
  });
});

describe('copy checks, second review (N-2, N-4, N-5, N-8)', () => {
  const entries = new Map<string, { type: 'file' | 'folder'; size?: number }>([
    ['Vorlagen', { type: 'folder' }],
    ['Vorlagen/Brief.md', { type: 'file', size: 100 }],
    ['Außen', { type: 'folder' }],
    ['Außen/Innen', { type: 'folder' }],
    ['Außen/Innen/x.md', { type: 'file', size: 10 }],
    ['Außen/y.md', { type: 'file', size: 10 }],
    ['Groß', { type: 'folder' }],
    ['Groß/film.mp4', { type: 'file', size: MAX_UPLOAD_BYTES + 1 }],
    ['Groß/log.txt', { type: 'file', size: 25 * 1024 * 1024 }],
    ['Groß/mittel.md', { type: 'file', size: 12_000_000 }],
    ['Ziel', { type: 'folder' }],
  ]);
  const open = { read: () => false, write: () => false };
  const PROTECTED = 'Geschützte Notizen lassen sich nur innerhalb ihres Schutzes kopieren.';

  it('a write protection (template) may be copied and duplicated anywhere', () => {
    const write = [{ path: 'Vorlagen', isFolder: true, lockRead: false, unlocked: false }];
    expect(copyProblem(entries, write, 'Vorlagen/Brief.md', 'Ziel', open)).toBeNull();
    expect(copyProblem(entries, write, 'Vorlagen/Brief.md', 'Vorlagen', open)).toBeNull();
    expect(copyProblem(entries, write, 'Vorlagen', 'Ziel', open)).toBeNull();
  });

  it('a read protection does not leave its protection', () => {
    const read = [{ path: 'Vorlagen', isFolder: true, lockRead: true, unlocked: true }];
    expect(copyProblem(entries, read, 'Vorlagen/Brief.md', 'Ziel', open)).toBe(PROTECTED);
    expect(copyProblem(entries, read, 'Vorlagen/Brief.md', 'Vorlagen', open)).toBeNull();
  });

  it('nested: an inner read protection inside an outer one is not copied out of the inner', () => {
    const nested = [
      { path: 'Außen', isFolder: true, lockRead: true, unlocked: true },
      { path: 'Außen/Innen', isFolder: true, lockRead: true, unlocked: true },
    ];
    expect(copyProblem(entries, nested, 'Außen/Innen/x.md', 'Außen', open)).toBe(PROTECTED);
    expect(copyProblem(entries, nested, 'Außen/Innen/x.md', 'Außen/Innen', open)).toBeNull();
    expect(copyProblem(entries, nested, 'Außen/y.md', 'Außen/Innen', open)).toBeNull();
    expect(copyProblem(entries, [{ path: 'Außen', isFolder: true, lockRead: false, unlocked: false }, nested[1]], 'Außen/Innen', 'Ziel', open)).toBe(PROTECTED);
  });

  it('paths compared like the server: case and Unicode form do not matter (N-4)', () => {
    expect(foldPath('Mu\u0308ll/./X.md')).toBe(foldPath('müll/x.md'));
    const e = new Map<string, { type: 'file' | 'folder' }>([['Müll', { type: 'folder' }], ['Müll/a.md', { type: 'file' }], ['Ziel', { type: 'folder' }]]);
    // Protection stored in NFD and other case – still the same folder.
    expect(copyProblem(e, [{ path: 'MU\u0308LL', isFolder: true, lockRead: true }], 'Müll/a.md', 'Ziel', open)).toBe(PROTECTED);
    expect(copyProblem(e, [{ path: 'MU\u0308LL', isFolder: true, lockRead: true }], 'Müll/a.md', 'müll', open)).toBeNull();
    expect(copyProblem(e, [], 'Müll', 'mu\u0308ll/neu', open)).toBe('Ein Ordner kann nicht in sich selbst kopiert werden.');
  });

  it('sizes up front (N-5): uploads up to 200 MB, text up to the 10 million characters createEntry takes', () => {
    expect(copyProblem(entries, [], 'Groß/film.mp4', 'Ziel', open)).toBe('„film.mp4“ ist zu groß (höchstens 200 MB).');
    expect(copyProblem(entries, [], 'Groß/log.txt', 'Ziel', open)).toBe('„log.txt“ ist zu groß (höchstens 10 MB).');
    expect(copyProblem(entries, [], 'Groß/mittel.md', 'Ziel', open)).toBe('„mittel.md“ ist zu groß (höchstens 10 MB).');
    expect(copyProblem(entries, [], 'Groß', 'Ziel', open)).toMatch(/zu groß/);
    expect(copyProblem(entries, [], 'Vorlagen/Brief.md', 'Ziel', open)).toBeNull();
  });
});
