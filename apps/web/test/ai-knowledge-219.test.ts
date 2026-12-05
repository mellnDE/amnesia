import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { noteMention, setLanguage, USER_SETTINGS_DEFAULTS, type AiChatDTO, type AiClientConfig, type AiFolderDTO, type AiMessageDTO, type AiModelInfo, type AiNotePick, type UserSettings } from '@vault/shared';

// 2.19, KI-W: notes as context (K1: chips, the `@`/`[[` menu, dragging from the tree), "Vault-Wissen" (K2), note
// sources and links in answers. The store talks to `api`.
const api = vi.hoisted(() => ({ sendAiMessage: vi.fn(), createAiChat: vi.fn(), updateAiChat: vi.fn(), aiChat: vi.fn() }));
const openSearchHit = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn(), routeHref: () => '#' }));
vi.mock('../src/lib/search-jump', () => ({ openSearchHit }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError: vi.fn(), useApp: Object.assign((sel: (s: unknown) => unknown) => sel({ info: null, user: null }), { getState: () => ({ info: null }) }) }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => USER_SETTINGS_DEFAULTS, useSettings: (sel: (s: unknown) => unknown) => sel({ settings: USER_SETTINGS_DEFAULTS }), updateSettings: vi.fn() }));

const { ask, useAi } = await import('../src/screens/ai/store');
const { addNotes, knowledgeToggle, menuChoice, noteRefs, notesFromDrag, refsOf, useVaultKnowledge, vaultKnowledgeOn } = await import('../src/screens/ai/note-context');
const { resolveNoteLink } = await import('../src/screens/ai/note-links');
const { NoteMenu } = await import('../src/screens/ai/NoteMenu');
const { NoteSources, QuestionNotes, openNoteSource } = await import('../src/screens/ai/NoteSources');

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
const pick = (path: string, extra: Partial<AiNotePick> = {}): AiNotePick => ({ kind: 'note', vaultId: 'v1', vaultName: 'Haus', path, title: path.split('/').pop()!.replace(/\.md$/, ''), locked: false, ...extra });
const msg = (id: string, role: 'user' | 'assistant', extra: Partial<AiMessageDTO> = {}) =>
  ({ id, role, parentId: null, content: `Text ${id}`, reasoning: '', reasoningMs: null, extra: {}, modelId: null, modelName: null, attachments: [], status: 'done', error: null, tokensIn: null, tokensOut: null, durationMs: null, createdAt: '2026-10-28T10:00:00Z', ...extra }) as AiMessageDTO;

beforeEach(() => {
  setLanguage('de');
  for (const f of Object.values(api)) f.mockReset();
  openSearchHit.mockReset();
  useVaultKnowledge.setState({ folder: null });
});

