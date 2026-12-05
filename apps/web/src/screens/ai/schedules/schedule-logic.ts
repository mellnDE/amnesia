import type { AiScheduleInput, AiScheduleScope, AiScheduleToolCatalog, AiScheduleTrigger, AiTimeTrigger } from '@vault/shared';
import { browserTimeZone, timeZone, zonedParts } from '../../../lib/time';

/** Scheduled tasks (2.22): defaults and changes of the editor, as pure functions. */

/**
 * The zone a new time sent along: the interface's (setting "Sprache & Region"), with "Automatisch" the browser's –
 * without it the server would take its own zone for users on "auto".
 */
export const effectiveTz = (): string => timeZone() ?? browserTimeZone();

export type TriggerKind = AiScheduleTrigger['kind'];
export type Repeat = AiTimeTrigger['repeat'];

const pad = (n: number) => String(n).padStart(2, '0');

/** "YYYY-MM-DDTHH:mm" of tomorrow at `time` in `tz` (default of a one-time run). */
export function tomorrowAt(time: string, tz: string, now: Date = new Date()): string {
  const p = zonedParts(new Date(now.getTime() + 86_400_000), tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${time}`;
}

/** A trigger of another kind, keeping what fits (time of day, vault, folder). */
export function triggerOfKind(kind: TriggerKind, from: AiScheduleTrigger, vaultId: string, tz: string): AiScheduleTrigger {
  const time = (from.kind === 'time' && from.time) || (from.kind === 'due' ? from.time : '08:00');
  const vault = from.kind !== 'time' ? from.vaultId : vaultId;
  const folder = from.kind !== 'time' ? from.folder : '';
  if (kind === 'time') return { kind: 'time', repeat: 'weekly', time, days: [1, 2, 3, 4, 5], tz };
  if (kind === 'note') return { kind: 'note', vaultId: vault, folder, tag: '', events: ['created'], quietMinutes: 2 };
  return { kind: 'due', vaultId: vault, folder, leadMinutes: 0, time, tz };
}

/** A time trigger with another repetition: the fields it needs filled in. */
export function withRepeat(trigger: AiTimeTrigger, repeat: Repeat, now: Date = new Date()): AiTimeTrigger {
  const time = trigger.time ?? trigger.at?.split('T')[1] ?? '08:00';
  const tz = trigger.tz || effectiveTz();
  if (repeat === 'once') return { kind: 'time', repeat, at: trigger.at ?? tomorrowAt(time, tz, now), tz };
  if (repeat === 'interval') return { kind: 'time', repeat, everyMinutes: trigger.everyMinutes ?? 120, tz };
  if (repeat === 'weekly') return { kind: 'time', repeat, time, days: trigger.days?.length ? trigger.days : [1, 2, 3, 4, 5], tz };
  return { kind: 'time', repeat, time, tz };
}

/** What a new task starts with: weekdays at 8:00, a new chat per run, the reading tools picked. */
export function newTaskInput(catalog: AiScheduleToolCatalog | null, tz: string): AiScheduleInput {
  return {
    name: '',
    prompt: '',
    trigger: { kind: 'time', repeat: 'weekly', time: '08:00', days: [1, 2, 3, 4, 5], tz },
    modelId: null,
    presetId: null,
    folderId: null,
    allowedTools: (catalog?.tools ?? []).filter((x) => x.kind === 'read').map((x) => x.key),
    target: 'new',
    maxTurns: 1,
    enabled: true,
    scope: { kind: 'all' },
    tools: {},
    mcp: null,
    skills: [],
    notify: false,
  };
}

/**
 * The scope a new task suggests for its trigger (2.24, P1-02): a task started by notes or due tasks works in the vault
 * of its trigger; a scope the user chose stays.
 */
export function scopeForTrigger(scope: AiScheduleScope, trigger: AiScheduleTrigger): AiScheduleScope {
  if (trigger.kind === 'time') return scope;
  return scope.kind === 'all' || scope.kind === 'vault' ? { kind: 'vault', vaultId: trigger.vaultId } : scope;
}

/** The select "Modell oder Preset": '' = the default model, `p:<id>` a preset, `m:<id>` a model. */
export const runnerValue = (t: Pick<AiScheduleInput, 'modelId' | 'presetId'>) => (t.presetId ? `p:${t.presetId}` : t.modelId ? `m:${t.modelId}` : '');
export function runnerPatch(value: string): Pick<AiScheduleInput, 'modelId' | 'presetId'> {
  if (value.startsWith('p:')) return { presetId: value.slice(2), modelId: null };
  if (value.startsWith('m:')) return { modelId: value.slice(2), presetId: null };
  return { modelId: null, presetId: null };
}

/** A folder typed by the user as the server keeps it: without leading or trailing slashes. */
export const cleanFolder = (f: string) => f.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
