import { aiScheduleInputSchema, can, type AiScheduleCard, type AiScheduleInput, type AiScheduleScope, type UserDTO, type VaultDTO } from '@vault/shared';
import { narrows } from './schedule-scope.js';
import { HttpError } from '../../errors.js';
import type { Scheduler } from './scheduler.js';
import type { ToolEntry, ToolResult, ToolSource, ToolSourceContext } from './tools.js';

/**
 * Scheduled tasks as tools of the model (2.22): `schedule_task` sets one up – always with the approval card (its grant
 * key names nothing known, `…:?neu`, so "always allow" and "in this chat" never stick, tools.ts `storableGrant`), and
 * never inside a scheduled run (no tasks that multiply themselves). The tools it wants to use without asking are shown
 * on the card but NOT allowed by its OK: the card allows the call only; the user allows tools on the task's page.
 * `list_scheduled_tasks` runs without asking, in a chat only (not in a run, P1-12/S-150: a run needs no list of the
 * user's tasks, and an instruction injected by a note must not read it), `cancel_scheduled_task` switches a task off
 * after the user's OK.
 * Offered with the notes tools only (`offered`), never in a spoken answer (filtered in `AiService.generate`).
 */

export interface ScheduleToolDeps {
  scheduler: () => Scheduler | null;
  /** The user's vaults (by id or name in the arguments). */
  vaults: (user: UserDTO) => VaultDTO[];
  /**
   * The tools go with the notes tools of a question (their switch, the admin's switch, a vault to work in): tasks act
   * on notes mostly, and a question without tools (or with the notes switched off) gets none of these either.
   */
  offered: (ctx: ToolSourceContext) => boolean;
}

const scopeParam = {
  type: 'object',
  description:
    'Bereich, auf den die Aufgabe zugreifen darf (alles andere ist für sie unsichtbar): {"kind":"all"} alle Vaults, {"kind":"vault","vault":"Name"}, {"kind":"folder","vault":"Name","path":"Ordner"} oder {"kind":"note","vault":"Name","path":"Ordner/Notiz.md"}. Ohne Angabe: bei Notiz- und Fälligkeits-Auslösern der Vault des Auslösers, sonst alle.',
  properties: { kind: { type: 'string', enum: ['all', 'vault', 'folder', 'note'] }, vault: { type: 'string' }, path: { type: 'string' } },
  required: ['kind'],
};

const triggerParam = {
  type: 'object',
  description:
    'Auslöser. Zeit: {"kind":"time","repeat":"once|daily|weekly|interval","at":"YYYY-MM-DDTHH:mm" (once),"time":"HH:mm" (daily/weekly),"days":[1..7] (weekly, 1 = Montag),"everyMinutes":N (interval, mind. 5)}. Notiz-Ereignis: {"kind":"note","vault":"Name","folder":"Ordner","tag":"tag","events":["created","changed","deleted"],"quietMinutes":2}. Fällige Aufgaben: {"kind":"due","vault":"Name","folder":"","leadMinutes":0,"time":"08:00"}.',
  properties: {
    kind: { type: 'string', enum: ['time', 'note', 'due'] },
    repeat: { type: 'string', enum: ['once', 'daily', 'weekly', 'interval'] },
    at: { type: 'string' },
    time: { type: 'string' },
    days: { type: 'array', items: { type: 'integer' } },
    everyMinutes: { type: 'integer' },
    vault: { type: 'string' },
    folder: { type: 'string' },
    tag: { type: 'string' },
    events: { type: 'array', items: { type: 'string', enum: ['created', 'changed', 'deleted'] } },
    quietMinutes: { type: 'integer' },
    leadMinutes: { type: 'integer' },
  },
  required: ['kind'],
};

/** The task the model described, checked like one from the page (throws with a German message). */
/**
 * The scope the model asked for (2.24): {"kind":"vault|folder|note","vault":"Name","path":"…"}. Without one, a task
 * started by notes or due tasks works in the vault of its trigger only (P1-02); a time task in all vaults.
 */
function scopeOf(deps: ScheduleToolDeps, user: UserDTO, raw: unknown, trigger: Record<string, unknown>): AiScheduleScope {
  const sc = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null;
  if (!sc || sc.kind === undefined) return typeof trigger.vaultId === 'string' ? { kind: 'vault', vaultId: trigger.vaultId } : { kind: 'all' };
  if (sc.kind === 'all') return { kind: 'all' };
  const key = String(sc.vault ?? sc.vaultId ?? '').trim().toLocaleLowerCase('de');
  const v = deps.vaults(user).find((x) => x.id === sc.vault || x.id === sc.vaultId || x.name.toLocaleLowerCase('de') === key);
  if (!v) throw new HttpError(400, 'bad_request', `Vault „${String(sc.vault ?? '')}“ nicht gefunden`);
  if (sc.kind === 'vault') return { kind: 'vault', vaultId: v.id };
  if (sc.kind !== 'folder' && sc.kind !== 'note') throw new HttpError(400, 'bad_request', 'scope.kind: all, vault, folder oder note');
  return { kind: sc.kind, vaultId: v.id, path: String(sc.path ?? '').trim() };
}

