import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { ChevronRight, FileText, Folder, FolderOpen, Hash, ListTree, Lock, Table2 } from 'lucide-react';
import { t } from '@vault/shared';
import { EmptyState } from '../components/ui';
import { countFoldersDative, countNotes } from '../lib/counts';
import { isMac } from '../lib/util';
import { readUserItem, writeUserItem } from '../lib/user-storage';
import { NavButtons } from './NavButtons';
import { useWorkspace, useWorkspaceStore } from './store';
import { useVaultTree } from './tree-build';
import { linkMeta } from './link-suggest';
import { allFolders, indexRows, indexTree, type IndexHeading, type IndexRow } from './index-tree';

/*
 * Index view (2.21, variant "A · Gliederung"): the whole vault as a table of contents in a tab of its own, in the
 * file tree's order. Only open folders are rendered; a note's headings are loaded when it is unfolded.
 */

interface Prefs {
  expanded: string[];
  /** Notes whose headings are unfolded. */
  notes: string[];
  numbers: boolean;
  headings: boolean;
}

const prefsKey = (vaultId: string) => `vault.index.${vaultId}`;

function loadPrefs(vaultId: string): Prefs {
  try {
    const p = JSON.parse(readUserItem(prefsKey(vaultId)) ?? 'null') as Partial<Prefs> | null;
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    return {
      expanded: strings(p?.expanded),
      notes: strings(p?.notes),
      numbers: p?.numbers === true,
      headings: p?.headings !== false,
    };
  } catch {
    return { expanded: [], notes: [], numbers: false, headings: true };
  }
}

function savePrefs(vaultId: string, p: Prefs) {
  try {
    writeUserItem(prefsKey(vaultId), JSON.stringify(p));
  } catch {
    /* storage full or blocked: not kept */
  }
}

/** The name with the filter's match marked. */
function marked(name: string, hit: [number, number] | null): ReactNode {
  if (!hit) return name;
  return (
    <>
      {name.slice(0, hit[0])}
      <mark>{name.slice(hit[0], hit[1])}</mark>
      {name.slice(hit[1])}
    </>
  );
}

