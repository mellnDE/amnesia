import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { keepRowInView, paletteMove, paletteOptionId } from './palette-keys';
import { switcherDefaultOrder } from './nav-history';
import { newNoteProblem, switcherNotePath } from './switcher';
import { jumpFromSnippet } from '../lib/search-jump';
import { CalendarDays, Copy, Ellipsis, Download, FileText, FolderInput, Hash, History, KeyRound, Link2, ListOrdered, ListTree, LogOut, Palette, RotateCcw, Search as SearchIcon, SlidersHorizontal, Trash2, UserPlus, Users } from 'lucide-react';
import { ProtectDialog, ProtectionSettings } from './Protection';
import { copyText } from './EditorMenu';
import { renderMarkdown } from '@vault/markdown';
import { MEMBER_ROLES, VAULT_ROLE_LABELS, basename, isMarkdown, noteTitle, type FileVersionDTO, type LinkedGroupDTO, type MemberRole, type SearchHit, type ShareCodeDTO, type UserSummary, type VaultMemberDTO, locale, t } from '@vault/shared';
import { api } from '../lib/connection';
import { QUICK_ICONS, VAULT_ICON_COMPONENTS, VaultIcon } from '../components/VaultIcon';
import { IconPicker } from '../components/IconPicker';
import { navigate } from '../lib/router';
import { toast, toastError, useApp } from '../lib/store';
import { download, formatBytes, formatShortcut, relativeTime } from '../lib/util';
import { Avatar, confirm, EmptyState, Modal } from '../components/ui';
import { fillNodes } from '../components/fill-nodes';
import { getCommands } from './commands';
import { useWorkspace, useWorkspaceStore } from './store';
import { confirmDiscard, Segmented, SettingItem, SettingsHeading, SettingsLayout, TextSetting, ToggleSetting, useAnyUnsaved, type SettingsSection } from '../components/settings-ui';
import { FilesTab, HistoryRetentionTab, NotesTab, SnippetsTab, StructureTab, TocTab } from './VaultConfigTabs';
import { editorViews } from './editors';
import { applyEdits, endOfNote, planTemplateInsert, templateTransaction, whenSynced } from './template-insert';
import { applyTextOps, searchUnits, textDiffOps } from '@vault/shared';
// "Gelöschte Dateien" with the vault trash (2.18.2, Q-24).
import { ChevronDown, File as FileIcon, Folder, Loader2 } from 'lucide-react';
import { tn } from '@vault/shared';
import type { TrashItemDTO } from '@vault/api-client';
import { revealInTree } from './tree-reveal';
import { deletedHint, deletedName, deletedRows, initialRow, type DeletedRow } from './trash-list';
import { VersionListbox, loadLatest } from './version-list';
import { versionAuthor } from './version-author';
import { loadLastSearch, saveLastSearch, searchRows, type SearchRow } from './search-dialog';
import { historyDiff } from './history-diff';
import { ImageView } from './image-view';

import { hotkeyLabelNow } from '../lib/hotkeys';
import { refreshModules } from '../modules/store';
import { HitThumb } from '../components/HitThumb';
export function WorkspaceModals() {
  const store = useWorkspaceStore();
  return (
    <>
      <ActiveModal />
      {/* Large view of a note's pictures (Q-72). */}
      <ImageView store={store} />
    </>
  );
}

function ActiveModal() {
  const modal = useWorkspace((s) => s.modal);
  const arg = useWorkspace((s) => s.modalArg);
  const setModal = useWorkspace((s) => s.setModal);
  const close = () => setModal(null);
  switch (modal) {
    case 'switcher':
      return <QuickSwitcher onClose={close} />;
    case 'palette':
      return <CommandPalette onClose={close} />;
    case 'search':
      return <SearchDialog onClose={close} initial={arg ?? ''} />;
    case 'settings':
      return <VaultSettings onClose={close} initialTab={(arg as any) ?? 'general'} />;
    case 'history':
      return arg ? <HistoryDialog path={arg} onClose={close} /> : <DeletedFilesDialog onClose={close} />;
    case 'template':
      return <TemplatePicker onClose={close} />;
    case 'export':
      return <ExportDialog path={arg || null} onClose={close} />;
    case 'protect':
      return arg ? <ProtectDialog path={arg} onClose={close} /> : null;
    case 'move':
      return arg ? <MoveDialog path={arg} onClose={close} /> : null;
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ */
/* Palette primitives                                                  */
/* ------------------------------------------------------------------ */

function usePaletteKeys<T>(items: T[], onPick: (item: T, e: { newTab: boolean }) => void) {
  const [sel, setSel] = useState(0);
  const listId = useId();
  /** The selection was moved with the keyboard: keep it in view (not on hover – the list must not move under the mouse). */
  const byKey = useRef(false);
  useEffect(() => setSel(0), [items.length]);
  useEffect(() => {
    if (!byKey.current) return;
    byKey.current = false;
    keepRowInView(document, listId);
  }, [sel, listId]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    const next = e.nativeEvent.isComposing ? null : paletteMove(sel, items.length, e.key);
    if (next !== null) {
      e.preventDefault();
      byKey.current = true;
      setSel(next);
    } else if (e.key === 'Enter' && items[sel]) {
      e.preventDefault();
      onPick(items[sel], { newTab: e.metaKey || e.ctrlKey });
    }
  };
  /** ARIA of a combobox with a list (Q-21): the input names the active option. */
  const optionId = (i: number) => paletteOptionId(listId, i);
  const inputAria = { role: 'combobox', 'aria-expanded': true, 'aria-controls': listId, 'aria-autocomplete': 'list' as const, 'aria-activedescendant': items[sel] ? optionId(sel) : undefined };
  return { sel, setSel, onKeyDown, listId, optionId, inputAria };
}

function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 1;
  const idx = t.indexOf(q);
  if (idx >= 0) return 1000 - idx - t.length * 0.1;
  let ti = 0;
  let score = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    score += found === ti ? 3 : 1;
    ti = found + 1;
  }
  return score;
}

