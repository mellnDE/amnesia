import { create } from 'zustand';
import { isTextFile, t } from '@vault/shared';
import { toast } from '../lib/store';
import { editorViews } from './editors';

/**
 * The AI panel in a vault (2.15.0, variant C chosen by the user): a narrow column over the editor on the right. It
 * stays open while notes change; a selection or a question can be handed to it (text actions "Erklären", "Frage").
 */
export interface AiPanelState {
  open: boolean;
  /** Text marked in a note, sent along with the next question. */
  selection: { path: string; text: string } | null;
  /** A question to send as soon as the panel is ready (from the selection menu). */
  question: string | null;
  /** The open note the user took out of the context with the × of its chip (`vaultId|path`, 2.24, N-01). */
  noteOff: string | null;
}

export const useAiPanel = create<AiPanelState>(() => ({ open: false, selection: null, question: null, noteOff: null }));

/**
 * The open note as context of the panel (2.24, N-01): it goes with every question unless the user removed it with the
 * × of its chip. That holds for this note while it stays open – also when the panel is closed and opened again; opening
 * another note brings the context back (that note goes along, and so does the first one when it is opened again).
 * The dashed chip "+ <Notiz>" puts it back at once.
 */
export const noteKey = (vaultId: string, path: string | null) => (path ? `${vaultId}|${path}` : null);
export const noteGoesAlong = (key: string | null, off: string | null): boolean => !!key && key !== off;
/** What stays removed when the panel shows `key`: the removal of exactly that note, nothing else. */
export const keepNoteOff = (off: string | null, key: string | null): string | null => (off && off === key ? off : null);

/** The panel's chat of this session (the AI mode may have opened others meanwhile). */
let panelChat: string | null = null;
export const panelChatId = () => panelChat;
/** Told when the panel's chat changes (2.32, N-14: the server hears which chat is in front). */
const panelListeners = new Set<() => void>();
export const onPanelChat = (fn: () => void) => (panelListeners.add(fn), () => void panelListeners.delete(fn));
export const rememberPanelChat = (id: string | null) => {
  if (panelChat === id) return;
  panelChat = id;
  panelListeners.forEach((fn) => fn());
};

/** What `readProtected` needs of the workspace: its lock state (incl. tree markers, S-66) and whether the list loaded. */
export interface AiLockSource {
  lockOf(path: string): { read: boolean; applying: readonly { lockRead?: boolean }[] };
  protectionsLoaded?: boolean;
}

/**
 * A note under a read protection: its text never goes to a model, also not after unlocking (S-51, S-67). The server
 * refuses it, so the client does not offer it (text actions, the panel's note, Q-122/Q-123). Locked for reading now,
 * protected for reading (also unlocked), or – before the list of protections has loaded – marked as protected at all.
 */
export function readProtected(ws: AiLockSource, path: string | null): boolean {
  if (!path) return false;
  const lock = ws.lockOf(path);
  return lock.read || lock.applying.some((p) => !!p.lockRead) || (ws.protectionsLoaded === false && lock.applying.length > 0);
}

/** The workspace with its protections (an embedded base may show properties of any note). */
export interface AiProtectionSource extends AiLockSource {
  protections: readonly { lockRead?: boolean }[];
}

/** What a selection in the reading view runs through: embedded notes (by path, nested ones too) and embedded bases. */
interface SelectionLike {
  intersectsNode(node: Node): boolean;
}
interface EmbedRoot {
  querySelectorAll(selector: string): ArrayLike<Element>;
}

/**
 * A selection of the reading view that takes in text of a read-protected note (S-67, Prüfer W4-K′ M1): an embedded
 * note (`![[Geheim]]`, unlocked, also nested) whose path is read-protected, or an embedded base while the vault has a
 * read protection at all (its rows may show properties of unlocked notes). The host note alone does not tell – the
 * server only sees the host's path, so the client refuses here.
 */
export function selectionShielded(ws: AiProtectionSource, range: SelectionLike | null, root: EmbedRoot | null): boolean {
  if (!range || !root) return false;
  const embeds = Array.from(root.querySelectorAll('.embed-note[data-path], .base-view'));
  const anyReadProtection = ws.protectionsLoaded === false || ws.protections.some((p) => !!p.lockRead);
  return embeds.some((el) => {
    if (!range.intersectsNode(el)) return false;
    const path = el.getAttribute('data-path');
    return path ? readProtected(ws, path) : anyReadProtection;
  });
}

/**
 * The note the panel talks about (Q-123): the open text file, unless it is read-protected – then none (no chip, no
 * suggestions about it, questions go without it) and `shielded` for the hint.
 */
export function panelNote(path: string | null, shielded: boolean): { note: string | null; shielded: boolean } {
  if (!path || !isTextFile(path)) return { note: null, shielded: false };
  return shielded ? { note: null, shielded: true } : { note: path, shielded: false };
}

export function openAiPanel(opts: { selection?: { path: string; text: string }; question?: string } = {}) {
  useAiPanel.setState({ open: true, ...(opts.selection ? { selection: opts.selection } : {}), ...(opts.question ? { question: opts.question } : {}) });
}

export function closeAiPanel() {
  useAiPanel.setState({ open: false, question: null });
}

export function toggleAiPanel() {
  if (useAiPanel.getState().open) closeAiPanel();
  else openAiPanel();
}

/* ---------------- an answer into the note (2.18.2, Q-76) ---------------- */

/** Where "In Notiz einfügen" puts an answer: at the cursor, appended at the end, or in place of the selection. */
export type AnswerInsertMode = 'cursor' | 'append' | 'replace';