describe('note chips (K1)', () => {
  it('adds each note once, at most 20; protected ones are shown but never sent', () => {
    let list = addNotes([], [pick('A.md'), pick('A.md'), pick('Bau', { kind: 'folder' }), pick('Geheim.md', { locked: true })]);
    expect(list.map((n) => n.path)).toEqual(['A.md', 'Bau', 'Geheim.md']);
    expect(noteRefs(list)).toEqual([
      { vaultId: 'v1', path: 'A.md' },
      { vaultId: 'v1', path: 'Bau', folder: true },
    ]);
    list = addNotes(list, Array.from({ length: 30 }, (_x, i) => pick(`N${i}.md`)));
    expect(list).toHaveLength(20);
  });

  it('an edited question carries its notes again, not the protected or vanished ones', () => {
    expect(
      refsOf([
        { vaultId: 'v1', vaultName: 'Haus', path: 'A.md', title: 'A', text: 'a' },
        { vaultId: 'v1', vaultName: 'Haus', path: 'Bau', title: 'Bau', kind: 'folder', notes: [] },
        { vaultId: 'v1', vaultName: 'Haus', path: 'G.md', title: 'G', leftOut: 'protected' },
        { vaultId: 'v1', vaultName: 'Haus', path: 'X.md', title: 'X', leftOut: 'missing' },
        { vaultId: 'v1', vaultName: 'Haus', path: 'B.md', title: 'B', leftOut: 'budget' },
      ]),
    ).toEqual([
      { vaultId: 'v1', path: 'A.md' },
      { vaultId: 'v1', path: 'Bau', folder: true },
      { vaultId: 'v1', path: 'B.md' },
    ]);
  });

  it('takes entries dragged from the file tree: one or the selection, notes and folders, protected ones flagged', () => {
    const drag = (d: Record<string, string>) => ({ getData: (k: string) => d[k] ?? '' });
    const kinds: Record<string, 'file' | 'folder'> = { 'A.md': 'file', Bau: 'folder', 'bild.png': 'file', 'Geheim.md': 'file' };
    const kindOf = (p: string) => kinds[p];
    const lock = (p: string) => p === 'Geheim.md';
    const vault = { id: 'v1', name: 'Haus' };
    expect(notesFromDrag(drag({ 'application/x-vault-path': 'A.md', 'application/x-vault-id': 'v1' }), vault, kindOf, lock)).toEqual([pick('A.md')]);
    const many = notesFromDrag(drag({ 'application/x-vault-path': 'A.md', 'application/x-vault-paths': JSON.stringify(['A.md', 'Bau', 'bild.png', 'Geheim.md', 'weg.md']) }), vault, kindOf, lock);
    expect(many.map((n) => [n.path, n.kind, n.locked])).toEqual([
      ['A.md', 'note', false],
      ['Bau', 'folder', false],
      ['Geheim.md', 'note', true],
    ]);
    // A drag from another vault's tree (another window) is not this vault's.
    expect(notesFromDrag(drag({ 'application/x-vault-path': 'A.md', 'application/x-vault-id': 'v2' }), vault, kindOf, lock)).toEqual([]);
  });

  it('Enter in the menu takes only an entry of the search for what is typed now', () => {
    const items = [pick('Fundament.md'), pick('Fundament-alt.md')];
    // Typed on to "Fundx": the results of "Fund" are still shown – Enter waits instead of taking one of them.
    expect(menuChoice({ q: 'Fund', items }, 'Fundx', 0)).toBe('wait');
    expect(menuChoice(null, 'Fund', 0)).toBe('wait');
    expect(menuChoice({ q: 'Fund', items }, 'Fund', 5)).toEqual(items[1]);
    expect(menuChoice({ q: 'Fund', items: [] }, 'Fund', 0)).toBeNull();
  });

  it('the menu opens on @ and [[ before the caret', () => {
    expect(noteMention('Frag @Fund', 10)?.query).toBe('Fund');
    expect(noteMention('[[Garten', 8)?.trigger).toBe('[[');
    expect(noteMention('a@b', 3)).toBeNull();
  });

  it('the menu lists notes and folders in groups; protected ones with a lock, not selectable', () => {
    const out = html(
      createElement(NoteMenu, {
        items: [pick('Gartenhaus/Fundament.md'), pick('Finanzen/Fundament-Rücklage.md', { locked: true }), pick('Gartenhaus', { kind: 'folder', count: 5 })],
        sel: 0,
        query: 'fund',
        loading: false,
        onPick: () => undefined,
        onHover: () => undefined,
      }),
    );
    expect(out).toContain('role="listbox"');
    expect(out).toMatch(/Notizen<\/div>.*Ordner<\/div>/s);
    expect(out).toContain('<b>Fund</b>ament');
    expect(out).toContain('aria-disabled="true"');
    expect(out).toContain('kann nicht angehängt werden');
    expect(out).toContain('5 Notizen');
    expect(out).toContain('Haus · Gartenhaus');
    setLanguage('en');
    expect(html(createElement(NoteMenu, { items: [], sel: 0, query: 'x', loading: false, onPick: () => undefined, onHover: () => undefined }))).toContain('No note matches “x”');
  });
});

