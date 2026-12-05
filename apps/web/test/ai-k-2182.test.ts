import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { answerCopyText, answerNoteMarkdown, hasTranslation, setLanguage, t, WIDGET_CONFIG_DEFAULTS, type AiChatSummary, type AiMessageDTO, type WidgetConfig } from '@vault/shared';
import { fileLink, markdownEditor } from '@vault/editor';

// 2.18.2 wave 4, package K (AI client): Q-122 … Q-129. The store talks to the server through `api`; the rest is stubbed.
const api = vi.hoisted(() => ({ aiChat: vi.fn(), deleteAiChat: vi.fn(), updateAiChat: vi.fn(), cloneAiChat: vi.fn(), aiChatExport: vi.fn() }));
const navigate = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate, parseRoute: () => ({ name: 'vault', vaultId: 'v1' }) }));
vi.mock('../src/lib/store', () => ({ toast, toastError, useApp: { getState: () => ({ info: null }) } }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn(), aiAvailable: () => true }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ ai: { webSearch: false, imageAspect: null }, editor: { aiActions: true }, hotkeys: {} }), useSettings: vi.fn() }));

const { cloneChat, deleteChat, openChat, setChatModel, updateChat, useAi } = await import('../src/screens/ai/store');
const { panelNote, readProtected, selectionShielded } = await import('../src/workspace/ai-panel');
const { aiActionsFor, imageEmbedChange } = await import('../src/workspace/ai-actions');
const { lockState } = await import('../src/workspace/protection-state');
const { answerOut, interruptedActions, toolSourceName } = await import('../src/screens/ai/chat-ui');
const { exportChat, noteMarkdownOf, noteTarget } = await import('../src/screens/ai/dialogs');
const { pickGreeting } = await import('../src/screens/overview/widget-logic');

const summary = (id: string) => ({ id, title: id, folderId: null, pinned: false, archived: false, temporary: false, modelId: null, createdAt: '', updatedAt: '' }) as AiChatSummary;
const notFound = () => Object.assign(new Error('Chat nicht gefunden'), { status: 404 });

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  for (const f of [navigate, toast, toastError]) f.mockReset();
  setLanguage('de');
  useAi.setState({ chat: null, chats: [summary('a'), summary('gone')], archived: [summary('old')], results: null, loadingChat: false, streams: {}, config: null });
});
afterEach(() => setLanguage('de'));

/* ---------------- Q-122 / Q-123: read-protected notes and Ask AI ---------------- */

const prot = (path: string, o: { lockRead?: boolean; unlocked?: boolean; isFolder?: boolean } = {}) => ({ id: path, path, isFolder: !!o.isFolder, lockRead: o.lockRead ?? true, unlocked: o.unlocked ?? false, unlockedUntil: null, createdAt: '' });
/** A workspace as far as the AI checks need it: its protections, the tree's markers and whether the list loaded. */
const ws = (protections: ReturnType<typeof prot>[], loaded = true, entries = new Map()) => ({ protectionsLoaded: loaded, lockOf: (p: string) => lockState(protections, loaded, entries, p) });

