import type { EditorView } from '@codemirror/view';
import type * as Y from 'yjs';
import {
  Bold,
  ClipboardPaste,
  Code,
  Copy,
  ExternalLink,
  FilePlus2,
  FileText,
  Hash,
  Heading,
  Italic,
  Link2,
  ListChecks,
  ListOrdered,
  MessageSquareQuote,
  Redo2,
  Scissors,
  Sparkles,
  SquareCode,
  Strikethrough,
  Table,
  TextSelect,
  Undo2,
} from 'lucide-react';
import { EDITOR_COMMANDS, commands, pasteClipboard, readClipboard } from '@vault/editor';
import { fileLinkIn } from '@vault/editor';
import { settingsNow } from '../lib/settings';
import { effectiveHotkey } from '../lib/hotkeys';
import { insertToc } from './toc';
import { dirname, joinPath, noteTitle, t as tr } from '@vault/shared';
import { api } from '../lib/connection';
import { toast, toastError } from '../lib/store';
import { formatShortcut, openExternal } from '../lib/util';
import { prompt, type MenuEntry } from '../components/ui';
import type { WorkspaceStore } from './store';
import { highlightMenu } from './formatting';
import { aiActionsFor, aiTextMenu } from './ai-actions';
import { selectionShielded } from './ai-panel';
import { copyText, headingAt, internalLinkIn } from './copy-link';
import { editorBookmarkEntries } from './BookmarksPanel';
import { imageMenu, vaultImageOf, viewImageAt } from './image-view';

const k = (key: string) => formatShortcut(`Mod+${key}`);
/** Shortcut hint of an editor command (respects the user's shortcut settings). */
const hk = (id: string) => {
  const c = EDITOR_COMMANDS.find((x) => x.id === id);
  const spec = effectiveHotkey(id, c?.hotkey, settingsNow().hotkeys);
  return spec ? formatShortcut(spec) : undefined;
};

export interface EditorMenuContext {
  store: WorkspaceStore;
  view: EditorView;
  path: string;
  readOnly: boolean;
  target: HTMLElement;
  undoManager?: Y.UndoManager;
}

/** Context menu of the editor, modelled after Obsidian's. */
/** The document position of the element a context menu was opened on, null outside the text. */
export function menuPos(view: Pick<EditorView, 'contentDOM' | 'posAtDOM'>, target: Node): number | null {
  try {
    return view.contentDOM.contains(target) ? view.posAtDOM(target) : null;
  } catch {
    return null;
  }
}

