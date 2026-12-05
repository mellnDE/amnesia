import { locale, t, tn, type AiChatDTO, type AiChatQueueState, type AiGoalCheck, type AiGoalDTO, type AiGoalPlanItem, type AiGoalProgress, type AiGoalStatus, type AiMessageDTO } from '@vault/shared';

/**
 * Small rules of the queue, the interrupt and goals in the chat (2.22), kept apart from the components so that they
 * can be tested: what Enter does while an answer runs, how /goal is read, how the goal bar and the marked messages look.
 */

/** What the send key does: send (nothing runs), queue (sent when the answer ends), interrupt (stop it, send now), or nothing (new line). */
export type EnterAction = 'send' | 'queue' | 'interrupt' | null;

/**
 * The action of a key press in the chat input. `busy`: an answer runs (here or on the server) or the server is about to
 * send the next one. While busy, the send key does what the user set (`whileBusy`, default "queue"), the same key with
 * Ctrl/⌘ the other (with "Strg/⌘+Enter senden": Ctrl/⌘+Shift+Enter).
 */
export function enterAction(
  e: { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; isComposing?: boolean },
  o: { enterSends: boolean; whileBusy: 'queue' | 'interrupt'; busy: boolean },
): EnterAction {
  if (e.key !== 'Enter' || e.isComposing) return null;
  const mod = e.metaKey || e.ctrlKey;
  if (!o.busy) return mod || (o.enterSends && !e.shiftKey) ? 'send' : null;
  const other = o.whileBusy === 'queue' ? 'interrupt' : 'queue';
  if (o.enterSends) {
    if (mod) return other;
    return e.shiftKey ? null : o.whileBusy;
  }
  if (!mod) return null;
  return e.shiftKey ? other : o.whileBusy;
}

/** A /goal command typed into the input. */
export type GoalCommand = { kind: 'set'; goal: string; quick?: boolean } | { kind: 'pause' } | { kind: 'resume' } | { kind: 'clear' } | { kind: 'empty' };

/** Reads "/goal <Ziel>", "/goal pause", "/goal resume" (also "fortsetzen"), "/goal clear"; null for any other text. */
export function parseGoalCommand(text: string): GoalCommand | null {
  const m = /^\s*\/goal!?(?:\s+([\s\S]*))?$/i.exec(text);
  if (!m) return null;
  const arg = (m[1] ?? '').trim();
  if (!arg) return { kind: 'empty' };
  const word = arg.toLowerCase();
  if (word === 'pause' || word === 'pausieren') return { kind: 'pause' };
  if (word === 'resume' || word === 'fortsetzen' || word === 'weiter') return { kind: 'resume' };
  if (word === 'clear' || word === 'stop' || word === 'beenden') return { kind: 'clear' };
  // 2.28 (B2): "/goal! …" starts at once with the tools last allowed; "/goal …" opens the start dialog first.
  return { kind: 'set', goal: arg, ...(m[0].trimStart().slice(5, 6) === '!' ? { quick: true } : {}) };
}

/** The server is about to send something on its own: a goal is active, or questions wait and the queue is not held. */
export function serverWorkPending(chat: Pick<AiChatDTO, 'goal' | 'queue'> | null): boolean {
  if (!chat) return false;
  return chat.goal?.status === 'active' || (!!chat.queue?.items.length && !chat.queue.held);
}

/** The words of a goal's state on its badge (also read out by the live region). */
export function goalStatusLabel(status: AiGoalStatus): string {
  switch (status) {
    case 'active':
      return t('läuft');
    case 'paused':
      return t('pausiert');
    case 'done':
      return t('erreicht');
    case 'blocked':
      return t('blockiert');
    case 'budget':
      return t('Budget erschöpft');
  }
}

/** Turns a budget is extended by ("+5 Runden"). */
export const GOAL_MORE_TURNS = 5;
/** More turns than this: no bars (they would not fit), the text says it. */
export const GOAL_STEPS_MAX = 15;

