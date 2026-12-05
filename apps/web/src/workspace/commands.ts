import { useEffect } from 'react';
import type { EditorView } from '@codemirror/view';
import { isMarkdown, t } from '@vault/shared';
import { api } from '../lib/connection';
import { navigateHome } from '../lib/navigation';
import { toast, toastError, useApp } from '../lib/store';
import { renameRefusal } from './tree-rename';
import { settingsNow } from '../lib/settings';
import { DEFAULT_HOTKEYS, effectiveHotkey, matchesSpec, renameKeyAllowed } from '../lib/hotkeys';
import { insertToc } from './toc';
import { download } from '../lib/util';
import { useWorkspaceStore, type WorkspaceStore } from './store';
import { editorViews } from './editors';
import { HIGHLIGHT_CHOICES } from './formatting';
import { EDITOR_COMMANDS, commands, openSearchPanel, setDateInsertFormat } from '@vault/editor';
import { formatDate } from '../lib/date-format';
import { openReadingFind } from './reading-find';
import { createBase, insertBase } from './FileTree';
import { collapseTree, expandTree, revealInTree } from './tree-reveal';
import { openVaultGraph } from '../components/VaultGalaxy';
import { aiAvailable } from '../lib/ai';
import { readProtected, toggleAiPanel } from './ai-panel';
import { generateImageInNote } from './ai-actions';
import { canSuggest, suggestFor } from './ai-suggest';
import { readNoteAloud } from '../screens/ai/read-aloud';
import { pickRandomNote, tabRange } from './tab-order';
import { INDEX_VIEW, isViewPath, TASKS_VIEW } from './view-tabs';
import { openGraphView } from './graph-open';
import { showBookmarks, toggleBookmark } from './bookmarks';
import { knownModules } from '../modules/store';
import { moduleCommands } from '../modules/registry';

export interface Command {
  id: string;
  name: string;
  /** Effective shortcut (default or the user's setting). */
  hotkey?: string;
  /** Default shortcut. */
  defaultHotkey?: string;
  /** Editor command: its shortcut is handled by the editor (CodeMirror keymap). */
  editor?: boolean;
  /** Global command: its shortcut is handled by the app everywhere (listed here for the palette only). */
  global?: boolean;
  run: () => void;
}

/** All commands with their effective shortcuts (settings → Tastenkürzel). */
export function getCommands(store: WorkspaceStore): Command[] {
  const overrides = settingsNow().hotkeys;
  return baseCommands(store).map((c) => ({ ...c, defaultHotkey: c.hotkey, hotkey: effectiveHotkey(c.id, c.hotkey, overrides) ?? undefined }));
}

export { commandCatalog, type HotkeyScope } from '../lib/command-catalog';