export function editorMenu({ store, view, path, readOnly, target, undoManager }: EditorMenuContext): MenuEntry[] {
  const s = store.getState();
  const sel = commands.selectedText(view);
  const hasSel = sel.length > 0;
  const w = !readOnly;

  const wiki = target.closest('.cm-wikilink') as HTMLElement | null;
  const url = target.closest('.cm-md-link') as HTMLElement | null;
  const tag = target.closest('.cm-tag') as HTMLElement | null;
  const image = embeddedImage(store, target, 'img.cm-embed-image', view.dom);
  // The line under the pointer, not the cursor: a right click does not move the cursor (E2E Q-81 failed when it stood elsewhere).
  const heading = headingAt(view.state, menuPos(view, target) ?? view.state.selection.main.head);

  const linkItems: MenuEntry[] = [];
  if (wiki) {
    const t = wiki.dataset.target ?? '';
    const heading = wiki.dataset.heading;
    linkItems.push(
      { label: tr('Link öffnen'), icon: <Link2 size={15} />, onClick: () => void s.followLink(t, { from: path, heading }) },
      { label: tr('In neuem Tab öffnen'), icon: <ExternalLink size={15} />, onClick: () => void s.followLink(t, { from: path, heading, newTab: true }) },
      { label: tr('Linkziel kopieren'), icon: <Copy size={15} />, onClick: () => void copyText(t) },
      'separator',
    );
  } else if (url?.dataset.url) {
    const u = url.dataset.url;
    linkItems.push(
      { label: tr('Link im Browser öffnen'), icon: <ExternalLink size={15} />, onClick: () => openExternal(u) },
      { label: tr('Link-Adresse kopieren'), icon: <Copy size={15} />, onClick: () => void copyText(u) },
      'separator',
    );
  } else if (tag?.dataset.tag) {
    const t = tag.dataset.tag;
    linkItems.push({ label: tr('Nach #{t} suchen', { t }), icon: <Hash size={15} />, onClick: () => s.setModal('search', `tag:${t}`) }, 'separator');
  }

  return [
    ...linkItems,
    ...image,
    w && {
      label: tr('Ausschneiden'),
      icon: <Scissors size={15} />,
      hint: k('X'),
      disabled: !hasSel,
      onClick: async () => {
        if (await copyText(sel)) commands.replaceSelection(view, '');
      },
    },
    { label: tr('Kopieren'), icon: <Copy size={15} />, hint: k('C'), disabled: !hasSel, onClick: () => void copyText(sel) },
    // On a heading: [[Notiz#Überschrift]] in the vault's link format (Q-81, like Obsidian's "Copy link to heading").
    heading !== null && { label: tr('Link zur Überschrift kopieren'), icon: <Link2 size={15} />, onClick: () => void copyText(internalLinkIn(store, path, heading)).then((ok) => ok && toast(tr('Link kopiert'), 'success')) },
    // Bookmark of the heading or block under the pointer (2.19, like Obsidian).
    ...editorBookmarkEntries(store, view, path, menuPos(view, target) ?? view.state.selection.main.head, readOnly),
    w && {
      label: tr('Einfügen'),
      icon: <ClipboardPaste size={15} />,
      hint: k('V'),
      onClick: async () => {
        try {
          // Same rules as Mod+V (A-4): images are uploaded, HTML becomes Markdown (unless switched off, Q-169), a URL
          // over the selection a link.
          const data = await readClipboard();
          if (data) pasteClipboard(view, data);
          else commands.replaceSelection(view, await navigator.clipboard.readText());
        } catch {
          toast(tr('Einfügen aus dem Menü wurde vom Browser blockiert – bitte {k} verwenden.', { k: k('V') }), 'info');
          view.focus();
        }
      },
    },
    { label: tr('Alles auswählen'), icon: <TextSelect size={15} />, hint: k('A'), onClick: () => commands.selectAll(view) },
    // Ask AI on the selection (2.15.0); read-only: only explaining and asking (in the AI panel). Not for a
    // read-protected note (S-67, Q-122).
    hasSel && aiActionsFor(s, path) && { label: tr('Ask AI'), icon: <Sparkles size={15} />, items: aiTextMenu(path, w ? view : null, sel) },
    'separator',
    w && {
      label: tr('Formatieren'),
      icon: <Bold size={15} />,
      items: [
        { label: tr('Fett'), icon: <Bold size={15} />, hint: hk('format.bold'), onClick: () => commands.toggleBold(view) },
        { label: tr('Kursiv'), icon: <Italic size={15} />, hint: hk('format.italic'), onClick: () => commands.toggleItalic(view) },
        { label: tr('Durchgestrichen'), icon: <Strikethrough size={15} />, hint: hk('format.strike'), onClick: () => commands.toggleStrike(view) },
        highlightMenu(view),
        { label: tr('Code'), icon: <Code size={15} />, onClick: () => commands.toggleCode(view) },
        'separator',
        { label: tr('Kommentar (%% %%)'), onClick: () => commands.toggleComment(view) },
      ],
    },
    w && {
      label: tr('Absatz'),
      icon: <Heading size={15} />,
      items: [
        ...[1, 2, 3, 4, 5, 6].map((n) => ({ label: tr('Überschrift {n}', { n }), onClick: () => commands.setHeading(view, n) })),
        { label: tr('Normaler Text'), onClick: () => commands.setHeading(view, 0) },
        'separator' as const,
        { label: tr('Aufzählung'), onClick: () => commands.toggleBulletList(view) },
        { label: tr('Nummerierte Liste'), onClick: () => commands.toggleNumberedList(view) },
        { label: tr('Aufgabe (Checkbox)'), icon: <ListChecks size={15} />, hint: hk('format.task'), onClick: () => commands.toggleTask(view) },
        { label: tr('Zitat'), icon: <MessageSquareQuote size={15} />, onClick: () => commands.toggleQuote(view) },
        'separator' as const,
        { label: tr('Inhaltsverzeichnis einfügen/aktualisieren'), icon: <ListOrdered size={15} />, onClick: () => void insertToc(store) },
      ],
    },
    w && {
      label: tr('Einfügen …'),
      icon: <SquareCode size={15} />,
      items: [
        { label: tr('Interner Link [[ ]]'), icon: <Link2 size={15} />, onClick: () => commands.insertWikilink(view) },
        { label: tr('Externer Link'), icon: <ExternalLink size={15} />, hint: hk('insert.link'), onClick: () => commands.insertMarkdownLink(view) },
        { label: tr('Vorlage …'), icon: <FileText size={15} />, onClick: () => s.setModal('template') },
        {
          label: tr('Callout'),
          items: ['note', 'tip', 'info', 'warning', 'danger', 'question', 'quote'].map((t) => ({ label: t, onClick: () => commands.insertCallout(view, t) })),
        },
        { label: tr('Codeblock'), icon: <SquareCode size={15} />, onClick: () => commands.insertCodeBlock(view) },
        { label: tr('Tabelle'), icon: <Table size={15} />, onClick: () => commands.insertTable(view) },
        { label: tr('Trennlinie'), onClick: () => commands.insertHorizontalRule(view) },
      ],
    },
    w &&
      hasSel && {
        label: tr('Auswahl als neue Notiz'),
        icon: <FilePlus2 size={15} />,
        onClick: () => void extractToNote(store, view, path, sel),
      },
    'separator',
    // Read-only by the time of the click (Q-131): nothing – Y.UndoManager writes past readOnlyGuard.
    w && undoManager && { label: tr('Rückgängig'), icon: <Undo2 size={15} />, hint: k('Z'), disabled: undoManager.undoStack.length === 0, onClick: () => void (!view.state.readOnly && undoManager.undo()) },
    w && undoManager && { label: tr('Wiederholen'), icon: <Redo2 size={15} />, hint: k('Shift+Z'), disabled: undoManager.redoStack.length === 0, onClick: () => void (!view.state.readOnly && undoManager.redo()) },
  ];
}