/** What the goal bar shows for a goal. `approval`: a round of it waits for the user to allow a tool call (2.24). */
export function goalView(goal: Pick<AiGoalDTO, 'status' | 'turnsUsed' | 'maxTurns' | 'summary'> & Partial<Pick<AiGoalDTO, 'plan'>> & { notice?: string }, o: { approval?: boolean } = {}) {
  const waiting = goal.status === 'active' && !!o.approval;
  const used = Math.min(goal.turnsUsed, goal.maxTurns);
  const round = Math.max(1, used);
  const progress =
    goal.status === 'done'
      ? tn(used, 'nach 1 Runde', 'nach {n} Runden')
      : goal.status === 'budget'
        ? t('{n} von {max} Runden', { n: used, max: goal.maxTurns })
        : t('Runde {n} von {max}', { n: round, max: goal.maxTurns });
  return {
    className: `is-${goal.status === 'active' ? 'running' : goal.status}${waiting ? ' is-waiting' : ''}`,
    label: waiting ? t('wartet auf Freigabe') : goalStatusLabel(goal.status),
    badge: waiting ? 'badge-warn' : goal.status === 'active' ? 'accent' : goal.status === 'done' ? 'badge-ok' : goal.status === 'blocked' ? 'danger' : goal.status === 'budget' ? 'badge-warn' : '',
    progress,
    /** The round waits for an approval: says where (the card in the answer). */
    waiting: waiting ? t('Die Runde wartet auf deine Freigabe eines Werkzeug-Aufrufs – die Karte steht in der Antwort.') : '',
    /** What the server does right now (a retry, a check, a round without progress). */
    notice: goal.status === 'active' && !waiting ? (goal.notice ?? '').trim() : '',
    steps: goalSteps(goal, used),
    /** Shown under the goal: why it is blocked, or the error that paused it. "done" shows its summary in the chat. */
    // D2V-09: fixed server sentences (a goal paused after failed checks) are translated; anything else stays as it is.
    reason: goal.status === 'blocked' || goal.status === 'paused' ? t(goal.summary.trim()) : '',
    pause: goal.status === 'active',
    resume: goal.status === 'paused' || goal.status === 'blocked',
    more: goal.status === 'budget',
    hide: goal.status === 'done',
  };
}

/**
 * The little bar of steps (2.25.1, Abnahme): with a round plan it follows the plan (rounds done of the plan, full once
 * the goal is reached) – the round budget next to "3 von 3 Runden erledigt" read as unfinished; without a plan the
 * rounds used of the budget as before. Null: too many steps to draw.
 */
function goalSteps(goal: Pick<AiGoalDTO, 'status' | 'maxTurns'> & Partial<Pick<AiGoalDTO, 'plan'>>, used: number): { on: number; all: number } | null {
  const plan = goal.plan ?? [];
  if (plan.length) {
    if (plan.length > GOAL_STEPS_MAX) return null;
    const done = plan.filter((p) => p.state === 'done').length;
    return { on: goal.status === 'done' ? plan.length : done, all: plan.length };
  }
  // A reached goal without a plan: the rounds it took, all full (the unused budget is not work left).
  if (goal.status === 'done') return used >= 1 && used <= GOAL_STEPS_MAX ? { on: used, all: used } : null;
  return goal.maxTurns <= GOAL_STEPS_MAX ? { on: used, all: goal.maxTurns } : null;
}

/** The progress note in the goal bar (2.24): a short line with counts and the next step, and the lists to open. */
export function goalProgressView(p: AiGoalProgress | null | undefined, status?: AiGoalStatus | null) {
  if (!p) return null;
  // A reached goal has nothing left to do: the last note's open items and next step would be stale (R2-04).
  if (status === 'done') p = { ...p, open: [], next: '' };
  if (!p.done.length && !p.open.length && !p.next) return null;
  const parts = [...(p.done.length ? [tn(p.done.length, '1 erledigt', '{n} erledigt')] : []), ...(p.open.length ? [tn(p.open.length, '1 offen', '{n} offen')] : [])];
  return { line: parts.join(' · '), next: p.next, done: p.done, open: p.open, more: p.done.length + p.open.length > 0 };
}