function inputOf(deps: ScheduleToolDeps, user: UserDTO, args: Record<string, unknown>): { input: AiScheduleInput; wanted: string[] } {
  const raw = (args.trigger && typeof args.trigger === 'object' ? args.trigger : {}) as Record<string, unknown>;
  const trigger: Record<string, unknown> = { ...raw };
  if (raw.kind === 'note' || raw.kind === 'due') {
    const key = String(raw.vault ?? raw.vaultId ?? '').trim().toLocaleLowerCase('de');
    const v = deps.vaults(user).find((x) => x.id === raw.vault || x.id === raw.vaultId || x.name.toLocaleLowerCase('de') === key);
    if (!v) throw new HttpError(400, 'bad_request', `Vault „${String(raw.vault ?? '')}“ nicht gefunden`);
    trigger.vaultId = v.id;
    delete trigger.vault;
  }
  const wanted = (Array.isArray(args.tools) ? args.tools : []).map((x) => String(x).trim()).filter((x) => /^[^:\s]+:\S/.test(x)).slice(0, 50);
  const parsed = aiScheduleInputSchema.safeParse({
    name: args.name,
    prompt: args.prompt,
    trigger,
    target: args.target === 'same' ? 'same' : 'new',
    maxTurns: typeof args.maxTurns === 'number' ? Math.max(1, Math.min(Math.round(args.maxTurns), 10)) : 1,
    allowedTools: [],
    scope: scopeOf(deps, user, args.scope, trigger),
  });
  if (!parsed.success) throw new HttpError(400, 'bad_request', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  const s = deps.scheduler();
  if (!s) throw new HttpError(403, 'forbidden', 'Geplante Aufgaben sind abgeschaltet');
  return { input: s.validate(user, parsed.data), wanted };
}

const fail = (e: unknown): ToolResult => ({ text: e instanceof HttpError ? e.message : 'Die Aufgabe ließ sich nicht anlegen.', isError: true });

export function scheduleToolSource(deps: ScheduleToolDeps): ToolSource {
  return {
    grantLabel: (_user, source, key) => (source === 'schedules' && key === 'cancel_scheduled_task' ? { text: 'Geplante Aufgaben abschalten' } : undefined),
    tools(ctx) {
      const s = deps.scheduler();
      // Not in a run with a scope (2.24): the list names vaults and folders of other tasks.
      if (!s || !s.enabled() || !can(ctx.user, 'ai.use') || !deps.offered(ctx) || narrows(ctx.options.scope)) return { tools: [] };
      const inRun = !!s.runOfChat(ctx.chatId);
      const base = { source: 'schedules', sourceName: 'Geplante Aufgaben', mode: 'tool' as const };
      const tools: ToolEntry[] = [];
      // No new tasks from inside a scheduled run (they could multiply themselves).
      if (!inRun)
        tools.push({
          ...base,
          name: 'schedule_task',
          tool: 'schedule_task',
          description:
            'Legt eine geplante Aufgabe an: Du führst später selbstständig einen Auftrag aus – zu Zeiten, wenn sich Notizen ändern oder wenn Aufgaben fällig werden. Der Nutzer bestätigt das auf einer Karte. Werkzeuge, die du dabei ohne Rückfrage nutzen möchtest, nennst du in "tools" (Form "quelle:schlüssel", z. B. "vault:note_write:<vault-id>"); der Nutzer erlaubt sie selbst auf der Seite der Aufgabe.',
          parameters: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Kurzer Name der Aufgabe' },
              prompt: { type: 'string', description: 'Der Auftrag, den du bei jedem Lauf ausführst' },
              trigger: triggerParam,
              scope: scopeParam,
              target: { type: 'string', enum: ['new', 'same'], description: 'new: jeder Lauf ein neuer Chat (Standard); same: immer derselbe Chat' },
              maxTurns: { type: 'integer', description: 'Runden je Lauf (1–10, Standard 1)' },
              tools: { type: 'array', items: { type: 'string' }, description: 'Gewünschte Werkzeuge ohne Rückfrage (der Nutzer erlaubt sie selbst)' },
            },
            required: ['name', 'prompt', 'trigger'],
          },
          approval: 'ask',
          // Never remembered: every task the AI sets up has its own card.
          grantKey: () => 'schedule_task:?neu',
          precheck: (args) => {
            try {
              inputOf(deps, ctx.user, args);
              return null;
            } catch (e) {
              return fail(e);
            }
          },
          cardOf: (args) => {
            try {
              const { input, wanted } = inputOf(deps, ctx.user, args);
              // The whole prompt (P1-07: the card scrolls; what is set up is what the user saw).
              const scopeVault = input.scope.kind !== 'all' ? deps.vaults(ctx.user).find((v) => v.id === (input.scope as { vaultId: string }).vaultId)?.name : undefined;
              const schedule: AiScheduleCard = { name: input.name, trigger: input.trigger, prompt: input.prompt, target: input.target, maxTurns: input.maxTurns, wantedTools: wanted, scope: input.scope, ...(scopeVault ? { scopeVault } : {}) };
              return { schedule };
            } catch {
              return {};
            }
          },
          async *run(args) {
            const sch = deps.scheduler();
            if (!sch) return fail(null);
            try {
              const { input, wanted } = inputOf(deps, ctx.user, args);
              await sch.checkScopeExists(ctx.user, input.scope);
              const task = sch.create(ctx.user, input, 'ai');
              const next = task.nextRunAt ? ` Nächster Lauf: ${task.nextRunAt}.` : '';
              const tools = wanted.length
                ? ` Vorab erlaubte Werkzeuge: noch keine – der Nutzer kann ${wanted.join(', ')} auf der Seite „Geplante Aufgaben“ erlauben; bis dahin werden sie in Läufen abgelehnt.`
                : ' Werkzeuge mit Rückfrage werden in Läufen abgelehnt, solange der Nutzer sie nicht auf der Seite „Geplante Aufgaben“ erlaubt.';
              return { text: `Geplante Aufgabe „${task.name}“ angelegt (id ${task.id}).${next}${tools}`, summary: `„${task.name}“ geplant` };
            } catch (e) {
              return fail(e);
            }
          },
        });
      if (!inRun)
        tools.push({
          ...base,
          name: 'list_scheduled_tasks',
          tool: 'list_scheduled_tasks',
          description: 'Listet die geplanten Aufgaben des Nutzers (Name, id, Auslöser, an/aus, nächster und letzter Lauf).',
          parameters: { type: 'object', properties: {} },
          approval: 'auto',
          async *run() {
            const sch = deps.scheduler();
            const list = sch ? sch.list(ctx.user) : [];
            if (!list.length) return { text: 'Es gibt keine geplanten Aufgaben.', summary: 'keine' };
            const lines = list.map((t) => `- „${t.name}“ (id ${t.id}): ${JSON.stringify(t.trigger)}; ${t.enabled ? 'an' : 'aus'}; nächster Lauf ${t.nextRunAt ?? '–'}; letzter ${t.lastRunAt ?? '–'} (${t.lastStatus ?? '–'}); von ${t.createdBy === 'ai' ? 'der KI' : 'dem Nutzer'} angelegt`);
            return { text: lines.join('\n'), summary: `${list.length} Aufgaben` };
          },
        });
      if (!inRun)
        tools.push({
          ...base,
          name: 'cancel_scheduled_task',
          tool: 'cancel_scheduled_task',
          description: 'Schaltet eine geplante Aufgabe ab (nach Rückfrage beim Nutzer). Löschen kann der Nutzer selbst auf der Seite „Geplante Aufgaben“.',
          parameters: { type: 'object', properties: { id: { type: 'string', description: 'id oder Name der Aufgabe' } }, required: ['id'] },
          approval: 'ask',
          precheck: (args) => {
            const sch = deps.scheduler();
            const key = String(args.id ?? '').trim();
            return sch?.list(ctx.user).some((t) => t.id === key || t.name === key) ? null : { text: `Keine geplante Aufgabe „${key}“ gefunden.`, isError: true };
          },
          async *run(args) {
            const sch = deps.scheduler();
            const key = String(args.id ?? '').trim();
            const task = sch?.list(ctx.user).find((t) => t.id === key || t.name === key);
            if (!sch || !task) return { text: `Keine geplante Aufgabe „${key}“ gefunden.`, isError: true };
            sch.update(ctx.user, task.id, { enabled: false });
            return { text: `Geplante Aufgabe „${task.name}“ abgeschaltet.`, summary: `„${task.name}“ aus` };
          },
        });
      return { tools, hint: inRun ? null : 'Möchte der Nutzer, dass du später oder regelmäßig etwas selbstständig erledigst, legst du mit schedule_task eine geplante Aufgabe an – er bestätigt das vorher.' };
    },
  };
}
