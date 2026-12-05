import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowRight, ArrowUp, Bookmark, BookOpen, GripVertical, MessageSquare, MoreHorizontal, Plus, Send, Settings2, Sparkles, X } from 'lucide-react';
import { noteTitle, t, type HomeSpace, type OverviewDTO, type VaultDTO, type Widget, type WidgetConfig } from '@vault/shared';
import { api } from '../../lib/connection';
import { navigate } from '../../lib/router';
import { useCurrentSpace } from '../../lib/spaces';
import { toast } from '../../lib/store';
import { useReorder } from '../../lib/reorder';
import { openMenu } from '../../components/ui';
import { patchSpaceWidgets } from './space-save';
import { newWidget } from './widget-logic';
import { VaultGroupDialog } from './VaultGroupDialog';
import { VaultIcon } from '../../components/VaultIcon';
import { CourseBadge } from '../../components/CourseBadge';
import { useAi } from '../ai/store';
import { openVault, sortVaults } from './sections';

let vaultsWidgetCache: { vaults: VaultDTO[]; overview: OverviewDTO } | null = null;

/** Last list at once (cache), then fresh from the server on every mount; `false` = could not be loaded. */
function useVaultsData() {
  const [data, setData] = useState<typeof vaultsWidgetCache | false>(vaultsWidgetCache);
  useEffect(() => {
    let live = true;
    Promise.all([api.vaults(), api.overview()])
      .then(([vaults, overview]) => {
        vaultsWidgetCache = { vaults, overview };
        if (live) setData(vaultsWidgetCache);
      })
      .catch(() => live && setData((d) => d || false));
    return () => {
      live = false;
    };
  }, []);
  return data;
}

/** The vaults a vault group shows (all/own/shared/group/pinned), in its order; a picked list keeps its own order. */
export function widgetVaults(all: VaultDTO[], cfg: WidgetConfig<'vaults'>): VaultDTO[] {
  let list = all.filter((v) => !v.archived && (!cfg.excludeCourses || !v.course));
  if (cfg.scope === 'own') list = list.filter((v) => v.role === 'owner');
  else if (cfg.scope === 'shared') list = list.filter((v) => v.role !== 'owner');
  // A group with no groups picked shows every vault, as in 2.33 (R5-R23).
  else if (cfg.scope === 'group' && cfg.groupIds.length) {
    const set = new Set(cfg.groupIds);
    list = list.filter((v) => !!v.groupId && set.has(v.groupId));
  } else if (cfg.scope === 'pinned') {
    const at = new Map(cfg.vaultIds.map((id, i) => [id, i]));
    list = list.filter((v) => at.has(v.id));
    if (cfg.sort === 'manual') return list.sort((a, b) => at.get(a.id)! - at.get(b.id)!);
  }
  return sortVaults(list, cfg.sort);
}

/** Shared VaultGroupDialog host using cached vaults data (used by VaultsWidget, edit-mode gear and settings). */
export function VaultGroupEditor({ cfg, onSave, onClose }: { cfg: WidgetConfig<'vaults'>; onSave: (c: Record<string, unknown>) => void; onClose: () => void }) {
  const data = useVaultsData();
  const shown = useMemo(() => (data ? widgetVaults(data.vaults, cfg).map((v) => v.id) : []), [data, cfg]);
  return <VaultGroupDialog cfg={cfg} vaults={data ? data.vaults : []} shown={shown} onSave={onSave} onClose={onClose} />;
}

/** Most vaults one search of a space looks in (the server's bound, `/vaults/search?vaults=`). */
export const SPACE_SEARCH_MAX = 100;

/**
 * The vaults the search of a space looks in (2.34): those of its vault groups, the first SPACE_SEARCH_MAX of them
 * (R5-R24: a big space stays in its vaults; `spaceSearchSkipped` tells how many were left out). null: everything (the
 * start page, a space set to "Alles", one with a group showing all vaults).
 */
export function spaceSearchVaults(space: HomeSpace | undefined, all: VaultDTO[]): string[] | null {
  const ids = spaceVaultIds(space, all);
  return ids && ids.slice(0, SPACE_SEARCH_MAX);
}