function baseCommands(store: WorkspaceStore): Command[] {
  const s = store.getState();
  // A view tab (task overview) is no file: the file commands are not offered there.
  const path = isViewPath(s.activePath()) ? null : s.activePath();
  const w = s.perms.write;
  // Commands that change the open file: also not while its password protection is locked (Q-12, like insertToc).
  const fw = w && !!path && !s.lockOf(path).write;
  const vaultId = s.vault.id;
  const tabs = s.tabs ?? [];
  const cmds: (Command | false)[] = [
    { id: 'settings.open', name: t('Einstellungen öffnen'), hotkey: DEFAULT_HOTKEYS['settings.open'], run: () => useApp.getState().openSettings() },
    w && { id: 'note.new', name: t('Neue Notiz'), hotkey: DEFAULT_HOTKEYS['note.new'], run: () => s.createNote() },
    w && { id: 'folder.new', name: t('Neuer Ordner'), run: () => s.createFolder() },
    w && { id: 'note.daily', name: t('Heutige Notiz öffnen'), run: () => s.dailyNote() },
    // Like Obsidian's "Open previous/next daily note" (Q-80): by the date in the name, also without write access.
    { id: 'note.daily.prev', name: t('Vorherige Tagesnotiz öffnen'), run: () => void s.dailyNoteStep(-1) },
    { id: 'note.daily.next', name: t('Nächste Tagesnotiz öffnen'), run: () => void s.dailyNoteStep(1) },
    { id: 'switcher', name: t('Schnellwechsel: Datei öffnen'), hotkey: DEFAULT_HOTKEYS['switcher'], run: () => s.setModal('switcher') },
    { id: 'find', name: t('In Notiz suchen'), hotkey: DEFAULT_HOTKEYS['find'], run: () => findInNote(store) },
    { id: 'search', name: t('Im Vault suchen'), hotkey: DEFAULT_HOTKEYS['search'], run: () => s.setModal('search') },
    // 2.20: the graph view is a tab (the one open already, if any); locally for the open note.
    { id: 'graph', name: t('Graph-Ansicht öffnen'), run: () => openGraphView(store) },
    { id: 'graph.local', name: t('Lokalen Graph öffnen'), run: () => openGraphView(store, { local: true }) },
    // 2.21: the index of the whole vault, a tab of its own (the one open already, if any).
    { id: 'index.open', name: t('Index öffnen'), run: () => s.openFile(INDEX_VIEW, { newTab: true }) },
    // Task overview (2.19): a tab of its own (the one open already, if any).
    { id: 'tasks.open', name: t('Aufgaben anzeigen'), run: () => s.openFile(TASKS_VIEW, { newTab: true }) },
    aiAvailable() && { id: 'ai.panel', name: t('Ask AI im Vault (Panel)'), hotkey: DEFAULT_HOTKEYS['ai.panel'], run: toggleAiPanel },
    // A picture into the note (2.17.0): the selection is the description – never from a read-protected note (S-67).
    aiAvailable() && !!path && isMarkdown(path) && fw && !readProtected(s, path) && {
      id: 'ai.image',
      name: t('Bild erzeugen …'),
      run: () => {
        const view = editorViews.get(path);
        if (view) generateImageInNote(path, view, view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to));
      },
    },
    // Tags and a title by the AI, reading the note aloud (2.19, K5/K8); never a read-protected note to a model.
    canSuggest(store, path) && { id: 'ai.suggestTags', name: t('Tags vorschlagen'), run: () => void suggestFor(store, path!, 'tags') },
    canSuggest(store, path) && { id: 'ai.suggestTitle', name: t('Titel vorschlagen'), run: () => void suggestFor(store, path!, 'title') },
    !!path && isMarkdown(path) && !s.lockOf(path).read && { id: 'note.readAloud', name: t('Notiz vorlesen'), run: () => void readNoteAloud(store, path) },
    { id: 'graph.global', name: t('Vault-Graph öffnen'), hotkey: DEFAULT_HOTKEYS['graph.global'], global: true, run: openVaultGraph },
    !!path && isMarkdown(path) && w && { id: 'mode.toggle', name: t('Lese-/Bearbeitungsmodus umschalten'), hotkey: DEFAULT_HOTKEYS['mode.toggle'], run: () => s.toggleReadMode() },
    !!path && { id: 'tab.close', name: t('Aktuellen Tab schließen'), hotkey: DEFAULT_HOTKEYS['tab.close'], run: () => closeCurrentTab(s) },
    // Like Obsidian (2.19): pin, and move tabs with the keyboard (the mouse drags them).
    !!path && { id: 'tab.pin', name: tabs[s.active]?.pinned ? t('Tab lösen') : t('Tab anheften'), run: () => s.togglePin(s.active) },
    !!path && s.active > tabRange(tabs, s.active)[0] && { id: 'tab.moveLeft', name: t('Tab nach links verschieben'), run: () => s.moveTab(s.active, s.active - 1) },
    !!path && s.active < tabRange(tabs, s.active)[1] && { id: 'tab.moveRight', name: t('Tab nach rechts verschieben'), run: () => s.moveTab(s.active, s.active + 1) },
    // Obsidian's core plugin "Random note".
    (s.files ?? []).some((f) => isMarkdown(f)) && { id: 'note.random', name: t('Zufällige Notiz öffnen'), run: () => openRandomNote(s) },
    // Like Obsidian (2.18.2, Q-26/Q-27): the tab's history and the tabs closed last.
    s.closedTabs.length > 0 && { id: 'tab.restore', name: t('Geschlossenen Tab wiederherstellen'), hotkey: DEFAULT_HOTKEYS['tab.restore'], run: () => s.restoreTab() },
    s.canGo('back') && { id: 'nav.back', name: t('Zurück'), hotkey: DEFAULT_HOTKEYS['nav.back'], run: () => s.goBack() },
    s.canGo('forward') && { id: 'nav.forward', name: t('Vor'), hotkey: DEFAULT_HOTKEYS['nav.forward'], run: () => s.goForward() },
    !!path && w && { id: 'file.rename', name: t('Aktuelle Datei umbenennen'), hotkey: DEFAULT_HOTKEYS['file.rename'], run: () => renameCurrent(s, path) },
    !!path && w && { id: 'file.delete', name: t('Aktuelle Datei löschen'), run: () => s.remove(path) },
    // Like Obsidian's "Reveal current file in navigation" (2.18.2, Q-19) and "Collapse all" (Q-27).
    !!path && { id: 'file.reveal', name: t('Aktuelle Datei im Dateibaum zeigen'), run: () => revealInTree(store, path) },
    { id: 'tree.collapse', name: t('Dateibaum: Alle einklappen'), run: collapseTree },
    { id: 'tree.expand', name: t('Dateibaum: Alle aufklappen'), run: expandTree },
    // Like Obsidian's "Bookmark..." (2.19): the open file; set or removed again.
    !!path && w && { id: 'bookmark.toggle', name: t('Lesezeichen setzen/entfernen'), hotkey: DEFAULT_HOTKEYS['bookmark.toggle'], run: () => void toggleBookmark(store, { type: 'file', path }) },
    { id: 'bookmarks.show', name: t('Lesezeichen anzeigen'), run: () => (s.setLeft(true), showBookmarks()) },
    !!path && isMarkdown(path) && { id: 'history', name: t('Versionsverlauf der Notiz'), run: () => s.setModal('history', path) },
    !!path && isMarkdown(path) && fw && { id: 'toc.insert', name: t('Inhaltsverzeichnis einfügen/aktualisieren'), run: () => void insertToc(store) },
    !!path && isMarkdown(path) && w && { id: 'template.insert', name: t('Vorlage einfügen'), run: () => s.setModal('template') },
    // Only for those who can restore (Q-118); readers find old versions in the history of each note.
    w && { id: 'history.deleted', name: t('Gelöschte Dateien wiederherstellen'), run: () => s.setModal('history', '') },
    !!path && isMarkdown(path) && { id: 'export.page', name: t('Notiz exportieren …'), run: () => s.setModal('export', path) },
    !!path && isMarkdown(path) && { id: 'export.page.pdf', name: t('Notiz als PDF exportieren'), run: () => download(api.exportPath(vaultId, { scope: 'page', path, format: 'pdf' })).catch(toastError) },
    !!path && isMarkdown(path) && { id: 'export.page.html', name: t('Notiz als HTML exportieren'), run: () => download(api.exportPath(vaultId, { scope: 'page', path, format: 'html' })).catch(toastError) },
    { id: 'export.vault', name: t('Vault exportieren …'), run: () => s.setModal('export', '') },
    { id: 'export.vault.zip', name: t('Vault als Markdown-ZIP herunterladen'), run: () => download(api.exportPath(vaultId, { scope: 'vault', format: 'zip-md' })).catch(toastError) },
    { id: 'sidebar.left', name: t('Linke Seitenleiste umschalten'), run: () => s.setLeft(!s.leftOpen) },
    { id: 'sidebar.right', name: t('Rechte Seitenleiste umschalten'), run: () => s.setRight(!s.rightOpen) },
    { id: 'vault.settings', name: t('Vault-Einstellungen'), run: () => s.setModal('settings') },
    // Readers can neither share nor manage members (Q-118).
    (s.perms.share || s.perms.settings) && { id: 'vault.members', name: t('Vault teilen / Mitglieder verwalten'), run: () => s.setModal('settings', 'members') },
    { id: 'home', name: t('Zur Startseite'), run: () => void navigateHome() },
    w && { id: 'base.new', name: t('Basen: Neue Base erstellen'), hotkey: DEFAULT_HOTKEYS['base.new'], run: () => void createBase(store) },
    !!path && path.endsWith('.base') && { id: 'base.copy', name: t('Basen: Tabelle in Zwischenablage kopieren'), run: () => baseCommand(path, 'copy') },
    !!path && path.endsWith('.base') && { id: 'base.view.change', name: t('Basen: Sicht ändern'), run: () => baseCommand(path, 'changeView') },
    !!path && path.endsWith('.base') && fw && { id: 'base.view.add', name: t('Basen: Sicht hinzufügen'), run: () => baseCommand(path, 'addView') },
    !!path && path.endsWith('.base') && fw && { id: 'base.item.add', name: t('Basen: Element hinzufügen'), run: () => baseCommand(path, 'addItem') },
  ];
  // Highlights: act on the selection of the active editor.
  const view = path ? editorViews.get(path) : undefined;
  if (view && fw) {
    cmds.push(
      ...HIGHLIGHT_CHOICES.map((c) => ({ id: `highlight.${c.id}`, name: t('Hervorheben: {name}', { name: c.name }), run: () => inEditor(view, () => commands.setHighlight(view, c.id)) })),
      { id: 'highlight.remove', name: t('Hervorhebung entfernen'), run: () => inEditor(view, () => commands.setHighlight(view, null)) },
    );
  }
  if (view && fw && path && isMarkdown(path) && !s.isReadMode(path)) {
    cmds.push({ id: 'base.insert', name: t('Basen: Neue Base einfügen'), run: () => void insertBase(store, view, path) });
    for (const c of EDITOR_COMMANDS) cmds.push({ id: c.id, name: t('Editor: {name}', { name: c.name }), hotkey: c.hotkey || undefined, editor: true, run: () => inEditor(view, () => c.run(view)) });
  }
  for (const mc of moduleCommands(knownModules(), { scope: 'all' })) {
    cmds.push({ id: mc.id, name: mc.name, global: mc.scope === 'global', run: mc.run });
  }
  return cmds.filter((c): c is Command => !!c);
}

