import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { vaultStatLabel } from './word-stats';
import { ArrowDownLeft, ArrowUpRight, BarChart3, Check, ChevronDown, ChevronRight, Crown, ExternalLink, FileText, FileWarning, Hash, Info, ListTree, Lock, PanelRightClose, Sparkles, UserMinus, UserCog, Users } from 'lucide-react';
import { addTag, extractMetadata, frontmatterTags, removeTag } from '@vault/markdown';
import { MEMBER_ROLES, VAULT_ROLE_LABELS, isMarkdown, noteTitle, type LinkInfo, type MemberRole, type TagInfo, type TreeEntry, type UnlinkedMentionsDTO, locale, t as tr, tn } from '@vault/shared';
import { api } from '../lib/connection';
import { toast, toastError, useApp } from '../lib/store';
import { Avatar, confirm, openMenu, type MenuEntry } from '../components/ui';
import { stepIndex } from '../lib/a11y';
import { readUserItem, writeUserItem } from '../lib/user-storage';
import { SimilarNotesPanel } from './SimilarNotes';
import { fetchVaultTags, useWorkspace, useWorkspaceStore } from './store';
import { InlineRename } from './InlineRename';
import { ChipList, editFrontmatter } from './Properties';
import { useSettings } from '../lib/settings';
import { jumpFromSnippet } from '../lib/search-jump';

/** Backlinks after an edit: once typing has paused this long. */
export const LINKS_REFRESH_MS = 2000;

/** Changes elsewhere that go on and on (someone typing in another note): reloaded at least this often (B-5, K2). */
export const LINKS_MAX_WAIT_MS = 5000;

/**
 * Wait before reloading after a change: the pause of `LINKS_REFRESH_MS` – but no later than `LINKS_MAX_WAIT_MS` after
 * the first change from elsewhere still waiting (`since`, null when only the open note changed).
 */
export function linksRefreshDelay(since: number | null, now: number): number {
  return since === null ? LINKS_REFRESH_MS : Math.min(LINKS_REFRESH_MS, Math.max(0, since + LINKS_MAX_WAIT_MS - now));
}

/**
 * A tree entry as a number (mtime, size, read lock and the whole path): a rename keeps the mtime and may keep the
 * length, so every character counts. Cheap enough – it runs once per tree (`treeSum`).
 */
function entryHash(e: TreeEntry): number {
  const p = e.path;
  const m = e.mtime ?? 0;
  let h = Math.imul((m | 0) ^ ((m / 4294967296) | 0), 0x9e3779b1);
  h = Math.imul(h ^ ((e.size ?? 0) | 0), 0x85ebca6b);
  let ph = p.length;
  for (let i = 0; i < p.length; i++) ph = Math.imul(ph ^ p.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ ph, 0xc2b2ae35);
  if (e.protection?.lockRead) h ^= 0x5bd1e995;
  return h ^ (h >>> 15);
}

/** The sum over a tree's files, once per tree object (the store builds a new map on every change). */
type Tree = ReadonlyMap<string, TreeEntry> | readonly TreeEntry[];
const treeSums = new WeakMap<Tree, { n: number; sum: number }>();
function treeSum(entries: Tree): { n: number; sum: number } {
  const hit = treeSums.get(entries);
  if (hit) return hit;
  let sum = 0;
  let n = 0;
  for (const e of entries instanceof Map ? entries.values() : (entries as readonly TreeEntry[])) {
    if (e.type !== 'file') continue;
    n++;
    sum = (sum + entryHash(e)) | 0;
  }
  const out = { n, sum };
  treeSums.set(entries, out);
  return out;
}

/**
 * A fingerprint of the files that may link to the open note – every file but that note (mtime, size, read lock, the
 * path's shape) – from the tree, which follows every save, new file, rename and deletion, also those of others and
 * outside the app (2.19.1, B-5). Order-independent (a sum of the entries' hashes), computed once per tree (K1: the
 * details and the local graph share it; the open note is taken out of the sum). The open note is left out: its own
 * edits reach the panel through `contentVersion` once typing pauses, its saves must not reload anything.
 */
export function linkSourcesSignature(entries: Tree, except: string | null): string {
  let { n, sum } = treeSum(entries);
  const own = except === null ? undefined : entries instanceof Map ? entries.get(except) : (entries as readonly TreeEntry[]).find((e) => e.path === except);
  if (own?.type === 'file') {
    n--;
    sum = (sum - entryHash(own)) | 0;
  }
  return `${n}:${sum >>> 0}`;
}