function QuickSwitcher({ onClose }: { onClose: () => void }) {
  const store = useWorkspaceStore();
  const files = useWorkspace((s) => s.files);
  const perms = useWorkspace((s) => s.perms);
  const [q, setQ] = useState('');
  // Without a query the recently opened files come first, the open one last (Q-23, like Obsidian).
  const [recent] = useState(() => store.getState().recentFiles());
  const current = useWorkspace((s) => s.activePath());
  const results = useMemo(() => {
    const scored = q.trim()
      ? files
          .map((f) => ({ f, s: Math.max(fuzzyScore(q, isMarkdown(f) ? noteTitle(f) : basename(f)) * 2, fuzzyScore(q, f)) }))
          .filter((x) => x.s >= 0)
          .sort((a, b) => b.s - a.s || a.f.localeCompare(b.f))
          .slice(0, 50)
          .map((x) => ({ kind: 'file' as const, path: x.f }))
      : switcherDefaultOrder(files, recent, current).map((f) => ({ kind: 'file' as const, path: f }));
    if (!q.trim() || !perms.write) return scored;
    // Where the note would go (Q-22): a name with a path from the vault root, otherwise the folder for new notes.
    const target = switcherNotePath(q, store.getState().newNoteFolder());
    const exact = files.some((f) => noteTitle(f).toLowerCase() === q.trim().toLowerCase() || f.toLowerCase() === target.toLowerCase());
    if (exact) return scored;
    // Invalid names: a hint in the row, the switcher stays open (Q-28).
    return [...scored, { kind: 'create' as const, path: target, problem: newNoteProblem(target, files) }];
  }, [files, q, perms.write, recent, current, store]);

  const pick = (item: (typeof results)[number], e: { newTab: boolean }) => {
    if (item.kind === 'create') {
      if (item.problem) return;
      onClose();
      const folder = item.path.includes('/') ? item.path.slice(0, item.path.lastIndexOf('/')) : '';
      void store.getState().createNote(folder, basename(item.path));
      return;
    }
    onClose();
    store.getState().openFile(item.path, { newTab: e.newTab });
  };
  const { sel, setSel, onKeyDown, listId, optionId, inputAria } = usePaletteKeys(results, pick);
  // Q-60: the field points at the hint why the typed name cannot become a note.
  const problemId = `${listId}-problem`;
  const problemRow = results.find((r) => r.kind === 'create' && r.problem);
  const problem = problemRow?.kind === 'create' ? problemRow.problem : null;
  // The search itself is valid (no aria-invalid); the hint describes the field only while its row is chosen.
  const describe = !!problem && results[sel] === problemRow;

  return (
    <Modal onClose={onClose} className="palette">
      <input autoFocus placeholder={t('Datei suchen oder neue Notiz erstellen …')} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKeyDown} aria-label={t('Datei suchen')} {...inputAria} aria-describedby={describe ? problemId : undefined} />
      <div className="palette-list" role="listbox" id={listId}>
        {results.map((r, i) => (
          <div key={r.kind + r.path} id={optionId(i)} role="option" aria-selected={i === sel} aria-disabled={r.kind === 'create' && !!r.problem ? true : undefined} className={`palette-item ${i === sel ? 'selected' : ''} ${r.kind === 'create' && r.problem ? 'has-problem' : ''}`} onMouseEnter={() => setSel(i)} onClick={(e) => pick(r, { newTab: e.metaKey || e.ctrlKey })}>
            {r.kind === 'create' ? (
              <>
                <FileText size={15} />
                {/* The hint goes under the name, in line with it (Q-60). */}
                <span className="palette-create">
                  <span className="palette-create-name">{t('Neue Notiz „{path}“ erstellen', { path: noteTitle(r.path) })}</span>
                  {r.problem && (
                    <span className="palette-problem" id={problemId}>
                      {r.problem}
                    </span>
                  )}
                </span>
                {!r.problem && r.path.includes('/') && <span className="detail">{r.path.slice(0, r.path.lastIndexOf('/'))}</span>}
              </>
            ) : (
              <>
                <FileText size={15} className="faint" />
                <span>{isMarkdown(r.path) ? noteTitle(r.path) : basename(r.path)}</span>
                <span className="detail">{r.path.includes('/') ? r.path.slice(0, r.path.lastIndexOf('/')) : ''}</span>
              </>
            )}
          </div>
        ))}
        {results.length === 0 && <div className="palette-empty">{t('Keine Treffer')}</div>}
      </div>
      {/* Always there, so screen readers announce the hint when it appears (Q-60). */}
      <div className="sr-only" role="status" aria-live="polite">
        {problem ?? ''}
      </div>
    </Modal>
  );
}

