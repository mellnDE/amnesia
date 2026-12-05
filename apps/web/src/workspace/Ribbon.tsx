import { CalendarDays, Command, FolderCog, FolderOpen, GraduationCap, Home, ListChecks, ListTree, Network, PanelLeft, Search, Settings } from 'lucide-react';
import { useApp } from '../lib/store';
import { navigate } from '../lib/router';
import { navigateHome } from '../lib/navigation';
import { useSettings } from '../lib/settings';
import { formatShortcut } from '../lib/util';
import { useWorkspace, useWorkspaceStore } from './store';
import { GRAPH_VIEW, INDEX_VIEW, TASKS_VIEW } from './view-tabs';
import { openGraphView } from './graph-open';

import { t } from '@vault/shared';

import { useHotkeyLabel, withHotkey } from '../lib/hotkeys';
export function Ribbon() {
  const setModal = useWorkspace((s) => s.setModal);
  const openFile = useWorkspace((s) => s.openFile);
  const tasksActive = useWorkspace((s) => s.tabs[s.active]?.path === TASKS_VIEW);
  const graphActive = useWorkspace((s) => s.tabs[s.active]?.path === GRAPH_VIEW);
  const indexActive = useWorkspace((s) => s.tabs[s.active]?.path === INDEX_VIEW);
  const store = useWorkspaceStore();
  const leftOpen = useWorkspace((s) => s.leftOpen);
  const setLeft = useWorkspace((s) => s.setLeft);
  const perms = useWorkspace((s) => s.perms);
  const course = useWorkspace((s) => s.vaultSettings.course.enabled);
  const dailyNote = useWorkspace((s) => s.dailyNote);
  const switcherKey = useHotkeyLabel('switcher');
  const searchKey = useHotkeyLabel('search');
  const paletteKey = useHotkeyLabel('palette');
  const settingsKey = useHotkeyLabel('settings.open');
  const shellOn = useSettings((s) => s.settings.appearance.showShellInWorkspace);
  return (
    <nav className="ribbon" aria-label={t('Werkzeuge')}>
      {!shellOn && (
        <button className="icon-btn" title={t('Zur Startseite')} aria-label={t('Zur Startseite')} onClick={() => void navigateHome()}>
          <Home size={18} />
        </button>
      )}
      <button className={`icon-btn ${leftOpen ? 'active' : ''}`} title={t('Dateien')} aria-label={t('Dateien ein-/ausblenden')} onClick={() => setLeft(!leftOpen)}>
        <PanelLeft size={18} />
      </button>
      <button className="icon-btn" title={withHotkey(t('Schnellwechsel'), switcherKey)} aria-label={t('Schnellwechsel')} onClick={() => setModal('switcher')}>
        <FolderOpen size={18} />
      </button>
      <button className="icon-btn" title={withHotkey(t('Suche'), searchKey)} aria-label={t('Suche')} onClick={() => setModal('search')}>
        <Search size={18} />
      </button>
      {/* Graph view (2.20): a tab of its own. */}
      <button className={`icon-btn ${graphActive ? 'active' : ''}`} title={t('Graph')} aria-label={t('Graph-Ansicht')} aria-pressed={graphActive} onClick={() => openGraphView(store)}>
        <Network size={18} />
      </button>
      {/* Index (2.21): the whole vault as a table of contents, a tab of its own. */}
      <button className={`icon-btn ${indexActive ? 'active' : ''}`} title={t('Index')} aria-label={t('Index')} aria-pressed={indexActive} onClick={() => openFile(INDEX_VIEW, { newTab: true })}>
        <ListTree size={18} />
      </button>
      {/* Task overview (2.19): a tab of its own. */}
      <button className={`icon-btn ${tasksActive ? 'active' : ''}`} title={t('Aufgaben')} aria-label={t('Aufgaben anzeigen')} onClick={() => openFile(TASKS_VIEW, { newTab: true })}>
        <ListChecks size={18} />
      </button>
      {perms.write && (
        <button className="icon-btn" title={t('Heutige Notiz')} aria-label={t('Heutige Notiz')} onClick={() => dailyNote()}>
          <CalendarDays size={18} />
        </button>
      )}
      <button className="icon-btn" title={withHotkey(t('Befehlspalette'), paletteKey)} aria-label={t('Befehlspalette')} onClick={() => setModal('palette')}>
        <Command size={18} />
      </button>
      <div className="spacer" />
      {/* 2.26 (T5): a course vault back to its course view, at the note shown. */}
      {course && (
        <button className="icon-btn" title={t('Kurs-Ansicht')} aria-label={t('Kurs-Ansicht')} onClick={() => navigate({ name: 'course', vaultId: store.getState().vault.id, path: store.getState().activePath() })}>
          <GraduationCap size={18} />
        </button>
      )}
      <button className="icon-btn" title={t('Vault-Einstellungen')} aria-label={t('Vault-Einstellungen')} onClick={() => setModal('settings')}>
        <FolderCog size={18} />
      </button>
      {!shellOn && (
        <button className="icon-btn" title={withHotkey(t('Einstellungen'), settingsKey)} aria-label={t('Einstellungen')} onClick={() => useApp.getState().openSettings()}>
          <Settings size={18} />
        </button>
      )}
    </nav>
  );
}

/** Phones have no ribbon: the same tools live at the bottom of the file drawer. */
export function MobileToolbar() {
  const setModal = useWorkspace((s) => s.setModal);
  const openFile = useWorkspace((s) => s.openFile);
  const perms = useWorkspace((s) => s.perms);
  const dailyNote = useWorkspace((s) => s.dailyNote);
  const switcherKey = useHotkeyLabel('switcher');
  const searchKey = useHotkeyLabel('search');
  const paletteKey = useHotkeyLabel('palette');
  const settingsKey = useHotkeyLabel('settings.open');
  const setLeft = useWorkspace((s) => s.setLeft);
  const store = useWorkspaceStore();
  const run = (fn: () => void) => () => {
    setLeft(false);
    fn();
  };
  return (
    <div className="sidebar-footer mobile-only">
      <button className="icon-btn" aria-label={t('Suche')} onClick={run(() => setModal('search'))}>
        <Search size={19} />
      </button>
      <button className="icon-btn" aria-label={t('Befehlspalette')} onClick={run(() => setModal('palette'))}>
        <Command size={19} />
      </button>
      <button className="icon-btn" aria-label={t('Graph-Ansicht')} onClick={run(() => openGraphView(store))}>
        <Network size={19} />
      </button>
      <button className="icon-btn" aria-label={t('Index')} onClick={run(() => openFile(INDEX_VIEW, { newTab: true }))}>
        <ListTree size={19} />
      </button>
      <button className="icon-btn" aria-label={t('Aufgaben anzeigen')} onClick={run(() => openFile(TASKS_VIEW, { newTab: true }))}>
        <ListChecks size={19} />
      </button>
      {perms.write && (
        <button className="icon-btn" aria-label={t('Heutige Notiz')} onClick={run(() => dailyNote())}>
          <CalendarDays size={19} />
        </button>
      )}
      <button className="icon-btn" aria-label={t('Vault-Einstellungen')} onClick={run(() => setModal('settings'))}>
        <FolderCog size={19} />
      </button>
      <button className="icon-btn" aria-label={t('Einstellungen')} onClick={run(() => useApp.getState().openSettings())}>
        <Settings size={19} />
      </button>
    </div>
  );
}