describe('"Vault-Wissen" (K2)', () => {
  const settings = (ai: Partial<UserSettings['ai']>) => ({ ...USER_SETTINGS_DEFAULTS, ai: { ...USER_SETTINGS_DEFAULTS.ai, ...ai } }) as UserSettings;
  const folder = (id: string, vaultKnowledge?: boolean) => ({ id, name: id, sort: 0, createdAt: '', settings: vaultKnowledge === undefined ? {} : { vaultKnowledge } }) as AiFolderDTO;

  it('is on in the panel and off in the AI mode by default; each place remembers its own', () => {
    expect(vaultKnowledgeOn('panel', null, [], USER_SETTINGS_DEFAULTS)).toBe(true);
    expect(vaultKnowledgeOn('ai', null, [], USER_SETTINGS_DEFAULTS)).toBe(false);
    expect(knowledgeToggle('ai', null, [], USER_SETTINGS_DEFAULTS)).toEqual({ setting: { vaultKnowledge: true } });
    expect(knowledgeToggle('panel', null, [], USER_SETTINGS_DEFAULTS)).toEqual({ setting: { vaultKnowledgePanel: false } });
    expect(vaultKnowledgeOn('ai', null, [], settings({ vaultKnowledge: true }))).toBe(true);
  });

  it('a folder preset decides in its chats; a choice there holds for that folder only, the setting stays', () => {
    const folders = [folder('f1', true), folder('f2')];
    expect(vaultKnowledgeOn('ai', 'f1', folders, USER_SETTINGS_DEFAULTS)).toBe(true);
    expect(vaultKnowledgeOn('ai', 'f2', folders, USER_SETTINGS_DEFAULTS)).toBe(false);
    const change = knowledgeToggle('ai', 'f1', folders, USER_SETTINGS_DEFAULTS);
    expect(change).toEqual({ folder: { id: 'f1', on: false } });
    expect(vaultKnowledgeOn('ai', 'f1', folders, USER_SETTINGS_DEFAULTS, { id: 'f1', on: false })).toBe(false);
    expect(vaultKnowledgeOn('ai', 'f2', folders, USER_SETTINGS_DEFAULTS, { id: 'f1', on: false })).toBe(false);
  });

  it('ask() sends the notes, the switch and the panel vault; never notes to an image model', async () => {
    const model = (id: string, extra: Partial<AiModelInfo> = {}) => ({ id, name: id, modelId: id, vision: false, thinking: false, efforts: [], isDefault: false, provider: 'openai', kind: 'chat', ...extra }) as AiModelInfo;
    const config = { models: [model('m1'), model('pic', { kind: 'image' })], defaultModel: 'm1', webSearch: false, files: { enabled: false }, tools: { vault: true } } as unknown as AiClientConfig;
    const chat = { id: 'c', title: '', folderId: null, pinned: false, archived: false, temporary: false, modelId: 'm1', createdAt: '', updatedAt: '', messages: [], currentLeafId: null, systemPrompt: '', params: {} } as unknown as AiChatDTO;
    useAi.setState({ config, chat, chats: [chat], streams: {} });
    api.sendAiMessage.mockReturnValue(
      (async function* () {
        yield { type: 'error', message: 'x' };
      })(),
    );
    await ask('Frage', [], undefined, { notes: [{ vaultId: 'v1', path: 'A.md' }], vaultKnowledge: true, vaultScope: 'v1', stay: true }).catch(() => undefined);
    expect(api.sendAiMessage.mock.calls[0][1]).toMatchObject({ notes: [{ vaultId: 'v1', path: 'A.md' }], vaultKnowledge: true, vaultScope: 'v1' });
    api.sendAiMessage.mockReturnValue(
      (async function* () {
        yield { type: 'error', message: 'x' };
      })(),
    );
    await ask('Bild', [], undefined, { notes: [{ vaultId: 'v1', path: 'A.md' }], vaultKnowledge: true, modelId: 'pic' }).catch(() => undefined);
    expect(api.sendAiMessage.mock.calls[1][1].notes).toBeUndefined();
    expect(api.sendAiMessage.mock.calls[1][1].vaultKnowledge).toBeUndefined();
  });
});