/** Moves the selection into a new note and replaces it with a link (like Obsidian's "Extract current selection"). */
async function extractToNote(store: WorkspaceStore, view: EditorView, path: string, text: string) {
  const firstLine = text.split('\n')[0].replace(/^#+\s*/, '').replace(/[\\/:*?"<>|#^[\]]/g, '').trim().slice(0, 60);
  const name = await prompt({ title: tr('Auswahl als neue Notiz'), label: tr('Name der neuen Notiz'), value: firstLine || tr('Neue Notiz'), okLabel: tr('Erstellen') });
  if (!name) return;
  const target = joinPath(dirname(path), name.endsWith('.md') ? name : `${name}.md`);
  try {
    await api.createEntry(store.getState().vault.id, target, 'file', text);
    commands.replaceSelection(view, fileLinkIn(view.state, target, false));
    toast(tr('Notiz „{noteTitle}“ erstellt', { noteTitle: noteTitle(target) }), 'success');
  } catch (e) {
    toastError(e);
  }
}

/** Menu entries of the embedded vault picture under `target` (none elsewhere). */
function embeddedImage(store: WorkspaceStore, target: HTMLElement, selector: string, root: ParentNode): MenuEntry[] {
  const img = target.closest<HTMLImageElement>(selector);
  const image = img ? vaultImageOf(store, img) : null;
  if (!img || !image) return [];
  return imageMenu(store, image, () => void viewImageAt(store, root, img, selector));
}

/** Context menu of the reading view. */
export function readingMenu(store: WorkspaceStore, path: string, target: HTMLElement, canEdit: boolean): MenuEntry[] {
  const s = store.getState();
  const sel = window.getSelection()?.toString() ?? '';
  const a = target.closest('a') as HTMLAnchorElement | null;
  // A picture: its own entries first (Q-72).
  const items: MenuEntry[] = a ? [] : embeddedImage(store, target, 'img.embed-image', target.closest('.markdown-body') ?? document);
  if (a?.classList.contains('internal-link')) {
    const t = a.dataset.href ?? '';
    items.push(
      { label: tr('Link öffnen'), icon: <Link2 size={15} />, onClick: () => void s.followLink(t, { from: path, heading: a.dataset.heading }) },
      { label: tr('In neuem Tab öffnen'), icon: <ExternalLink size={15} />, onClick: () => void s.followLink(t, { from: path, heading: a.dataset.heading, newTab: true }) },
      'separator',
    );
  } else if (a?.classList.contains('tag')) {
    items.push({ label: tr('Nach #{tag} suchen', { tag: a.dataset.tag ?? '' }), icon: <Hash size={15} />, onClick: () => s.setModal('search', `tag:${a.dataset.tag}`) }, 'separator');
  } else if (a?.href) {
    items.push({ label: tr('Link im Browser öffnen'), icon: <ExternalLink size={15} />, onClick: () => openExternal(a.href) }, { label: tr('Link-Adresse kopieren'), icon: <Copy size={15} />, onClick: () => void copyText(a.href) }, 'separator');
  }
  items.push({ label: tr('Kopieren'), icon: <Copy size={15} />, disabled: !sel, onClick: () => void copyText(sel) });
  // Not when the selection takes in an embedded read-protected note or base (S-67, M1).
  // Every range of the selection (Firefox keeps several with Ctrl+drag; `sel` takes all of them in).
  const selection = window.getSelection();
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i)) : [];
  const range = ranges.length ? { intersectsNode: (node: Node) => ranges.some((r) => r.intersectsNode(node)) } : null;
  if (sel.trim() && aiActionsFor(s, path) && !selectionShielded(s, range, target.closest('.markdown-body') ?? document)) items.push({ label: tr('Ask AI'), icon: <Sparkles size={15} />, items: aiTextMenu(path, null, sel) });
  if (canEdit) items.push({ label: tr('Bearbeiten'), icon: <Bold size={15} />, onClick: () => s.toggleReadMode(path) });
  return items;
}

export { copyText };
