import { useEffect, useRef, useState } from 'react';
import { CalendarCheck, CalendarClock, Clock, FileText, Play, Plus, Trash2, Zap } from 'lucide-react';
import {
  AI_SCHEDULE_NAME_MAX,
  AI_SCHEDULE_PROMPT_MAX,
  t,
  type AiDueTrigger,
  type AiNoteTrigger,
  type AiScheduleDTO,
  type AiScheduleInput,
  type AiScheduleRunDTO,
  type AiScheduleToolCatalog,
  type AiScheduleTrigger,
  type AiTimeTrigger,
  type VaultDTO,
} from '@vault/shared';
import { api } from '../../../lib/connection';
import { toast, toastError } from '../../../lib/store';
import { confirm, Modal } from '../../../components/ui';
import { Segmented, SettingItem, SettingsHeading, ToggleSetting } from '../../../components/settings-ui';
import { fillNodes } from '../../../components/fill-nodes';
import { useAi } from '../store';
import { FieldSetting, NumberField, PromptSetting, useField } from './task-fields';
import { cleanFolder, effectiveTz, runnerPatch, runnerValue, scopeForTrigger, triggerOfKind, withRepeat, type Repeat, type TriggerKind } from './schedule-logic';
import { clock, intervalText, LEAD_OPTIONS, leadText, splitInterval, toggleDay, triggerText, whenText, WEEKDAY_SHORT } from './schedule-text';
import { RunHistory } from './RunHistory';
import { TaskAccess } from './TaskAccess';

type Tab = 'edit' | 'access' | 'runs';

/**
 * The editor of a scheduled task (2.22, preview sections 5 and 6): a dialog in the style of the preset editor with the
 * tabs "Aufgabe" and "Verlauf". A stored task saves every change at once; a new one (`task` without id) is a draft
 * until "Anlegen". Below: "Jetzt ausführen", delete (asks first), "Fertig".
 */