/** How many vaults of a space its search leaves out (over SPACE_SEARCH_MAX). */
export function spaceSearchSkipped(space: HomeSpace | undefined, all: VaultDTO[]): number {
  const ids = spaceVaultIds(space, all);
  return ids ? Math.max(0, ids.length - SPACE_SEARCH_MAX) : 0;
}

function spaceVaultIds(space: HomeSpace | undefined, all: VaultDTO[]): string[] | null {
  if (!space || space.id === 'default' || space.searchScope !== 'space') return null;
  const groups = space.widgets.filter((w) => w.type === 'vaults' && w.enabled).map((w) => w.config as WidgetConfig<'vaults'>);
  // A group with no groups picked shows every vault (R5-R23), so it counts as "Alles" too – no false > 100 hint.
  const showsAll = (c: WidgetConfig<'vaults'>) => (c.scope === 'all' || (c.scope === 'group' && !c.groupIds.length)) && !c.excludeCourses;
  if (!groups.length || groups.some(showsAll)) return null;
  const ids = [...new Set(groups.flatMap((c) => widgetVaults(all, c).map((v) => v.id)))];
  return ids;
}

/** The title a group shows (an own one, else by what it shows). */
const groupTitle = (c: WidgetConfig<'vaults'>) => c.title || (c.scope === 'own' ? t('Eigene Vaults') : c.scope === 'shared' ? t('Mit mir geteilt') : t('Vaults'));

/**
 * A group's own picked list in its current order: the first change by hand turns any group into one (2.34); the
 * title it showed stays (an "Eigene Vaults" group does not turn into "Vaults").
 */
