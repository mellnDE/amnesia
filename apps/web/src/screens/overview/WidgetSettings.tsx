import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Copy, Ellipsis, GripVertical, LayoutDashboard, MapPin, Plus, Save, Trash2, X } from 'lucide-react';
import {
  can,
  getLanguage,
  isMarkdown,
  locale,
  noteTitle,
  SPECIAL_DAY_ICONS,
  SPECIAL_DAY_IDS,
  t,
  tn,
  type AiFolderDTO,
  type CourseSummaryDTO,
  type CustomDay,
  type GeoPlaceDTO,
  type ModuleInfo,
  type SpecialDayId,
  type VaultDTO,
  type Widget,
  type WidgetConfig,
  type WidgetSize,
} from '@vault/shared';
import { api } from '../../lib/connection';
import { navigate } from '../../lib/router';
import { useApp } from '../../lib/store';
import { useHotkeyLabel } from '../../lib/hotkeys';
import { settingsNow, updateSettings, useSettings } from '../../lib/settings';
import { confirm, EmptyState, openMenu, prompt } from '../../components/ui';
import { NumberSetting, Segmented, SegmentedSetting, SelectSetting, SettingItem, SettingsHeading, TextSetting, Toggle, ToggleSetting, useCommitOnUnmount } from '../../components/settings-ui';
import {
  addableWidgetTypes,
  clampModuleWidgetHeight,
  findModuleWidget,
  moduleWidgetLabel,
  moduleWidgetOptions,
  newModuleWidget,
  newWidget,
  PHASE_LABELS,
  placeholderHelp,
  SIZE_LABELS,
  SPECIAL_DAY_LABELS,
  SPECIAL_DAY_TEXTS,
  WIDGET_LABELS,
  type GreetingPhase,
} from './widget-logic';
import { DayIcon, LinkToggles, takePendingWidget, usePointerReorder } from './Widgets';
import { aiAvailable, useAiAvailable } from '../../lib/ai';
import { knownModules, moduleKnown, refreshModules, useModuleList } from '../../modules/store';
import { IconPicker } from '../../components/IconPicker';
import { CUSTOM_VARIABLES, SandboxFrame, useCustomVars } from './CustomWidget';
import { VaultGroupEditor } from './SpaceWidgets';

const saveWidgets = (widgets: Widget[]) => updateSettings({ home: { widgets } });