export function TaskEditor({
  task,
  draft: initialDraft,
  vaults,
  onSaved,
  onCreated,
  onDeleted,
  onClose,
}: {
  task: AiScheduleDTO | null;
  /** A new task: its first values (not stored yet). */
  draft?: AiScheduleInput;
  /** The tools a task may allow (picked for a new one); the tab "Zugriff" loads its own, with every MCP server. */
  catalog?: AiScheduleToolCatalog | null;
  vaults: VaultDTO[];
  onSaved: (t: AiScheduleDTO) => void;
  onCreated: (t: AiScheduleDTO) => void;
  onDeleted: (id: string) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<AiScheduleInput | null>(task ? null : (initialDraft ?? null));
  const [tab, setTab] = useState<Tab>('edit');
  const [runs, setRuns] = useState<AiScheduleRunDTO[] | null>(null);
  const [busy, setBusy] = useState(false);
  const tabs = useRef<HTMLDivElement>(null);
  const live = !task;
  const value: AiScheduleInput = task ?? draft!;
  /** Saves of a stored task go one after another (each builds on the one before). */
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const save = (patch: Partial<AiScheduleInput>): Promise<boolean> => {
    if (!task) {
      setDraft((d) => (d ? { ...d, ...patch } : d));
      return Promise.resolve(true);
    }
    const run = queue.current.then(() =>
      api.updateAiSchedule(task.id, patch).then(
        (s) => {
          onSaved(s);
          return true;
        },
        (e) => {
          toastError(e);
          return false;
        },
      ),
    );
    queue.current = run;
    return run;
  };

  const loadRuns = async () => {
    if (!task) return;
    try {
      setRuns(await api.aiScheduleRuns(task.id, 100));
    } catch (e) {
      toastError(e);
    }
  };
  useEffect(() => {
    void loadRuns();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.id]);
  // While a run is under way the history follows it.
  const running = runs?.some((r) => r.status === 'running');
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void loadRuns(), 2000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, task?.id]);
  // A run that ended changes the task (last status, next run, "braucht dich").
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running && task) void api.aiSchedule(task.id).then(onSaved, () => undefined);
    wasRunning.current = !!running;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);

  const create = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      onCreated(await api.createAiSchedule({ ...draft, name: draft.name.trim(), prompt: draft.prompt.trim() }));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const runNow = async () => {
    if (!task) return;
    setBusy(true);
    try {
      const run = await api.runAiSchedule(task.id);
      if (run.status === 'skipped') toast(run.error ?? t('Der Lauf wurde übersprungen.'), 'error');
      setTab('runs');
      await loadRuns();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!task) return;
    const ok = await confirm({ title: t('Aufgabe löschen?'), message: t('„{name}“ wird mit ihrem Verlauf gelöscht. Die Chats der Läufe bleiben erhalten.', { name: task.name }), okLabel: t('Löschen'), danger: true });
    if (!ok) return;
    try {
      await api.deleteAiSchedule(task.id);
      onDeleted(task.id);
    } catch (e) {
      toastError(e);
    }
  };

  const pick = (next: Tab) => {
    setTab(next);
    if (next === 'runs') void loadRuns();
  };
  const order: Tab[] = task ? ['edit', 'access', 'runs'] : ['edit', 'access'];
  const onTabKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const next = order[(order.indexOf(tab) + (e.key === 'ArrowRight' ? 1 : order.length - 1)) % order.length];
    pick(next);
    requestAnimationFrame(() => tabs.current?.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus());
  };
  const ready = !!draft && !!draft.name.trim() && !!draft.prompt.trim();
  const dirty = !!draft && (!!draft.name.trim() || !!draft.prompt.trim());

  return (
    <Modal
      title={task ? t('Aufgabe bearbeiten') : t('Neue Aufgabe')}
      onClose={onClose}
      className="ai-task-dialog"
      wide
      dirty={dirty}
      footer={
        task ? (
          <>
            <button className="btn" disabled={busy || !!task.adminPaused} title={task.adminPaused ? t('Ein Admin hat die Aufgabe pausiert. Nur ein Admin kann sie fortsetzen.') : undefined} onClick={() => void runNow()}>
              <Play size={14} /> {t('Jetzt ausführen')}
            </button>
            <button className="btn danger ai-task-delete" title={t('Aufgabe löschen')} aria-label={t('Aufgabe löschen')} onClick={() => void remove()}>
              <Trash2 size={14} />
              <span>{t('Löschen')}</span>
            </button>
            <span className="spacer" />
            <button className="btn primary" onClick={onClose}>
              {t('Fertig')}
            </button>
          </>
        ) : (
          <>
            <span className="setting-desc">{ready ? t('Danach wird jede Änderung sofort gespeichert.') : t('Name und Auftrag fehlen noch.')}</span>
            <span className="spacer" />
            <button className="btn" onClick={onClose}>
              {t('Abbrechen')}
            </button>
            <button className="btn primary" disabled={!ready || busy} onClick={() => void create()}>
              <Plus size={14} /> {t('Anlegen')}
            </button>
          </>
        )
      }
    >
      <div className="modal-body">
        <div className="tabs" ref={tabs} role="tablist" aria-label={t('Aufgabe')} onKeyDown={onTabKey}>
          {(
            [
              ['edit', t('Aufgabe')],
              ['access', t('Zugriff')],
              ...(task ? [['runs', t('Verlauf')]] : []),
            ] as [Tab, string][]
          ).map(([k, label]) => (
            <button key={k} type="button" role="tab" data-tab={k} aria-selected={tab === k} tabIndex={tab === k ? 0 : -1} className={tab === k ? 'active' : ''} onClick={() => pick(k)}>
              {label}
              {k === 'runs' && task && runs && runs.length > 0 && <span className={`badge ${task.attention ? 'badge-warn' : ''}`}>{task.attention || runs.length}</span>}
            </button>
          ))}
        </div>
        {tab === 'edit' ? (
          <div role="tabpanel" aria-label={t('Aufgabe')}>
            <TaskForm value={value} task={task} live={live} save={save} vaults={vaults} />
          </div>
        ) : tab === 'access' || !task ? (
          <div role="tabpanel" aria-label={t('Zugriff')}>
            <TaskAccess value={value} task={task} save={save} vaults={vaults} />
          </div>
        ) : (
          <div role="tabpanel" aria-label={t('Verlauf')}>
            <RunHistory task={task} runs={runs} vaults={vaults} onSaved={onSaved} onRuns={setRuns} reload={loadRuns} runNow={runNow} busy={busy} />
          </div>
        )}
      </div>
    </Modal>
  );
}