/** "Aktuellen Tab schließen": a pinned tab stays (like Obsidian), with a hint instead of silence. */
function closeCurrentTab(s: ReturnType<WorkspaceStore['getState']>): void {
  if (s.tabs[s.active]?.pinned) return void toast(t('Der Tab ist angeheftet – zum Schließen erst lösen.'), 'info');
  s.closeTab(s.active);
}

/** "Zufällige Notiz öffnen": any other Markdown note of the vault, in the active tab (a pinned one keeps its note). */
function openRandomNote(s: ReturnType<WorkspaceStore['getState']>): void {
  const path = pickRandomNote(s.files, s.activePath());
  if (path) s.openFile(path);
}

/** "Aktuelle Datei umbenennen" (F2): a locked file gets the tree's hint instead of a dialog the server refuses (Tester W4-A). */
function renameCurrent(s: ReturnType<WorkspaceStore['getState']>, path: string): void {
  const refused = renameRefusal({ canWrite: s.perms.write, locked: s.lockOf(path).write });
  if (refused) return void toast(refused, 'error');
  s.rename(path);
}

/**
 * Runs an editor command and gives the editor the focus back: opened from the ribbon, the palette returns the focus
 * to the button, and typing or Mod+Z afterwards went nowhere (Q-107).
 */