/** The fingerprint above for the open note, recomputed only when the tree changes. */
function useLinkSources(path: string | null): string {
  const entries = useWorkspace((s) => s.entries);
  return useMemo(() => linkSourcesSignature(entries, path), [entries, path]);
}
import { readingMinutes } from '@vault/markdown';
import type { VaultStatsDTO } from '@vault/shared';

/** 2.20: the local graph moved into the graph view (tab ":graph", mode "Lokal"); a stored 'graph' tab falls back to details. */
export type RightTabId = 'details' | 'similar';

/**
 * The tabs of the right panel (2.19), in order: icon tabs in the header like Obsidian's sidebar. Another tab (e.g.
 * "Ähnliche Notizen", K4) is one more entry here and one more case in `RightPanel`'s body.
 */
export const RIGHT_TABS: { id: RightTabId; label: () => string; icon: ReactNode }[] = [
  { id: 'details', label: () => tr('Details'), icon: <Info size={16} /> },
  // 2.19, K4: notes similar in meaning (embeddings).
  { id: 'similar', label: () => tr('Ähnliche Notizen'), icon: <Sparkles size={16} /> },
];

const RIGHT_TAB_KEY = 'vault.right.tab';

/** The tab last open (per user, like the other panel states). */
export function readRightTab(): RightTabId {
  const v = readUserItem(RIGHT_TAB_KEY);
  return RIGHT_TABS.some((t) => t.id === v) ? (v as RightTabId) : 'details';
}