/** Line breaks so that a block of text stands as its own paragraph between `before` and `after`. */
const gapBefore = (before: string) => (!before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n');
const gapAfter = (after: string) => (!after || after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n');

/**
 * The change that puts an answer into a note (one undoable change). A single line goes in as it is (inline at the
 * cursor); several lines become their own paragraphs. Appended text ends with a line break; a selection is replaced
 * by the text alone. `anchor`: the cursor afterwards (after the inserted text).
 */
export function answerInsertion(doc: string, sel: { from: number; to: number }, mode: AnswerInsertMode, answer: string): { from: number; to: number; insert: string; anchor: number } {
  const text = answer.trim();
  const from = mode === 'append' ? doc.length : mode === 'replace' ? sel.from : sel.to;
  const to = mode === 'replace' ? sel.to : from;
  let insert = text;
  if (mode === 'append') insert = `${gapBefore(doc.replace(/[ \t]+$/, ''))}${text}\n`;
  else if (mode === 'cursor' && text.includes('\n')) insert = `${gapBefore(doc.slice(0, from))}${text}${gapAfter(doc.slice(to))}`;
  const anchor = from + insert.length - (mode === 'cursor' && text.includes('\n') ? gapAfter(doc.slice(to)).length : 0);
  return { from, to, insert, anchor };
}

/** The live document of a note, as far as inserting needs it (DocHandle). */
interface AnswerDoc {
  readOnly: boolean;
  unavailable: boolean;
  /** Y.UndoManager of the open editor (set by the editor view). */
  undoManager?: { stopCapturing(): void };
}

/** What `insertAnswerIntoNote` needs of the workspace (its store's state). */
export interface AnswerTarget {
  activePath(): string | null;
  perms: { write: boolean };
  lockOf(path: string): { write: boolean };
  isReadMode(path: string): boolean;
  entries?: ReadonlyMap<string, { id?: string }>;
  sync?: { acquire(fileId: string): AnswerDoc; release(fileId: string): void };
}

/**
 * The live document of an open note (`fn` gets undefined without one). Only called while its editor is open: the
 * handle exists already, acquire and release only count.
 */
function withDoc<T>(ws: AnswerTarget, path: string, fn: (doc: AnswerDoc | undefined) => T): T {
  const id = ws.entries?.get(path)?.id;
  if (!id || !ws.sync) return fn(undefined);
  const doc = ws.sync.acquire(id);
  try {
    return fn(doc);
  } finally {
    ws.sync.release(id);
  }
}

/** Why an answer cannot go into the open note (null: it can). */
export function answerInsertProblem(ws: AnswerTarget, view: { state: { readOnly: boolean } } | undefined, doc?: AnswerDoc): string | null {
  const path = ws.activePath();
  if (!path || !isTextFile(path)) return t('Öffne zuerst eine Notiz.');
  // Role and write protection (Q-12): nothing is written and nothing reported as inserted.
  if (!ws.perms.write || ws.lockOf(path).write || doc?.readOnly) return t('Die Notiz ist schreibgeschützt – Antwort nicht eingefügt.');
  // Offline and never loaded here: the editor is read-only until the first sync (Q-71 d).
  if (doc?.unavailable) return t('Die Notiz ist offline noch nicht geladen – Antwort nicht eingefügt.');
  if (view?.state.readOnly) return t('Die Notiz ist schreibgeschützt – Antwort nicht eingefügt.');
  if (!view || ws.isReadMode(path)) return t('Wechsle in den Bearbeiten-Modus, um die Antwort einzufügen.');
  return null;
}

/** Why an answer cannot go into the open note right now, with its live document (null: it can). */
export function openNoteProblem(ws: AnswerTarget): string | null {
  const path = ws.activePath();
  const view = path ? editorViews.get(path) : undefined;
  return path && view ? withDoc(ws, path, (doc) => answerInsertProblem(ws, view, doc)) : answerInsertProblem(ws, view);
}

/** Whether the open note's editor has text selected (offers "Auswahl ersetzen"). */
export function noteHasSelection(ws: AnswerTarget): boolean {
  const path = ws.activePath();
  const view = path ? editorViews.get(path) : undefined;
  return !!view && !view.state.selection.main.empty;
}

/**
 * Puts an answer into the open note through its editor (one undo step, synced like typing). `path`: the note the
 * menu was opened for – another note open by now: nothing is written.
 */
export function insertAnswerIntoNote(ws: AnswerTarget, answer: string, mode: AnswerInsertMode, path: string | null = ws.activePath()): boolean {
  if (path !== ws.activePath()) {
    toast(t('Inzwischen ist eine andere Notiz offen – Antwort nicht eingefügt.'), 'error');
    return false;
  }
  const view = path ? editorViews.get(path) : undefined;
  if (!path || !view) {
    toast(answerInsertProblem(ws, view) ?? t('Öffne zuerst eine Notiz.'), 'error');
    return false;
  }
  return withDoc(ws, path, (doc) => {
    const problem = answerInsertProblem(ws, view, doc);
    if (problem) {
      toast(problem, 'error');
      return false;
    }
    if (!answer.trim()) return false;
    const main = view.state.selection.main;
    // The selection may have gone meanwhile: then at the cursor.
    const how = mode === 'replace' && main.empty ? 'cursor' : mode;
    const c = answerInsertion(view.state.doc.toString(), { from: main.from, to: main.to }, how, answer);
    // Its own undo step (Y.UndoManager merges changes within 500 ms): apart from typing before and right after it.
    doc?.undoManager?.stopCapturing();
    view.dispatch({ changes: { from: c.from, to: c.to, insert: c.insert }, selection: { anchor: c.anchor }, scrollIntoView: true, userEvent: 'input.ai' });
    doc?.undoManager?.stopCapturing();
    view.focus();
    toast(how === 'replace' ? t('Auswahl durch die Antwort ersetzt') : t('Antwort in die Notiz eingefügt'), 'success');
    return true;
  });
}
