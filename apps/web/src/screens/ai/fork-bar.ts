import { t, type AiChatForks, type AiLiveEvent, type AiChatSummary, type AiForkOf } from '@vault/shared';
import { dayLabel, toInstant } from '../../lib/date-format';

/** The fork bar under the chat's header (2.25, C2): pure rules, kept apart from the component so they can be tested. */

/** The bar shows for a fork and for a chat that has forks. */
export const forkBarShown = (c: Pick<AiChatSummary, 'forkOf' | 'forkCount'> | null | undefined): boolean => !!c && (!!c.forkOf || (c.forkCount ?? 0) > 0);

/** How much a fork took: "ganz" or "ab Nachricht 3". */
export const forkScope = (f: { whole: boolean; copied: number }) => (f.whole ? t('ganz') : t('ab Nachricht {n}', { n: f.copied }));

export interface ForkChip {
  key: string;
  kind: 'original' | 'current' | 'mine' | 'other';
  /** Chat to open; null: not clickable (deleted original, someone else's fork, the chat shown). */
  open: string | null;
  /** Bold first part ("Original", "Dieser Fork") – missing for forks. */
  head?: string;
  text: string;
  /** Someone else's fork: the owner (avatar). */
  owner?: { id: string; name: string };
  current: boolean;
  /** Tooltip / accessible name. */
  label: string;
  /** Place in the line's tree (2.35): "1.2". */
  path?: string;
  /** A step of the line ("Original › Fork 1 › dieser Fork"): a "›" goes before it. */
  sep?: boolean;
}

type ForkRow = AiChatForks['forks'][number];

/** Paths in tree order: "1" < "1.1" < "1.2" < "2" (numbers, not text: "10" after "9"). */
export function comparePaths(a = '', b = ''): number {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    if (x[i] !== y[i]) return x[i] - y[i];
  }
  return 0;
}

/**
 * Which forks the bar shows as chips (2.35, P1b, preview A2): with paths, a fork shows its line (the forks above it,
 * then itself), the original its direct forks; the rest is in the tree. Without paths (an older server) all of them.
 */
export function forkBarRows(forks: readonly ForkRow[]): { rows: ForkRow[]; line: boolean } {
  if (!forks.length || !forks.every((f) => f.path)) return { rows: [...forks], line: false };
  const cur = forks.find((f) => f.current);
  if (!cur) return { rows: forks.filter((f) => !f.path!.includes('.')), line: false };
  const parts = cur.path!.split('.');
  const above = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('.'));
  return { rows: [...above.flatMap((p) => forks.filter((f) => f.path === p)), cur], line: true };
}

/**
 * The whole line as a tree for the menu behind "Alle Forks" (2.35): the original, then every fork in path order with
 * its depth. Someone else's fork without access: name and date, not clickable.
 */
export function forkTree(data: AiChatForks | null, now: Date = new Date()): { key: string; depth: number; path?: string; text: string; open: string | null; current: boolean }[] {
  if (!data) return [];
  const out: { key: string; depth: number; path?: string; text: string; open: string | null; current: boolean }[] = [];
  const o = data.original;
  if (o) out.push({ key: 'original', depth: 0, text: `${t('Original')} · ${o.title !== undefined ? o.title || t('Neuer Chat') : o.owner.name}`, open: !o.current && o.id && o.title !== undefined ? o.id : null, current: o.current });
  for (const f of [...data.forks].sort((a, b) => comparePaths(a.path, b.path))) {
    const text = f.current ? t('Dieser Fork') : f.mine || f.title !== undefined ? f.title || t('Neuer Chat') : t('Fork von {name}', { name: f.owner.name });
    out.push({ key: `f-${f.id ?? `${f.owner.id}-${f.createdAt}`}`, depth: f.path ? f.path.split('.').length : 1, path: f.path, text: `${text} · ${dayLabel(toInstant(f.createdAt, now), now)}`, open: f.current ? null : f.id, current: f.current });
  }
  return out;
}

/** Whether the original of a fork is gone: said by the chat itself or by the bar's data (no `original` there). */
export function originalDeleted(forkOf: AiForkOf | undefined, data: AiChatForks | null): boolean {
  if (!forkOf) return false;
  if (forkOf.deleted || !forkOf.chatId) return true;
  return !!data && !data.original;
}

/**
 * The chips of the bar, in order: the original, then the forks oldest first. `data` is `GET /ai/chats/:id/forks`
 * (null while it loads: the bar starts from what the chat itself says). Someone else's fork only shows its owner's
 * name and the date, and opens only when the caller may read it (an id).
 */