/** The list with one vault moved a step (−1 up, +1 down). */
const step = (list: VaultDTO[], id: string, by: -1 | 1): VaultDTO[] => {
  const i = list.findIndex((v) => v.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
};

const picked = (cfg: WidgetConfig<'vaults'>, shown: VaultDTO[]): Partial<WidgetConfig<'vaults'>> => ({ scope: 'pinned', sort: 'manual', vaultIds: shown.map((v) => v.id), title: cfg.title || (cfg.scope === 'own' || cfg.scope === 'shared' ? groupTitle(cfg) : '') });

/**
 * A vault group (2.33 widget "Vaults"; 2.34: groups). In the edit mode the vaults are dragged within the group, and
 * "Verschieben nach …" moves one into another group of the space (or a new one).
 */
export function VaultsWidget({ id, cfg, customizing = false, onConfig }: { id: string; cfg: WidgetConfig<'vaults'>; customizing?: boolean; onConfig?: (c: Record<string, unknown>) => void }) {
  const data = useVaultsData();
  const space = useCurrentSpace();
  const vaults = useMemo(() => (data ? widgetVaults(data.vaults, cfg) : []), [data, cfg]);
  const [configuring, setConfiguring] = useState(false);
  const edit = customizing && !!onConfig;
  const reorder = useReorder({
    axis: cfg.layout === 'list' ? 'y' : 'grid',
    enabled: edit,
    ignore: 'input, textarea, a, .space-vault-more',
    onReorder: (from, to) => {
      const ids = vaults.map((v) => v.id);
      const [m] = ids.splice(from, 1);
      ids.splice(to, 0, m);
      onConfig?.({ ...picked(cfg, vaults), vaultIds: ids });
    },
  });
  // Hidden groups are no target: the vault would vanish there.
  const groups = (space?.widgets ?? []).filter((w) => w.type === 'vaults' && w.enabled && w.id !== id);

  const moveTo = (v: VaultDTO, target: Widget | null) => {
    if (!space || !data) return;
    // From the freshest widget list, matched by id (R5-R31): another tab's change since the render stays.
    patchSpaceWidgets(space.id, (current) => {
      if (!target && current.length >= 40) {
        toast(t('Maximal 40 Widgets pro Space möglich'), 'error');
        return null;
      }
      const own = current.find((w) => w.id === id);
      if (!own) return null;
      const ownCfg = own.config as WidgetConfig<'vaults'>;
      const rest = widgetVaults(data.vaults, ownCfg).filter((x) => x.id !== v.id);
      let widgets = current.map((w) => (w.id === id ? ({ ...w, config: { ...w.config, ...picked(ownCfg, rest) } } as Widget) : w));
      if (target) {
        const fresh = current.find((w) => w.id === target.id);
        if (!fresh) return null;
        const tc = fresh.config as WidgetConfig<'vaults'>;
        const shown = widgetVaults(data.vaults, tc);
        widgets = widgets.map((w) => (w.id === fresh.id ? ({ ...w, config: { ...w.config, ...picked(tc, shown), vaultIds: [...shown.map((x) => x.id).filter((x) => x !== v.id), v.id] } } as Widget) : w));
      } else {
        const created = newWidget('vaults', widgets);
        created.config = { ...(created.config as WidgetConfig<'vaults'>), title: t('Neue Gruppe'), scope: 'pinned', sort: 'manual', excludeCourses: ownCfg.excludeCourses, vaultIds: [v.id] };
        widgets = [...widgets, created];
      }
      return widgets;
    });
  };
  /** One step up or down on the freshest config of this group (R5-R32, like moveTo). */
  const moveStep = (v: VaultDTO, by: -1 | 1) => {
    if (!space || !data) return;
    patchSpaceWidgets(space.id, (current) => {
      const own = current.find((w) => w.id === id);
      if (!own) return null;
      const ownCfg = own.config as WidgetConfig<'vaults'>;
      const shown = widgetVaults(data.vaults, ownCfg);
      // Picked ids the list does not show right now (still loading, archived) keep their place at the end.
      const hidden = ownCfg.scope === 'pinned' ? ownCfg.vaultIds.filter((x) => !shown.some((s) => s.id === x)) : [];
      const next = picked(ownCfg, step(shown, v.id, by));
      return current.map((w) => (w.id === id ? ({ ...w, config: { ...w.config, ...next, vaultIds: [...(next.vaultIds ?? []), ...hidden] } } as Widget) : w));
    });
  };
  const tileMenu = (v: VaultDTO) => (e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    openMenu({ clientX: r.right, clientY: r.bottom + 4, align: 'end' }, [
      ...groups.map((g) => ({ label: t('Verschieben nach „{name}“', { name: groupTitle(g.config as WidgetConfig<'vaults'>) }), icon: <ArrowRight size={14} />, onClick: () => moveTo(v, g) })),
      { label: t('In neue Gruppe verschieben'), icon: <Plus size={14} />, disabled: (space?.widgets.length ?? 0) >= 40, onClick: () => moveTo(v, null) },
      'separator',
      // R5-R32: the order without dragging (keyboard, screen readers): one step up or down, as a picked list.
      { label: t('Nach oben'), icon: <ArrowUp size={14} />, disabled: vaults[0]?.id === v.id, onClick: () => moveStep(v, -1) },
      { label: t('Nach unten'), icon: <ArrowDown size={14} />, disabled: vaults[vaults.length - 1]?.id === v.id, onClick: () => moveStep(v, 1) },
      'separator',
      {
        label: t('Aus dieser Gruppe entfernen'),
        icon: <X size={14} />,
        onClick: () => {
          if (!space || !data) return;
          patchSpaceWidgets(space.id, (current) => {
            const own = current.find((w) => w.id === id);
            if (!own) return null;
            const ownCfg = own.config as WidgetConfig<'vaults'>;
            const shown = widgetVaults(data.vaults, ownCfg).filter((x) => x.id !== v.id);
            const hidden = ownCfg.scope === 'pinned' ? ownCfg.vaultIds.filter((x) => x !== v.id && !shown.some((s) => s.id === x)) : [];
            const next = picked(ownCfg, shown);
            return current.map((w) => (w.id === id ? ({ ...w, config: { ...w.config, ...next, vaultIds: [...(next.vaultIds ?? []), ...hidden] } } as Widget) : w));
          });
        },
      },
    ]);
  };

  return (
    <div className={`space-vaults-widget layout-${cfg.layout}`}>
      {(cfg.showHeader || edit) && (
        <div className="space-widget-head">
          <BookOpen size={15} aria-hidden />
          <strong>{groupTitle(cfg)}</strong>
          <span className="faint">{vaults.length}</span>
          {edit && (
            <button type="button" className="icon-btn small space-group-settings" title={t('Gruppe einstellen')} aria-label={t('Gruppe einstellen')} onClick={() => setConfiguring(true)}>
              <Settings2 size={14} />
            </button>
          )}
        </div>
      )}
      {data === false ? (
        <div className="faint">{t('Daten konnten nicht geladen werden')}</div>
      ) : !data ? (
        <div className="faint">{t('Lädt …')}</div>
      ) : vaults.length === 0 ? (
        <div className="faint">{t('Keine passenden Vaults in dieser Auswahl.')}</div>
      ) : (
        <div className={cfg.layout === 'list' ? 'vault-rows' : 'space-vaults-grid'} ref={reorder.ref}>
          {vaults.map((v) => (
            <div key={v.id} data-reorder-key={v.id} className={`space-vault-item ${edit ? 'is-editing' : ''}`}>
              <button type="button" className={cfg.layout === 'list' ? 'vault-row' : 'space-vault-chip'} onClick={() => !edit && openVault(v)} aria-disabled={edit || undefined}>
                {edit && <GripVertical size={14} className="space-vault-grip" aria-hidden />}
                <VaultIcon id={v.icon} size={16} className="vault-icon" />
                <span className="space-vault-name">
                  {v.name}
                  {v.course && <CourseBadge />}
                </span>
                {cfg.layout !== 'compact' && v.description && <span className="faint space-vault-desc">{v.description}</span>}
              </button>
              {edit && (
                <button type="button" className="icon-btn small space-vault-more" title={t('Mehr')} aria-label={t('{name}: verschieben oder entfernen', { name: v.name })} onClick={tileMenu(v)}>
                  <MoreHorizontal size={14} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {configuring && onConfig && <VaultGroupDialog cfg={cfg} vaults={data ? data.vaults : []} shown={vaults.map((v) => v.id)} onSave={onConfig} onClose={() => setConfiguring(false)} />}
    </div>
  );
}

/** Modular Ask AI quick-launch widget (direct prompt composer or project folder jump). */
export function AiQuickWidget({ cfg }: { cfg: WidgetConfig<'aiQuick'> }) {
  const [text, setText] = useState('');
  // The widget's own folder, else the one of the space (2.34).
  const spaceFolder = useCurrentSpace()?.aiFolderId;
  const folderId = cfg.folderId || spaceFolder || null;
  const submit = () => {
    const q = text.trim();
    if (q) {
      useAi.setState({ draftText: q });
      setText('');
    }
    navigate({ name: 'ai', chatId: null, folderId });
  };
  return (
    <div className="space-ai-widget">
      <div className="space-widget-head">
        <Sparkles size={15} aria-hidden />
        <strong>{cfg.title || t('Ask AI Schnellstart')}</strong>
      </div>
      <form
        className="space-ai-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          className="input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={cfg.placeholder || t('Frage an Ask AI stellen …')}
          aria-label={t('Frage an Ask AI')}
        />
        <button type="submit" className="btn primary small" aria-label={t('In Ask AI öffnen')}>
          {text.trim() ? <Send size={14} /> : <MessageSquare size={14} />}
        </button>
      </form>
    </div>
  );
}

/** Modular cross-vault bookmarks / quick jumps widget. */
export function BookmarksWidget({ cfg }: { cfg: WidgetConfig<'bookmarks'> }) {
  return (
    <div className="space-bookmarks-widget">
      <div className="space-widget-head">
        <Bookmark size={15} aria-hidden />
        <strong>{cfg.title || t('Lesezeichen')}</strong>
        <span className="faint">{cfg.items.length}</span>
      </div>
      {cfg.items.length === 0 ? (
        <div className="faint">{t('Noch keine Schnellzugriffe hinterlegt.')}</div>
      ) : (
        <div className="space-bookmark-list">
          {cfg.items.map((it) => (
            <button
              key={`${it.vaultId}:${it.path}`}
              type="button"
              className="vault-row"
              onClick={() => navigate({ name: 'vault', vaultId: it.vaultId, path: it.path })}
            >
              <Bookmark size={13} aria-hidden />
              <span>{it.label || noteTitle(it.path)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