/** What a check said, in a few words (2.25.1, D2). */
export function goalCheckText(c: Pick<AiGoalCheck, 'reached' | 'blocked' | 'source'>): string {
  if (c.reached) return c.source === 'claim' ? t('laut KI erreicht') : t('erreicht');
  if (c.blocked) return t('braucht dich');
  return t('noch nicht erreicht');
}

/** One round of the plan as the goal bar shows it, with the check of the round it ran in. */
export interface GoalPlanRow {
  focus: string;
  state: AiGoalPlanItem['state'];
  turn: number | null;
  check: AiGoalCheck | null;
  /** "Runde 2 · erreicht" etc. */
  meta: string;
}

/**
 * The round plan and the checks in the goal bar (2.25.1, D2, like Claude Code's /goal): a line with the rounds done,
 * the focus of the round now (or next) and the last check; the rows to open (done / current / open, each with its
 * check and, for the owner, the checker's reason). Null: no plan and no check yet.
 */
export function goalPlanView(goal: Pick<AiGoalDTO, 'status' | 'plan' | 'checks' | 'focus'>) {
  const plan = goal.plan ?? [];
  const checks = goal.checks ?? [];
  if (!plan.length && !checks.length) return null;
  const byTurn = new Map(checks.map((c) => [c.turn, c]));
  const rows: GoalPlanRow[] = plan.map((p) => {
    const check = p.turn ? (byTurn.get(p.turn) ?? null) : null;
    const where = p.turn ? t('Runde {n}', { n: p.turn }) : '';
    const state = p.state === 'current' ? (goal.status === 'active' ? t('läuft') : t('als Nächstes')) : p.state === 'open' ? t('offen') : '';
    return { focus: p.focus, state: p.state, turn: p.turn ?? null, check, meta: [where, check ? goalCheckText(check) : state].filter(Boolean).join(' · ') };
  });
  const done = plan.filter((p) => p.state === 'done').length;
  const last = checks.at(-1) ?? null;
  const live = goal.status === 'active' || goal.status === 'paused' || goal.status === 'blocked' || goal.status === 'budget';
  return {
    rows,
    line: plan.length ? t('Plan: {done} von {all} Runden erledigt', { done, all: plan.length }) : t('Prüfungen'),
    focus: live ? (goal.focus ?? '').trim() : '',
    last: last ? t('Prüfung nach Runde {n}: {result}', { n: last.turn, result: goalCheckText(last) }) : '',
    lastReason: last?.reason.trim() ?? '',
    /** Checks of rounds that have no row (an old plan without them). */
    loose: checks.filter((c) => !plan.some((p) => p.turn === c.turn)),
  };
}

/** The button of the tools allowed beforehand (2.24, V9): how many there are. */
export function goalToolsLabel(n: number): string {
  return n ? tn(n, '1 Werkzeug vorab erlaubt', '{n} Werkzeuge vorab erlaubt') : t('Werkzeuge vorab erlauben …');
}

/** A round of the chat waits for an approval card (2.24): an answer still running with a pending approval. */
export function waitsForApproval(messages: Pick<AiMessageDTO, 'status' | 'extra'>[] | undefined): boolean {
  return !!messages?.some((m) => m.status === 'streaming' && !!m.extra.pendingApproval);
}

/** The sentence the live region says when the goal's state changes (null: nothing to say). */
export function goalAnnouncement(prev: AiGoalStatus | null, next: AiGoalStatus | null): string | null {
  if (!next || prev === next) return null;
  switch (next) {
    case 'active':
      return prev ? t('Ziel läuft weiter') : t('Ziel gesetzt');
    case 'paused':
      return t('Ziel pausiert');
    case 'done':
      return t('Ziel erreicht');
    case 'blocked':
      return t('Ziel blockiert');
    case 'budget':
      return t('Rundenbudget des Ziels erschöpft');
  }
}