function CommandPalette({ onClose }: { onClose: () => void }) {
  const store = useWorkspaceStore();
  const [q, setQ] = useState('');
  const commands = useMemo(() => getCommands(store), [store]);
  const results = useMemo(
    () =>
      commands
        .map((c) => ({ c, s: fuzzyScore(q, c.name) }))
        .filter((x) => x.s >= 0)
        .sort((a, b) => b.s - a.s)
        .map((x) => x.c),
    [commands, q],
  );
  const pick = (c: (typeof results)[number]) => {
    onClose();
    setTimeout(() => c.run(), 0);
  };
  const { sel, setSel, onKeyDown, listId, optionId, inputAria } = usePaletteKeys(results, pick);
  return (
    <Modal onClose={onClose} className="palette">
      <input autoFocus placeholder={t('Befehl eingeben …')} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKeyDown} aria-label={t('Befehl suchen')} {...inputAria} />
      <div className="palette-list" role="listbox" id={listId}>
        {results.map((c, i) => (
          <div key={c.id} id={optionId(i)} role="option" aria-selected={i === sel} className={`palette-item ${i === sel ? 'selected' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => pick(c)}>
            <span>{c.name}</span>
            {c.hotkey && <kbd style={{ marginLeft: 'auto' }}>{formatShortcut(c.hotkey)}</kbd>}
          </div>
        ))}
        {results.length === 0 && <div className="palette-empty">{t('Kein Befehl gefunden')}</div>}
      </div>
    </Modal>
  );
}

function SearchDialog({ onClose, initial }: { onClose: () => void; initial: string }) {
  const store = useWorkspaceStore();
  const vaultId = useWorkspace((s) => s.vault.id);
  // Opens with the last query of this vault (Q-74), all of it selected so typing replaces it.
  const [q, setQ] = useState(() => initial || loadLastSearch(vaultId));
  const [hits, setHits] = useState<SearchHit[]>([]);
  // Not every note checked for an excluded term with punctuation (text bound, Q-200).
  const [truncated, setTruncated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.select(), []);
  useEffect(() => {
    setExpanded(new Set());
    saveLastSearch(vaultId, q);
    if (!q.trim()) {
      setHits([]);
      setTruncated(false);
      setBusy(false);
      return;
    }
    setBusy(true);
    // An answer to an older query (still on its way when typing went on) must not replace a newer one (Q-192).
    let current = true;
    const t = setTimeout(() => {
      api
        .searchWithInfo(vaultId, q)
        .then((r) => current && (setHits(r.hits), setTruncated(!!r.truncated)))
        .catch(() => current && (setHits([]), setTruncated(false)))
        .finally(() => current && setBusy(false));
    }, 200);
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [q, vaultId]);
  const rows = useMemo(() => searchRows(hits, expanded), [hits, expanded]);
  // Only filters (`tag:x`, `path:x`, no words): the hits have no places to jump to (Q1-08: `tag:x wort` has).
  const textless = useMemo(() => {
    const u = searchUnits(q);
    return !u.words.length && !u.phrases.length;
  }, [q]);
  const tagOnly = textless && /(^|[\s(])tag:/i.test(q);
  const pick = (r: SearchRow, e: { newTab: boolean }) => {
    if (r.kind === 'more') {
      // The selection stays where the row was: on the first place that unfolds.
      keepSel.current = rows.indexOf(r);
      setExpanded((x) => new Set(x).add(r.hit.path));
      return;
    }
    onClose();
    // A picture (2.30, D: its text matched) opens as it is – there is no place to jump to.
    const find = textless || r.hit.kind === 'image' ? undefined : (jumpFromSnippet(r.snippet, r.nth === undefined ? undefined : { query: q.trim(), nth: r.nth }) ?? undefined);
    store.getState().openFile(r.hit.path, { newTab: e.newTab, find });
  };
  const { sel, setSel, onKeyDown, listId, optionId, inputAria } = usePaletteKeys(rows, pick);
  // After usePaletteKeys' reset to the top (more rows): back to the unfolded place.
  const keepSel = useRef<number | null>(null);
  useEffect(() => {
    if (keepSel.current === null) return;
    setSel(keepSel.current);
    keepSel.current = null;
  }, [rows, setSel]);
  return (
    <Modal onClose={onClose} className="palette">
      <input ref={inputRef} autoFocus placeholder={t('Volltextsuche … (tag:projekt für Tags, OR für Alternativen)')} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKeyDown} aria-label={t('Suchbegriff')} aria-describedby={`${listId}-hint`} {...inputAria} />
      <div className="palette-list" role="listbox" id={listId}>
        {rows.map((r, i) =>
          r.kind === 'more' ? (
            <div key={`${r.hit.path}#more`} id={optionId(i)} role="option" aria-selected={i === sel} aria-expanded={false} className={`palette-item palette-place palette-more ${i === sel ? 'selected' : ''}`} onMouseEnter={() => setSel(i)} onClick={(e) => pick(r, { newTab: e.metaKey || e.ctrlKey })}>
              <ChevronDown size={14} className="faint" />
              <span>{tn(r.more, '{n} weitere Fundstelle', '{n} weitere Fundstellen')}</span>
            </div>
          ) : (
            <div key={`${r.hit.path}#${r.nth ?? 0}`} id={optionId(i)} role="option" aria-selected={i === sel} data-preview-path={r.first ? r.hit.path : undefined} className={`palette-item ${i === sel ? 'selected' : ''} ${r.first ? '' : 'palette-place'}`} onMouseEnter={() => setSel(i)} onClick={(e) => pick(r, { newTab: e.metaKey || e.ctrlKey })} style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
              {r.first && (
                <div className="row">
                  {r.hit.kind === 'image' ? <HitThumb vaultId={store.getState().vault.id} path={r.hit.path} /> : tagOnly ? <Hash size={14} className="faint" /> : <SearchIcon size={14} className="faint" />}
                  <strong>{r.hit.title}</strong>
                  {r.hit.kind === 'image' && <span className="search-hit-kind">{t('Text im Bild')}</span>}
                  <span className="faint" style={{ fontSize: 12 }}>
                    {r.hit.path}
                    {r.total > 1 ? ` · ${t('{n} Fundstellen', { n: r.total })}` : ''}
                  </span>
                </div>
              )}
              {r.snippet && <div className="snippet" dangerouslySetInnerHTML={{ __html: r.snippet }} />}
            </div>
          ),
        )}
        {q.trim() && !busy && hits.length === 0 && <div className="palette-empty">{t('Keine Treffer')}</div>}
      </div>
      {q.trim() && !busy && truncated && (
        <div className="palette-hint hint warn" role="status">
          {t('Nicht alle Notizen durchsucht – Suche eingrenzen')}
        </div>
      )}
      <div className="palette-hint faint" id={`${listId}-hint`}>
        {/* The operators stay, the sample words are translated (Q-182). */}
        {t('Eingrenzen:')} <code>{t('path:ordner')}</code> <code>{t('file:name')}</code> <code>{t('-wort')}</code> <code>{t('"genaue Wortfolge"')}</code> <code>{t('tag:projekt')}</code> <code>{t('-tag:projekt')}</code> <code>{t('wort OR wort')}</code> <code>{t('(a OR b)')}</code>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Vault settings (members, access and the shared configuration in .vault/) */
/* ------------------------------------------------------------------ */

export type SettingsTab = 'general' | 'members' | 'groups' | 'protection' | 'structure' | 'files' | 'toc' | 'notes' | 'history' | 'snippets' | 'export' | 'danger';

export function VaultSettings({
  onClose,
  initialTab,
  standalone = false,
  onVaultRemoved,
  onVaultTransferred,
  onTabChange,
}: {
  onClose: () => void;
  initialTab: SettingsTab;
  standalone?: boolean;
  onVaultRemoved?: () => void;
  onVaultTransferred?: () => void;
  onTabChange?: (tab: SettingsTab) => void;
}) {
  const vault = useWorkspace((s) => s.vault);
  const perms = useWorkspace((s) => s.perms);
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  // An unsaved CSS snippet draft: closing or switching the section asks first (W-19).
  const dirty = useAnyUnsaved();
  const sections: SettingsSection[] = [
    { id: 'general', label: t('Allgemein'), icon: <SlidersHorizontal size={15} /> },
    { id: 'members', label: t('Mitglieder'), icon: <Users size={15} /> },
    { id: 'groups', label: t('Gruppen'), icon: <UserPlus size={15} /> },
    { id: 'protection', label: t('Schutz'), icon: <KeyRound size={15} /> },
    { id: 'structure', label: t('Struktur'), icon: <ListTree size={15} />, group: t('Für alle Mitglieder (.vault)') },
    { id: 'files', label: t('Dateien & Links'), icon: <Link2 size={15} /> },
    { id: 'toc', label: t('Inhaltsverzeichnis'), icon: <ListOrdered size={15} /> },
    { id: 'notes', label: t('Notizen & Vorlagen'), icon: <CalendarDays size={15} /> },
    { id: 'history', label: t('Versionen'), icon: <History size={15} /> },
    { id: 'snippets', label: t('CSS-Snippets'), icon: <Palette size={15} /> },
    { id: 'export', label: t('Export'), icon: <Download size={15} />, group: t('Vault') },
    { id: 'danger', label: perms.delete || perms.settings ? t('Gefahrenzone') : t('Vault verlassen'), icon: <Trash2 size={15} /> },
  ];
  return (
    <Modal
      title={t('Vault-Einstellungen – {name}', { name: vault.name })}
      onClose={onClose}
      size="xl"
      className="settings-modal"
      dirty={dirty}
      footer={
        <button className="btn primary" onClick={async () => (await confirmDiscard(dirty)) && onClose()}>
          {t('Fertig')}
        </button>
      }
    >
      <SettingsLayout
        sections={sections}
        active={tab}
        onSelect={async (id) => {
          if (!(await confirmDiscard(dirty))) return;
          const next = id as SettingsTab;
          setTab(next);
          onTabChange?.(next);
        }}
      >
        {tab === 'general' && <GeneralTab />}
        {tab === 'members' && <MembersTab onTransferred={onVaultTransferred} />}
        {tab === 'groups' && <VaultGroupsTab />}
        {tab === 'protection' && <ProtectionSettings />}
        {tab === 'structure' && <StructureTab />}
        {tab === 'files' && <FilesTab />}
        {tab === 'toc' && <TocTab />}
        {tab === 'notes' && <NotesTab />}
        {tab === 'history' && <HistoryRetentionTab />}
        {tab === 'snippets' && <SnippetsTab />}
        {tab === 'export' && <ExportOptions path={null} />}
        {tab === 'danger' && <DangerTab onDone={onClose} standalone={standalone} onRemoved={onVaultRemoved} onTransferred={onVaultTransferred} />}
      </SettingsLayout>
    </Modal>
  );
}

/** Allgemein: everything saves instantly (2.18.1, U-1) – text fields on blur, switches and icons on click. */
function GeneralTab() {
  const store = useWorkspaceStore();
  const vault = useWorkspace((s) => s.vault);
  const perms = useWorkspace((s) => s.perms);
  const courseOn = useWorkspace((s) => s.vaultSettings.course.enabled);
  const [picker, setPicker] = useState(false);
  const iconLabel = useId();
  const icon = vault.icon ?? 'book-open';
  const readOnly = !perms.settings;
  /** Optimistic: the vault changes at once and goes back if the server refuses. */
  const save = async (patch: Parameters<typeof api.updateVault>[1]): Promise<boolean> => {
    const before = store.getState().vault;
    store.setState({ vault: { ...before, ...patch } });
    try {
      const v = await api.updateVault(vault.id, patch);
      const cur = store.getState().vault;
      store.setState({ vault: { ...cur, ...v, role: cur.role } });
      return true;
    } catch (err) {
      store.setState({ vault: before });
      toastError(err);
      return false;
    }
  };
  const pickIcon = (id: string) => {
    if (id !== icon) void save({ icon: id === 'book-open' ? null : id });
  };
  return (
    <div>
      <SettingsHeading>{t('Allgemein')}</SettingsHeading>
      <TextSetting name={t('Name')} value={vault.name} maxLength={100} disabled={readOnly} validate={(v) => !!v.trim()} onChange={(name) => save({ name: name.trim() })} />
      <TextSetting name={t('Beschreibung')} value={vault.description} maxLength={500} disabled={readOnly} onChange={(description) => save({ description: description.trim() })} />
      <SettingItem name={<span id={iconLabel}>{t('Symbol')}</span>} wide>
        <div className="icon-picker" role="group" aria-labelledby={iconLabel}>
          {[...QUICK_ICONS, ...(QUICK_ICONS.includes(icon) ? [] : [icon])].map((id) => (
            <button
              key={id}
              type="button"
              className={`icon-picker-item ${icon === id ? 'active' : ''}`}
              aria-pressed={icon === id}
              title={VAULT_ICON_COMPONENTS[id]?.label ?? id}
              aria-label={VAULT_ICON_COMPONENTS[id]?.label ?? id}
              disabled={readOnly}
              onClick={() => pickIcon(id)}
            >
              <VaultIcon id={id} size={18} />
            </button>
          ))}
          <button type="button" className="icon-picker-item icon-picker-more" title={t('Weitere Symbole …')} aria-label={t('Weitere Symbole')} disabled={readOnly} onClick={() => setPicker(true)}>
            <Ellipsis size={18} />
          </button>
        </div>
        {picker && (
          <IconPicker
            value={icon}
            onClose={() => setPicker(false)}
            onPick={(id) => {
              pickIcon(id);
              setPicker(false);
            }}
          />
        )}
      </SettingItem>
      <ToggleSetting
        name={t('Notizen standardmäßig im Lesemodus öffnen')}
        desc={t('Sinnvoll für Wikis und Nachschlage-Vaults: Notizen öffnen sich zum Lesen, zum Schreiben wechselt man mit „Bearbeiten“ ({key}).', { key: hotkeyLabelNow('mode.toggle') })}
        checked={vault.readModeDefault}
        disabled={readOnly}
        onChange={(readModeDefault) => void save({ readModeDefault })}
      />
      {/* 2.26 (T5): stored in the vault (.vault/settings.json), so it travels with it. */}
      <ToggleSetting
        name={t('Als Kurs anzeigen')}
        desc={t('Der Vault öffnet sich als Kurs: Ordner sind Kapitel, Notizen Lektionen, jedes Mitglied hat seinen eigenen Fortschritt. Bearbeiten bleibt über „Bearbeiten“ möglich.')}
        checked={courseOn}
        disabled={readOnly}
        onChange={(enabled) =>
          void api.updateVaultSettings(vault.id, { course: { enabled } }).then(
            (next) => {
              store.getState().setVaultConfig(next, store.getState().typesVersion);
              refreshModules();
            },
            toastError,
          )
        }
      />
      <ToggleSetting
        name={t('In der Suche der Startseite ausblenden')}
        desc={t('Gilt für alle Mitglieder: Weder der Vault noch seine Inhalte erscheinen in der Suche auf der Startseite. In der Vault-Liste bleibt er sichtbar.')}
        checked={vault.hideFromSearch}
        disabled={readOnly}
        onChange={(hideFromSearch) => void save({ hideFromSearch })}
      />
      <SettingItem name={t('Deine Rolle')} desc={t('Besitzer: {name}', { name: vault.owner.displayName })}>
        <span className="badge accent">{VAULT_ROLE_LABELS[vault.role]}</span>
      </SettingItem>
    </div>
  );
}

function MembersTab({ onTransferred }: { onTransferred?: () => void } = {}) {
  const store = useWorkspaceStore();
  const vault = useWorkspace((s) => s.vault);
  const perms = useWorkspace((s) => s.perms);
  const me = useApp((s) => s.user)!;
  const [members, setMembers] = useState<VaultMemberDTO[]>([]);
  const [directory, setDirectory] = useState<UserSummary[]>([]);
  const [newUser, setNewUser] = useState('');
  const [newRole, setNewRole] = useState<MemberRole>('editor');

  useEffect(() => {
    api.members(vault.id).then(setMembers).catch(toastError);
    if (perms.share) api.userDirectory().then(setDirectory).catch(() => {});
  }, [vault.id, perms.share]);

  // Users who opted out of invitations are not offered at all. Group members can still be invited
  // directly (e.g. to give them a higher role).
  const candidates = directory.filter((u) => u.allowInvites !== false && !members.some((m) => m.user.id === u.id && !m.viaGroup));

  return (
    <div>
      {perms.share ? (
        <div className="section">
          <h3>{t('Benutzer einladen')}</h3>
          <div className="row wrap">
            <select className="input row-field wide" value={newUser} onChange={(e) => setNewUser(e.target.value)} aria-label={t('Benutzer')}>
              <option value="">{t('Benutzer wählen …')}</option>
              {candidates.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.displayName} (@{u.username})
                </option>
              ))}
            </select>
            <select className="input row-field" value={newRole} onChange={(e) => setNewRole(e.target.value as MemberRole)} aria-label={t('Rolle')}>
              {MEMBER_ROLES.map((r) => (
                <option key={r} value={r}>
                  {VAULT_ROLE_LABELS[r]}
                </option>
              ))}
            </select>
            <button
              className="btn primary"
              disabled={!newUser}
              onClick={async () => {
                try {
                  setMembers(await api.setMember(vault.id, newUser, newRole));
                  setNewUser('');
                  toast(t('Benutzer eingeladen'), 'success');
                } catch (e) {
                  toastError(e);
                }
              }}
            >
              <UserPlus size={15} /> {t('Einladen')}
            </button>
          </div>
          <p className="hint">{t('„Bearbeiten“ erlaubt Lesen und Schreiben, „Nur lesen“ verhindert jede Änderung. Rollen lassen sich jederzeit ändern – offene Verbindungen übernehmen sie sofort.')}</p>
        </div>
      ) : (
        perms.settings && <p className="hint">{t('Dir fehlt das Recht „Vaults teilen“. Wende dich an den Administrator.')}</p>
      )}
      <div className="section">
        <h3>{t('Mitglieder ({n})', { n: members.length })}</h3>
        {members.map((m) => {
          const changeRole = async (role: MemberRole | 'owner') => {
            if (role === 'owner') {
              const ok = await confirm({
                title: t('Besitz übertragen?'),
                message: t('{displayName} wird Besitzer von „{name}“ und erhält volle Kontrolle. Du bleibst als Bearbeiter Mitglied. Offene Freigabecodes werden widerrufen.', { displayName: m.user.displayName, name: vault.name }),
                okLabel: t('Besitz übertragen'),
                danger: true,
              });
              if (!ok) return setMembers([...members]);
            }
            try {
              setMembers(await api.setMember(vault.id, m.user.id, role));
              if (role === 'owner') {
                toast(t('{displayName} ist jetzt Besitzer', { displayName: m.user.displayName }), 'success');
                await api.vault(vault.id).then((r) => store.setState({ vault: r.vault, perms: r.permissions }), () => {});
                onTransferred?.();
              }
            } catch (err) {
              toastError(err);
              setMembers(await api.members(vault.id));
            }
          };
          return (
            <div key={m.user.id} className="list-item">
              <Avatar id={m.user.id} name={m.user.displayName} version={m.user.avatarVersion} />
              <div className="flex-fill">
                <div>
                  {m.user.displayName} {m.user.id === me.id && <span className="faint">{t('(du)')}</span>}
                </div>
                <div className="hint">
                  @{m.user.username}
                  {m.viaGroup && <> · {t('über Gruppe „{name}“', { name: m.viaGroup.name })}</>}
                </div>
              </div>
              {m.role === 'owner' || m.viaGroup || (!perms.share && !perms.settings) ? (
                <span className={`badge ${m.role === 'owner' ? 'accent' : ''}`}>{VAULT_ROLE_LABELS[m.role]}</span>
              ) : (
                <>
                  <select
                    className="input role-select"
                    value={m.role}
                    aria-label={t('Rolle von {displayName}', { displayName: m.user.displayName })}
                    onChange={(e) => void changeRole(e.target.value as MemberRole | 'owner')}
                  >
                    {(perms.share ? MEMBER_ROLES : [m.role as MemberRole]).map((r) => (
                      <option key={r} value={r}>
                        {VAULT_ROLE_LABELS[r]}
                      </option>
                    ))}
                    {perms.settings && <option value="owner">{VAULT_ROLE_LABELS.owner} {t('(übertragen)')}</option>}
                  </select>
                  {perms.share && (
                    <button
                      className="icon-btn"
                      title={t('Entfernen')}
                      aria-label={t('{displayName} entfernen', { displayName: m.user.displayName })}
                      onClick={async () => {
                        if (!(await confirm({ title: t('Mitglied entfernen?'), message: t('{displayName} verliert sofort den Zugriff auf diesen Vault.', { displayName: m.user.displayName }), okLabel: t('Entfernen'), danger: true }))) return;
                        try {
                          setMembers(await api.removeMember(vault.id, m.user.id));
                        } catch (err) {
                          toastError(err);
                        }
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function DangerTab({ onDone, standalone = false, onRemoved, onTransferred }: { onDone: () => void; standalone?: boolean; onRemoved?: () => void; onTransferred?: () => void }) {
  const vault = useWorkspace((s) => s.vault);
  const perms = useWorkspace((s) => s.perms);
  const me = useApp((s) => s.user)!;
  const [members, setMembers] = useState<VaultMemberDTO[]>([]);
  const [transferTo, setTransferTo] = useState('');
  useEffect(() => {
    if (perms.settings) api.members(vault.id).then(setMembers).catch(() => {});
  }, [vault.id, perms.settings]);

  if (vault.role !== 'owner' && !perms.settings) {
    return (
      <div className="danger-zone">
        <SettingsHeading>{t('Vault verlassen')}</SettingsHeading>
        <p className="muted">{t('Du verlierst den Zugriff auf „{name}“. Der Besitzer kann dich erneut einladen.', { name: vault.name })}</p>
        <button
          className="btn danger solid"
          onClick={async () => {
            if (!(await confirm({ title: t('Vault verlassen?'), message: t('Du verlässt „{name}“.', { name: vault.name }), okLabel: t('Verlassen'), danger: true }))) return;
            try {
              await api.removeMember(vault.id, me.id);
              onRemoved?.();
              onDone();
              if (!standalone) navigate({ name: 'home' });
            } catch (e) {
              toastError(e);
            }
          }}
        >
          <LogOut size={15} /> {t('Verlassen')}
        </button>
      </div>
    );
  }

  return (
    <div className="danger-stack">
      {perms.settings && members.length > 1 && (
        <div className="danger-zone">
          <SettingsHeading>{t('Besitz übertragen')}</SettingsHeading>
          <p className="muted">{t('Der neue Besitzer erhält volle Kontrolle. Du bleibst als Bearbeiter Mitglied.')}</p>
          <div className="row">
            <select className="input" value={transferTo} onChange={(e) => setTransferTo(e.target.value)} aria-label={t('Neuer Besitzer')}>
              <option value="">{t('Mitglied wählen …')}</option>
              {members
                .filter((m) => m.role !== 'owner')
                .map((m) => (
                  <option key={m.user.id} value={m.user.id}>
                    {m.user.displayName}
                  </option>
                ))}
            </select>
            <button
              className="btn"
              disabled={!transferTo}
              onClick={async () => {
                if (!(await confirm({ title: t('Besitz übertragen?'), message: t('Dieser Schritt kann nur vom neuen Besitzer rückgängig gemacht werden.'), okLabel: t('Übertragen'), danger: true }))) return;
                try {
                  await api.transferVault(vault.id, transferTo);
                  toast(t('Besitz übertragen'), 'success');
                  onTransferred?.();
                  onDone();
                  if (!standalone) navigate({ name: 'home' });
                } catch (e) {
                  toastError(e);
                }
              }}
            >
              {t('Übertragen')}
            </button>
          </div>
        </div>
      )}
      <div className="danger-zone">
        <SettingsHeading>{t('Vault löschen')}</SettingsHeading>
        <p className="muted">{t('Löscht „{name}“ mit allen Notizen, Anhängen und dem Versionsverlauf endgültig.', { name: vault.name })}</p>
        {!perms.delete && <p className="hint">{t('Dir fehlt das Recht „Vaults löschen“.')}</p>}
        <button
          className="btn danger solid"
          disabled={!perms.delete}
          onClick={async () => {
            if (!(await confirm({ title: t('Vault endgültig löschen?'), message: t('„{name}“ und alle Inhalte werden unwiderruflich gelöscht.', { name: vault.name }), okLabel: t('Endgültig löschen'), danger: true }))) return;
            try {
              await api.deleteVault(vault.id);
              toast(t('Vault gelöscht'), 'success');
              onRemoved?.();
              onDone();
              if (!standalone) navigate({ name: 'home' });
            } catch (e) {
              toastError(e);
            }
          }}
        >
          <Trash2 size={15} /> {t('Vault löschen')}
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* History & export                                                    */
/* ------------------------------------------------------------------ */

function HistoryDialog({ path, onClose }: { path: string; onClose: () => void }) {
  const vaultId = useWorkspace((s) => s.vault.id);
  const perms = useWorkspace((s) => s.perms);
  const [versions, setVersions] = useState<FileVersionDTO[] | null>(null);
  const [selected, setSelected] = useState<FileVersionDTO | null>(null);
  const [content, setContent] = useState<string>('');
  const [view, setView] = useState<'preview' | 'source' | 'changes'>('preview');
  // "Änderungen" (Q-75): the version against the current text or against the version before it.
  const [against, setAgainst] = useState<'current' | 'previous'>('current');
  const [other, setOther] = useState<string | null>(null);
  const previous = versions && selected ? (versions[versions.findIndex((v) => v.id === selected.id) + 1] ?? null) : null;

  useEffect(() => {
    if (view !== 'changes' || !selected) return;
    setOther(null);
    let live = true;
    const done = (text: string) => live && setOther(text);
    if (against === 'current') {
      // The open editor has the newest text (the server may lag a moment behind).
      const ed = editorViews.get(path);
      if (ed) done(ed.state.doc.toString());
      else api.readText(vaultId, path).then(done).catch(toastError);
    } else if (previous) api.version(vaultId, previous.id).then((r) => done(r.content)).catch(toastError);
    else done('');
    return () => {
      live = false;
    };
  }, [view, against, selected, previous?.id, vaultId, path]);
  const diff = useMemo(() => (view === 'changes' && other !== null ? (against === 'current' ? historyDiff(content, other) : historyDiff(other, content)) : null), [view, other, content, against]);

  useEffect(() => {
    api
      .history(vaultId, path)
      .then((v) => {
        setVersions(v);
        if (v[0]) setSelected(v[0]);
      })
      .catch(toastError);
  }, [vaultId, path]);
  // Only the answer for the version still chosen (arrow keys through the list).
  useEffect(() => (selected ? loadLatest(() => api.version(vaultId, selected.id), (r) => setContent(r.content), toastError) : undefined), [selected, vaultId]);

  return (
    // Phones: list and detail share one dialog height like "Gelöschte Dateien" – no scrolling of the dialog (Q-187).
    <Modal title={t('Versionsverlauf – {noteTitle}', { noteTitle: noteTitle(path) })} onClose={onClose} wide className={versions?.length !== 0 ? 'history-modal' : undefined} footer={<button className="btn primary" onClick={onClose}>{t('Fertig')}</button>}>
      <div className="modal-body split-dialog">
        <div className="split-list">
          {/* Loading like "Gelöschte Dateien" (Q-190). */}
          {versions === null && <EmptyState compact icon={<Loader2 size={20} className="spin" />} title={t('Lädt …')} />}
          {versions?.length === 0 && <EmptyState compact icon={<History size={20} />} title={t('Noch keine Versionen gespeichert.')} hint={t('Versionen entstehen automatisch beim Bearbeiten (spätestens alle 5 Minuten).')} />}
          {!!versions?.length && (
            <VersionListbox label={t('Versionen')} items={versions} selected={versions.findIndex((v) => v.id === selected?.id)} onSelect={(i) => setSelected(versions[i])} keyOf={(v) => v.id}>
              {(v) => (
                <div className="flex-fill">
                  <div>{new Date(v.createdAt).toLocaleString(locale())}</div>
                  <div className="hint">
                    {versionAuthor(v.author)} · {formatBytes(v.size)} · {relativeTime(v.createdAt)}
                  </div>
                </div>
              )}
            </VersionListbox>
          )}
        </div>
        <div className="split-detail">
          {selected && (
            <>
              <div className="row split-toolbar">
                <Segmented
                  label={t('Ansicht')}
                  value={view}
                  options={[
                    { value: 'preview', label: t('Vorschau') },
                    { value: 'source', label: t('Quelltext') },
                    { value: 'changes', label: t('Änderungen') },
                  ]}
                  onChange={(v) => setView(v as typeof view)}
                />
                <div className="spacer" />
                {/* Primary like in "Gelöschte Dateien"; it overwrites the current text, so it still asks (Q-190). */}
                {perms.write && (
                  <button
                    className="btn small primary"
                    aria-label={t('Wiederherstellen')}
                    title={t('Wiederherstellen')}
                    onClick={async () => {
                      if (!(await confirm({ title: t('Version wiederherstellen?'), message: t('Der aktuelle Inhalt wird vorher als Version gesichert.'), okLabel: t('Wiederherstellen') }))) return;
                      try {
                        await api.restoreVersion(vaultId, selected.id);
                        toast(t('Version wiederhergestellt'), 'success');
                        onClose();
                      } catch (e) {
                        toastError(e);
                      }
                    }}
                  >
                    {/* Phones: the symbol only, so the toolbar stays one line (T5-A). */}
                    <RotateCcw size={14} /> <span className="btn-label">{t('Wiederherstellen')}</span>
                  </button>
                )}
              </div>
              {view === 'preview' && <div className="diff-preview markdown-body" style={{ fontFamily: 'var(--font-text)', padding: 16 }} dangerouslySetInnerHTML={{ __html: renderMarkdown(content) }} />}
              {view === 'source' && <pre className="diff-preview">{content}</pre>}
              {view === 'changes' && <HistoryChanges diff={diff} against={against} onAgainst={setAgainst} hasPrevious={!!previous} />}
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** The "Änderungen" view of the version history: removed words struck through in red, added ones in green. */
function HistoryChanges({ diff, against, onAgainst, hasPrevious }: { diff: ReturnType<typeof historyDiff> | null; against: 'current' | 'previous'; onAgainst: (v: 'current' | 'previous') => void; hasPrevious: boolean }) {
  const caption = against === 'current' ? t('Diese Version → aktuelle Fassung') : hasPrevious ? t('Vorversion → diese Version') : t('Älteste Version: alles ist neu.');
  return (
    <>
      {/* Below the toolbar, so that one stays put when switching views (Q-185). */}
      <div className="row wrap history-diff-head">
        <Segmented
          label={t('Vergleichen mit')}
          value={against}
          options={[
            { value: 'current', label: t('Aktuelle Fassung') },
            { value: 'previous', label: t('Vorversion') },
          ]}
          onChange={(v) => onAgainst(v as typeof against)}
        />
        {diff && (
          <span className="hint history-diff-caption" title={caption}>
            {caption}
            {diff.changes > 0 ? ` · ${tn(diff.changes, '{n} Änderung', '{n} Änderungen')}` : ''}
          </span>
        )}
      </div>
      {!diff ? (
        <div className="diff-preview faint">{t('Lädt …')}</div>
      ) : diff.changes === 0 ? (
        <div className="diff-preview faint">{t('Keine Unterschiede.')}</div>
      ) : (
        <pre className="diff-preview history-diff" aria-label={t('Änderungen')}>
          {diff.parts.map((p, i) =>
            p.type === 'skip' ? (
              <span key={i} className="history-diff-skip">
                {tn(p.lines, '⋯ {n} unveränderte Zeile', '⋯ {n} unveränderte Zeilen')}
                {'\n'}
              </span>
            ) : p.type === 'same' ? (
              <span key={i}>{p.text}</span>
            ) : p.type === 'del' ? (
              <del key={i} className="history-diff-del">
                {p.text}
              </del>
            ) : (
              <ins key={i} className="history-diff-ins">
                {p.text}
              </ins>
            ),
          )}
        </pre>
      )}
    </>
  );
}

function ExportDialog({ path, onClose }: { path: string | null; onClose: () => void }) {
  return (
    <Modal title={path ? t('Exportieren – {noteTitle}', { noteTitle: noteTitle(path) }) : t('Vault exportieren')} onClose={onClose}>
      <div className="modal-body">
        <ExportOptions path={path} />
      </div>
    </Modal>
  );
}

function ExportOptions({ path }: { path: string | null }) {
  const vaultId = useWorkspace((s) => s.vault.id);
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, format: 'html' | 'pdf' | 'md' | 'zip-html' | 'zip-md') => {
    setBusy(key);
    try {
      await download(api.exportPath(vaultId, path ? { scope: 'page', path, format } : { scope: 'vault', format }));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };
  const options: [string, string, string, 'html' | 'pdf' | 'md' | 'zip-html' | 'zip-md'][] = path
    ? [
        ['pdf', 'PDF', 'Druckfertiges Dokument, Bilder eingebettet', 'pdf'],
        ['html', 'HTML', 'Einzelne Webseite, Bilder eingebettet', 'html'],
        ['md', 'Markdown', 'Originaldatei (.md)', 'md'],
      ]
    : [
        ['zip-html', t('Website (HTML, ZIP)'), t('Statische Seite pro Notiz inkl. Navigation und Anhängen'), 'zip-html'],
        ['pdf', 'PDF', t('Alle Notizen in einem Dokument'), 'pdf'],
        ['zip-md', t('Markdown (ZIP)'), t('Alle Dateien im Original – kompatibel mit Obsidian'), 'zip-md'],
      ];
  return (
    <div>
      {options.map(([key, label, hint, format]) => (
        <div key={key} className="list-item">
          <div className="flex-fill">
            <div>
              <strong>{label}</strong>
            </div>
            <div className="hint">{hint}</div>
          </div>
          <button className="btn" disabled={!!busy} onClick={() => run(key, format)}>
            <Download size={15} /> {busy === key ? t('Exportiere …') : t('Herunterladen')}
          </button>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Move dialog                                                         */
/* ------------------------------------------------------------------ */

/** `arg`: one path, or several (one per line) from the tree's multiple selection (2.19). */
function MoveDialog({ path: arg, onClose }: { path: string; onClose: () => void }) {
  const store = useWorkspaceStore();
  const entries = useWorkspace((s) => s.entries);
  const [q, setQ] = useState('');
  const paths = useMemo(() => arg.split('\n').filter(Boolean), [arg]);
  const path = paths[0] ?? '';
  const folders = useMemo(
    () =>
      ['', ...[...entries.values()].filter((e) => e.type === 'folder').map((e) => e.path)]
        // Not into one of them (or below); the folder they are in only for a single entry.
        .filter((f) => paths.every((p) => f !== p && !f.startsWith(p + '/')) && (paths.length > 1 || f !== path.slice(0, Math.max(0, path.lastIndexOf('/')))))
        .filter((f) => fuzzyScore(q, f || '/') >= 0)
        .sort((a, b) => a.localeCompare(b)),
    [entries, paths, path, q],
  );
  const pick = async (folder: string) => {
    onClose();
    if (paths.length > 1) await store.getState().moveMany(paths, folder);
    else await store.getState().move(path, folder);
  };
  const { sel, setSel, onKeyDown, listId, optionId, inputAria } = usePaletteKeys(folders, (f) => void pick(f));
  return (
    <Modal onClose={onClose} className="palette">
      <input autoFocus placeholder={paths.length > 1 ? tn(paths.length, '{n} Element verschieben nach …', '{n} Elemente verschieben nach …') : t('„{basename}“ verschieben nach …', { basename: basename(path) })} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKeyDown} aria-label={t('Zielordner')} {...inputAria} />
      <div className="palette-list" role="listbox" id={listId}>
        {folders.map((f, i) => (
          <div key={f || '/'} id={optionId(i)} role="option" aria-selected={i === sel} className={`palette-item ${i === sel ? 'selected' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => void pick(f)}>
            <FolderInput size={15} className="faint" /> {f || t('Vault-Hauptordner')}
          </div>
        ))}
        {folders.length === 0 && <div className="palette-empty">{t('Kein passender Ordner')}</div>}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Vault groups & share codes (owner)                                  */
/* ------------------------------------------------------------------ */

function VaultGroupsTab() {
  const vault = useWorkspace((s) => s.vault);
  const perms = useWorkspace((s) => s.perms);
  const [groups, setGroups] = useState<LinkedGroupDTO[]>([]);
  const [codes, setCodes] = useState<ShareCodeDTO[]>([]);
  const [role, setRole] = useState<MemberRole>('viewer');
  const [validHours, setValidHours] = useState(24);
  const [fresh, setFresh] = useState<ShareCodeDTO | null>(null);
  const owner = vault.role === 'owner';

  const load = () =>
    api
      .vaultGroups(vault.id)
      .then((r) => {
        setGroups(r.groups);
        setCodes(r.codes);
      })
      .catch(toastError);
  useEffect(() => {
    void load();
    // The admin links groups elsewhere – keep the list current while the tab is open.
    const timer = setInterval(() => void load(), 10_000);
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vault.id]);

  return (
    <div>
      <p className="muted" style={{ marginTop: 0 }}>
        {fillNodes(t('Über Benutzergruppen erhalten mehrere Benutzer gemeinsam Zugriff. Gruppen verwaltet der Server-Administrator. Damit er diesen Vault einer Gruppe hinzufügen kann, erstellst du einen {code} und gibst ihn an den Administrator weiter.'), { code: <strong>{t('Freigabecode')}</strong> })}
      </p>

      {perms.share && (
        <div className="section">
          <h3>{t('Freigabecode erstellen')}</h3>
          <div className="row wrap">
            <select className="input row-field" value={role} onChange={(e) => setRole(e.target.value as MemberRole)} aria-label={t('Zugriffsrecht')}>
              {MEMBER_ROLES.map((r) => (
                <option key={r} value={r}>
                  {VAULT_ROLE_LABELS[r]}
                </option>
              ))}
            </select>
            <select className="input row-field" value={validHours} onChange={(e) => setValidHours(Number(e.target.value))} aria-label={t('Gültigkeit')}>
              <option value={1}>{t('1 Stunde gültig')}</option>
              <option value={24}>{t('24 Stunden gültig')}</option>
              <option value={168}>{t('7 Tage gültig')}</option>
            </select>
            <button
              className="btn primary"
              onClick={async () => {
                try {
                  setFresh(await api.createShareCode(vault.id, role, validHours));
                  void load();
                } catch (e) {
                  toastError(e);
                }
              }}
            >
              <KeyRound size={15} /> {t('Code erstellen')}
            </button>
          </div>
          {fresh?.code && (
            <div className="share-code-box">
              <div className="hint">{t('Nur jetzt sichtbar – einmal verwendbar, gültig bis {time}:', { time: new Date(fresh.expiresAt).toLocaleString(locale()) })}</div>
              <div className="row">
                <code className="share-code" data-testid="share-code">
                  {fresh.code}
                </code>
                <button className="btn small" onClick={() => void copyText(fresh.code!).then(() => toast(t('Freigabecode kopiert'), 'success'))}>
                  <Copy size={14} /> {t('Kopieren')}
                </button>
              </div>
            </div>
          )}
          {codes.length > 0 && (
            <>
              <h3 style={{ marginTop: 16 }}>{t('Offene Freigabecodes')}</h3>
              {codes.map((c) => (
                <div key={c.id} className="list-item">
                  <KeyRound size={15} className="faint" />
                  <div className="flex-fill">
                    <div>
                      <code>{t('VSC-…-')}{c.hint}</code> · {VAULT_ROLE_LABELS[c.role]}
                    </div>
                    <div className="hint">
                      {t('erstellt {created} von {name} · läuft ab {expires}', { created: relativeTime(c.createdAt), name: c.createdBy, expires: relativeTime(c.expiresAt) })}
                    </div>
                  </div>
                  <button
                    className="btn small danger solid"
                    onClick={async () => {
                      await api.revokeShareCode(vault.id, c.id).catch(toastError);
                      if (fresh?.id === c.id) setFresh(null);
                      void load();
                    }}
                  >
                    {t('Widerrufen')}
                  </button>
                </div>
              ))}
            </>
          )}
        </div>
      )}
      {!perms.share && owner && <p className="hint">{t('Dir fehlt das Recht „Vaults teilen“, um Freigabecodes zu erstellen.')}</p>}

      <div className="section">
        <h3>{t('Verknüpfte Gruppen ({n})', { n: groups.length })}</h3>
        {groups.length === 0 && <EmptyState compact icon={<Users size={20} />} title={t('Dieser Vault ist mit keiner Gruppe verknüpft.')} />}
        {groups.map((g) => (
          <div key={g.id} className="list-item">
            <Users size={16} className="faint" />
            <div className="flex-fill">
              <div>{g.name}</div>
              <div className="hint">
                {g.memberCount} {t('Mitglied(er) · verknüpft')} {relativeTime(g.linkedAt)}
              </div>
            </div>
            {owner && perms.share ? (
              <select
                className="input role-select"
                value={g.role}
                aria-label={t('Rolle der Gruppe {name}', { name: g.name })}
                onChange={async (e) => {
                  await api.setVaultGroupRole(vault.id, g.id, e.target.value as MemberRole).catch(toastError);
                  void load();
                }}
              >
                {MEMBER_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {VAULT_ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            ) : (
              <span className="badge">{VAULT_ROLE_LABELS[g.role]}</span>
            )}
            {owner && (
              <button
                className="btn small danger solid"
                onClick={async () => {
                  if (!(await confirm({ title: t('Verknüpfung aufheben?'), message: t('Alle Mitglieder der Gruppe „{name}“ verlieren den Zugriff über diese Gruppe.', { name: g.name }), okLabel: t('Aufheben'), danger: true }))) return;
                  await api.unlinkVaultGroup(vault.id, g.id).catch(toastError);
                  void load();
                }}
              >
                {t('Aufheben')}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Deleted files: the vault trash and versions kept on the server      */
/* ------------------------------------------------------------------ */

export function DeletedFilesDialog({ onClose, standalone = false }: { onClose: () => void; standalone?: boolean }) {
  const store = useWorkspaceStore();
  const vaultId = useWorkspace((s) => s.vault.id);
  const perms = useWorkspace((s) => s.perms);
  const [rows, setRows] = useState<DeletedRow[] | null>(null);
  const [row, setRow] = useState<DeletedRow | null>(null);
  const [versions, setVersions] = useState<FileVersionDTO[]>([]);
  const [selected, setSelected] = useState<FileVersionDTO | null>(null);
  const [content, setContent] = useState('');

  useEffect(() => {
    // The trash needs write access (only writers can put something back); the history is readable for everyone.
    Promise.all([perms.write ? api.trash(vaultId) : Promise.resolve([]), api.deletedFiles(vaultId)]).then(([trash, history]) => {
      const list = deletedRows(trash, history);
      setRows(list);
      // The newest entry is chosen right away: preview and "Wiederherstellen" are there without a click (Q-87).
      setRow((current) => initialRow(list, current));
    }, toastError);
  }, [vaultId, perms.write]);
  // The versions of the selected note: of a history row, or the last state of a note in the trash (preview only).
  const versionOf = row?.kind === 'history' ? row.file.id : row?.kind === 'trash' && row.item.type === 'file' ? (row.item.versionIds[0] ?? null) : null;
  useEffect(() => {
    setVersions([]);
    setSelected(null);
    setContent('');
    if (versionOf === null) return;
    // Only the answers for the row still chosen (arrow keys through the list).
    return loadLatest(
      () => api.deletedFileVersions(vaultId, versionOf),
      (v) => {
        setVersions(v);
        setSelected(v[0] ?? null);
      },
      toastError,
    );
  }, [versionOf, vaultId]);
  useEffect(() => (selected ? loadLatest(() => api.version(vaultId, selected.id), (r) => setContent(r.content), toastError) : undefined), [selected, vaultId]);

  const restoreTrash = async (item: TrashItemDTO) => {
    try {
      const r = await api.restoreTrash(vaultId, item.name);
      toast(t('„{name}“ wiederhergestellt', { name: deletedName(item.path, item.type) }), 'success');
      onClose();
      if (standalone) {
        if (item.type === 'file' && isMarkdown(r.path)) store.getState().openFile(r.path);
        else void api.tree(vaultId).then((entries) => store.getState().setTree(entries), () => {});
      } else {
        // Notes open again; folders and attachments are shown in the file tree.
        setTimeout(() => (item.type === 'file' && isMarkdown(r.path) ? store.getState().openFile(r.path) : revealInTree(store, r.path)), 300);
      }
    } catch (e) {
      toastError(e);
    }
  };

  return (
    // Phones: the dialog has one height and does not scroll itself – only the list and the preview do (Q-87).
    <Modal title={t('Gelöschte Dateien')} onClose={onClose} wide className={rows?.length !== 0 ? 'deleted-files-modal' : undefined} footer={<button className="btn primary" onClick={onClose}>{t('Fertig')}</button>}>
      <div className="modal-body split-dialog deleted-files">
        <div className="split-list">
          {rows?.length === 0 && <EmptyState compact icon={<Trash2 size={20} />} title={t('Keine gelöschten Dateien.')} hint={t('Gelöschte Dateien und Ordner landen im Papierkorb des Vaults, Notizen zusätzlich im Versionsverlauf.')} />}
          {!!rows?.length && (
            <VersionListbox label={t('Gelöschte Dateien')} items={rows} selected={rows.findIndex((r) => r.key === row?.key)} onSelect={(i) => setRow(rows[i])} keyOf={(r) => r.key}>
              {(r) => (
                <>
                  {r.kind === 'trash' ? r.item.type === 'folder' ? <Folder size={15} className="faint" /> : <FileIcon size={15} className="faint" /> : <History size={15} className="faint" />}
                  <div className="flex-fill">
                    <div className="version-name">{r.kind === 'trash' ? deletedName(r.item.path, r.item.type) : noteTitle(r.file.path)}</div>
                    <div className="hint">{deletedHint(r, relativeTime)}</div>
                  </div>
                </>
              )}
            </VersionListbox>
          )}
        </div>
        {rows?.length !== 0 && (
          <div className="split-detail">
            {/* Loading: a loading state, not "Datei wählen" for a moment (the newest entry is chosen once loaded). */}
            {rows === null && <EmptyState compact icon={<Loader2 size={20} className="spin" />} title={t('Lädt …')} />}
            {rows !== null && !row && <EmptyState compact icon={<FileIcon size={20} />} title={t('Datei wählen')} />}
            {row?.kind === 'trash' && (
              <>
                <div className="row wrap split-toolbar">
                  <div className="hint flex-fill">
                    {t('Gelöscht {when} von {who}', { when: new Date(row.item.deletedAt).toLocaleString(locale()), who: versionAuthor(row.item.by) })}
                  </div>
                  {perms.write && (
                    <button className="btn small primary" onClick={() => void restoreTrash(row.item)}>
                      <RotateCcw size={14} /> {t('Wiederherstellen')}
                    </button>
                  )}
                </div>
                {row.item.type === 'folder' ? (
                  <EmptyState compact icon={<Folder size={20} />} title={tn(row.item.files, 'Ordner mit {n} Datei', 'Ordner mit {n} Dateien')} hint={t('Kommt mit allem Inhalt an seinen alten Ort „{path}“ zurück.', { path: row.item.path })} />
                ) : content ? (
                  <pre className="diff-preview">{content}</pre>
                ) : (
                  <EmptyState compact icon={<FileIcon size={20} />} title={deletedName(row.item.path, row.item.type)} hint={t('Kommt an seinen alten Ort „{path}“ zurück.', { path: row.item.path })} />
                )}
              </>
            )}
            {row?.kind === 'history' && (
              <>
                <div className="row wrap split-toolbar">
                  <select className="input small auto-width" aria-label={t('Version')} value={selected?.id ?? ''} onChange={(e) => setSelected(versions.find((v) => v.id === Number(e.target.value)) ?? null)}>
                    {versions.map((v) => (
                      <option key={v.id} value={v.id}>
                        {new Date(v.createdAt).toLocaleString(locale())} · {versionAuthor(v.author)}
                      </option>
                    ))}
                  </select>
                  <div className="spacer" />
                  {perms.write && selected && (
                    <button
                      className="btn small primary"
                      onClick={async () => {
                        try {
                          const r = await api.restoreVersion(vaultId, selected.id);
                          toast(t('Datei wiederhergestellt'), 'success');
                          onClose();
                          if (standalone) store.getState().openFile(r.path);
                          else setTimeout(() => store.getState().openFile(r.path), 300);
                        } catch (e) {
                          toastError(e);
                        }
                      }}
                    >
                      <RotateCcw size={14} /> {t('Wiederherstellen')}
                    </button>
                  )}
                </div>
                <pre className="diff-preview">{content}</pre>
              </>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Templates (vault settings → templates folder)                      */
/* ------------------------------------------------------------------ */

function TemplatePicker({ onClose }: { onClose: () => void }) {
  const store = useWorkspaceStore();
  const files = useWorkspace((s) => s.files);
  const folder = useWorkspace((s) => s.vaultSettings.templates.folder.replace(/^\/+|\/+$/g, ''));
  const [q, setQ] = useState('');
  const templates = useMemo(() => files.filter((f) => isMarkdown(f) && (folder ? f.startsWith(folder + '/') : true)), [files, folder]);
  const items = useMemo(() => templates.filter((t) => !q || fuzzyScore(q, noteTitle(t)) > 0).slice(0, 100), [templates, q]);
  const insert = async (tpl: string) => {
    onClose();
    const s = store.getState();
    const path = s.activePath();
    if (!path) return;
    // Only into a note this session may change (role, write protection, Q-12) – never report it as inserted.
    const readOnly = () => !store.getState().perms.write || store.getState().lockOf(path).write;
    if (readOnly()) return void toast(t('Die Notiz ist schreibgeschützt – Vorlage nicht eingefügt'), 'error');
    const text = await s.templateText(tpl, noteTitle(path));
    if (text === null) return;
    const view = editorViews.get(path);
    if (view && !s.isReadMode(path)) {
      if (view.state.readOnly || readOnly()) return void toast(t('Die Notiz ist schreibgeschützt – Vorlage nicht eingefügt'), 'error');
      // The template's properties merge into the note's frontmatter, the rest goes to the cursor (Q-35).
      view.dispatch(templateTransaction(view.state, text));
      view.focus();
    } else {
      // Reading view: through the live document (no read-then-write race with other editors).
      const id = s.entries.get(path)?.id;
      if (!id) return;
      const handle = s.sync.acquire(id);
      try {
        if (!(await whenSynced(handle))) return void toast(t('Notiz ist noch nicht geladen – bitte erneut versuchen.'), 'error');
        if (handle.readOnly || readOnly()) return void toast(t('Die Notiz ist schreibgeschützt – Vorlage nicht eingefügt'), 'error');
        const before = handle.text.toString();
        const end = endOfNote(before);
        const edits = planTemplateInsert(before, text, end, end.prefix);
        const after = applyEdits(before, edits);
        handle.text.doc!.transact(() => applyTextOps(handle.text, textDiffOps(before, after)));
      } finally {
        s.sync.release(id);
      }
    }
    toast(t('Vorlage „{noteTitle}“ eingefügt', { noteTitle: noteTitle(tpl) }), 'success');
  };
  const { sel, setSel, onKeyDown, listId, optionId, inputAria } = usePaletteKeys(items, (t) => void insert(t));
  return (
    <Modal onClose={onClose} className="palette">
      <input autoFocus placeholder={t('Vorlage suchen …')} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKeyDown} aria-label={t('Vorlage suchen')} {...inputAria} />
      <div className="palette-list" role="listbox" id={listId}>
        {items.map((t, i) => (
          <div key={t} id={optionId(i)} role="option" aria-selected={i === sel} className={`palette-item ${i === sel ? 'selected' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => void insert(t)}>
            <FileText size={15} /> <span>{noteTitle(t)}</span>
          </div>
        ))}
        {!templates.length && (
          <div className="palette-empty">
            {fillNodes(t('Keine Vorlagen im Ordner „{folder}“. Lege dort Notizen an – Platzhalter: {placeholders}.'), { folder: folder || '/', placeholders: '{{title}}, {{date}}, {{time}}' })}
          </div>
        )}
      </div>
    </Modal>
  );
}