describe('notes in the conversation', () => {
  const note = (n: number, path: string, vaultName = 'Haus') => ({ n, title: path.split('/').pop()!.replace(/\.md$/, ''), url: '', snippet: 'Kosten 310 Euro', fetched: true, note: { vaultId: 'v1', vaultName, path, snippet: '…die <mark>Kosten</mark> 310…' } });

  it('lists the notes of an answer as "Aus dem Vault", the hint for protected ones, the folder knowledge left out', () => {
    const m = msg('a', 'assistant', {
      extra: {
        sources: [note(1, 'Gartenhaus/Fundament.md'), note(2, 'Tagebuch/2026-10-27.md'), { n: 3, title: 'Web', url: 'https://example.org', snippet: '', fetched: false }],
        vaultSearch: { queries: ['fundament', 'kosten'], vaults: 2, protectedAreas: true },
        knowledge: { used: 2, skipped: ['Budget 2026'], protectedNotes: 2, moreNotes: 3 },
      },
    });
    const out = html(createElement(NoteSources, { message: m }));
    expect(out).toContain('Aus 2 Vaults · gesucht nach „fundament“, „kosten“');
    expect(out).toContain('Fundament');
    expect(out).toContain('Haus · Gartenhaus');
    expect(out).not.toContain('example.org');
    // A fixed hint (S-71), no count of protected matches.
    expect(out).toContain('Geschützte Bereiche werden nie durchsucht.');
    expect(out).not.toMatch(/\d+ geschützte Notiz(en)? wurden? nicht durchsucht/);
    expect(out).toContain('3 Notizen aus dem Wissen des Ordners passten nicht mehr in diese Frage');
    expect(out).toContain('Budget 2026');
    expect(out).toContain('2 geschützte Notizen im Wissen des Ordners wurden nicht genutzt.');
    openNoteSource(note(1, 'Gartenhaus/Fundament.md'));
    expect(openSearchHit).toHaveBeenCalledWith('v1', 'Gartenhaus/Fundament.md', '…die <mark>Kosten</mark> 310…');
    expect(html(createElement(NoteSources, { message: msg('b', 'assistant') }))).toBe('');
  });

  it('a question shows what went along: notes, folders with their count, protected ones as left out', () => {
    const out = html(
      createElement(QuestionNotes, {
        contexts: [
          { vaultId: 'v1', vaultName: 'Haus', path: 'A.md', title: 'A', text: 'a' },
          { vaultId: 'v1', vaultName: 'Haus', path: 'Bau', title: 'Bau', kind: 'folder', notes: [{ path: 'Bau/x.md', title: 'x', text: '' }], protectedNotes: 1, moreNotes: 2 },
          { vaultId: 'v1', vaultName: 'Haus', path: 'G.md', title: 'Geheim', leftOut: 'protected' },
        ],
      }),
    );
    expect(out).toContain('· Haus');
    expect(out).toContain('· 1+2');
    expect(out).toContain('1 geschützte Notiz ausgelassen');
    expect(out).toMatch(/is-left-out[^>]*disabled=""|disabled=""[^>]*is-left-out/);
    expect(out).toContain('geschützt · ausgelassen');
  });

  it('a [[link]] in an answer opens a known note: by path or name, the shortest path wins', () => {
    const known = [note(1, 'Gartenhaus/Fundament.md').note, note(2, 'Archiv/Alt/Fundament.md').note, note(3, 'Einkauf.md').note];
    expect(resolveNoteLink('Gartenhaus/Fundament', known)?.path).toBe('Gartenhaus/Fundament.md');
    expect(resolveNoteLink('archiv/alt/fundament.md', known)?.path).toBe('Archiv/Alt/Fundament.md');
    expect(resolveNoteLink('Fundament', known)?.path).toBe('Gartenhaus/Fundament.md');
    expect(resolveNoteLink('Einkauf#Liste|die Liste', known)?.path).toBe('Einkauf.md');
    expect(resolveNoteLink('Fremd', known)).toBeNull();
  });
});