/** How a question of the user shows: a line "Weiter am Ziel" (goal turn 2 and later), with a mark, or plain. */
export type UserMark = { kind: 'turn'; label: string } | { kind: 'goal' } | { kind: 'correction' } | { kind: 'queued' } | null;
export function userMark(m: Pick<AiMessageDTO, 'role' | 'extra'>): UserMark {
  if (m.role !== 'user') return null;
  const auto = m.extra.auto;
  if (auto?.kind === 'goal') {
    if ((auto.turn ?? 1) >= 2) {
      const label = t('Weiter am Ziel (Runde {n} von {max})', { n: auto.turn ?? 2, max: auto.max ?? auto.turn ?? 2 });
      // 2.25.1 (D2): the round's focus from the plan or the check.
      return { kind: 'turn', label: auto.focus ? `${label} · ${t('Fokus: {focus}', { focus: auto.focus })}` : label };
    }
    return { kind: 'goal' };
  }
  if (m.extra.correction) return { kind: 'correction' };
  if (auto?.kind === 'queue') return { kind: 'queued' };
  return null;
}

/** A stopped answer that a correction followed: "Unterbrochen" instead of "Gestoppt". */
export function interruptedByCorrection(messages: Pick<AiMessageDTO, 'parentId' | 'extra'>[], answer: Pick<AiMessageDTO, 'id' | 'status'>): boolean {
  return answer.status === 'stopped' && messages.some((m) => m.parentId === answer.id && !!m.extra.correction);
}

/** The heading of the queue rows. */
export function queueHeading(n: number, held: boolean, busy: boolean): string {
  if (held) return tn(n, 'Angehalten · 1 eingereiht', 'Angehalten · {n} eingereiht');
  if (busy) return tn(n, '1 eingereiht · geht nach dieser Antwort raus', '{n} eingereiht · gehen nach dieser Antwort raus');
  return tn(n, '1 eingereiht', '{n} eingereiht');
}