/** The name of the task, at the top like a preset's. */
function NameField({ value, save, live }: { value: string; save: (v: string) => Promise<boolean>; live: boolean }) {
  const f = useField(value, (v) => (v.trim() || live ? save(live ? v : v.trim()) : false), live);
  return (
    <div className="ai-presets-name">
      <input
        className="input ai-presets-name-input"
        aria-label={t('Name')}
        placeholder={t('Name, z. B. Morgen-Briefing')}
        value={f.draft}
        maxLength={AI_SCHEDULE_NAME_MAX}
        autoFocus={live}
        onChange={(e) => f.change(e.target.value)}
        onBlur={f.commit}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
    </div>
  );
}

function TaskForm({ value, task, live, save, vaults }: { value: AiScheduleInput; task: AiScheduleDTO | null; live: boolean; save: (p: Partial<AiScheduleInput>) => Promise<boolean>; vaults: VaultDTO[] }) {
  const config = useAi((s) => s.config);
  const presets = useAi((s) => s.presets);
  const folders = useAi((s) => s.folders);
  const models = (config?.models ?? []).filter((m) => m.kind !== 'image');
  const maxTurns = config?.automation?.maxGoalTurns ?? 30;
  const trigger = value.trigger;
  const setTrigger = (next: AiScheduleTrigger) => save({ trigger: next });
  const kind = trigger.kind;
  const firstVault = vaults[0]?.id ?? '';
  return (
    <div className="ai-task-grid">
      <div>
        <NameField value={value.name} live={live} save={(name) => save({ name })} />
        <PromptSetting name={t('Auftrag an die KI')} desc={t('Was sie bei jedem Lauf tun soll.')} value={value.prompt} live={live} maxLength={AI_SCHEDULE_PROMPT_MAX} placeholder={t('z. B. Fasse neue Notizen in /Inbox in je einem Satz zusammen.')} onCommit={(prompt) => save({ prompt: live ? prompt : prompt.trim() })} />
        <SettingsHeading>{t('Auslöser')}</SettingsHeading>
        <Segmented<TriggerKind>
          label={t('Auslöser')}
          className="ai-task-trigger"
          value={kind}
          options={[
            { value: 'time', label: t('Zeit'), icon: <Clock size={14} /> },
            { value: 'note', label: t('Notiz-Ereignis'), icon: <FileText size={14} /> },
            { value: 'due', label: t('Fällige Aufgabe'), icon: <CalendarCheck size={14} /> },
          ]}
          onChange={(k) => {
            if (k !== 'time' && !firstVault) return toast(t('Dafür brauchst du einen Vault.'), 'error');
            const next = triggerOfKind(k, trigger, firstVault, effectiveTz());
            // A new task started by notes or due tasks works in the vault of its trigger (P1-02); stored ones keep theirs.
            void save(live ? { trigger: next, scope: scopeForTrigger(value.scope, next) } : { trigger: next });
          }}
        />
        {trigger.kind === 'time' ? (
          <TimeFields trigger={trigger} live={live} task={task} onChange={setTrigger} />
        ) : trigger.kind === 'note' ? (
          <NoteFields trigger={trigger} live={live} vaults={vaults} onChange={setTrigger} />
        ) : (
          <DueFields trigger={trigger} live={live} task={task} vaults={vaults} onChange={setTrigger} />
        )}
      </div>
      <div>
        <SettingsHeading>{t('Ausführung')}</SettingsHeading>
        <SettingItem name={t('Modell oder Preset')} htmlFor="ai-task-runner">
          <select id="ai-task-runner" className="input small" value={runnerValue(value)} onChange={(e) => void save(runnerPatch(e.target.value))}>
            <option value="">{t('Standardmodell')}</option>
            {presets.length > 0 && (
              <optgroup label={t('Presets')}>
                {presets.map((p) => (
                  <option key={p.id} value={`p:${p.id}`}>
                    {p.symbol ? `${p.symbol} ${p.name}` : p.name}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label={t('Modelle')}>
              {models.map((m) => (
                <option key={m.id} value={`m:${m.id}`}>
                  {m.name}
                </option>
              ))}
            </optgroup>
          </select>
        </SettingItem>
        <SettingItem name={t('Ergebnis')} desc={t('Ein neuer Chat je Lauf hält den Verlauf kurz; derselbe Chat sammelt alles an einer Stelle.')} wide>
          <Segmented<'new' | 'same'>
            label={t('Ergebnis')}
            value={value.target}
            options={[
              { value: 'new', label: t('Neuer Chat je Lauf') },
              { value: 'same', label: t('Immer derselbe Chat') },
            ]}
            onChange={(target) => void save({ target })}
          />
        </SettingItem>
        <SettingItem name={t('Ordner')} desc={t('KI-Ordner für die Chats der Läufe.')} htmlFor="ai-task-folder">
          <select id="ai-task-folder" className="input small" value={value.folderId ?? ''} onChange={(e) => void save({ folderId: e.target.value || null })}>
            <option value="">{t('Kein Ordner')}</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </SettingItem>
        <NumberField name={t('Höchstens Runden')} desc={t('Mehr als eine Runde: Die Aufgabe läuft wie ein Ziel (/goal) – die KI plant Runden, hält ihren Fortschritt fest, und nach jeder Runde prüft ein Prüfer, ob sie erledigt ist.')} value={value.maxTurns} live={live} min={1} max={maxTurns} onCommit={(maxTurns) => save({ maxTurns })} />
        {/* 2.32 (E): failed runs and runs that need the user notify anyway. */}
        <ToggleSetting name={t('Bei Abschluss benachrichtigen')} desc={t('Fehlschläge und „braucht dich“ melden sich immer.')} checked={!!value.notify} onChange={(notify) => void save({ notify })} />
      </div>
    </div>
  );
}

function TimeFields({ trigger, live, task, onChange }: { trigger: AiTimeTrigger; live: boolean; task: AiScheduleDTO | null; onChange: (t: AiScheduleTrigger) => Promise<boolean> }) {
  const days = WEEKDAY_SHORT();
  const minutes = trigger.everyMinutes ?? 120;
  const iv = splitInterval(minutes);
  const [unit, setUnit] = useState<'min' | 'h'>(iv.unit);
  useEffect(() => setUnit(iv.unit), [iv.unit]);
  const shown = unit === 'h' ? Math.max(1, Math.round(minutes / 60)) : minutes;
  const time = trigger.time ?? trigger.at?.split('T')[1] ?? '08:00';
  const date = trigger.at?.split('T')[0] ?? '';
  const next = task?.nextRunAt ? whenText(task.nextRunAt) : null;
  const zone = trigger.tz || effectiveTz();
  return (
    <>
      <SettingItem name={t('Wiederholung')} htmlFor="ai-task-repeat">
        <select id="ai-task-repeat" className="input small" value={trigger.repeat} onChange={(e) => void onChange(withRepeat(trigger, e.target.value as Repeat))}>
          <option value="once">{t('Einmalig')}</option>
          <option value="daily">{t('Täglich')}</option>
          <option value="weekly">{t('Wöchentlich')}</option>
          <option value="interval">{t('Alle … Minuten oder Stunden')}</option>
        </select>
      </SettingItem>
      {trigger.repeat === 'weekly' && (
        <SettingItem name={t('An diesen Tagen')} wide>
          <div className="ai-days" role="group" aria-label={t('Wochentage')}>
            {days.map((d, i) => (
              <button key={i} type="button" aria-pressed={!!trigger.days?.includes(i + 1)} onClick={() => void onChange({ ...trigger, days: toggleDay(trigger.days ?? [], i + 1) })}>
                {d}
              </button>
            ))}
          </div>
        </SettingItem>
      )}
      {trigger.repeat === 'once' && <FieldSetting name={t('Datum')} type="date" value={date} live={live} width={150} valid={(v) => /^\d{4}-\d{2}-\d{2}$/.test(v)} onCommit={(d) => onChange({ ...trigger, at: `${d}T${time}` })} />}
      {trigger.repeat === 'interval' && (
        <NumberField
          name={t('Alle')}
          desc={t('Mindestens 5 Minuten.')}
          label={t('Abstand')}
          value={shown}
          live={live}
          min={1}
          max={unit === 'h' ? 744 : 44640}
          onCommit={(n) => onChange({ ...trigger, everyMinutes: Math.max(5, unit === 'h' ? n * 60 : n) })}
          after={
            <select
              className="input small"
              aria-label={t('Einheit')}
              style={{ minWidth: 0, width: 'auto' }}
              value={unit}
              onChange={(e) => {
                const u = e.target.value as 'min' | 'h';
                setUnit(u);
                void onChange({ ...trigger, everyMinutes: Math.max(5, u === 'h' ? shown * 60 : shown) });
              }}
            >
              <option value="min">{t('Minuten')}</option>
              <option value="h">{t('Stunden')}</option>
            </select>
          }
        />
      )}
      {trigger.repeat !== 'interval' && (
        <FieldSetting
          name={t('Uhrzeit')}
          type="time"
          value={time}
          live={live}
          width={110}
          valid={(v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v)}
          onCommit={(v) => onChange(trigger.repeat === 'once' ? { ...trigger, at: `${date}T${v}` } : { ...trigger, time: v })}
        />
      )}
      <div className="ai-task-summary">
        <CalendarClock size={15} />
        <span>
          {trigger.repeat === 'interval'
            ? fillNodes(t('Läuft {when}. Ein verpasster Lauf (Server aus) wird einmal nachgeholt.'), { when: <b>{intervalText(trigger.everyMinutes ?? 120)}</b> })
            : fillNodes(t('Läuft {when} ({tz}).'), { when: <b>{triggerText(trigger)}</b>, tz: zone })}
          {next && <> {fillNodes(t('Nächster Lauf: {when}.'), { when: <b>{next}</b> })}</>}
        </span>
      </div>
    </>
  );
}

function VaultSelect({ value, vaults, onChange }: { value: string; vaults: VaultDTO[]; onChange: (id: string) => void }) {
  const known = vaults.some((v) => v.id === value);
  return (
    <SettingItem name={t('Vault')} htmlFor="ai-task-vault">
      <select id="ai-task-vault" className="input small" value={value} onChange={(e) => onChange(e.target.value)}>
        {!known && <option value={value}>{t('Nicht mehr verfügbar')}</option>}
        {vaults.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name}
          </option>
        ))}
      </select>
    </SettingItem>
  );
}

const EVENTS: [AiNoteTrigger['events'][number], string][] = [
  ['created', 'neu ist'],
  ['changed', 'geändert wurde'],
  ['deleted', 'gelöscht wurde'],
];

function NoteFields({ trigger, live, vaults, onChange }: { trigger: AiNoteTrigger; live: boolean; vaults: VaultDTO[]; onChange: (t: AiScheduleTrigger) => Promise<boolean> }) {
  const vaultName = (id: string) => vaults.find((v) => v.id === id)?.name;
  return (
    <>
      <VaultSelect value={trigger.vaultId} vaults={vaults} onChange={(vaultId) => void onChange({ ...trigger, vaultId })} />
      <FieldSetting name={t('Ordner')} desc={t('Mit Unterordnern. Leer = ganzer Vault.')} value={trigger.folder ? `/${trigger.folder}` : ''} placeholder="/Inbox" live={live} maxLength={1000} onCommit={(f) => onChange({ ...trigger, folder: cleanFolder(f) })} />
      <FieldSetting name={t('Tag')} desc={t('Optional: nur Notizen mit diesem Tag.')} value={trigger.tag ? `#${trigger.tag}` : ''} placeholder={t('z. B. #beleg')} live={live} maxLength={200} onCommit={(tag) => onChange({ ...trigger, tag: tag.trim().replace(/^#+/, '') })} />
      <SettingItem name={t('Wenn eine Notiz …')}>
        <span className="ai-task-kinds">
          {EVENTS.map(([e, label]) => (
            <label key={e} className="checkbox">
              <input
                type="checkbox"
                checked={trigger.events.includes(e)}
                onChange={(ev) => {
                  const events = ev.target.checked ? [...trigger.events, e] : trigger.events.filter((x) => x !== e);
                  if (events.length) void onChange({ ...trigger, events });
                }}
              />{' '}
              {t(label)}
            </label>
          ))}
        </span>
      </SettingItem>
      <NumberField name={t('Wartezeit')} desc={t('Nach der letzten Änderung, damit halbfertige Notizen nicht auslösen.')} value={trigger.quietMinutes} live={live} min={1} max={1440} unit={t('Min.')} onCommit={(quietMinutes) => onChange({ ...trigger, quietMinutes })} />
      <div className="ai-task-summary">
        <Zap size={15} />
        <span>{fillNodes(t('Läuft {when}, {n} Min. nach der letzten Änderung. Was ein Lauf selbst schreibt, löst nichts aus.'), { when: <b>{triggerText(trigger, vaultName)}</b>, n: trigger.quietMinutes })}</span>
      </div>
    </>
  );
}

function DueFields({ trigger, live, task, vaults, onChange }: { trigger: AiDueTrigger; live: boolean; task: AiScheduleDTO | null; vaults: VaultDTO[]; onChange: (t: AiScheduleTrigger) => Promise<boolean> }) {
  const leads = LEAD_OPTIONS.includes(trigger.leadMinutes) ? LEAD_OPTIONS : [...LEAD_OPTIONS, trigger.leadMinutes].sort((a, b) => a - b);
  const next = task?.nextRunAt ? whenText(task.nextRunAt) : null;
  return (
    <>
      <VaultSelect value={trigger.vaultId} vaults={vaults} onChange={(vaultId) => void onChange({ ...trigger, vaultId })} />
      <FieldSetting name={t('Ordner')} desc={t('Mit Unterordnern. Leer = ganzer Vault.')} value={trigger.folder ? `/${trigger.folder}` : ''} placeholder="/Projekte" live={live} maxLength={1000} onCommit={(f) => onChange({ ...trigger, folder: cleanFolder(f) })} />
      <SettingItem name={t('Vorlauf')} htmlFor="ai-task-lead">
        <select id="ai-task-lead" className="input small" value={trigger.leadMinutes} onChange={(e) => void onChange({ ...trigger, leadMinutes: Number(e.target.value) })}>
          {leads.map((m) => (
            <option key={m} value={m}>
              {leadText(m)}
            </option>
          ))}
        </select>
      </SettingItem>
      <FieldSetting name={t('Uhrzeit')} desc={t('Für Fälligkeiten ohne eigene Uhrzeit.')} type="time" value={trigger.time} live={live} width={110} valid={(v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v)} onCommit={(time) => onChange({ ...trigger, time })} />
      <div className="ai-task-summary">
        <CalendarCheck size={15} />
        <span>
          {fillNodes(t('Läuft einmal je fälliger Aufgabe, {when}. Die Aufgaben gehen als Daten mit.'), { when: <b>{`${leadText(trigger.leadMinutes)}, ${clock(trigger.time)}`}</b> })}
          {next && <> {fillNodes(t('Nächster Lauf: {when}.'), { when: <b>{next}</b> })}</>}
        </span>
      </div>
    </>
  );
}