export function RightPanel() {
  const store = useWorkspaceStore();
  const path = useWorkspace((s) => s.tabs[s.active]?.path ?? null);
  const fileId = useWorkspace((s) => (path ? s.entries.get(path)?.id : undefined));
  const vaultId = useWorkspace((s) => s.vault.id);
  const contentVersion = useWorkspace((s) => s.contentVersion);
  const sync = useWorkspace((s) => s.sync);
  const showStats = useSettings((s) => s.settings.wordStats.vaultPanel);
  const setRight = useWorkspace((s) => s.setRight);
  // `key`: the vault and note the links belong to (a late answer for the previous note is no answer for this one).
  const [links, setLinks] = useState<{ key: string; backlinks: LinkInfo[]; outgoing: (LinkInfo & { resolved: boolean })[] } | null>(null);
  // null until the first answer (the sections below wait for it, BV-06b).
  const [tags, setTags] = useState<TagInfo[] | null>(null);
  // The backlinks request of this note (key as above) failed: the sections below do not wait for it.
  const [linksFailed, setLinksFailed] = useState<string | null>(null);
  const me = useApp((s) => s.user);
  const perms = useWorkspace((s) => s.perms);
  const vault = useWorkspace((s) => s.vault);
  const [tab, setTabState] = useState<RightTabId>(readRightTab);
  const setTab = (id: RightTabId) => {
    setTabState(id);
    writeUserItem(RIGHT_TAB_KEY, id);
  };
  const tabsRef = useRef<HTMLDivElement>(null);
  // Tablist keyboard model: one tab stop, the arrow keys move and open (automatic activation).
  const onTabKey = (e: React.KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const next = stepIndex(RIGHT_TABS.findIndex((t) => t.id === tab), e.key, RIGHT_TABS.length, 'horizontal');
    if (next === null) return;
    e.preventDefault();
    setTab(RIGHT_TABS[next].id);
    tabsRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };

  /** Quick actions for a user in the "Online" list: jump to their note; for the owner also role / remove / transfer. */
  async function userMenu(e: React.MouseEvent, u: { userId: string; name: string; file: string | null }) {
    e.preventDefault();
    const pos = { clientX: e.clientX, clientY: e.clientY };
    const items: MenuEntry[] = [u.file ? { label: tr('Zu „{noteTitle}“ springen', { noteTitle: noteTitle(u.file) }), icon: <FileText size={15} />, onClick: () => store.getState().openFile(u.file!) } : null];
    const manage = (perms.share || perms.settings) && u.userId !== me?.id;
    if (manage) {
      const member = await api
        .members(vaultId)
        .then((list) => list.find((m) => m.user.id === u.userId))
        .catch(() => undefined);
      if (member && member.role !== 'owner') {
        const viaGroup = member.viaGroup ? tr('über Gruppe „{name}“', { name: member.viaGroup.name }) : undefined;
        const setRole = async (role: MemberRole | 'owner') => {
          if (role === 'owner') {
            const ok = await confirm({
              title: tr('Besitz übertragen?'),
              message: tr('{name} wird Besitzer von „{name2}“ und erhält volle Kontrolle. Du bleibst als Bearbeiter Mitglied. Offene Freigabecodes werden widerrufen.', { name: u.name, name2: vault.name }),
              okLabel: tr('Besitz übertragen'),
              danger: true,
            });
            if (!ok) return;
          }
          try {
            await api.setMember(vaultId, u.userId, role);
            toast(role === 'owner' ? tr('{name} ist jetzt Besitzer', { name: u.name }) : `${u.name}: ${VAULT_ROLE_LABELS[role]}`, 'success');
          } catch (err) {
            toastError(err);
          }
        };
        items.push(
          'separator',
          {
            label: tr('Rolle'),
            icon: <UserCog size={15} />,
            disabled: !!viaGroup,
            hint: viaGroup,
            items: MEMBER_ROLES.map((r) => ({
              label: VAULT_ROLE_LABELS[r],
              icon: member.role === r ? <Check size={15} /> : <span style={{ width: 15 }} />,
              disabled: member.role === r,
              onClick: () => void setRole(r),
            })),
          },
          perms.settings && { label: tr('Besitz übertragen …'), icon: <Crown size={15} />, disabled: !!viaGroup, onClick: () => void setRole('owner') },
          {
            label: tr('Aus Vault entfernen'),
            icon: <UserMinus size={15} />,
            danger: true,
            disabled: !!viaGroup,
            hint: viaGroup && tr('in den Gruppen-Einstellungen'),
            onClick: async () => {
              if (!(await confirm({ title: tr('Aus Vault entfernen?'), message: tr('{name} verliert sofort den Zugriff auf „{name2}“.', { name: u.name, name2: vault.name }), okLabel: tr('Entfernen'), danger: true }))) return;
              await api.removeMember(vaultId, u.userId).then(() => toast(`${u.name} wurde entfernt`, 'success')).catch(toastError);
            },
          },
        );
      }
    }
    if (items.some(Boolean)) openMenu(pos, items);
  }
  const linkMenu = (e: React.MouseEvent, target: string) =>
    openMenu(e, [
      { label: tr('Öffnen'), icon: <ArrowUpRight size={15} />, onClick: () => store.getState().openFile(target) },
      { label: tr('In neuem Tab öffnen'), icon: <ExternalLink size={15} />, onClick: () => store.getState().openFile(target, { newTab: true }) },
    ]);

  // Backlinks are computed on the server (index); refresh when the note or content changes – a new note soon, edits
  // only once typing pauses (the places read the texts of the sources, Q-73).
  const linksFor = useRef<string | null>(null);
  // Also when another note is saved, created, renamed or deleted (B-5: a new link from elsewhere showed only after
  // switching tabs or notes).
  const sources = useLinkSources(path);
  // Changes elsewhere: reloaded at least every LINKS_MAX_WAIT_MS, also while someone keeps typing there (K2).
  const linksSources = useRef<{ sources: string; since: number | null }>({ sources, since: null });
  useEffect(() => {
    // Only while the details are shown (the other tabs do not list them).
    if (!path || !isMarkdown(path) || tab !== 'details') {
      setLinks(null);
      linksFor.current = null;
      linksSources.current = { sources, since: null };
      return;
    }
    const same = linksFor.current === `${vaultId}\0${path}`;
    const w = linksSources.current;
    if (!same) linksSources.current = { sources, since: null };
    else if (w.sources !== sources) linksSources.current = { sources, since: w.since ?? Date.now() };
    const delay = same ? linksRefreshDelay(linksSources.current.since, Date.now()) : 300;
    const key = `${vaultId}\0${path}`;
    linksFor.current = key;
    const t = setTimeout(() => {
      linksSources.current.since = null;
      api.links(vaultId, path).then(
        (r) => {
          // Switched on meanwhile: the answer of the previous note stays out.
          if (linksFor.current !== key) return;
          setLinks({ key, ...r });
          setLinksFailed(null);
        },
        () => {
          if (linksFor.current !== key) return;
          setLinks(null);
          setLinksFailed(key);
        },
      );
    }, delay);
    return () => clearTimeout(t);
  }, [vaultId, path, contentVersion, tab, sources]);

  useEffect(() => {
    const t = setTimeout(() => fetchVaultTags(vaultId, contentVersion).then(setTags).catch(() => setTags((cur) => cur ?? [])), 500);
    return () => clearTimeout(t);
  }, [vaultId, contentVersion]);

  const presence = useSyncExternalStore(
    (cb) => sync.subscribe(cb),
    () => JSON.stringify(sync.presence()),
  );
  const users = useMemo(() => {
    const list = JSON.parse(presence) as ReturnType<typeof sync.presence>;
    const byUser = new Map<string, (typeof list)[number]>();
    for (const u of list) if (!byUser.has(u.userId) || u.file) byUser.set(u.userId, u);
    return [...byUser.values()];
  }, [presence]);

  const live = fileId ? sync.liveText(fileId) : null;
  // Read once per text for headings and tags (Q-206: twice over a long note took ~180 ms after every typing pause).
  const meta = useMemo(() => (live !== null && path && isMarkdown(path) ? extractMetadata(live) : null), [live, path, contentVersion]);
  const headings = meta?.headings ?? [];
  // Tags of the open note: frontmatter tags are editable here, inline #tags are shown for reference.
  const noteTags = useMemo(() => {
    if (live === null || !meta) return null;
    const fm = frontmatterTags(live);
    const lower = new Set(fm.map((t) => t.toLowerCase()));
    return { fm, inline: meta.tags.filter((t) => !lower.has(t.toLowerCase())) };
  }, [live, meta]);
  const editTags = (tag: string, add: boolean) => {
    if (!fileId || !path) return;
    const handle = sync.acquire(fileId);
    try {
      // Normally the note is open and synced; otherwise go through the server.
      if (handle.synced) editFrontmatter(handle.text, (d) => (add ? addTag(d, tag) : removeTag(d, tag)));
      else api.patchProperties(vaultId, path, { [add ? '+tags' : '-tags']: tag }).catch(toastError);
    } finally {
      sync.release(fileId);
    }
    store.getState().bumpContent();
  };

  // The sections below the links appear once the links of a note are known (BV-06b): coming later, backlinks and
  // outgoing links pushed the outline, the tags and the statistics down (126–201 px). Each part comes in order, at the
  // bottom; "Alle Tags" waits likewise before the statistics.
  const noteKey = `${vaultId}\0${path ?? ''}`;
  const noteLinks = links?.key === noteKey ? links : null;
  const below = noteLinks !== null || linksFailed === noteKey || !path || !isMarkdown(path) || tab !== 'details';
  // Switching notes (Restbefund 2.25.1): the previous note's sections stay as they are (inert) until the links of the
  // new note are known, then all of them are replaced at once by new elements (`key`) – the old links no longer stand
  // above the new outline and jump when the answer comes; replaced elements do not move (0 px layout shift).
  const shown = useRef<{ key: string; body: ReactNode } | null>(null);

  return (
    <>
      <div className="sidebar-header right-header">
        <div className="right-tabs" role="tablist" aria-label={tr('Seitenleiste rechts')} ref={tabsRef} onKeyDown={onTabKey}>
          {RIGHT_TABS.map((t) => {
            const on = t.id === tab;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`right-tab-${t.id}`}
                aria-selected={on}
                aria-controls="right-tabpanel"
                tabIndex={on ? 0 : -1}
                className={`icon-btn${on ? ' active' : ''}`}
                title={t.label()}
                aria-label={t.label()}
                onClick={() => setTab(t.id)}
              >
                {t.icon}
              </button>
            );
          })}
        </div>
        {/* Details: the note's name (rename in place); other tabs: their name. */}
        {tab === 'details' ? (
          <div className="vault-name file-title">{path ? <InlineRename key={path} path={path} className="file-title-text" /> : <span className="file-title-text">{tr('Details')}</span>}</div>
        ) : (
          <div className="vault-name file-title"><span className="file-title-text">{RIGHT_TABS.find((t) => t.id === tab)!.label()}</span></div>
        )}
        {/* Desktop: the toggle in the tab bar opens/closes the panel. On phones the panel is an overlay covering it. */}
        <button className="icon-btn mobile-only" onClick={() => setRight(false)} aria-label={tr('Seitenleiste schließen')}>
          <PanelRightClose size={17} />
        </button>
      </div>
      {tab === 'similar' && (
        <div className="sidebar-body" role="tabpanel" id="right-tabpanel" aria-labelledby="right-tab-similar">
          <SimilarNotesPanel path={path} />
        </div>
      )}
      {tab === 'details' && (
      <div className="sidebar-body" role="tabpanel" id="right-tabpanel" aria-labelledby="right-tab-details">
        <div className="panel-section">
          <h4>
            <Users size={12} /> {tr('Online ({n})', { n: users.length })}
          </h4>
          {users.map((u) => (
            <button type="button" key={u.clientId} className="panel-link" aria-haspopup="menu" onClick={(e) => void userMenu(e, u)} onContextMenu={(e) => void userMenu(e, u)} title={tr('Aktionen für {name}', { name: u.name })}>
              <Avatar id={u.userId} name={u.name} version={u.avatarVersion} size={20} />
              <span>{u.name}</span>
              {u.file && <span className="count online-file">{noteTitle(u.file)}</span>}
            </button>
          ))}
        </div>

        {(() => {
          let key = noteKey;
          let body: ReactNode = null;
          if (below) {
            body = (
              <>
              {noteLinks && (
                <>
                  <div className="panel-section">
                    <h4>
                      <ArrowDownLeft size={12} /> {tr('Backlinks ({n})', { n: noteLinks.backlinks.length })}
                    </h4>
                    {noteLinks.backlinks.length === 0 && <div className="faint" style={{ padding: '0 8px', fontSize: 12 }}>{tr('Keine Verweise auf diese Notiz')}</div>}
                    {noteLinks.backlinks.map((b) => (
                      <div key={b.path} className="backlink">
                        <button
                          type="button"
                          className="panel-link"
                          data-preview-path={b.path}
                          onClick={(e) => store.getState().openFile(b.path, { newTab: e.metaKey || e.ctrlKey })}
                          onContextMenu={(e) => linkMenu(e, b.path)}
                          title={b.path}
                        >
                          {b.title}
                          <span className="count">{b.count}</span>
                        </button>
                        {/* The lines with the link, like Obsidian (Q-73): a click jumps to the place. */}
                        {b.places?.map((p, i) => (
                          <button
                            type="button"
                            key={i}
                            className="backlink-place snippet"
                            onClick={(e) => store.getState().openFile(b.path, { newTab: e.metaKey || e.ctrlKey, find: jumpFromSnippet(p.snippet) ?? undefined })}
                            onContextMenu={(e) => linkMenu(e, b.path)}
                            dangerouslySetInnerHTML={{ __html: p.snippet }}
                          />
                        ))}
                      </div>
                    ))}
                  </div>
                  {path && <UnlinkedMentions key={`${vaultId}\0${path}`} path={path} />}
                  <div className="panel-section">
                    <h4>
                      <ArrowUpRight size={12} /> {tr('Ausgehende Links ({n})', { n: noteLinks.outgoing.length })}
                    </h4>
                    {noteLinks.outgoing.map((o) => (
                      <button
                        type="button"
                        key={o.path}
                        className="panel-link"
                        data-preview-path={o.resolved ? o.path : undefined}
                        style={o.resolved ? undefined : { opacity: 0.6 }}
                        title={o.resolved ? o.path : tr('Noch nicht erstellt – klicken zum Anlegen')}
                        onClick={() => store.getState().followLink(o.resolved ? o.path : o.title, { from: path ?? undefined })}
                        onContextMenu={(e) => o.resolved && linkMenu(e, o.path)}
                      >
                        {o.title}
                        <span className="count">{o.count}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}

              {headings.length > 0 && (
                <div className="panel-section">
                  <h4>
                    <ListTree size={12} /> {tr('Gliederung')}
                  </h4>
                  {headings.map((h, i) => (
                    <button type="button" key={i} className="outline-item" style={{ paddingLeft: 8 + (h.level - 1) * 12 }} onClick={() => path && store.getState().openFile(path, { heading: h.text })}>
                      {h.text}
                    </button>
                  ))}
                </div>
              )}

              {noteTags && (
                <div className="panel-section">
                  <h4>
                    <Hash size={12} /> {tr('Tags dieser Notiz')}
                  </h4>
                  <div className="right-tags">
                    <ChipList
                      name={tr('Notiz')}
                      items={noteTags.fm}
                      tags
                      readOnly={!perms.write}
                      suggestions={(tags ?? []).map((t) => t.tag)}
                      onAdd={(t) => editTags(t, true)}
                      onRemove={(t) => editTags(t, false)}
                    />
                    {noteTags.inline.map((t) => (
                      <button key={t} className="tag-chip" title={tr('Im Text der Notiz – dort bearbeiten')} onClick={() => store.getState().setModal('search', `tag:${t}`)}>
                        #{t} <span className="faint">{tr('im Text')}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {tags && tags.length > 0 && (
                <div className="panel-section">
                  <h4>
                    <Hash size={12} /> {tr('Alle Tags')}
                  </h4>
                  <div className="tag-cloud">
                    {tags!.map((t) => (
                      <button key={t.tag} className="tag-chip" onClick={() => store.getState().setModal('search', `tag:${t.tag}`)}>
                        #{t.tag} <span className="faint">{t.count}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {tags && showStats && <VaultStatsSection />}
              </>
            );
            shown.current = { key, body };
          } else if (shown.current) ({ key, body } = shown.current);
          const stale = !below && body !== null;
          return (
            <div key={key} className="right-note" inert={stale ? true : undefined} aria-busy={stale ? true : undefined}>
              {body}
            </div>
          );
        })()}
      </div>
      )}
    </>
  );
}

/** The last vault statistics with what they were read for (VaultStatsSection). */
let statsCache: { deps: readonly unknown[]; stats: VaultStatsDTO } | null = null;

/** Vault statistics (settings → Wortstatistik → Vault-Statistik); locked notes are counted after unlocking. */
function VaultStatsSection() {
  const vaultId = useWorkspace((s) => s.vault.id);
  const contentVersion = useWorkspace((s) => s.contentVersion);
  const entries = useWorkspace((s) => s.entries);
  const protections = useWorkspace((s) => s.protections);
  const ws = useSettings((s) => s.settings.wordStats);
  const deps = [vaultId, contentVersion, entries, protections, ws.countCode, ws.countFrontmatter] as const;
  const cached = statsCache && statsCache.deps.every((d, i) => d === deps[i]) ? statsCache.stats : null;
  const [stats, setStats] = useState<VaultStatsDTO | null>(cached);
  useEffect(() => {
    // Drawn anew for another note (the panel's sections are replaced at once): the same numbers, no new request.
    if (cached) {
      setStats(cached);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      api
        .vaultStats(vaultId, { countCode: ws.countCode, countFrontmatter: ws.countFrontmatter })
        .then((r) => {
          statsCache = { deps, stats: r };
          if (alive) setStats(r);
        })
        .catch(() => {});
    }, 1500);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [vaultId, contentVersion, entries, protections, ws.countCode, ws.countFrontmatter]);
  if (!stats) return null;
  const fmt = (n: number) => n.toLocaleString(locale());
  return (
    <div className="panel-section vault-stats">
      <h4>
        <BarChart3 size={12} /> {tr('Statistik')}
      </h4>
      <div className="vault-stats-grid">
        {/* Singular and plural ("1 Anhang", Q-30). */}
        <span data-stat="notes">{fmt(stats.notes)}</span>
        <span className="faint">{vaultStatLabel('notes', stats.notes)}</span>
        <span data-stat="words">{fmt(stats.words)}</span>
        <span className="faint">{vaultStatLabel('words', stats.words)}</span>
        <span data-stat="chars">{fmt(stats.chars)}</span>
        <span className="faint">{vaultStatLabel('chars', stats.chars)}</span>
        <span>≈ {fmt(readingMinutes(stats.words, ws.wordsPerMinute))}</span>
        <span className="faint">{vaultStatLabel('minutes', readingMinutes(stats.words, ws.wordsPerMinute))}</span>
        <span data-stat="attachments">{fmt(stats.attachments)}</span>
        <span className="faint">{vaultStatLabel('attachments', stats.attachments)}</span>
      </div>
      {stats.locked > 0 && (
        <p className="hint vault-stats-locked" style={{ margin: '6px 8px 0' }}>
          <Lock size={11} /> {tn(stats.locked, '{n} kennwortgeschützte Notiz wird erst nach dem Entsperren mitgezählt.', '{n} kennwortgeschützte Notizen werden erst nach dem Entsperren mitgezählt.', { n: fmt(stats.locked) })}
        </p>
      )}
      {/* Notes over the edit limit are left out (R2-U09) – said, not silently missing. */}
      {(stats.tooLarge ?? 0) > 0 && (
        <p className="hint vault-stats-too-large" style={{ margin: '6px 8px 0' }}>
          <FileWarning size={11} /> {tn(stats.tooLarge!, '{n} Notiz ist zu groß für die Statistik und wird nicht mitgezählt.', '{n} Notizen sind zu groß für die Statistik und werden nicht mitgezählt.', { n: fmt(stats.tooLarge!) })}
        </p>
      )}
    </div>
  );
}

const MENTIONS_KEY = 'vault.right.mentions';

/**
 * The list after linking: picked places leave their note (the places after them move up a number – the server counts
 * mentions in the text as it is now); a note linked as a whole, or without places left, leaves the list.
 */
export function withoutLinked(d: UnlinkedMentionsDTO, items: readonly { source: string; places?: readonly { nth: number }[] }[], done: ReadonlySet<string>): UnlinkedMentionsDTO {
  const notes: UnlinkedMentionsDTO['notes'] = [];
  for (const n of d.notes) {
    const item = done.has(n.path) ? items.find((i) => i.source === n.path) : undefined;
    if (!item) {
      notes.push(n);
      continue;
    }
    if (!item.places) continue;
    const gone = item.places.map((p) => p.nth);
    const places = n.places.filter((p) => !gone.includes(p.nth)).map((p) => ({ ...p, nth: p.nth - gone.filter((g) => g < p.nth).length }));
    const count = n.count - gone.length;
    if (count > 0 && places.length) notes.push({ ...n, count, places });
  }
  return { ...d, notes };
}

/**
 * Unlinked mentions under the backlinks (2.19, like Obsidian): notes that name this note (title or alias) without
 * linking it. Folded by default; the search runs only while it is open (state kept per user). "Verlinken" turns a place
 * into a link in the vault's link format – written by the server into the live document (rights, write protection,
 * versions), with "Rückgängig".
 */
function UnlinkedMentions({ path }: { path: string }) {
  const store = useWorkspaceStore();
  const vaultId = useWorkspace((s) => s.vault.id);
  const contentVersion = useWorkspace((s) => s.contentVersion);
  const canWrite = useWorkspace((s) => s.perms.write);
  const [open, setOpenState] = useState(() => readUserItem(MENTIONS_KEY) === '1');
  const [data, setData] = useState<UnlinkedMentionsDTO | null>(null);
  const [busy, setBusy] = useState(false);
  const loaded = useRef(false);
  const setOpen = (v: boolean) => {
    setOpenState(v);
    writeUserItem(MENTIONS_KEY, v ? '1' : '0');
  };

  // On opening soon, after edits once typing pauses (like the backlinks).
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const t = setTimeout(
      () =>
        api
          .mentions(vaultId, path)
          .then((r) => alive && setData(r))
          .catch(() => alive && setData({ terms: [], notes: [], next: null })),
      loaded.current ? LINKS_REFRESH_MS : 150,
    );
    loaded.current = true;
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [open, vaultId, path, contentVersion]);

  const more = async () => {
    if (data?.next == null) return;
    try {
      const r = await api.mentions(vaultId, path, data.next);
      setData((d) => (d ? { ...r, notes: [...d.notes, ...r.notes.filter((n) => !d.notes.some((x) => x.path === n.path))] } : r));
    } catch (e) {
      toastError(e);
    }
  };

  const writable = (source: string) => canWrite && !store.getState().lockOf(source).write;
  const link = async (items: { source: string; places?: { nth: number; text: string }[] }[]) => {
    setBusy(true);
    try {
      const r = await api.linkMentions(vaultId, path, items);
      if (r.failed.length) toast(`${noteTitle(r.failed[0].source)}: ${r.failed[0].message}`, 'error');
      if (r.linked) {
        // Only the linked places go (the other mentions of a note stay, like Obsidian); the list is read again later.
        setData((d) => (d ? withoutLinked(d, items, new Set(r.changes.map((c) => c.source))) : d));
        store.getState().bumpContent();
        toast(tn(r.linked, '{n} Erwähnung verlinkt', '{n} Erwähnungen verlinkt', { n: r.linked }), 'success', undefined, {
          label: tr('Rückgängig'),
          run: () => {
            api
              .unlinkMentions(vaultId, r.changes)
              .then((u) => {
                store.getState().bumpContent();
                const missed = r.linked - u.reverted;
                if (u.failed.length) toast(`${noteTitle(u.failed[0].source)}: ${u.failed[0].message}`, 'error');
                else if (missed > 0) toast(tn(missed, '{n} Link war nicht mehr da und bleibt, wie er ist.', '{n} Links waren nicht mehr da und bleiben, wie sie sind.', { n: missed }), 'info');
                else toast(tn(u.reverted, '{n} Link zurückgenommen', '{n} Links zurückgenommen', { n: u.reverted }), 'success');
              })
              .catch(toastError);
          },
        });
      }
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const linkAll = async () => {
    const notes = data?.notes.filter((n) => writable(n.path)) ?? [];
    if (!notes.length) return;
    const ok = await confirm({
      title: tr('Alle Erwähnungen verlinken?'),
      message: tn(notes.length, 'Die Erwähnungen in {n} Notiz werden zu Links auf „{title}“.', 'Die Erwähnungen in {n} Notizen werden zu Links auf „{title}“.', { n: notes.length, title: noteTitle(path) }),
      okLabel: tr('Alle verlinken'),
    });
    if (ok) await link(notes.map((n) => ({ source: n.path })));
  };

  const count = data ? `${data.notes.length}${data.next != null ? '+' : ''}` : null;
  // "Alle verlinken" only for two places or more (one has its own "Verlinken").
  const writablePlaces = data?.notes.reduce((sum, n) => sum + (writable(n.path) ? n.count : 0), 0) ?? 0;
  const label = open && count !== null ? tr('Unverlinkte Erwähnungen ({n})', { n: count }) : tr('Unverlinkte Erwähnungen');
  return (
    <div className="panel-section unlinked-mentions">
      <h4>
        <button type="button" className="sec-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          {/* One line, left-aligned like the preview (variant A); an ellipsis only in a very narrow panel (B-2). */}
          <span className="sec-label" title={label}>
            {label}
          </span>
        </button>
      </h4>
      {/* Not in the header (B-2: next to the title it wrapped it onto two lines): a small row above the list. */}
      {open && writablePlaces >= 2 && (
        <div className="mentions-actions">
          <button type="button" className="btn small mentions-all" disabled={busy} onClick={() => void linkAll()}>
            {tr('Alle verlinken')}
          </button>
        </div>
      )}
      {open && !data && <div className="faint mentions-empty">{tr('Suche …')}</div>}
      {open && data && data.notes.length === 0 && <div className="faint mentions-empty">{tr('Keine unverlinkten Erwähnungen')}</div>}
      {open &&
        data?.notes.map((n) => (
          <div key={n.path} className="backlink">
            <button
              type="button"
              className="panel-link"
              data-preview-path={n.path}
              onClick={(e) => store.getState().openFile(n.path, { newTab: e.metaKey || e.ctrlKey })}
              title={n.path}
            >
              {n.title}
              <span className="count">{n.count}</span>
            </button>
            {n.places.map((p) => (
              <div key={p.nth} className="mention-place">
                <button
                  type="button"
                  className="backlink-place snippet"
                  onClick={(e) => store.getState().openFile(n.path, { newTab: e.metaKey || e.ctrlKey, find: jumpFromSnippet(p.snippet) ?? undefined })}
                  dangerouslySetInnerHTML={{ __html: p.snippet }}
                />
                {writable(n.path) && (
                  <button
                    type="button"
                    className="btn small"
                    disabled={busy}
                    aria-label={tr('„{text}“ in „{note}“ verlinken', { text: p.text, note: n.title })}
                    onClick={() => void link([{ source: n.path, places: [{ nth: p.nth, text: p.text }] }])}
                  >
                    {tr('Verlinken')}
                  </button>
                )}
              </div>
            ))}
          </div>
        ))}
      {open && data?.next != null && (
        <button type="button" className="btn small mentions-more" onClick={() => void more()}>
          {tr('Weitere laden')}
        </button>
      )}
    </div>
  );
}
