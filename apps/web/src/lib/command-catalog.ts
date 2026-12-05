import { t } from '@vault/shared';
import { DEFAULT_HOTKEYS } from './hotkeys';

/** Every command that can get a shortcut (also those not available right now), for the settings. */
export type HotkeyScope = 'global' | 'home' | 'vault' | 'graph' | 'ai';

/**
 * Lightweight editor command metadata (kept decoupled from `@vault/editor` so Settings never pulls
 * CodeMirror into the initial login/start bundle).
 */
const EDITOR_COMMAND_META: { id: string; name: () => string; hotkey: string }[] = [
  { id: 'format.bold', name: () => t('Fett'), hotkey: 'Mod+B' },
  { id: 'format.italic', name: () => t('Kursiv'), hotkey: 'Mod+I' },
  { id: 'format.strike', name: () => t('Durchgestrichen'), hotkey: 'Mod+Shift+X' },
  { id: 'format.highlight', name: () => t('Hervorheben'), hotkey: 'Mod+Shift+H' },
  { id: 'format.code', name: () => t('Inline-Code'), hotkey: '' },
  { id: 'format.comment', name: () => t('Kommentar (%% %%)'), hotkey: '' },
  { id: 'insert.link', name: () => t('Markdown-Link einfügen'), hotkey: 'Mod+K' },
  { id: 'insert.wikilink', name: () => t('Interner Link [[ ]]'), hotkey: '' },
  { id: 'format.task', name: () => t('Checkbox umschalten'), hotkey: 'Mod+L' },
  { id: 'insert.date', name: () => t('Aktuelles Datum einfügen'), hotkey: '' },
  { id: 'insert.time', name: () => t('Aktuelle Uhrzeit einfügen'), hotkey: '' },
  ...[1, 2, 3, 4, 5, 6].map((n) => ({ id: `format.heading${n}`, name: () => t('Überschrift {n} setzen/entfernen', { n }), hotkey: '' })),
  { id: 'format.heading0', name: () => t('Überschrift entfernen'), hotkey: '' },
  { id: 'line.duplicate', name: () => t('Zeile duplizieren'), hotkey: '' },
  { id: 'line.up', name: () => t('Zeile nach oben verschieben'), hotkey: '' },
  { id: 'line.down', name: () => t('Zeile nach unten verschieben'), hotkey: '' },
  { id: 'line.delete', name: () => t('Zeile löschen'), hotkey: '' },
  { id: 'fold.all', name: () => t('Alles einklappen'), hotkey: '' },
  { id: 'fold.none', name: () => t('Alles ausklappen'), hotkey: '' },
];

export function commandCatalog(): { id: string; name: string; hotkey?: string; editor?: boolean; scope: HotkeyScope }[] {
  const global = (id: string, name: string) => ({ id, name, hotkey: DEFAULT_HOTKEYS[id], scope: 'global' as const });
  const home = (id: string, name: string) => ({ id, name, hotkey: DEFAULT_HOTKEYS[id], scope: 'home' as const });
  return [
    global('settings.open', t('Einstellungen öffnen')),
    global('search.global', t('Suche überall öffnen (Spotlight)')),
    global('ai.open', t('Ask AI öffnen')),
    global('graph.global', t('Vault-Graph öffnen')),
    { id: 'graph.rotate', name: t('Vault-Graph: Rotation anhalten/fortsetzen'), hotkey: DEFAULT_HOTKEYS['graph.rotate'], scope: 'graph' as const },
    home('home.search', t('Startseite: Suche öffnen')),
    home('vault.new', t('Startseite: Neuer Vault')),
    home('group.new', t('Startseite: Neue Gruppe')),
    { id: 'ai.new', name: t('Ask AI: Neuer Chat'), hotkey: DEFAULT_HOTKEYS['ai.new'], scope: 'ai' as const },
    { id: 'ai.focus', name: t('Ask AI: Eingabefeld fokussieren'), hotkey: DEFAULT_HOTKEYS['ai.focus'], scope: 'ai' as const },
    { id: 'ai.editLast', name: t('Ask AI: Letzte Frage bearbeiten (im leeren Eingabefeld)'), hotkey: DEFAULT_HOTKEYS['ai.editLast'], scope: 'ai' as const },
    ...vaultCatalog().map((c) => ({ ...c, scope: 'vault' as const })),
  ];
}

