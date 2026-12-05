import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyBookmarkOp,
  bookmarkKey,
  isBookmarked,
  moveBookmarkPaths,
  parseBookmarksFile,
  removeBookmarkPaths,
  serializeBookmarks,
  visibleBookmarks,
  type BookmarkItem,
} from '@vault/shared';
import { connect, createUser, setupAdmin, startServer, waitFor, type Client, type TestServer } from './helpers.js';

/*
 * 2.19 (U-K, bookmarks): Obsidian's `.obsidian/bookmarks.json`, read and written 1:1 (unknown types and fields stay),
 * changes as operations in the user's view (read-locked items hidden and untouched), bookmarks follow renames/moves
 * and go with deleted files, external changes reach the clients.
 */

/** A file as Obsidian writes it (with types and fields the app does not know). */
const OBSIDIAN = {
  items: [
    { type: 'file', ctime: 1700000000001, path: 'Projekt.md' },
    { type: 'file', ctime: 1700000000002, path: 'Projekt.md', subpath: '#Kosten', title: 'Kosten' },
    { type: 'group', ctime: 1700000000003, title: 'Garten', items: [{ type: 'search', ctime: 1700000000004, query: 'tag:#offen' }, { type: 'folder', ctime: 1700000000005, path: 'Tagebuch' }] },
    { type: 'graph', ctime: 1700000000006, title: 'Graph', options: { 'collapse-filter': true, search: '' } },
    { type: 'url', ctime: 1700000000007, url: 'https://obsidian.md', title: 'Obsidian' },
    { type: 'file', ctime: 1700000000008, path: 'Tresor/Geheim.md', subpath: '#^abc123' },
    { type: 'canvas-thing', ctime: 1700000000009, future: { x: 1 } },
  ],
  extra: 'kept',
};

const hiddenTresor = (i: BookmarkItem) => typeof i.path === 'string' && (i.path === 'Tresor' || i.path.startsWith('Tresor/'));
const none = () => false;