/** The ids in a new order: `id` moved by one place (Alt+↑/↓). Unchanged at the ends. */
export function moveBy(ids: string[], id: string, dir: -1 | 1): string[] {
  const i = ids.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return ids;
  const next = [...ids];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** The ids in a new order: `id` dropped after `after` (null: at the top). */
export function dropAfter(ids: string[], id: string, after: string | null): string[] {
  if (id === after) return ids;
  const rest = ids.filter((x) => x !== id);
  const at = after === null ? 0 : rest.indexOf(after) + 1;
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

/** The text a queued question shows (one with only files says so). */
export const queuedText = (q: AiChatQueueState['items'][number]) => q.content.trim() || tn(q.extras.attachments?.length ?? 0, '1 Anhang', '{n} Anhänge');

/** "2 Min. 40 s" between the start and the end of a goal. */
export function goalDuration(goal: Pick<AiGoalDTO, 'createdAt' | 'updatedAt'>): string {
  const s = Math.max(0, Math.round((Date.parse(goal.updatedAt) - Date.parse(goal.createdAt)) / 1000));
  if (s < 60) return t('{s} s', { s });
  const min = Math.floor(s / 60);
  if (min < 60) return s % 60 ? t('{m} Min. {s} s', { m: min, s: s % 60 }) : t('{m} Min.', { m: min });
  return t('{h} Std. {m} Min.', { h: Math.floor(min / 60), m: min % 60 });
}

/** Tokens in a short form: 950, 12 k, 1,2 Mio. */
export function shortTokens(n: number, lang = locale()): string {
  if (n < 1000) return n.toLocaleString(lang);
  if (n < 1_000_000) return t('{n} k', { n: Math.round(n / 1000).toLocaleString(lang) });
  return t('{n} Mio.', { n: (Math.round(n / 100_000) / 10).toLocaleString(lang) });
}

/**
 * The goal's usage in the bar (2.28, B1): the input that cost full price (all calls' input minus the cached part) and
 * the output; the title spells it out. Null before any answer counted.
 */
export function goalUsageView(u: AiGoalDTO['usage'], lang = locale()): { label: string; title: string } | null {
  if (!u) return null;
  const fresh = Math.max(0, u.tokensIn - u.cachedIn);
  const label = t('{n} Tokens', { n: shortTokens(fresh + u.tokensOut, lang) });
  const parts = [
    t('Eingabe: {n} Tokens', { n: u.tokensIn.toLocaleString(lang) }),
    u.cachedIn ? t('davon aus dem Cache (günstiger, nicht mitgezählt): {n}', { n: u.cachedIn.toLocaleString(lang) }) : '',
    t('Ausgabe: {n} Tokens', { n: u.tokensOut.toLocaleString(lang) }),
  ].filter(Boolean);
  return { label, title: parts.join('\n') };
}

/** 2.28 (B2): quick choices of the tools a goal may run without asking (the catalog only lists tools that ask). */
export type GoalToolPreset = 'ask' | 'read' | 'write' | 'all';
export const GOAL_TOOL_PRESETS: GoalToolPreset[] = ['ask', 'read', 'write', 'all'];
type CatalogTool = { key: string; kind: 'read' | 'write' | 'danger' };

/** The keys a quick choice allows: nothing, the reading tools, reading and writing, or all (dangerous ones too). */
export function goalPresetKeys(tools: CatalogTool[], preset: GoalToolPreset): string[] {
  const ok = { ask: [], read: ['read'], write: ['read', 'write'], all: ['read', 'write', 'danger'] }[preset] as string[];
  return tools.filter((x) => ok.includes(x.kind)).map((x) => x.key);
}

/** The quick choice a set of keys matches exactly (null: a choice of its own). */
export function goalPresetOf(tools: CatalogTool[], keys: string[]): GoalToolPreset | null {
  const have = new Set(keys.filter((k) => tools.some((x) => x.key === k)));
  for (const p of GOAL_TOOL_PRESETS) {
    const want = goalPresetKeys(tools, p);
    if (want.length === have.size && want.every((k) => have.has(k))) return p;
  }
  return null;
}

export function goalPresetLabel(p: GoalToolPreset): string {
  return p === 'ask' ? t('Alles fragen') : p === 'read' ? t('Lesen erlauben') : p === 'write' ? t('Lesen und Schreiben') : t('Alles erlauben');
}

/**
 * The goal bar's steps (2.28, B3 variant B): the plan as a timeline, "Schritt n von m", and one card – the step now
 * (the focus), the last check and the next step of the model's note (when it says something else). Null: nothing.
 */
export interface GoalStepsView {
  rows: GoalPlanRow[];
  loose: AiGoalCheck[];
  count: string;
  card: boolean;
  now: string;
  last: string;
  next: string;
}
export function goalStepsView(goal: Pick<AiGoalDTO, 'status' | 'plan' | 'checks' | 'focus'>, p: ReturnType<typeof goalProgressView>): GoalStepsView | null {
  const v = goalPlanView(goal);
  const rows = v?.rows ?? [];
  const at = rows.findIndex((r) => r.state === 'current');
  const doneN = rows.filter((r) => r.state === 'done').length;
  const count = rows.length > 1 ? t('Schritt {n} von {all}', { n: at >= 0 ? at + 1 : Math.min(rows.length, doneN + 1), all: rows.length }) : '';
  const now = v?.focus ?? '';
  const next = p?.next && p.next.trim() !== now ? p.next.trim() : '';
  const last = v?.last ?? '';
  if (!rows.length && !last && !next && !now && !p?.more) return null;
  return { rows, loose: v?.loose ?? [], count, card: !!(now || last || next), now, last, next };
}