export function IndexView() {
  const store = useWorkspaceStore();
  const vaultId = useWorkspace((s) => s.vault.id);
  const vaultName = useWorkspace((s) => s.vault.name);
  const entries = useWorkspace((s) => s.entries);
  // Unlocking or locking changes which notes may show their headings.
  useWorkspace((s) => s.protections);
  const { tree } = useVaultTree();
  const index = useMemo(() => indexTree(tree), [tree]);

  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs(vaultId));
  const expanded = useMemo(() => new Set(prefs.expanded), [prefs.expanded]);
  const openNotes = useMemo(() => new Set(prefs.notes), [prefs.notes]);
  const [query, setQuery] = useState('');
  // Loaded headings per note, with the version (mtime|size) they belong to.
  const [headings, setHeadings] = useState<ReadonlyMap<string, { stamp: string; list: IndexHeading[] }>>(() => new Map());
  const loading = useRef(new Set<string>());
  const [cursor, setCursor] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);

  const update = (fn: (p: Prefs) => Prefs) =>
    setPrefs((p) => {
      const next = fn(p);
      savePrefs(vaultId, next);
      return next;
    });

  const locked = (path: string) => store.getState().lockOf(path).read;
  const stampOf = (path: string) => {
    const e = entries.get(path);
    return `${e?.mtime ?? ''}|${e?.size ?? ''}`;
  };

  // Headings of the unfolded notes: loaded once per note version (cached by the [[ suggestions' outline cache).
  useEffect(() => {
    if (!prefs.headings) return;
    let live = true;
    for (const path of openNotes) {
      if (!entries.has(path) || locked(path)) continue;
      const stamp = stampOf(path);
      if (headings.get(path)?.stamp === stamp || loading.current.has(path)) continue;
      loading.current.add(path);
      linkMeta
        .outline(vaultId, path, stamp)
        .then(
          (o) => live && setHeadings((m) => new Map(m).set(path, { stamp, list: o.headings.map((h) => ({ level: h.level, text: h.text })) })),
          () => live && setHeadings((m) => new Map(m).set(path, { stamp, list: [] })),
        )
        .finally(() => loading.current.delete(path));
    }
    return () => {
      live = false;
      loading.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openNotes, entries, prefs.headings, vaultId]);

  const rows = useMemo(
    () =>
      indexRows(index.roots, {
        expanded,
        openNotes,
        showHeadings: prefs.headings,
        query,
        headings: (p) => headings.get(p)?.list,
        locked,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [index, expanded, openNotes, prefs.headings, query, headings, store.getState().protections],
  );
  const folders = useMemo(() => allFolders(index.roots), [index]);
  const allOpen = folders.length > 0 && folders.every((f) => expanded.has(f));
  const stop = cursor && rows.some((r) => r.key === cursor) ? cursor : (rows[0]?.key ?? null);

  const toggleFolder = (path: string, open?: boolean) =>
    update((p) => {
      const has = p.expanded.includes(path);
      const want = open ?? !has;
      if (want === has) return p;
      return { ...p, expanded: want ? [...p.expanded, path] : p.expanded.filter((x) => x !== path) };
    });
  const toggleNote = (path: string, open?: boolean) =>
    update((p) => {
      const has = p.notes.includes(path);
      const want = open ?? !has;
      if (want === has) return p;
      return { ...p, notes: want ? [...p.notes, path] : p.notes.filter((x) => x !== path) };
    });
  const toggleRow = (r: IndexRow, open?: boolean) => {
    if (r.kind === 'folder') toggleFolder(r.path, open);
    else if (r.kind === 'note' && r.expandable) toggleNote(r.path, open);
  };
  const activate = (r: IndexRow, newTab: boolean) => {
    const st = store.getState();
    if (r.kind === 'folder') toggleFolder(r.path);
    else if (r.kind === 'heading') st.openFile(r.path, { newTab, heading: r.heading });
    else if (r.kind === 'note' || r.kind === 'base') st.openFile(r.path, { newTab });
  };
  const toggleAll = () => {
    if (allOpen) update((p) => ({ ...p, expanded: [], notes: [] }));
    else update((p) => ({ ...p, expanded: folders }));
  };

  const focusRow = (key: string | undefined) => {
    if (!key) return;
    setCursor(key);
    body.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const key = (e.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key;
    const i = rows.findIndex((r) => r.key === key);
    if (i < 0) return;
    const row = rows[i]!;
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    const mod = isMac() ? e.metaKey : e.ctrlKey;
    let handled = true;
    if (plain && e.key === 'ArrowDown') focusRow(rows[i + 1]?.key);
    else if (plain && e.key === 'ArrowUp') focusRow(rows[i - 1]?.key);
    else if (plain && e.key === 'Home') focusRow(rows[0]?.key);
    else if (plain && e.key === 'End') focusRow(rows[rows.length - 1]?.key);
    else if (plain && e.key === 'ArrowRight') {
      if (row.expandable && !row.open) toggleRow(row, true);
      else if (row.open && rows[i + 1] && rows[i + 1]!.level > row.level) focusRow(rows[i + 1]!.key);
    } else if (plain && e.key === 'ArrowLeft') {
      if (row.expandable && row.open) toggleRow(row, false);
      else for (let j = i - 1; j >= 0; j--) if (rows[j]!.level < row.level) return void (e.preventDefault(), focusRow(rows[j]!.key));
    } else if (e.key === 'Enter' && !e.altKey && !e.shiftKey) activate(row, mod);
    else if (plain && e.key === ' ') activate(row, false);
    else handled = false;
    if (handled) e.preventDefault();
  };

  const onRowClick = (r: IndexRow, e: MouseEvent) => {
    setCursor(r.key);
    activate(r, e.metaKey || e.ctrlKey);
  };

  const sub = index.folders
    ? t('{vault} · {notes} in {folders}', { vault: vaultName, notes: countNotes(index.notes), folders: countFoldersDative(index.folders) })
    : t('{vault} · {notes}', { vault: vaultName, notes: countNotes(index.notes) });

  return (
    <div className="index-view" ref={body}>
      <div className="index-head">
        <NavButtons />
        <div className="index-titles">
          <h3>{t('Index')}</h3>
          <div className="index-sub faint">{sub}</div>
        </div>
      </div>
      <div className="index-bar">
        <input
          className="input small index-filter"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && rows.length) {
              e.preventDefault();
              focusRow(rows[0]!.key);
            }
          }}
          placeholder={t('Filtern …')}
          aria-label={t('Index filtern')}
        />
        <label className="checkbox">
          <input type="checkbox" checked={prefs.numbers} onChange={(e) => update((p) => ({ ...p, numbers: e.target.checked }))} />
          {t('Nummerieren')}
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={prefs.headings} onChange={(e) => update((p) => ({ ...p, headings: e.target.checked }))} />
          {t('Überschriften')}
        </label>
        <span className="index-bar-gap" />
        <button className="btn small" onClick={toggleAll} disabled={!folders.length}>
          {allOpen ? t('Alle zuklappen') : t('Alle aufklappen')}
        </button>
      </div>
      {index.roots.length === 0 ? (
        <EmptyState compact icon={<ListTree size={22} />} title={t('Noch keine Notizen')} />
      ) : rows.length === 0 ? (
        <EmptyState compact title={t('Keine Treffer')} />
      ) : (
        <div className="index-tree" role="tree" aria-label={t('Index')} onKeyDown={onKeyDown}>
          {rows.map((r) => {
            const heading = r.kind === 'heading' || r.kind === 'empty';
            return (
              <div
                key={r.key}
                role="treeitem"
                aria-level={r.level}
                aria-expanded={r.expandable ? r.open : undefined}
                data-key={r.key}
                data-path={r.path}
                tabIndex={r.key === stop ? 0 : -1}
                className={`index-row ${r.kind}`}
                style={{ paddingLeft: 6 + (r.level - 1) * 18 }}
                onFocus={() => setCursor(r.key)}
                onClick={r.kind === 'empty' ? undefined : (e) => onRowClick(r, e)}
                onAuxClick={(e) => {
                  if (e.button !== 1 || r.kind === 'folder' || r.kind === 'empty') return;
                  e.preventDefault();
                  activate(r, true);
                }}
              >
                <span
                  className="index-twisty"
                  aria-hidden
                  onClick={
                    r.expandable
                      ? (e) => {
                          e.stopPropagation();
                          setCursor(r.key);
                          toggleRow(r);
                        }
                      : undefined
                  }
                >
                  {r.expandable && <ChevronRight size={14} className={`tree-chevron ${r.open ? 'open' : ''}`} />}
                </span>
                {prefs.numbers && r.number && <span className="index-num">{r.number}</span>}
                {r.kind === 'folder' ? (
                  r.open ? <FolderOpen size={15} aria-hidden /> : <Folder size={15} aria-hidden />
                ) : r.kind === 'note' ? (
                  <FileText size={15} aria-hidden />
                ) : r.kind === 'base' ? (
                  <Table2 size={15} aria-hidden />
                ) : r.kind === 'heading' ? (
                  <Hash size={13} aria-hidden />
                ) : null}
                <span className="index-name">{r.kind === 'empty' ? t('Keine Überschriften') : marked(r.name, r.hit)}</span>
                {!heading && r.kind === 'note' && locked(r.path) && <Lock size={12} className="faint" aria-label={t('Kennwortgeschützt')} />}
                {r.kind === 'folder' && <span className="index-count">{countNotes(r.notes ?? 0)}</span>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