describe('Q-122/Q-123: a read-protected note is not offered to the AI, also when unlocked', () => {
  it('text actions: off for a read-protected note (locked or unlocked, also by its folder), on for others and write protections', () => {
    const w = ws([prot('Geheim.md', { unlocked: true }), prot('Privat', { isFolder: true }), prot('Schreib.md', { lockRead: false, unlocked: true })]);
    expect(aiActionsFor(w, 'Geheim.md')).toBe(false);
    expect(aiActionsFor(w, 'privat/Plan.md')).toBe(false);
    expect(aiActionsFor(w, 'Schreib.md')).toBe(true);
    expect(aiActionsFor(w, 'Offen.md')).toBe(true);
  });

  it('before the list of protections loaded, a marker of the tree counts as read protection', () => {
    const entries = new Map([['Geheim.md', { type: 'file' as const, id: 'f1', protection: { id: 'p1', lockRead: false } }]]);
    expect(readProtected(ws([], false, entries), 'Geheim.md')).toBe(true);
    expect(readProtected(ws([], false, entries), 'Offen.md')).toBe(false);
  });

  it('the panel: no note (chip, suggestions, context) for a read-protected one, a hint instead', () => {
    const w = ws([prot('Geheim.md', { unlocked: true })]);
    expect(panelNote('Geheim.md', readProtected(w, 'Geheim.md'))).toEqual({ note: null, shielded: true });
    expect(panelNote('Offen.md', readProtected(w, 'Offen.md'))).toEqual({ note: 'Offen.md', shielded: false });
    expect(panelNote('Bild.png', false)).toEqual({ note: null, shielded: false });
    expect(panelNote(null, false)).toEqual({ note: null, shielded: false });
  });
});

describe('S-67 (M1): a selection in the reading view over an embedded read-protected note or a base', () => {
  /** Elements of the reading view as far as the check needs them. */
  const el = (cls: string, path?: string) => ({ cls, getAttribute: (n: string) => (n === 'data-path' ? (path ?? null) : null) });
  const root = (els: ReturnType<typeof el>[]) => ({ querySelectorAll: () => els as unknown as ArrayLike<Element> });
  const range = (hit: ReturnType<typeof el>[]) => ({ intersectsNode: (n: Node) => hit.includes(n as never) });
  it('an embedded (unlocked) read-protected note in the selection: no AI; one beside it: AI', () => {
    const w = { ...ws([prot('Geheim.md', { unlocked: true })]), protections: [prot('Geheim.md', { unlocked: true })] };
    const secret = el('embed-note', 'Geheim.md');
    const open = el('embed-note', 'Andere.md');
    expect(selectionShielded(w, range([secret]), root([secret, open]))).toBe(true);
    expect(selectionShielded(w, range([open]), root([secret, open]))).toBe(false);
    expect(selectionShielded(w, range([]), root([secret, open]))).toBe(false);
    expect(selectionShielded(w, null, root([secret]))).toBe(false);
  });
  it('an embedded base counts as protected while the vault has a read protection (or the list is not loaded)', () => {
    const base = el('base-view');
    const withProt = { ...ws([prot('Geheim.md', { unlocked: true })]), protections: [prot('Geheim.md', { unlocked: true })] };
    expect(selectionShielded(withProt, range([base]), root([base]))).toBe(true);
    expect(selectionShielded({ ...ws([]), protections: [] }, range([base]), root([base]))).toBe(false);
    expect(selectionShielded({ ...ws([], false), protections: [] }, range([base]), root([base]))).toBe(true);
  });
});

/* ---------------- Q-124: a chat deleted elsewhere ---------------- */

