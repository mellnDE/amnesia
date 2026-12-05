import { useId, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react';
import { t, type VaultDTO, type WidgetConfig } from '@vault/shared';
import { useReorder } from '../../lib/reorder';
import { CourseBadge } from '../../components/CourseBadge';
import { Modal } from '../../components/ui';
import { Segmented } from '../../components/settings-ui';
import { VaultIcon } from '../../components/VaultIcon';
import { sortVaults } from './sections';

type Cfg = WidgetConfig<'vaults'>;

/**
 * Settings of one vault group in a space (2.34): its title, which vaults it shows and – for a picked list – which ones
 * in which order (ticked ones are dragged).
 */
export function VaultGroupDialog({ cfg, vaults, shown, onSave, onClose }: { cfg: Cfg; vaults: VaultDTO[]; shown: string[]; onSave: (c: Partial<Cfg>) => void; onClose: () => void }) {
  const [title, setTitle] = useState(cfg.title);
  const [scope, setScope] = useState<Cfg['scope']>(cfg.scope);
  // Switching to "Auswahl" starts with what the group shows now.
  const [ids, setIds] = useState<string[]>(cfg.scope === 'pinned' ? cfg.vaultIds : shown);
  const [excludeCourses, setExcludeCourses] = useState(cfg.excludeCourses);
  const [layout, setLayout] = useState<Cfg['layout']>(cfg.layout);
  const titleId = useId();
  const live = useMemo(() => vaults.filter((v) => !v.archived), [vaults]);
  // Ticked first in their order, then the others by name.
  const byId = useMemo(() => new Map(live.map((v) => [v.id, v])), [live]);
  const ticked = ids.map((id) => byId.get(id)).filter((v): v is VaultDTO => !!v);
  const rest = sortVaults(
    live.filter((v) => !ids.includes(v.id)),
    'name-asc',
  );
  const reorder = useReorder({
    axis: 'y',
    handle: '.vault-group-grip',
    onReorder: (from, to) => {
      const next = ticked.map((v) => v.id);
      const [m] = next.splice(from, 1);
      next.splice(to, 0, m);
      setIds(next);
    },
  });
  const moveRow = (from: number, to: number) => {
    if (to < 0 || to >= ticked.length) return;
    reorder.animate(() => {
      const next = ticked.map((v) => v.id);
      const [m] = next.splice(from, 1);
      next.splice(to, 0, m);
      setIds(next);
    });
  };
  const toggle = (id: string, on: boolean) => setIds(on ? [...ticked.map((v) => v.id), id] : ticked.map((v) => v.id).filter((x) => x !== id));
  const scopes: { value: Cfg['scope']; label: string }[] = [
    { value: 'all', label: t('Alle') },
    { value: 'own', label: t('Eigene') },
    { value: 'shared', label: t('Geteilte') },
    ...(cfg.scope === 'group' ? [{ value: 'group' as const, label: t('Gruppe') }] : []),
    { value: 'pinned', label: t('Auswahl') },
  ];
  const save = () => {
    onSave({ title: title.trim().slice(0, 60), scope, excludeCourses, layout, ...(scope === 'pinned' ? { vaultIds: ticked.map((v) => v.id), sort: 'manual' as const } : {}) });
    onClose();
  };
  const row = (v: VaultDTO, on: boolean, idx = -1) => (
    <div key={v.id} className="vault-group-row" data-reorder-key={on ? v.id : undefined}>
      {on ? (
        <span className="vault-group-grip" title={t('Ziehen zum Sortieren')} aria-hidden="true">
          <GripVertical size={15} />
        </span>
      ) : (
        <span className="vault-group-grip-space" />
      )}
      <label className="checkbox">
        <input type="checkbox" checked={on} onChange={(e) => toggle(v.id, e.target.checked)} />
        <VaultIcon id={v.icon} size={14} />
        <span>{v.name}</span>
        {v.course && <CourseBadge />}
      </label>
      {on && ticked.length > 1 && (
        <span className="vault-group-arrows">
          <button type="button" className="icon-btn small" disabled={idx === 0} aria-label={t('Nach oben')} title={t('Nach oben')} onClick={() => moveRow(idx, idx - 1)}>
            <ArrowUp size={13} />
          </button>
          <button type="button" className="icon-btn small" disabled={idx === ticked.length - 1} aria-label={t('Nach unten')} title={t('Nach unten')} onClick={() => moveRow(idx, idx + 1)}>
            <ArrowDown size={13} />
          </button>
        </span>
      )}
    </div>
  );
  return (
    <Modal
      title={cfg.title ? t('Gruppe „{name}“', { name: cfg.title }) : t('Vault-Gruppe')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button type="button" className="btn primary" onClick={save}>
            {t('Speichern')}
          </button>
        </>
      }
    >
      <div className="modal-body vault-group-dialog">
        <div className="field">
          <label htmlFor={titleId}>{t('Titel')}</label>
          <input id={titleId} className="input" value={title} maxLength={60} placeholder={t('Vaults')} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="field">
          <span className="field-label">{t('Welche Vaults?')}</span>
          <Segmented label={t('Welche Vaults?')} value={scope} options={scopes} onChange={setScope} />
        </div>
        {scope === 'pinned' && (
          <div className="field">
            <span className="field-label">{t('Auswahl (Reihenfolge per Ziehen)')}</span>
            <div className="vault-group-list" ref={reorder.ref}>
              {ticked.map((v, i) => row(v, true, i))}
            </div>
            <div className="vault-group-list">{rest.map((v) => row(v, false))}</div>
            {excludeCourses && ticked.some((v) => v.course) && (
              <p className="hint">{t('Ausgewählte Kurse bleiben verborgen, solange „Kurse ausblenden“ aktiv ist.')}</p>
            )}
          </div>
        )}
        <div className="field">
          <span className="field-label">{t('Darstellung')}</span>
          <Segmented
            label={t('Darstellung')}
            value={layout}
            options={[
              { value: 'grid', label: t('Kacheln') },
              { value: 'list', label: t('Liste') },
              { value: 'compact', label: t('Kompakt') },
            ]}
            onChange={setLayout}
          />
        </div>
        <label className="checkbox">
          <input type="checkbox" checked={excludeCourses} onChange={(e) => setExcludeCourses(e.target.checked)} />
          {t('Kurse ausblenden')}
        </label>
      </div>
    </Modal>
  );
}