describe('bookmarks format (shared)', () => {
  it('parses Obsidian’s file and writes it back byte for byte', () => {
    const text = JSON.stringify(OBSIDIAN, null, 2);
    const { file, broken } = parseBookmarksFile(text);
    expect(broken).toBe(false);
    expect(serializeBookmarks(file)).toBe(text);
  });

  it('empty or missing file: no items; broken JSON or items no list: broken', () => {
    expect(parseBookmarksFile(null)).toEqual({ file: { items: [] }, broken: false });
    expect(parseBookmarksFile('  ')).toEqual({ file: { items: [] }, broken: false });
    expect(parseBookmarksFile('{}').file.items).toEqual([]);
    expect(parseBookmarksFile('{"items": [').broken).toBe(true);
    expect(parseBookmarksFile('[]').broken).toBe(true);
    expect(parseBookmarksFile('{"items": 3}').broken).toBe(true);
  });

  it('visible view leaves out read-locked paths (also in groups) and broken entries', () => {
    const items = [...OBSIDIAN.items, 'junk', { type: 'group', title: 'G', items: [{ type: 'folder', path: 'Tresor' }, { type: 'file', path: 'A.md' }] }];
    const vis = visibleBookmarks(items, hiddenTresor);
    expect(JSON.stringify(vis)).not.toContain('Tresor');
    expect(JSON.stringify(vis)).not.toContain('junk');
    expect(vis.map((i) => i.type)).toEqual(['file', 'file', 'group', 'graph', 'url', 'canvas-thing', 'group']);
    expect(vis[6]!.items).toEqual([{ type: 'file', path: 'A.md' }]);
  });

  it('add: at a visible position, ctime like Obsidian, no duplicate in the same list; hidden items keep their place', () => {
    const items = [{ type: 'file', path: 'Tresor/X.md' }, { type: 'file', path: 'A.md' }];
    let next = applyBookmarkOp(items, { op: 'add', item: { type: 'file', path: 'B.md' }, index: 0 }, hiddenTresor, 42);
    // Visible index 0 = before A.md (the hidden one stays first).
    expect(next).toEqual([{ type: 'file', path: 'Tresor/X.md' }, { type: 'file', ctime: 42, path: 'B.md' }, { type: 'file', path: 'A.md' }]);
    expect(applyBookmarkOp(next, { op: 'add', item: { type: 'file', path: 'B.md' } }, hiddenTresor)).toEqual(next);
    next = applyBookmarkOp(next, { op: 'add', item: { type: 'group', title: ' Neu ' } }, hiddenTresor, 43);
    expect(next.at(-1)).toEqual({ type: 'group', ctime: 43, items: [], title: 'Neu' });
    next = applyBookmarkOp(next, { op: 'add', item: { type: 'file', path: 'C.md', subpath: '#Teil' }, parent: [2] }, hiddenTresor, 44);
    expect((next.at(-1) as BookmarkItem).items).toEqual([{ type: 'file', ctime: 44, path: 'C.md', subpath: '#Teil' }]);
    expect(items).toHaveLength(2); // the input stays
  });

  it('remove / rename / move address the visible view and find a moved item by its identity', () => {
    const items = structuredClone(OBSIDIAN.items) as BookmarkItem[];
    const kosten = bookmarkKey(items[1]!);
    // Rename: title set and removed (Obsidian then shows the name again); unknown fields stay.
    let next = applyBookmarkOp(items, { op: 'rename', at: [1], key: kosten, title: 'Budget' }, hiddenTresor);
    expect((next[1] as BookmarkItem).title).toBe('Budget');
    next = applyBookmarkOp(next, { op: 'rename', at: [1], key: kosten, title: '' }, hiddenTresor);
    expect('title' in (next[1] as BookmarkItem)).toBe(false);
    expect(() => applyBookmarkOp(next, { op: 'rename', at: [2], key: bookmarkKey(items[2]!), title: ' ' }, hiddenTresor)).toThrow(/Gruppe/);
    // Moved meanwhile by someone else: index [0] is now another item – found by its key.
    next = applyBookmarkOp(next, { op: 'remove', at: [0], key: kosten }, hiddenTresor);
    expect(next.some((i) => bookmarkKey(i as BookmarkItem) === kosten)).toBe(false);
    expect(() => applyBookmarkOp(next, { op: 'remove', at: [0], key: kosten }, hiddenTresor)).toThrow(/nicht mehr/);
    // Move the url into the group "Garten" at its start.
    const url = bookmarkKey(items[4]!);
    next = applyBookmarkOp(next, { op: 'move', at: [3], key: url, parent: [1], index: 0 }, hiddenTresor);
    expect(((next[1] as BookmarkItem).items![0] as BookmarkItem).type).toBe('url');
    // A group never into itself.
    const garten = bookmarkKey(items[2]!);
    expect(() => applyBookmarkOp(next, { op: 'move', at: [1], key: garten, parent: [1], index: 0 }, hiddenTresor)).toThrow(/sich selbst/);
    // Within one list: "before the item at index" as seen before the move – down and up.
    const flat = [{ type: 'file', path: 'A.md' }, { type: 'file', path: 'B.md' }, { type: 'file', path: 'C.md' }];
    const order = (l: unknown[]) => l.map((i) => (i as BookmarkItem).path).join();
    expect(order(applyBookmarkOp(flat, { op: 'move', at: [0], key: bookmarkKey(flat[0]!), parent: [], index: 2 }, none))).toBe('B.md,A.md,C.md');
    expect(order(applyBookmarkOp(flat, { op: 'move', at: [0], key: bookmarkKey(flat[0]!), parent: [], index: 3 }, none))).toBe('B.md,C.md,A.md');
    expect(order(applyBookmarkOp(flat, { op: 'move', at: [2], key: bookmarkKey(flat[2]!), parent: [], index: 0 }, none))).toBe('C.md,A.md,B.md');
    // Into a group that comes after it in the same list (its index as seen before the move).
    const withGroup = [{ type: 'file', path: 'A.md' }, { type: 'group', title: 'G', items: [] }];
    expect(applyBookmarkOp(withGroup, { op: 'move', at: [0], key: bookmarkKey(withGroup[0]!), parent: [1], index: 0 }, none)).toEqual([{ type: 'group', title: 'G', items: [{ type: 'file', path: 'A.md' }] }]);
    // The hidden block bookmark and the unknown type are where they were, untouched.
    expect(next).toContainEqual(OBSIDIAN.items[5]);
    expect(next).toContainEqual(OBSIDIAN.items[6]);
  });

  it('removing a group keeps the items in it the user cannot see', () => {
    const items = [{ type: 'group', title: 'G', items: [{ type: 'file', path: 'A.md' }, { type: 'file', path: 'Tresor/X.md' }] }];
    expect(applyBookmarkOp(items, { op: 'remove', at: [0], key: 'group\u0000G' }, hiddenTresor)).toEqual([{ type: 'file', path: 'Tresor/X.md' }]);
    expect(applyBookmarkOp(items, { op: 'remove', at: [0], key: 'group\u0000G' }, none)).toEqual([]);
  });

  it('unbookmark removes every visible bookmark of the file (heading by subpath), also the older types heading/block', () => {
    const items = [
      { type: 'file', path: 'A.md' },
      { type: 'group', title: 'G', items: [{ type: 'file', path: 'A.md' }, { type: 'file', path: 'A.md', subpath: '#H' }] },
      { type: 'heading', path: 'A.md', subpath: '#H' },
    ];
    expect(isBookmarked(items as BookmarkItem[], 'file', 'A.md')).toBe(true);
    expect(isBookmarked(items as BookmarkItem[], 'file', 'A.md', '#H')).toBe(true);
    expect(isBookmarked(items as BookmarkItem[], 'file', 'B.md')).toBe(false);
    expect(applyBookmarkOp(items, { op: 'unbookmark', type: 'file', path: 'A.md' }, none)).toEqual([items[1] && { type: 'group', title: 'G', items: [{ type: 'file', path: 'A.md', subpath: '#H' }] }, items[2]]);
    expect(applyBookmarkOp(items, { op: 'unbookmark', type: 'file', path: 'A.md', subpath: '#H' }, none)).toEqual([items[0], { type: 'group', title: 'G', items: [{ type: 'file', path: 'A.md' }] }]);
  });

  it('follow a renamed file or folder (everything below it); deleted ones go, groups stay', () => {
    const items = [
      { type: 'file', path: 'Alt/A.md', subpath: '#H', title: 'T' },
      { type: 'folder', path: 'Alt' },
      { type: 'file', path: 'Alter.md' },
      { type: 'group', title: 'G', items: [{ type: 'file', path: 'Alt/Unter/B.md' }] },
      { type: 'search', query: 'path:Alt' },
    ];
    const moved = moveBookmarkPaths(items, 'Alt', 'Neu');
    expect(moved.changed).toBe(true);
    expect(moved.items).toEqual([
      { type: 'file', path: 'Neu/A.md', subpath: '#H', title: 'T' },
      { type: 'folder', path: 'Neu' },
      { type: 'file', path: 'Alter.md' },
      { type: 'group', title: 'G', items: [{ type: 'file', path: 'Neu/Unter/B.md' }] },
      { type: 'search', query: 'path:Alt' },
    ]);
    expect(moveBookmarkPaths(items, 'Nix', 'Y')).toEqual({ items, changed: false });
    const removed = removeBookmarkPaths(items, 'Alt');
    expect(removed.items).toEqual([{ type: 'file', path: 'Alter.md' }, { type: 'group', title: 'G', items: [] }, { type: 'search', query: 'path:Alt' }]);
  });
});