/** Settings section "Startseite": search, header, rotation and the widgets (on/off, order, size, configuration). */
export function HomeSection() {
  const home = useSettings((s) => s.settings.home);
  const overview = useSettings((s) => s.settings.overview);
  const searchKey = useHotkeyLabel('home.search');
  const [open, setOpen] = useState<string | null>(() => takePendingWidget());
  const { list, dragging, start } = usePointerReorder(home.widgets, saveWidgets);
  const patch = (id: string, p: Partial<Widget>) => saveWidgets(home.widgets.map((w) => (w.id === id ? ({ ...w, ...p } as Widget) : w)));
  const patchConfig = (id: string, c: Record<string, unknown>) => saveWidgets(home.widgets.map((w) => (w.id === id ? ({ ...w, config: { ...w.config, ...c } } as Widget) : w)));
  const aiOn = useAiAvailable();
  const modules = useModuleList();
  useEffect(() => {
    void refreshModules({ ifOlder: true });
  }, []);

  useEffect(() => {
    if (open) document.querySelector(`[data-widget-settings="${CSS.escape(open)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div>
      <SettingsHeading>{t('Startseite')}</SettingsHeading>
      <ToggleSetting name={t('Widgets anzeigen')} desc={t('Über der Suche und „Meine Vaults“.')} checked={home.enabled} onChange={(enabled) => updateSettings({ home: { enabled } })} />
      <ToggleSetting
        name={t('Kopfzeile „Meine Vaults“ anzeigen')}
        desc={t('Titel, „Neue Gruppe“, „Neuer Vault“, Neu laden und Lupe. Ohne Kopfzeile: Suche mit {key}, neuer Vault oder neue Gruppe per Rechtsklick auf die Seite oder Tastenkürzel.', { key: searchKey || '–' })}
        checked={home.showVaultsHeader}
        onChange={(showVaultsHeader) => updateSettings({ home: { showVaultsHeader } })}
      />

      <SettingsHeading>{t('Suche')}</SettingsHeading>
      <ToggleSetting
        name={t('Suche immer anzeigen')}
        desc={t('Sonst öffnet sie sich mit {key} oder über die Lupe.', { key: searchKey || '–' })}
        checked={overview.alwaysShowSearch}
        onChange={(alwaysShowSearch) => updateSettings({ overview: { alwaysShowSearch } })}
      />
      <ToggleSetting
        name={t('Tippen öffnet die Suche')}
        desc={t('Einfach lostippen: Die Suche öffnet sich mit dem ersten Zeichen, solange kein Eingabefeld den Fokus hat.')}
        checked={overview.typeToSearch}
        onChange={(typeToSearch) => updateSettings({ overview: { typeToSearch } })}
      />
      <ToggleSetting
        name={t('Widgets durch Suche ersetzen')}
        desc={
          overview.alwaysShowSearch
            ? t('Nicht verfügbar, solange „Suche immer anzeigen“ aktiv ist.')
            : t('Die geöffnete Suche erscheint an Stelle der Widgets, sodass sich die Vaults nicht verschieben. Aus: Die Suche öffnet sich unterhalb der Widgets.')
        }
        checked={home.replaceWidgetsWithSearch}
        disabled={!home.enabled || overview.alwaysShowSearch}
        onChange={(replaceWidgetsWithSearch) => updateSettings({ home: { replaceWidgetsWithSearch } })}
      />
      <ToggleSetting
        name={t('Widgets bei Suche ausblenden')}
        desc={t('Blendet die Widgets aus, sobald etwas in die Suche eingegeben wird. Aus: Die Widgets bleiben über den Suchergebnissen stehen.')}
        checked={home.hideWidgetsOnSearch}
        disabled={!home.enabled || (home.replaceWidgetsWithSearch && !overview.alwaysShowSearch)}
        onChange={(hideWidgetsOnSearch) => updateSettings({ home: { hideWidgetsOnSearch } })}
      />
      <p className="hint">
        {aiOn ? t('Spotlight und „Ask AI in der Suche“ stellst du unter „Suche“ ein.') : t('Spotlight öffnet sich überall mit eigenem Tastenkürzel:')}{' '}
        <button type="button" className="link-btn" onClick={() => useApp.getState().openSettings('spotlight')}>
          {t('Einstellungen → Suche')}
        </button>
      </p>

      <SettingsHeading>{t('Rotation')}</SettingsHeading>
      <ToggleSetting
        name={t('Alle Widgets nacheinander zeigen')}
        desc={t('Der ganze Widget-Bereich zeigt immer nur ein Widget und wechselt regelmäßig. Einzelne Widgets rotieren gemeinsam, wenn du beim Bearbeiten „Mit vorherigem Widget rotieren“ wählst. Mit „Mit vorherigem Widget gruppieren“ stehen Widgets nebeneinander und zählen als ein Element – auch in einer Rotation.')}
        checked={home.rotation.all}
        onChange={(all) => updateSettings({ home: { rotation: { ...home.rotation, all } } })}
      />
      <NumberSetting name={t('Wechsel alle')} value={home.rotation.interval} min={5} max={600} step={1} unit={t('Sekunden')} onChange={(interval) => updateSettings({ home: { rotation: { ...home.rotation, interval } } })} />

      <SettingsHeading>{t('Widgets')}</SettingsHeading>
      <p className="hint flush-top">
        {t('Reihenfolge per Ziehen am Griff ändern. Auf der Startseite kannst du Widgets auch über das Stift-Symbol direkt anordnen.')}
      </p>
      <div className="widget-settings-list">
        {list.map((w, i) => (
          <div key={w.id} className={`widget-settings-item ${dragging === w.id ? 'dragging' : ''}`} data-reorder-id={w.id} data-widget-settings={w.id}>
            <div className="widget-settings-row">
              <button className="icon-btn drag-handle" aria-label={t('{name} verschieben', { name: moduleWidgetLabel(w, modules) })} title={t('Verschieben')} onPointerDown={(e) => start(e, w.id)}>
                <GripVertical size={15} />
              </button>
              <button className="widget-settings-name" aria-expanded={open === w.id} onClick={() => setOpen(open === w.id ? null : w.id)}>
                {open === w.id ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span>{moduleWidgetLabel(w, modules)}</span>
                <span className="faint small">{summary(w, modules)}</span>
              </button>
              {/* Three widths: the app's segmented control (2.18.2, Q-93). */}
              <Segmented
                label={t('Breite')}
                value={w.size}
                options={(Object.entries(SIZE_LABELS) as [WidgetSize, string][]).map(([v, l]) => ({ value: v, label: t(l) }))}
                onChange={(size) => patch(w.id, { size })}
              />
              {i > 0 && <LinkToggles widget={w} onChange={(p) => patch(w.id, p)} />}
              <Toggle label={t('{name} anzeigen', { name: moduleWidgetLabel(w, modules) })} checked={w.enabled} onChange={(enabled) => patch(w.id, { enabled })} />
              <button
                className="icon-btn"
                title={t('Duplizieren')}
                aria-label={t('Widget duplizieren')}
                disabled={home.widgets.length >= 30}
                onClick={() => {
                  const copy = {
                    ...newWidget(w.type, home.widgets),
                    size: w.size,
                    config: structuredClone(w.config),
                  } as Widget;
                  const i = home.widgets.findIndex((x) => x.id === w.id);
                  saveWidgets([...home.widgets.slice(0, i + 1), copy, ...home.widgets.slice(i + 1)]);
                }}
              >
                <Copy size={15} />
              </button>
              <button className="icon-btn" title={t('Entfernen')} aria-label={t('Widget entfernen')} onClick={() => saveWidgets(home.widgets.filter((x) => x.id !== w.id))}>
                <Trash2 size={15} />
              </button>
            </div>
            {open === w.id && (
              <div className="widget-settings-config">
                <WidgetConfigForm widget={w} onChange={(c) => patchConfig(w.id, c)} />
              </div>
            )}
          </div>
        ))}
        {!list.length && <EmptyState compact icon={<LayoutDashboard size={20} />} title={t('Keine Widgets.')} hint={t('Mit „Widget hinzufügen“ stellst du dir die Startseite zusammen.')} />}
      </div>
      <button
        className="btn list-add-btn"
        disabled={home.widgets.length >= 30}
        onClick={(e) =>
          openMenu(
            e,
            // The daily review needs Ask AI (2.19, K6).
            addableWidgetTypes(aiAvailable(), moduleKnown('learn') ?? false).flatMap((type) => {
              if (type === 'module') {
                return moduleWidgetOptions(knownModules()).map((opt) => ({
                  label: opt.label,
                  onClick: () => {
                    const w = newModuleWidget(opt, home.widgets);
                    saveWidgets([...home.widgets, w]);
                    setOpen(w.id);
                  },
                }));
              }
              return [
                {
                  label: t(WIDGET_LABELS[type]),
                  onClick: () => {
                    const w = newWidget(type, home.widgets);
                    saveWidgets([...home.widgets, w]);
                    setOpen(w.id);
                  },
                },
              ];
            }),
          )
        }
      >
        <Plus size={15} /> {t('Widget hinzufügen')}
      </button>
    </div>
  );
}

function summary(w: Widget, modules: readonly ModuleInfo[] | null): string {
  const c = w.config as Record<string, any>;
  if (w.type === 'weather') return c.place || t('kein Ort');
  if (w.type === 'text') return c.title || (c.text as string).slice(0, 40);
  if (w.type === 'note') return c.path || t('keine Notiz');
  if (w.type === 'recent') return tn(c.count, '{n} Notiz', '{n} Notizen');
  if (w.type === 'spacer') return `${c.height} px`;
  if (w.type === 'course') return c.mode === 'course' ? t('Ein Kurs') : t('Dein Pfad');
  if (w.type === 'custom') return settingsNow().home.presets.find((p) => p.id === c.presetId)?.name ?? '';
  if (w.type === 'vaults') return c.title || '';
  if (w.type === 'aiQuick') return c.title || '';
  if (w.type === 'bookmarks') return c.title || '';
  if (w.type === 'module') {
    const found = findModuleWidget(modules, c.moduleId ?? '', c.widgetId ?? '');
    if (found) {
      const lang = getLanguage();
      const modName = found.module.i18n?.[lang]?.name ?? found.module.name;
      const title = found.widget.i18n?.[lang]?.title ?? found.widget.title;
      return `${modName}: ${title}`;
    }
    return c.moduleId ? t('Modul nicht mehr verfügbar') : '';
  }
  return '';
}

/** 2.37: Configuration form for an installed module's start widget. */
function ModuleWidgetForm({ cfg, onChange }: { cfg: WidgetConfig<'module'>; onChange: (c: Record<string, unknown>) => void }) {
  const modules = useModuleList();
  useEffect(() => {
    void refreshModules({ ifOlder: true });
  }, []);
  const options = moduleWidgetOptions(modules);
  const currentKey = cfg.moduleId && cfg.widgetId ? `${cfg.moduleId}:${cfg.widgetId}` : '';
  const selected = findModuleWidget(modules, cfg.moduleId, cfg.widgetId);
  const selectOptions: [string, string][] = !options.length && !currentKey
    ? [['', t('Keine Modul-Widgets verfügbar')]]
    : [
        ...(selected ? [] : [[currentKey, currentKey ? t('Modul nicht mehr verfügbar') : t('Modul-Widget wählen …')] as [string, string]]),
        ...options.map((o) => [`${o.moduleId}:${o.widget.id}`, o.label] as [string, string]),
      ];
  const minHeight = selected?.widget.minHeight ?? 120;
  const maxHeight = selected?.widget.maxHeight ?? 800;
  const height = selected ? clampModuleWidgetHeight(cfg.height, selected.widget) : (cfg.height ?? 240);
  return (
    <>
      <SelectSetting
        name={t('Modul-Widget')}
        value={currentKey}
        options={selectOptions}
        onChange={(v) => {
          const hit = options.find((o) => `${o.moduleId}:${o.widget.id}` === v);
          if (hit) onChange({ moduleId: hit.moduleId, widgetId: hit.widget.id, height: hit.widget.defaultHeight });
        }}
      />
      <NumberSetting
        name={t('Höhe')}
        value={height}
        min={minHeight}
        max={maxHeight}
        step={20}
        unit="px"
        onChange={(next) => onChange({ height: selected ? clampModuleWidgetHeight(next, selected.widget) : next })}
      />
    </>
  );
}

/** 2.34: Ask AI quick launch widget configuration. */
function AiQuickForm({ cfg, onChange }: { cfg: WidgetConfig<'aiQuick'>; onChange: (c: Record<string, unknown>) => void }) {
  const user = useApp((s) => s.user);
  const aiOn = useAiAvailable() && can(user, 'ai.use');
  const [folders, setFolders] = useState<AiFolderDTO[] | null>(null);
  useEffect(() => {
    if (!aiOn) return;
    let live = true;
    api.aiChats({ limit: 1 }).then(
      (r) => live && setFolders(r.folders),
      () => live && setFolders([]),
    );
    return () => {
      live = false;
    };
  }, [aiOn]);
  const options: [string, string][] = [
    ['', t('Standard (Space-Ordner / ohne Ordner)')],
    ...(folders ?? []).map((f) => [f.id, f.name] as [string, string]),
    ...(folders && cfg.folderId && !folders.some((f) => f.id === cfg.folderId) ? [[cfg.folderId, t('Ordner nicht mehr vorhanden')] as [string, string]] : []),
  ];
  return (
    <>
      <TextSetting name={t('Überschrift')} value={cfg.title} placeholder={t('Ask AI Schnellstart')} maxLength={60} onChange={(title) => onChange({ title })} />
      <TextSetting name={t('Platzhaltertext')} value={cfg.placeholder} placeholder={t('Frage an Ask AI stellen …')} maxLength={120} onChange={(placeholder) => onChange({ placeholder })} />
      {aiOn && <SelectSetting name={t('KI-Ordner')} value={cfg.folderId} options={options} disabled={folders === null} onChange={(folderId) => onChange({ folderId })} />}
    </>
  );
}

/** 2.34: Cross-vault bookmarks / quick jumps widget configuration. */
function BookmarksForm({ cfg, onChange }: { cfg: WidgetConfig<'bookmarks'>; onChange: (c: Record<string, unknown>) => void }) {
  const [vaults, setVaults] = useState<VaultDTO[]>([]);
  const [vaultId, setVaultId] = useState('');
  const [paths, setPaths] = useState<string[]>([]);
  const [path, setPath] = useState('');
  const [label, setLabel] = useState('');
  const listId = useId();
  useEffect(() => {
    api
      .vaults()
      .then((list) => {
        setVaults(list);
        if (!vaultId && list[0]) setVaultId(list[0].id);
      })
      .catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!vaultId) return setPaths([]);
    api
      .tree(vaultId)
      .then((entries) =>
        setPaths(
          entries
            .filter((e) => e.type === 'file' && isMarkdown(e.path))
            .map((e) => e.path)
            .sort((a, b) => a.localeCompare(b, locale())),
        ),
      )
      .catch(() => setPaths([]));
  }, [vaultId]);
  const vaultName = useMemo(() => new Map(vaults.map((v) => [v.id, v.name])), [vaults]);
  const addItem = () => {
    const p = path.trim();
    if (!vaultId || !p || cfg.items.length >= 30) return;
    if (cfg.items.some((x) => x.vaultId === vaultId && x.path === p)) return;
    const trimmedLabel = label.trim().slice(0, 80);
    onChange({ items: [...cfg.items, { vaultId, path: p, ...(trimmedLabel ? { label: trimmedLabel } : {}) }] });
    setPath('');
    setLabel('');
  };
  return (
    <>
      <TextSetting name={t('Überschrift')} value={cfg.title} placeholder={t('Lesezeichen')} maxLength={60} onChange={(title) => onChange({ title })} />
      <SettingItem name={t('Einträge')} wide>
        {cfg.items.length === 0 ? (
          <p className="hint" style={{ margin: 0 }}>
            {t('Noch keine Schnellzugriffe hinterlegt.')}
          </p>
        ) : (
          <div className="vault-group-list">
            {cfg.items.map((it, i) => (
              <div key={`${it.vaultId}:${it.path}`} className="vault-group-row">
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  <strong>{it.label || noteTitle(it.path)}</strong>
                  <span className="faint small"> · {vaultName.get(it.vaultId) ?? it.vaultId} / {it.path}</span>
                </span>
                <button
                  type="button"
                  className="icon-btn small"
                  title={t('Entfernen')}
                  aria-label={t('Lesezeichen entfernen')}
                  onClick={() => onChange({ items: cfg.items.filter((_, j) => j !== i) })}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
      </SettingItem>
      {cfg.items.length < 30 && vaults.length > 0 && (
        <SettingItem name={t('Schnellzugriff hinzufügen')} wide>
          <div className="row wrap" style={{ gap: 6 }}>
            <select className="input small" aria-label={t('Vault')} value={vaultId} onChange={(e) => setVaultId(e.target.value)}>
              {vaults.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
            <datalist id={listId}>
              {paths.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
            <input
              className="input small"
              value={path}
              list={listId}
              placeholder={t('Notiz.md')}
              aria-label={t('Notiz')}
              onChange={(e) => setPath(e.target.value)}
            />
            <input
              className="input small"
              value={label}
              maxLength={80}
              placeholder={t('Beschriftung (optional)')}
              aria-label={t('Beschriftung')}
              onChange={(e) => setLabel(e.target.value)}
            />
            <button type="button" className="btn small" disabled={!vaultId || !path.trim()} onClick={addItem}>
              <Plus size={14} /> {t('Hinzufügen')}
            </button>
          </div>
        </SettingItem>
      )}
    </>
  );
}

/** 2.34: Vaults group widget configuration inside WidgetConfigForm. */
function VaultsForm({ cfg, onChange }: { cfg: WidgetConfig<'vaults'>; onChange: (c: Record<string, unknown>) => void }) {
  const [picking, setPicking] = useState(false);
  return (
    <>
      <TextSetting name={t('Titel')} value={cfg.title} placeholder={t('Vaults')} maxLength={60} onChange={(title) => onChange({ title })} />
      <SegmentedSetting
        name={t('Welche Vaults?')}
        value={cfg.scope}
        options={[
          { value: 'all', label: t('Alle') },
          { value: 'own', label: t('Eigene') },
          { value: 'shared', label: t('Geteilte') },
          ...(cfg.scope === 'group' ? [{ value: 'group' as const, label: t('Gruppe') }] : []),
          { value: 'pinned', label: t('Auswahl') },
        ]}
        onChange={(scope) => onChange({ scope })}
      />
      <SegmentedSetting
        name={t('Darstellung')}
        value={cfg.layout}
        options={[
          { value: 'grid', label: t('Kacheln') },
          { value: 'list', label: t('Liste') },
          { value: 'compact', label: t('Kompakt') },
        ]}
        onChange={(layout) => onChange({ layout })}
      />
      <ToggleSetting name={t('Kurse ausblenden')} checked={cfg.excludeCourses} onChange={(excludeCourses) => onChange({ excludeCourses })} />
      <SettingItem name={t('Auswahl & Reihenfolge')}>
        <button type="button" className="btn small" onClick={() => setPicking(true)}>
          {t('Vaults wählen …')}
        </button>
      </SettingItem>
      {picking && <VaultGroupEditor cfg={cfg} onSave={onChange} onClose={() => setPicking(false)} />}
    </>
  );
}

/** 2.32 (B): path or one course; the course from the reader's list (empty = the one worked on last). */
function CourseForm({ cfg, onChange }: { cfg: WidgetConfig<'course'>; onChange: (c: Record<string, unknown>) => void }) {
  const [courses, setCourses] = useState<CourseSummaryDTO[] | null>(null);
  useEffect(() => {
    let live = true;
    api.courses().then(
      (list) => live && setCourses(list),
      () => live && setCourses([]),
    );
    return () => {
      live = false;
    };
  }, []);
  return (
    <>
      <SegmentedSetting
        name={t('Zeigt')}
        value={cfg.mode}
        options={[
          { value: 'path', label: t('Dein Pfad') },
          { value: 'course', label: t('Ein Kurs') },
        ]}
        onChange={(mode) => onChange({ mode })}
      />
      {cfg.mode === 'course' && (
        <SelectSetting
          name={t('Kurs')}
          value={cfg.courseId}
          options={[['', t('Zuletzt bearbeiteter Kurs')] as [string, string], ...(courses ?? []).map((c) => [c.vaultId, c.name] as [string, string])]}
          onChange={(courseId) => onChange({ courseId })}
        />
      )}
    </>
  );
}

export function WidgetConfigForm({ widget, onChange }: { widget: Widget; onChange: (c: Record<string, unknown>) => void }) {
  switch (widget.type) {
    case 'greeting':
      return <GreetingForm cfg={widget.config as WidgetConfig<'greeting'>} onChange={onChange} />;
    case 'clock': {
      const c = widget.config as WidgetConfig<'clock'>;
      return (
        <>
          <ToggleSetting name={t('Uhrzeit anzeigen')} checked={c.showTime} onChange={(showTime) => onChange({ showTime })} />
          {c.showTime && <ToggleSetting name={t('Sekunden anzeigen')} checked={c.seconds} onChange={(seconds) => onChange({ seconds })} />}
          <ToggleSetting name={t('Datum anzeigen')} checked={c.showDate} onChange={(showDate) => onChange({ showDate })} />
          {c.showDate && (
            <TextSetting
              name={t('Datumsformat')}
              desc={t('Zeichen wie YYYY, MM, MMMM, DD, D, dddd, ddd; Text in [Klammern] bleibt erhalten.')}
              value={c.dateFormat}
              placeholder={t('dddd, D. MMMM YYYY')}
              onChange={(dateFormat) => onChange({ dateFormat })}
            />
          )}
        </>
      );
    }
    case 'weather':
      return <WeatherForm cfg={widget.config as WidgetConfig<'weather'>} onChange={onChange} />;
    case 'text':
      return <TextForm cfg={widget.config as WidgetConfig<'text'>} onChange={onChange} />;
    case 'recent': {
      const c = widget.config as WidgetConfig<'recent'>;
      return (
        <>
          <SelectSetting
            name={t('Liste')}
            value={c.mode}
            options={[
              ['opened', t('Zuletzt geöffnet')],
              ['edited', t('Zuletzt bearbeitet')],
            ]}
            onChange={(mode) => onChange({ mode })}
          />
          <NumberSetting name={t('Anzahl')} value={c.count} min={3} max={20} onChange={(count) => onChange({ count })} />
        </>
      );
    }
    case 'continue':
      return (
        <SelectSetting
          name={t('Zeigt')}
          value={(widget.config as WidgetConfig<'continue'>).mode}
          options={[
            ['edited', t('Zuletzt bearbeitete Notiz')],
            ['opened', t('Zuletzt geöffnete Notiz')],
          ]}
          onChange={(mode) => onChange({ mode })}
        />
      );
    case 'spacer':
      return (
        <NumberSetting
          name={t('Höhe')}
          desc={t('Leerer Abstand zwischen Widgets bzw. zur Suche.')}
          value={(widget.config as WidgetConfig<'spacer'>).height}
          min={4}
          max={400}
          step={4}
          unit="px"
          onChange={(height) => onChange({ height })}
        />
      );
    case 'note':
      return <NoteForm cfg={widget.config as WidgetConfig<'note'>} onChange={onChange} />;
    case 'custom':
      return <CustomForm cfg={widget.config as WidgetConfig<'custom'>} onChange={onChange} />;
    case 'review':
      return (
        <SegmentedSetting
          name={t('Zeitraum')}
          desc={t('Welche Änderungen die KI zusammenfasst. Geschützte Notizen werden nur gezählt, nie gelesen.')}
          value={(widget.config as WidgetConfig<'review'>).since}
          options={[
            { value: 'today', label: t('Heute') },
            { value: 'yesterday', label: t('Seit gestern') },
          ]}
          onChange={(since) => onChange({ since })}
        />
      );
    case 'course':
      return <CourseForm cfg={widget.config as WidgetConfig<'course'>} onChange={onChange} />;
    case 'aiApp':
      // The app is chosen in "Meine Apps" ("Auf die Startseite"); its state is kept there.
      return (
        <SettingItem name={t('App')} desc={t('Gewählt in „Meine Apps“ im KI-Modus. Der Stand ist derselbe wie dort.')}>
          <button className="btn small" onClick={() => navigate({ name: 'ai', chatId: null, apps: true, appId: (widget.config as WidgetConfig<'aiApp'>).appId || null })}>
            {t('In „Meine Apps“ öffnen')}
          </button>
        </SettingItem>
      );
    case 'module':
      return <ModuleWidgetForm cfg={widget.config as WidgetConfig<'module'>} onChange={onChange} />;
    case 'vaults':
      return <VaultsForm cfg={widget.config as WidgetConfig<'vaults'>} onChange={onChange} />;
    case 'aiQuick':
      return <AiQuickForm cfg={widget.config as WidgetConfig<'aiQuick'>} onChange={onChange} />;
    case 'bookmarks':
      return <BookmarksForm cfg={widget.config as WidgetConfig<'bookmarks'>} onChange={onChange} />;
  }
}

/** Multi-line text, saved when the field loses focus. */
function TextAreaSetting({ name, desc, value, onChange, rows = 3, maxLength, placeholder, mono }: { name: string; desc?: ReactNode; value: string; onChange: (v: string) => void; rows?: number; maxLength?: number; placeholder?: string; mono?: boolean }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  useCommitOnUnmount(() => draft !== value && onChange(draft));
  return (
    <SettingItem name={name} desc={desc} wide>
      <textarea
        className={`input ${mono ? 'mono' : ''}`}
        rows={rows}
        aria-label={name}
        maxLength={maxLength}
        placeholder={placeholder}
        spellCheck={!mono}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft !== value && onChange(draft)}
      />
    </SettingItem>
  );
}

function GreetingForm({ cfg, onChange }: { cfg: WidgetConfig<'greeting'>; onChange: (c: Record<string, unknown>) => void }) {
  return (
    <>
      <p className="hint">{t('Platzhalter: {list}. Jede Begrüßung gilt ab ihrer Uhrzeit bis zur nächsten. Eine Variante pro Zeile.', { list: placeholderHelp() })}</p>
      {(['morning', 'day', 'evening', 'night'] as GreetingPhase[]).map((p) => (
        <div key={p} className="greeting-row">
          <TextAreaSetting name={t(PHASE_LABELS[p])} value={cfg[p]} rows={2} maxLength={2000} onChange={(v) => onChange({ [p]: v })} />
          <SettingItem name={t('ab')}>
            <input
              type="time"
              className="input small"
              aria-label={t('{phase} ab', { phase: t(PHASE_LABELS[p]) })}
              value={cfg[`${p}From`]}
              onChange={(e) => /^\d\d:\d\d$/.test(e.target.value) && onChange({ [`${p}From`]: e.target.value })}
            />
          </SettingItem>
        </div>
      ))}
      <ToggleSetting
        name={t('Rotierende Begrüßungen')}
        desc={t('Bei jedem Aufruf eine andere Variante der aktuellen Tageszeit. Aus: immer die erste Zeile.')}
        checked={cfg.rotate}
        onChange={(rotate) => onChange({ rotate })}
      />
      {cfg.rotate && (
        <ToggleSetting
          name={t('Eingebaute Sprüche mischen')}
          desc={t('Zusätzliche, teils humorvolle Begrüßungen passend zu Tageszeit und Wochentag – für jede Tageszeit, deren Standardtext du nicht geändert hast.')}
          checked={cfg.builtinPool}
          onChange={(builtinPool) => onChange({ builtinPool })}
        />
      )}

      <SettingsHeading>{t('Besondere Tage')}</SettingsHeading>
      <ToggleSetting
        name={t('Begrüßung an besonderen Tagen')}
        desc={t('Feiertage, Geburtstag und eigene Tage ersetzen an diesem Tag die normale Begrüßung.')}
        checked={cfg.specialDays}
        onChange={(specialDays) => onChange({ specialDays })}
      />
      {cfg.specialDays && <SpecialDaysForm cfg={cfg} onChange={onChange} />}

      <SettingsHeading>{t('Darstellung')}</SettingsHeading>
      <ToggleSetting name={t('Symbol für die Tageszeit')} desc={t('Sonnenaufgang, Sonne, Sonnenuntergang oder Mond in der Akzentfarbe.')} checked={cfg.icon} onChange={(icon) => onChange({ icon })} />
      <ToggleSetting name={t('Uhrzeit anzeigen')} checked={cfg.showTime} onChange={(showTime) => onChange({ showTime })} />
      <ToggleSetting name={t('Datum anzeigen')} checked={cfg.showDate} onChange={(showDate) => onChange({ showDate })} />
      {cfg.showDate && (
        <TextSetting name={t('Datumsformat')} desc={t('Zeichen wie YYYY, MM, MMMM, DD, D, dddd, ddd; Text in [Klammern] bleibt erhalten.')} value={cfg.dateFormat} placeholder={t('dddd, D. MMMM')} onChange={(dateFormat) => onChange({ dateFormat })} />
      )}
      <ToggleSetting name={t('Wetter anzeigen')} desc={t('Temperatur und Wetter klein unter der Begrüßung.')} checked={cfg.showWeather} onChange={(showWeather) => onChange({ showWeather })} />
      {cfg.showWeather && <PlacePicker cfg={cfg} onChange={onChange} />}
    </>
  );
}

const ICON_LABELS: Record<(typeof SPECIAL_DAY_ICONS)[number], string> = {
  cake: 'Torte',
  gift: 'Geschenk',
  tree: 'Tannenbaum',
  egg: 'Osterei',
  ghost: 'Gespenst',
  party: 'Konfetti',
  heart: 'Herz',
  star: 'Stern',
  sun: 'Sonne',
  flower: 'Blume',
};

/** Icon of a custom day: quick choice of the day icons, all others through the icon picker (as for vaults). */
function DayIconChoice({ value, onChange }: { value: string; onChange: (icon: string) => void }) {
  const [picker, setPicker] = useState(false);
  const quick: string[] = [...SPECIAL_DAY_ICONS];
  const ids = quick.includes(value) ? quick : [...quick, value];
  return (
    <div className="icon-picker day-icon-choice" role="group" aria-label={t('Symbol')}>
      {ids.map((id) => {
        const label = id in ICON_LABELS ? t(ICON_LABELS[id as keyof typeof ICON_LABELS]) : id;
        return (
          <button key={id} type="button" className={`icon-picker-item ${value === id ? 'active' : ''}`} aria-pressed={value === id} title={label} aria-label={label} onClick={() => onChange(id)}>
            <DayIcon id={id} size={16} />
          </button>
        );
      })}
      <button type="button" className="icon-picker-item icon-picker-more" title={t('Weitere Symbole …')} aria-label={t('Weitere Symbole')} onClick={() => setPicker(true)}>
        <Ellipsis size={16} />
      </button>
      {picker && (
        <IconPicker
          value={value}
          onClose={() => setPicker(false)}
          onPick={(id) => {
            onChange(id);
            setPicker(false);
          }}
        />
      )}
    </div>
  );
}

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

/** Month and day as two selects (MM-DD, no year); empty = not set when `allowEmpty`. */
function MonthDayInput({ value, onChange, label, allowEmpty }: { value: string; onChange: (v: string) => void; label: string; allowEmpty?: boolean }) {
  const [m, d] = value ? value.split('-').map(Number) : [0, 0];
  const days = m ? new Date(2024, m, 0).getDate() : 31;
  const set = (month: number, day: number) => {
    if (!month || !day) return onChange(allowEmpty ? '' : value);
    onChange(`${String(month).padStart(2, '0')}-${String(Math.min(day, new Date(2024, month, 0).getDate())).padStart(2, '0')}`);
  };
  return (
    <span className="row" style={{ gap: 4 }}>
      <select className="input small" aria-label={t('{label}: Tag', { label })} value={d || ''} onChange={(e) => set(m || 1, Number(e.target.value))}>
        {allowEmpty && <option value="">–</option>}
        {Array.from({ length: days }, (_, i) => i + 1).map((n) => (
          <option key={n} value={n}>
            {n}.
          </option>
        ))}
      </select>
      <select className="input small" aria-label={t('{label}: Monat', { label })} value={m || ''} onChange={(e) => set(Number(e.target.value), d || 1)}>
        {allowEmpty && <option value="">–</option>}
        {MONTHS.map((n) => (
          <option key={n} value={n}>
            {new Date(2024, n - 1, 1).toLocaleDateString(locale(), { month: 'long' })}
          </option>
        ))}
      </select>
      {allowEmpty && value && (
        <button className="icon-btn small" title={t('Entfernen')} aria-label={t('{label} entfernen', { label })} onClick={() => onChange('')}>
          <X size={13} />
        </button>
      )}
    </span>
  );
}

function SpecialDaysForm({ cfg, onChange }: { cfg: WidgetConfig<'greeting'>; onChange: (c: Record<string, unknown>) => void }) {
  const setDay = (id: SpecialDayId, p: { enabled?: boolean; text?: string }) => onChange({ days: { ...cfg.days, [id]: { ...cfg.days[id], ...p } } });
  const setCustom = (days: CustomDay[]) => onChange({ customDays: days });
  return (
    <>
      <SettingItem name={t('Dein Geburtstag')} desc={t('An diesem Tag gratuliert dir die Begrüßung.')}>
        <MonthDayInput label={t('Geburtstag')} value={cfg.birthday} allowEmpty onChange={(birthday) => onChange({ birthday })} />
      </SettingItem>
      <div className="special-days">
        {SPECIAL_DAY_IDS.map((id) => {
          const on = cfg.days[id]?.enabled !== false;
          return (
            <div key={id} className={`special-day ${on ? '' : 'is-off'}`} data-day={id}>
              <Toggle label={t(SPECIAL_DAY_LABELS[id])} checked={on} onChange={(enabled) => setDay(id, { enabled })} />
              <span className="special-day-name">{t(SPECIAL_DAY_LABELS[id])}</span>
              <DraftInput
                className="input small"
                aria-label={t('Text für {day}', { day: t(SPECIAL_DAY_LABELS[id]) })}
                value={cfg.days[id]?.text ?? ''}
                placeholder={t(SPECIAL_DAY_TEXTS[id])}
                maxLength={200}
                disabled={!on}
                onCommit={(text) => setDay(id, { text })}
              />
            </div>
          );
        })}
      </div>
      <h4 className="settings-subheading">{t('Eigene Tage')}</h4>
      {cfg.customDays.length === 0 && <p className="hint">{t('Zum Beispiel Jahrestage oder Namenstage: ein Datum, ein Text und ein Symbol.')}</p>}
      <div className="special-days">
        {cfg.customDays.map((d, i) => {
          const update = (p: Partial<CustomDay>) => setCustom(cfg.customDays.map((x, j) => (j === i ? { ...x, ...p } : x)));
          return (
            <div key={d.id} className="special-day custom" data-custom-day={d.id}>
              <MonthDayInput label={t('Datum')} value={d.date} onChange={(date) => update({ date })} />
              <DayIconChoice value={d.icon} onChange={(icon) => update({ icon })} />
              <DraftInput className="input small" aria-label={t('Text')} value={d.text} placeholder={t('z. B. Alles Gute zum Jahrestag, {name}!')} maxLength={200} onCommit={(text) => update({ text })} />
              <button className="icon-btn small" title={t('Entfernen')} aria-label={t('Tag entfernen')} onClick={() => setCustom(cfg.customDays.filter((_, j) => j !== i))}>
                <Trash2 size={14} />
              </button>
            </div>
          );
        })}
      </div>
      <button
        className="btn small"
        disabled={cfg.customDays.length >= 50}
        onClick={() => {
          const now = new Date();
          setCustom([...cfg.customDays, { id: `day-${Math.random().toString(36).slice(2, 10)}`, date: `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`, text: '', icon: 'star' }]);
        }}
      >
        <Plus size={14} /> {t('Eigenen Tag hinzufügen')}
      </button>
    </>
  );
}

/** Text input that saves on blur / Enter. */
function DraftInput({ value, onCommit, ...rest }: { value: string; onCommit: (v: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  useCommitOnUnmount(() => draft !== value && onCommit(draft.trim()));
  return (
    <input
      {...rest}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== value && onCommit(draft.trim())}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

/** Example for a first custom widget. */
const EXAMPLE_PRESET = {
  html: '<div class="box">\n  <div class="big">{uhrzeit}</div>\n  <div class="small">{wochentag}, {datum} · {wetter.temp}° {wetter.text}</div>\n  <div class="quote" id="quote"></div>\n</div>',
  css: '.box { text-align: center; padding: 8px; }\n.big { font-size: 40px; font-weight: 600; color: var(--accent); }\n.small { color: var(--text-muted); }\n.quote { margin-top: 8px; font-style: italic; }',
  js: "const quotes = ['Schreib es auf, bevor es weg ist.', 'Kleine Schritte sind auch Schritte.', 'Ordnung ist das halbe Denken.'];\nconst q = document.getElementById('quote');\nconst day = Math.floor(Date.now() / 86400000);\nq.textContent = quotes[day % quotes.length];\nvault.on('update', (data) => { document.querySelector('.big').textContent = data.uhrzeit; });",
};

function CustomForm({ cfg, onChange }: { cfg: WidgetConfig<'custom'>; onChange: (c: Record<string, unknown>) => void }) {
  const presets = useSettings((s) => s.settings.home.presets);
  const [tab, setTab] = useState<'html' | 'css' | 'js'>('html');
  const [draft, setDraft] = useState({ html: cfg.html, css: cfg.css, js: cfg.js });
  const [preview, setPreview] = useState({ html: cfg.html, css: cfg.css, js: cfg.js });
  const vars = useCustomVars();
  const json = JSON.stringify(vars);
  const stableVars = useMemo(() => JSON.parse(json) as Record<string, unknown>, [json]);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setDraft({ html: cfg.html, css: cfg.css, js: cfg.js }), [cfg.html, cfg.css, cfg.js]);
  // Live preview a moment after typing stops (a new sandbox per change).
  useEffect(() => {
    const id = setTimeout(() => setPreview(draft), 600);
    return () => clearTimeout(id);
  }, [draft]);
  const dirty = draft.html !== cfg.html || draft.css !== cfg.css || draft.js !== cfg.js;
  const save = () => dirty && onChange({ ...draft });
  const insert = (text: string) => {
    const el = area.current;
    const cur = draft[tab];
    const at = el ? el.selectionStart : cur.length;
    const end = el ? el.selectionEnd : cur.length;
    setDraft({ ...draft, [tab]: cur.slice(0, at) + text + cur.slice(end) });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + text.length, at + text.length);
    });
  };
  const current = presets.find((p) => p.id === cfg.presetId);
  return (
    <>
      <p className="hint">
        {t('HTML, CSS und JavaScript laufen abgeschottet in einer Sandbox in deinem Browser – nie auf dem Server. Das Widget hat keinen Zugriff auf deine Anmeldung, deine Vaults oder diese Seite, darf aber Daten per https aus dem Internet laden.')}
      </p>
      <div className="row wrap" style={{ gap: 6, marginBottom: 8 }}>
        <select
          className="input small"
          aria-label={t('Preset laden')}
          value=""
          onChange={(e) => {
            const v = e.target.value;
            if (v === '__example') onChange({ ...EXAMPLE_PRESET, presetId: '' });
            else {
              const p = presets.find((x) => x.id === v);
              if (p) onChange({ html: p.html, css: p.css, js: p.js, presetId: p.id });
            }
          }}
        >
          <option value="">{t('Preset laden …')}</option>
          {presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          <option value="__example">{t('Beispiel: Uhr mit Spruch des Tages')}</option>
        </select>
        <button
          className="btn small"
          disabled={presets.length >= 50 && !current}
          onClick={async () => {
            const name = await prompt({ title: t('Als Preset speichern'), label: t('Name'), value: current?.name ?? '', okLabel: t('Speichern'), maxLength: 60 });
            if (!name) return;
            const existing = presets.find((p) => p.name === name);
            const id = existing?.id ?? `preset-${Math.random().toString(36).slice(2, 10)}`;
            const entry = { id, name, ...draft };
            updateSettings({ home: { presets: existing ? presets.map((p) => (p.id === id ? entry : p)) : [...presets, entry] } });
            onChange({ ...draft, presetId: id });
          }}
        >
          <Save size={14} /> {t('Als Preset speichern')}
        </button>
        {current && (
          <>
            <button
              className="btn small ghost"
              onClick={async () => {
                const name = await prompt({ title: t('Preset umbenennen'), label: t('Name'), value: current.name, okLabel: t('Umbenennen'), maxLength: 60 });
                if (name) updateSettings({ home: { presets: presets.map((p) => (p.id === current.id ? { ...p, name } : p)) } });
              }}
            >
              {t('Umbenennen')}
            </button>
            <button
              className="btn small danger solid"
              onClick={async () => {
                if (await confirm({ title: t('Preset löschen?'), message: t('„{name}“ wird aus deinen Presets entfernt. Widgets behalten ihren Code.', { name: current.name }), okLabel: t('Löschen'), danger: true }))
                  updateSettings({ home: { presets: presets.filter((p) => p.id !== current.id) } });
              }}
            >
              {t('Preset löschen')}
            </button>
          </>
        )}
      </div>
      <div className="code-tabs" role="tablist">
        {(['html', 'css', 'js'] as const).map((k) => (
          <button key={k} role="tab" aria-selected={tab === k} className={`code-tab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>
            {k === 'js' ? 'JavaScript' : k.toUpperCase()}
          </button>
        ))}
        <div className="spacer" />
        {dirty && (
          <button className="btn small primary" onClick={save}>
            {t('Übernehmen')}
          </button>
        )}
      </div>
      <textarea
        ref={area}
        className="input mono custom-code"
        rows={10}
        spellCheck={false}
        aria-label={tab === 'js' ? 'JavaScript' : tab.toUpperCase()}
        maxLength={20_000}
        value={draft[tab]}
        placeholder={tab === 'html' ? t('<h3>Hallo {vorname}</h3>') : tab === 'css' ? t('h3 { color: var(--accent); }') : t('vault.on(\'update\', (data) => { … })')}
        onChange={(e) => setDraft({ ...draft, [tab]: e.target.value })}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Tab' && !e.shiftKey) {
            e.preventDefault();
            insert('  ');
          }
        }}
      />
      <div className="custom-vars">
        <span className="faint small">{t('Variablen (Klick fügt ein):')}</span>
        {CUSTOM_VARIABLES.map(([k, desc]) => (
          <button key={k} className="var-chip" title={t(desc)} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(tab === 'js' ? `vault.data.${k}` : `{${k}}`)}>
            {k}
          </button>
        ))}
      </div>
      <p className="hint">{t('In JavaScript stehen die Werte unter vault.data bereit; vault.on(\'update\', fn) meldet jede Minute neue Werte. Ohne JavaScript wird das HTML automatisch aktualisiert.')}</p>
      <SelectSetting
        name={t('Höhe')}
        value={cfg.height === 'auto' ? 'auto' : 'fixed'}
        options={[
          ['auto', t('Automatisch')],
          ['fixed', t('Fest')],
        ]}
        onChange={(v) => onChange({ height: v === 'auto' ? 'auto' : 200 })}
      />
      {cfg.height !== 'auto' && <NumberSetting name={t('Feste Höhe')} value={cfg.height} min={40} max={800} step={10} unit="px" onChange={(height) => onChange({ height })} />}
      <h4 className="settings-subheading">{t('Vorschau')}</h4>
      <div className="custom-preview widget">
        <SandboxFrame html={preview.html} css={preview.css} js={preview.js} height={cfg.height} vars={stableVars} title={t('Vorschau')} />
      </div>
    </>
  );
}