describe('Q-124: a chat deleted elsewhere leaves every list, whatever is done with it', () => {
  it('renaming, pinning, archiving: forgotten with a short note, no "Chat nicht gefunden"', async () => {
    api.updateAiChat.mockRejectedValue(notFound());
    api.aiChat.mockRejectedValue(notFound());
    expect(await updateChat('gone', { title: 'Neu' })).toBeNull();
    expect(useAi.getState().chats.map((c) => c.id)).toEqual(['a']);
    expect(toastError).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('Der Chat wurde inzwischen gelöscht.', 'info');
  });

  it('a 404 of a folder that is gone keeps the chat (it still exists)', async () => {
    api.updateAiChat.mockRejectedValue(Object.assign(new Error('Ordner nicht gefunden'), { status: 404 }));
    api.aiChat.mockResolvedValue({ id: 'a' });
    await updateChat('a', { folderId: 'x' });
    expect(useAi.getState().chats.map((c) => c.id)).toEqual(['a', 'gone']);
    expect(toastError).toHaveBeenCalled();
  });

  it('deleting a chat that is already gone counts as done', async () => {
    api.deleteAiChat.mockRejectedValue(notFound());
    await deleteChat('old');
    expect(useAi.getState().archived).toEqual([]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('opening it in the AI mode drops it from the lists too', async () => {
    api.aiChat.mockRejectedValue(notFound());
    expect(await openChat('gone')).toBe(false);
    expect(useAi.getState().chats.map((c) => c.id)).toEqual(['a']);
    expect(toastError).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith({ name: 'ai', chatId: null }, true);
  });

  it('copying or exporting a deleted chat forgets it as well (K4)', async () => {
    api.cloneAiChat.mockRejectedValue(notFound());
    api.aiChatExport.mockRejectedValue(notFound());
    api.aiChat.mockRejectedValue(notFound());
    await cloneChat('gone');
    expect(useAi.getState().chats.map((c) => c.id)).toEqual(['a']);
    useAi.setState({ chats: [summary('a'), summary('gone')] });
    await exportChat(summary('gone'));
    expect(useAi.getState().chats.map((c) => c.id)).toEqual(['a']);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('saving a deleted chat as a note forgets it too (Tester W4-B)', async () => {
    api.aiChatExport.mockRejectedValue(notFound());
    api.aiChat.mockRejectedValue(notFound());
    useAi.setState({ chats: [summary('a'), summary('gone')] });
    expect(await noteMarkdownOf(summary('gone'))).toBeNull();
    expect(useAi.getState().chats.map((c) => c.id)).toEqual(['a']);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('choosing a model for a deleted chat forgets it', async () => {
    api.updateAiChat.mockRejectedValue(notFound());
    api.aiChat.mockRejectedValue(notFound());
    await setChatModel('gone', 'm2');
    expect(useAi.getState().chats.map((c) => c.id)).toEqual(['a']);
    expect(toastError).not.toHaveBeenCalled();
  });
});

/* ---------------- Q-126: the picture in the vault's link format ---------------- */

describe('Q-126: "Bild daraus erzeugen …" embeds in the link format of the vault', () => {
  const state = (linkFormat: 'shortest' | 'relative', useWikilinks: boolean) =>
    EditorState.create({
      doc: 'Ein Satz',
      selection: { anchor: 8 },
      extensions: markdownEditor({ getFiles: () => [], linkFor: (p, embed) => fileLink(p, { fromPath: 'Notizen/Heute.md', allPaths: [p], linkFormat, useWikilinks, embed }) }),
    });
  it('Markdown links when the vault does not use wikilinks, on a line of its own after the cursor', () => {
    expect(imageEmbedChange(state('relative', false), 'Notizen/Anhänge/Bild 1.png')).toEqual({ from: 8, insert: '\n![](Anhänge/Bild%201.png)\n' });
    expect(imageEmbedChange(state('shortest', true), 'Notizen/Anhänge/Bild 1.png').insert).toBe('\n![[Bild 1.png]]\n');
  });
});

/* ---------------- Q-127: copying and inserting with the sources ---------------- */

describe('Q-127: an answer with its sources', () => {
  const answer = { role: 'assistant', content: 'Äpfel sind gesund [1]. Birnen auch.', reasoning: '', extra: { sources: [{ n: 1, title: 'Obst  heute', url: 'https://a.example/obst' }, { n: 2, title: 'Nie zitiert', url: 'https://b.example' }] } } as unknown as AiMessageDTO;
  it('copying appends the cited sources', () => {
    expect(answerCopyText(answer)).toBe('Äpfel sind gesund [1]. Birnen auch.\n\n[1] Obst heute – https://a.example/obst');
    expect(answerCopyText({ ...answer, content: 'Ohne Verweis.' })).toBe('Ohne Verweis.');
  });
  it('into a note: the text with its source list (like "Als Notiz speichern"); copying with the cited ones', () => {
    const out = answerOut(answer, answer.content);
    expect(out.note).toBe(answerNoteMarkdown(answer));
    expect(out.note).toContain('- \\[1\\] Obst heute – https://a.example/obst');
    expect(out.copy).toContain('[1] Obst heute – https://a.example/obst');
  });
});

/* ---------------- Q-128: interrupted by a restart ---------------- */

describe('Q-128: an answer cut off by a restart', () => {
  it('is "Unterbrochen" with "Weitermachen" (begun, newest) and always "Erneut versuchen"', () => {
    expect(interruptedActions({ content: 'halb', extra: { interrupted: true } }, true)).toEqual({ interrupted: true, continue: true });
    expect(interruptedActions({ content: '', extra: { interrupted: true } }, true)).toEqual({ interrupted: true, continue: false });
    expect(interruptedActions({ content: 'halb', extra: { interrupted: true } }, false)).toEqual({ interrupted: true, continue: false });
    expect(interruptedActions({ content: 'x', extra: {} }, true)).toEqual({ interrupted: false, continue: false });
    expect(hasTranslation('Unterbrochen: Der Server wurde während der Antwort neu gestartet.')).toBe(true);
  });
});

/* ---------------- Q-129: the English interface ---------------- */

describe('Q-129: English texts of Ask AI', () => {
  it('server messages of an answer have an English text', () => {
    for (const s of [
      'Das Modell hat keine Antwort geliefert.',
      'Die Antwort wurde unterbrochen, weil der Server neu gestartet ist.',
      'Das Modell hat nur Werkzeuge aufgerufen und keine Antwort geschrieben, bis die Grenze für Werkzeug-Aufrufe erreicht war.',
      'Geschützte Notizen gehen nicht an die KI',
      'Das Modell hat nicht geantwortet',
    ])
      expect(hasTranslation(s), s).toBe(true);
  });

  it('the built-in tool sources in English, MCP servers by their name', () => {
    setLanguage('en');
    expect(toolSourceName({ source: 'vault', sourceName: 'Notizen' })).toBe('Notes');
    expect(toolSourceName({ source: 'web', sourceName: 'Websuche' })).toBe('Web search');
    expect(toolSourceName({ source: 'images', sourceName: 'Bilder' })).toBe('Images');
    expect(toolSourceName({ source: 'mcp:x', sourceName: 'Notizen' })).toBe('Notizen');
  });

  it('the grants in the settings name the built-in sources in the language of the interface (K2)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/screens/ai/AiSettings.tsx', import.meta.url), 'utf8');
    expect(src).toContain('{toolSourceName(g)}');
    expect(src).not.toContain('{g.sourceName}');
  });

  it('the heading "Ordner" is "Folders", the field stays "Folder"', async () => {
    const { tx } = await import('@vault/shared');
    setLanguage('en');
    expect(tx('Überschrift', 'Ordner')).toBe('Folders');
    expect(t('Ordner')).toBe('Folder');
    setLanguage('de');
    expect(tx('Überschrift', 'Ordner')).toBe('Ordner');
  });

  it('"Als Notiz speichern" suggests a folder in the language of the interface', () => {
    setLanguage('en');
    expect(noteTarget({ title: 'Plan' }, false)).toBe('AI/Plan.md');
    setLanguage('de');
    expect(noteTarget({ title: 'Plan' }, true)).toBe('KI/Plan – Antwort.md');
  });

  it('the greeting from 11:00 is no "Good afternoon" before noon', () => {
    setLanguage('en');
    const cfg = { ...WIDGET_CONFIG_DEFAULTS.greeting, rotate: false, specialDays: false } as WidgetConfig<'greeting'>;
    const at = new Date();
    at.setHours(11, 30, 0, 0);
    const text = pickGreeting(at, cfg).text;
    expect(text).not.toMatch(/afternoon/i);
    expect(text).toBe('Hello, {name}');
  });
});