export function forkBarChips(chat: Pick<AiChatSummary, 'id' | 'forkOf' | 'forkCount'>, data: AiChatForks | null, now: Date = new Date()): ForkChip[] {
  const chips: ForkChip[] = [];
  const day = (iso: string) => dayLabel(toInstant(iso, now), now);
  const fk = chat.forkOf;
  if (fk && originalDeleted(fk, data)) {
    chips.push({ key: 'original', kind: 'original', open: null, head: t('Original'), text: t('Original gelöscht'), current: false, label: t('Original gelöscht') });
  } else if (data?.original) {
    const o = data.original;
    const title = o.title || t('Neuer Chat');
    const open = !o.current && o.id && o.title !== undefined ? o.id : null;
    chips.push({ key: `o-${o.id ?? 'x'}`, kind: 'original', open, head: t('Original'), text: o.title !== undefined ? title : o.owner.name, current: o.current, label: o.current ? t('Original: dieser Chat') : open ? t('Original „{title}“ öffnen', { title }) : t('Original') });
  } else if (fk?.chatId) {
    const title = fk.title || t('Neuer Chat');
    chips.push({ key: `o-${fk.chatId}`, kind: 'original', open: fk.title !== undefined ? fk.chatId : null, head: t('Original'), text: fk.title !== undefined ? title : '', current: false, label: t('Original „{title}“ öffnen', { title }) });
  }
  const forks = data?.forks ?? (fk ? [{ id: chat.id, owner: { id: '', name: '' }, createdAt: fk.createdAt, current: true, mine: true, whole: fk.whole, copied: fk.copied }] : []);
  const { rows, line } = forkBarRows(forks);
  for (const f of rows) {
    const when = day(f.createdAt);
    const scope = forkScope(f);
    const step = { ...(f.path ? { path: f.path } : {}), ...(line && chips.length ? { sep: true } : {}) };
    if (f.current) {
      chips.push({ key: `f-${f.id ?? 'self'}`, kind: 'current', open: null, head: t('Dieser Fork'), text: `${scope} · ${when}`, current: true, label: t('Dieser Fork, {scope}, {when}', { scope, when }), ...step });
    } else if (f.mine) {
      const title = f.title || t('Neuer Chat');
      chips.push({ key: `f-${f.id}`, kind: 'mine', open: f.id, text: `${title} · ${scope}`, current: false, label: t('Fork „{title}“ öffnen ({scope}, {when})', { title, scope, when }), ...step });
    } else {
      const first = f.owner.name.split(/\s+/)[0] || f.owner.name;
      chips.push({
        key: `f-${f.id ?? `${f.owner.id}-${f.createdAt}`}`,
        kind: 'other',
        open: f.id,
        owner: f.owner,
        text: `${first} · ${scope} · ${when}`,
        current: false,
        label: f.id ? t('Fork von {name} öffnen ({scope}, {when})', { name: f.owner.name, scope, when }) : t('Fork von {name} ({scope}, {when})', { name: f.owner.name, scope, when }),
        ...step,
      });
    }
  }
  return chips;
}

/** The line under the last copied message of a fork: the message and the original (title; gone; or not readable). */
export function forkMark(forkOf: AiForkOf | undefined, deleted = false): { at: string; open: string | null; title: string | null; gone: boolean } | null {
  if (!forkOf?.atMessageId) return null;
  const gone = deleted || !!forkOf.deleted || !forkOf.chatId;
  const readable = !gone && forkOf.title !== undefined;
  return { at: forkOf.atMessageId, open: readable ? forkOf.chatId : null, title: readable ? forkOf.title || t('Neuer Chat') : null, gone };
}

/** Next chip for the arrow keys in the bar (wraps around). */
export function nextChipIndex(i: number, n: number, key: string): number | null {
  if (!n) return null;
  if (key === 'ArrowRight' || key === 'ArrowDown') return (i + 1) % n;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (i - 1 + n) % n;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  return null;
}

/**
 * A live event the bar loads again for: a chat appeared (maybe a fork of this one), one of its chats was deleted or
 * renamed, or the chat shown changed what the list sees (a fork of it counts there).
 */
export function forkBarReloadOn(ev: AiLiveEvent, chatIds: ReadonlySet<string>): boolean {
  if (ev.type === 'chat.created' || ev.type === 'resync' || ev.type === 'share.changed') return true;
  if (ev.type === 'chat.deleted') return chatIds.has(ev.chatId);
  if (ev.type === 'chat.changed') return !!ev.meta && chatIds.has(ev.chatId);
  return false;
}