describe('bookmark routes', () => {
  let server: TestServer;
  let owner: Client;
  let viewer: Client;
  let stranger: Client;
  let v: string;
  const file = () => path.join(server.services.fsx.root(v), '.obsidian', 'bookmarks.json');
  const disk = () => JSON.parse(fs.readFileSync(file(), 'utf8'));
  const ws = () => server.services.workspace as any;

  beforeAll(async () => {
    server = await startServer();
    const admin = await setupAdmin(server);
    owner = await createUser(admin, server, 'owner');
    viewer = await createUser(admin, server, 'viewer');
    stranger = await createUser(admin, server, 'stranger');
    v = (await owner.post('/vaults', { name: 'Lesezeichen' })).body.vault.id;
    const users = (await admin.get('/admin/users')).body.users as { id: string; username: string }[];
    await owner.put(`/vaults/${v}/members/${users.find((u) => u.username === 'viewer')!.id}`, { role: 'viewer' });
    for (const p of ['Projekt.md', 'Tresor/Geheim.md', 'Tagebuch/Heute.md']) await owner.post(`/vaults/${v}/files`, { path: p, type: 'file', content: '# Kosten\n' });
    expect((await owner.post(`/vaults/${v}/protections`, { path: 'Tresor', password: 'pw-123456', lockRead: true })).status).toBe(200);
    await ws().watcherReady();
  });
  afterAll(async () => server?.close());

  it('no file yet: an empty list, nothing written by reading', async () => {
    const r = await owner.get(`/vaults/${v}/bookmarks`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ items: [], broken: false });
    expect(fs.existsSync(file())).toBe(false);
  });

  it('members read, only writers change; others get nothing', async () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), JSON.stringify(OBSIDIAN, null, 2));
    for (const c of [owner, viewer]) {
      const r = await c.get(`/vaults/${v}/bookmarks`);
      expect(r.status).toBe(200);
      expect(r.body.items).toHaveLength(6);
      // The read-locked block bookmark is not in the answer – not even its path or subpath.
      expect(JSON.stringify(r.body)).not.toContain('Tresor');
      expect(JSON.stringify(r.body)).not.toContain('abc123');
    }
    expect((await viewer.post(`/vaults/${v}/bookmarks`, { op: 'add', item: { type: 'file', path: 'Projekt.md' } })).status).toBe(403);
    expect([403, 404]).toContain((await stranger.get(`/vaults/${v}/bookmarks`)).status);
    expect([403, 404]).toContain((await stranger.post(`/vaults/${v}/bookmarks`, { op: 'add', item: { type: 'file', path: 'X.md' } })).status);
    expect((await fetch(`${server.url}/api/v1/vaults/${v}/bookmarks`)).status).toBe(401);
    // The file routes still refuse the hidden folder (principle 6a).
    expect((await owner.get(`/vaults/${v}/content?path=${encodeURIComponent('.obsidian/bookmarks.json')}`)).status).toBeGreaterThanOrEqual(400);
  });

  it('a change keeps Obsidian’s format: unknown types, fields, hidden items, top-level keys', async () => {
    const r = await owner.post(`/vaults/${v}/bookmarks`, { op: 'add', item: { type: 'file', path: 'Tagebuch/Heute.md' } });
    expect(r.status).toBe(200);
    expect(r.body.items.at(-1)).toMatchObject({ type: 'file', path: 'Tagebuch/Heute.md' });
    const d = disk();
    expect(d.extra).toBe('kept');
    expect(d.items.slice(0, 7)).toEqual(OBSIDIAN.items);
    expect(d.items[7]).toMatchObject({ type: 'file', path: 'Tagebuch/Heute.md', ctime: expect.any(Number) });
    // Obsidian's style: two spaces, no newline at the end.
    expect(fs.readFileSync(file(), 'utf8')).toBe(JSON.stringify(d, null, 2));
  });

  it('bad operations: 400; an item gone meanwhile: 409; paths only inside the vault', async () => {
    expect((await owner.post(`/vaults/${v}/bookmarks`, { op: 'nope' })).status).toBe(400);
    expect((await owner.post(`/vaults/${v}/bookmarks`, { op: 'add', item: { type: 'file', path: '../x.md' } })).status).toBe(400);
    expect((await owner.post(`/vaults/${v}/bookmarks`, { op: 'add', item: { type: 'file', path: '/etc/passwd' } })).status).toBe(400);
    const gone = await owner.post(`/vaults/${v}/bookmarks`, { op: 'remove', at: [0], key: 'file\u0000Weg.md\u0000\u0000\u0000' });
    expect(gone.status).toBe(409);
  });

  it('after unlocking the hidden item shows (this session only), and the user may remove it', async () => {
    const pid = ((await owner.get(`/vaults/${v}/protections`)).body.protections as { id: string; path: string }[]).find((p) => p.path === 'Tresor')!.id;
    expect((await owner.post(`/vaults/${v}/protections/${pid}/unlock`, { password: 'pw-123456' })).status).toBe(200);
    const items = (await owner.get(`/vaults/${v}/bookmarks`)).body.items as BookmarkItem[];
    expect(items.some((i) => i.path === 'Tresor/Geheim.md')).toBe(true);
    expect(JSON.stringify((await viewer.get(`/vaults/${v}/bookmarks`)).body)).not.toContain('Tresor');
  });

  it('rename and move in the app: bookmarks follow; delete: they go', async () => {
    expect((await owner.patch(`/vaults/${v}/files`, { from: 'Projekt.md', to: 'Projekt 2026.md' })).status).toBe(200);
    expect(disk().items.filter((i: any) => i.path === 'Projekt 2026.md')).toHaveLength(2);
    expect(disk().items.some((i: any) => i.path === 'Projekt.md')).toBe(false);
    // The heading bookmark keeps its subpath and title.
    expect(disk().items[1]).toEqual({ ...OBSIDIAN.items[1], path: 'Projekt 2026.md' });
    expect((await owner.patch(`/vaults/${v}/files`, { from: 'Tagebuch', to: 'Journal' })).status).toBe(200);
    const garten = disk().items.find((i: any) => i.type === 'group');
    expect(garten.items[1]).toEqual({ ...OBSIDIAN.items[2]!.items![1], path: 'Journal' });
    expect(disk().items.some((i: any) => i.path === 'Journal/Heute.md')).toBe(true);
    expect((await owner.del(`/vaults/${v}/files?path=${encodeURIComponent('Journal')}`)).status).toBe(200);
    expect(JSON.stringify(disk())).not.toContain('Journal');
    expect(disk().items.find((i: any) => i.type === 'group').items).toEqual([OBSIDIAN.items[2]!.items![0]]);
  });

  it('a broken file is reported and never overwritten', async () => {
    const before = fs.readFileSync(file(), 'utf8');
    fs.writeFileSync(file(), '{"items": [ {"type": "file"');
    const r = await owner.get(`/vaults/${v}/bookmarks`);
    expect(r.body).toEqual({ items: [], broken: true });
    expect((await owner.post(`/vaults/${v}/bookmarks`, { op: 'add', item: { type: 'file', path: 'Projekt 2026.md' } })).status).toBe(409);
    // A rename in the app leaves it alone too.
    expect((await owner.patch(`/vaults/${v}/files`, { from: 'Projekt 2026.md', to: 'Projekt.md' })).status).toBe(200);
    expect(fs.readFileSync(file(), 'utf8')).toBe('{"items": [ {"type": "file"');
    fs.writeFileSync(file(), before);
  });

  it('M-1: a file that cannot be read is no empty list – reported, and a change never replaces it', async () => {
    if (process.getuid?.() === 0) return; // root reads anything
    const before = fs.readFileSync(file(), 'utf8');
    fs.chmodSync(file(), 0o000);
    try {
      const r = await owner.get(`/vaults/${v}/bookmarks`);
      expect(r.body).toEqual({ items: [], broken: true, unreadable: true });
      const add = await owner.post(`/vaults/${v}/bookmarks`, { op: 'add', item: { type: 'search', query: 'überschreibt' } });
      expect(add.status).toBe(503);
      // Following a rename leaves it alone too.
      expect(await server.services.workspace.bookmarks.movePaths(v, 'Projekt.md', 'X.md')).toBe(false);
    } finally {
      fs.chmodSync(file(), 0o644);
    }
    expect(fs.readFileSync(file(), 'utf8')).toBe(before);
  });

  it('M-1: an empty file may be Obsidian writing in place – read again before a change; one that stays empty holds nothing', async () => {
    const before = fs.readFileSync(file(), 'utf8');
    const count = JSON.parse(before).items.length;
    fs.writeFileSync(file(), '');
    // Obsidian finishes its write a moment later.
    const finish = new Promise<void>((r) => setTimeout(() => (fs.writeFileSync(file(), before), r()), 60));
    const add = await owner.post(`/vaults/${v}/bookmarks`, { op: 'add', item: { type: 'search', query: 'nach-obsidian' } });
    await finish;
    expect(add.status).toBe(200);
    const d = disk();
    expect(d.items).toHaveLength(count + 1);
    expect(d.items.at(-1)).toMatchObject({ type: 'search', query: 'nach-obsidian' });
    // Still empty after the pauses: an empty file, nothing to lose.
    fs.writeFileSync(file(), '');
    expect((await owner.post(`/vaults/${v}/bookmarks`, { op: 'add', item: { type: 'search', query: 'leer' } })).status).toBe(200);
    expect(disk().items).toEqual([expect.objectContaining({ query: 'leer' })]);
    fs.writeFileSync(file(), before);
  });

  it('N-1: following renames does not wait for a broken or empty file (counted reads, no retries)', async () => {
    const before = fs.readFileSync(file(), 'utf8');
    const store = server.services.workspace.bookmarks as any;
    let reads = 0;
    // Reads for a change are counted (`load`; the watcher's own check of the file is another path).
    const realRead = store.load.bind(store);
    store.load = (id: string) => (reads++, realRead(id));
    let cur = 'Projekt.md';
    try {
      const renames = async () => {
        reads = 0;
        for (let i = 0; i < 5; i++) {
          const to = cur === 'Projekt.md' ? 'Projekt 5.md' : 'Projekt.md';
          expect((await owner.patch(`/vaults/${v}/files`, { from: cur, to })).status).toBe(200);
          cur = to;
        }
        return reads;
      };
      const valid = await renames();
      expect(valid).toBe(5);
      for (const broken of ['{"items": [', '']) {
        fs.writeFileSync(file(), broken);
        // One read per rename, like with a valid file – no pauses to read again.
        expect(await renames()).toBe(valid);
        expect(fs.readFileSync(file(), 'utf8')).toBe(broken);
      }
      // A user's change still reads again (Obsidian may be writing).
      fs.writeFileSync(file(), '{"items": [');
      reads = 0;
      expect((await owner.post(`/vaults/${v}/bookmarks`, { op: 'add', item: { type: 'search', query: 'x' } })).status).toBe(409);
      expect(reads).toBe(4);
    } finally {
      store.load = realRead;
      if (cur !== 'Projekt.md') await owner.patch(`/vaults/${v}/files`, { from: cur, to: 'Projekt.md' });
      fs.writeFileSync(file(), before);
    }
  });

  it('K-1: a read between Obsidian’s write and the watcher event does not swallow the announcement', async () => {
    const store = server.services.workspace.bookmarks;
    let changes = 0;
    const prev = store.onChange;
    store.onChange = (id) => (changes++, prev(id));
    try {
      const d = disk();
      d.items.push({ type: 'search', ctime: 3, query: 'zwischen-get' });
      fs.writeFileSync(file(), JSON.stringify(d, null, 2));
      await owner.get(`/vaults/${v}/bookmarks`); // another client loads right now
      await store.externalChange(v);
      expect(changes).toBeGreaterThanOrEqual(1);
    } finally {
      store.onChange = prev;
    }
  });

  it('own changes and changes from outside (Obsidian) reach open clients; the echo of an own write is no extra change', async () => {
    const tree = await connect(server, owner.token!, `${v}/__tree`);
    try {
      const config = tree.doc.getMap('config');
      const version = () => Number(config.get('bookmarksVersion')) || 0;
      const v0 = version();
      await owner.post(`/vaults/${v}/bookmarks`, { op: 'add', item: { type: 'search', query: 'neu' } });
      await waitFor(() => version() > v0, 5000, 'own change');
      // Obsidian writes the file: the watcher announces it.
      const v1 = version();
      const d = disk();
      d.items.push({ type: 'file', ctime: 1, path: 'Von Obsidian.md' });
      fs.writeFileSync(file(), JSON.stringify(d, null, 2));
      await waitFor(() => version() > v1, 8000, 'external change');
      await waitFor(async () => (await owner.get(`/vaults/${v}/bookmarks`)).body.items.some((i: any) => i.path === 'Von Obsidian.md'), 5000, 'read again');
      // An own write: the watcher's later event for it bumps nothing more.
      const store = server.services.workspace.bookmarks;
      let changes = 0;
      const prev = store.onChange;
      store.onChange = (id) => (changes++, prev(id));
      try {
        await owner.post(`/vaults/${v}/bookmarks`, { op: 'add', item: { type: 'search', query: 'echo' } });
        await store.externalChange(v);
        expect(changes).toBe(1);
      } finally {
        store.onChange = prev;
      }
    } finally {
      tree.destroy();
    }
  });
});