function vaultCatalog(): { id: string; name: string; hotkey?: string; editor?: boolean }[] {
  return [
    { id: 'palette', name: t('Befehlspalette öffnen'), hotkey: DEFAULT_HOTKEYS['palette'] },
    { id: 'note.new', name: t('Neue Notiz'), hotkey: DEFAULT_HOTKEYS['note.new'] },
    { id: 'folder.new', name: t('Neuer Ordner') },
    { id: 'note.daily', name: t('Heutige Notiz öffnen') },
    { id: 'note.daily.prev', name: t('Vorherige Tagesnotiz öffnen') },
    { id: 'note.daily.next', name: t('Nächste Tagesnotiz öffnen') },
    { id: 'switcher', name: t('Schnellwechsel: Datei öffnen'), hotkey: DEFAULT_HOTKEYS['switcher'] },
    { id: 'find', name: t('In Notiz suchen'), hotkey: DEFAULT_HOTKEYS['find'] },
    { id: 'search', name: t('Im Vault suchen'), hotkey: DEFAULT_HOTKEYS['search'] },
    { id: 'graph', name: t('Graph-Ansicht öffnen') },
    { id: 'graph.local', name: t('Lokalen Graph öffnen') },
    { id: 'tasks.open', name: t('Aufgaben anzeigen') },
    { id: 'ai.panel', name: t('Ask AI im Vault (Panel)'), hotkey: DEFAULT_HOTKEYS['ai.panel'] },
    { id: 'ai.image', name: t('Bild erzeugen …') },
    { id: 'ai.suggestTags', name: t('Tags vorschlagen') },
    { id: 'ai.suggestTitle', name: t('Titel vorschlagen') },
    { id: 'note.readAloud', name: t('Notiz vorlesen') },
    { id: 'mode.toggle', name: t('Lese-/Bearbeitungsmodus umschalten'), hotkey: DEFAULT_HOTKEYS['mode.toggle'] },
    { id: 'tab.close', name: t('Aktuellen Tab schließen'), hotkey: DEFAULT_HOTKEYS['tab.close'] },
    { id: 'tab.restore', name: t('Geschlossenen Tab wiederherstellen'), hotkey: DEFAULT_HOTKEYS['tab.restore'] },
    { id: 'tab.pin', name: t('Tab anheften/lösen') },
    { id: 'tab.moveLeft', name: t('Tab nach links verschieben') },
    { id: 'tab.moveRight', name: t('Tab nach rechts verschieben') },
    { id: 'note.random', name: t('Zufällige Notiz öffnen') },
    { id: 'nav.back', name: t('Zurück'), hotkey: DEFAULT_HOTKEYS['nav.back'] },
    { id: 'nav.forward', name: t('Vor'), hotkey: DEFAULT_HOTKEYS['nav.forward'] },
    { id: 'file.rename', name: t('Aktuelle Datei umbenennen'), hotkey: DEFAULT_HOTKEYS['file.rename'] },
    { id: 'file.delete', name: t('Aktuelle Datei löschen') },
    { id: 'file.reveal', name: t('Aktuelle Datei im Dateibaum zeigen') },
    { id: 'tree.collapse', name: t('Dateibaum: Alle einklappen') },
    { id: 'tree.expand', name: t('Dateibaum: Alle aufklappen') },
    { id: 'bookmark.toggle', name: t('Lesezeichen setzen/entfernen'), hotkey: DEFAULT_HOTKEYS['bookmark.toggle'] },
    { id: 'bookmarks.show', name: t('Lesezeichen anzeigen') },
    { id: 'history', name: t('Versionsverlauf der Notiz') },
    { id: 'toc.insert', name: t('Inhaltsverzeichnis einfügen/aktualisieren') },
    { id: 'template.insert', name: t('Vorlage einfügen') },
    { id: 'sidebar.left', name: t('Linke Seitenleiste umschalten') },
    { id: 'sidebar.right', name: t('Rechte Seitenleiste umschalten') },
    { id: 'vault.settings', name: t('Vault-Einstellungen') },
    { id: 'home', name: t('Zur Startseite') },
    { id: 'base.new', name: t('Basen: Neue Base erstellen'), hotkey: DEFAULT_HOTKEYS['base.new'] },
    { id: 'base.insert', name: t('Basen: Neue Base einfügen') },
    { id: 'base.copy', name: t('Basen: Tabelle in Zwischenablage kopieren') },
    { id: 'base.view.change', name: t('Basen: Sicht ändern') },
    { id: 'base.view.add', name: t('Basen: Sicht hinzufügen') },
    { id: 'base.item.add', name: t('Basen: Element hinzufügen') },
    ...EDITOR_COMMAND_META.map((c) => ({ id: c.id, name: t('Editor: {name}', { name: c.name() }), hotkey: c.hotkey || undefined, editor: true })),
  ];
}