function inEditor(view: EditorView, run: () => unknown): void {
  try {
    void run();
  } finally {
    if (view.dom.isConnected) view.focus();
  }
}

/**
 * Cmd/Ctrl+F: search in the open note – CodeMirror's search panel in edit mode, the find bar of the reading view
 * in reading mode (like Obsidian, Q-40) –, also when the focus is elsewhere (file tree, sidebar); without an open
 * note the vault search. Never the browser's find bar.
 */
function findInNote(store: WorkspaceStore) {
  const s = store.getState();
  const path = s.activePath();
  const view = path && !s.isReadMode(path) ? editorViews.get(path) : undefined;
  if (view) {
    openSearchPanel(view);
    return;
  }
  if (path && s.isReadMode(path) && openReadingFind(path)) return;
  s.setModal('search');
}

export function useShortcuts() {
  const store = useWorkspaceStore();
  // "Datum/Uhrzeit einfügen" (Q-79) in the formats of the vault's template settings, like Obsidian.
  useEffect(() => {
    setDateInsertFormat((kind) => {
      const tpl = store.getState().vaultSettings.templates;
      return formatDate(new Date(), kind === 'date' ? tpl.dateFormat || 'YYYY-MM-DD' : tpl.timeFormat || 'HH:mm');
    });
  }, [store]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const findKey = effectiveHotkey('find', DEFAULT_HOTKEYS.find, settingsNow().hotkeys);
      if (findKey && matchesSpec(e, findKey)) {
        // Handled by the editor itself (search panel), or the vault search is already open.
        if (e.defaultPrevented) return;
        const modal = store.getState().modal;
        if (modal === 'search') {
          e.preventDefault();
          document.querySelector<HTMLInputElement>('.modal input')?.focus();
          return;
        }
        if (modal) return;
      }
      if (store.getState().modal) return;
      const paletteKey = effectiveHotkey('palette', DEFAULT_HOTKEYS.palette, settingsNow().hotkeys);
      if (paletteKey && matchesSpec(e, paletteKey)) {
        e.preventDefault();
        store.getState().setModal('palette');
        return;
      }
      if (useApp.getState().settingsSection !== null) return;
      for (const c of getCommands(store)) {
        // Editor commands are bound in the editor itself (only while it has the focus).
        if (c.hotkey && !c.editor && !c.global && matchesSpec(e, c.hotkey)) {
          // Back/forward (Alt+←/→ in the browser) are cursor keys in the editor: CodeMirror's use comes first.
          if (e.defaultPrevented && (c.id === 'nav.back' || c.id === 'nav.forward')) return;
          // F2 on a row of the file tree renames that entry (handled there); elsewhere the current file (Q-121).
          if (e.defaultPrevented && c.id === 'file.rename') return;
          if (c.id === 'file.rename' && !renameKeyAllowed(e.target, !!document.querySelector('.modal-backdrop'))) return;
          e.preventDefault();
          c.run();
          return;
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store]);
}

/** Commands for the open .base file (handled by its BaseView). */
export type BaseCommand = 'copy' | 'changeView' | 'addView' | 'addItem';
function baseCommand(path: string, cmd: BaseCommand) {
  window.dispatchEvent(new CustomEvent('vault:base-command', { detail: { path, cmd } }));
}