type PlaceConfig = { place: string; unit: 'c' | 'f' };

/** Place search (Open-Meteo geocoding through the server) and unit; shared by the weather and greeting widgets. */
function PlacePicker({ cfg, onChange }: { cfg: PlaceConfig; onChange: (c: Record<string, unknown>) => void }) {
  const enabled = useApp((s) => s.info?.weatherEnabled ?? true);
  const [query, setQuery] = useState('');
  const [places, setPlaces] = useState<GeoPlaceDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  useEffect(() => {
    if (query.trim().length < 2) return setPlaces(null);
    const t = setTimeout(() => {
      api
        .geocode(query)
        .then((p) => (setPlaces(p), setError(null)))
        .catch((e: Error) => setError(e.message));
    }, 350);
    return () => clearTimeout(t);
  }, [query]);
  if (!enabled) return <p className="hint">{t('Das Wetter ist auf diesem Server deaktiviert (WEATHER_ENABLED=false).')}</p>;
  return (
    <>
      <SettingItem
        name={t('Ort')}
        desc={
          cfg.place ? (
            <span>
              <MapPin size={12} /> {cfg.place}
            </span>
          ) : (
            t('Noch kein Ort gewählt.')
          )
        }
        wide
        htmlFor={id}
      >
        <div className="place-search">
          <input id={id} className="input small" type="search" placeholder={t('Ort suchen …')} value={query} onChange={(e) => setQuery(e.target.value)} />
          {error && <div className="hint warn">{error}</div>}
          {places && (
            <ul className="place-results" role="listbox" aria-label={t('Orte')}>
              {places.length === 0 && <li className="faint small">{t('Kein Ort gefunden.')}</li>}
              {places.map((p) => (
                <li key={`${p.lat},${p.lon}`}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={false}
                    className="place-result"
                    onClick={() => {
                      onChange({ place: p.name, lat: p.lat, lon: p.lon });
                      setQuery('');
                      setPlaces(null);
                    }}
                  >
                    <strong>{p.name}</strong> <span className="faint small">{[p.region, p.country].filter(Boolean).join(', ')}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </SettingItem>
      <SelectSetting
        name={t('Einheit')}
        value={cfg.unit}
        options={[
          ['c', t('Grad Celsius (°C)')],
          ['f', t('Grad Fahrenheit (°F)')],
        ]}
        onChange={(unit) => onChange({ unit })}
      />
      <p className="hint">{t('Wetterdaten von Open-Meteo, abgerufen über den Server (der Browser kontaktiert keine Dritten).')}</p>
    </>
  );
}

function WeatherForm({ cfg, onChange }: { cfg: WidgetConfig<'weather'>; onChange: (c: Record<string, unknown>) => void }) {
  return (
    <>
      <PlacePicker cfg={cfg} onChange={onChange} />
      <ToggleSetting name={t('Vorhersage für 3 Tage')} checked={cfg.forecast} onChange={(forecast) => onChange({ forecast })} />
    </>
  );
}

function TextForm({ cfg, onChange }: { cfg: WidgetConfig<'text'>; onChange: (c: Record<string, unknown>) => void }) {
  const [draft, setDraft] = useState(cfg.text);
  useEffect(() => setDraft(cfg.text), [cfg.text]);
  useCommitOnUnmount(() => draft !== cfg.text && onChange({ text: draft }));
  return (
    <>
      <TextSetting name={t('Überschrift')} value={cfg.title} placeholder={t('optional')} onChange={(title) => onChange({ title })} />
      <SettingItem name={t('Text')} desc={t('Markdown und Platzhalter: {list}', { list: placeholderHelp() })} wide>
        <textarea
          className="input"
          rows={5}
          aria-label={t('Text')}
          maxLength={4000}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => draft !== cfg.text && onChange({ text: draft })}
        />
      </SettingItem>
    </>
  );
}

function NoteForm({ cfg, onChange }: { cfg: WidgetConfig<'note'>; onChange: (c: Record<string, unknown>) => void }) {
  const [vaults, setVaults] = useState<VaultDTO[]>([]);
  const [paths, setPaths] = useState<string[]>([]);
  const listId = useId();
  useEffect(() => {
    api
      .vaults()
      .then(setVaults)
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!cfg.vaultId) return setPaths([]);
    api
      .tree(cfg.vaultId)
      .then((t) =>
        setPaths(
          t
            .filter((e) => e.type === 'file' && isMarkdown(e.path))
            .map((e) => e.path)
            .sort((a, b) => a.localeCompare(b, locale())),
        ),
      )
      .catch(() => setPaths([]));
  }, [cfg.vaultId]);
  return (
    <>
      <SelectSetting
        name={t('Vault')}
        value={cfg.vaultId}
        options={[['', t('Vault wählen …')] as [string, string], ...vaults.map((v) => [v.id, v.name] as [string, string])]}
        onChange={(vaultId) => onChange({ vaultId, path: '' })}
      />
      {cfg.vaultId && (
        <>
          <datalist id={listId}>
            {paths.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
          <TextSetting name={t('Notiz')} desc={t('Pfad im Vault, z. B. Projekte/Ideen.md')} value={cfg.path} list={listId} placeholder={t('Notiz.md')} onChange={(path) => onChange({ path: path.trim() })} />
        </>
      )}
      <NumberSetting name={t('Maximale Höhe')} value={cfg.maxHeight} min={120} max={1200} step={20} unit="px" onChange={(maxHeight) => onChange({ maxHeight })} />
    </>
  );
}
