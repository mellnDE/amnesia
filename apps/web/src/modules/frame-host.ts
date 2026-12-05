/**
 * 2.36 C2: the app's side of a module frame's port. Every message is checked here (size, shape, method, how many wait)
 * and host calls go to the server, which checks the module's grants and the user's rights again – this is only the
 * messenger. The module id is fixed per frame (never taken from a message, Sonnet R1-05).
 */
import { MODULE_FRAME_LIMITS, MODULE_HOST_CALLS, moduleFrameRequestSchema, modulePathSchema, MODULE_THEME_TOKENS, t } from '@vault/shared';

export interface FrameReply {
  type: 'reply';
  id: number;
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string; status?: number };
}

export interface FrameHostContext {
  /** Forwards a host call to the server (`POST /modules/<id>/host/<method>`). */
  call(method: string, args: unknown): Promise<unknown>;
  /** The module's own sub-address changed (`#/m/<id>/<path>`). */
  navigate(path: string): void;
  /** The server no longer knows the module for this user (`module_gone`): the app asks for its list again. */
  onGone?(): void;
  /** The module's sub-address shown right now (a `navigate` to it changes nothing). */
  currentPath?(): string;
  /** Clock for the navigation limit (tests). */
  now?(): number;
}

const NAV_PER_SECOND = 5;

const fail = (id: number, code: string, message: string, status?: number): FrameReply => ({ type: 'reply', id, ok: false, error: { code, message, ...(status !== undefined ? { status } : {}) } });

/** Size of a message as JSON (structured clone allows more, but nothing beyond JSON is expected). */
function jsonSize(v: unknown): number {
  try {
    return JSON.stringify(v)?.length ?? 0;
  } catch {
    return Infinity;
  }
}

export class FrameHost {
  private pending = 0;
  private navTimes: number[] = [];

  constructor(private ctx: FrameHostContext) {}

  /** One message from the port; the reply to send back, or null when there is nobody to answer (no request id). */
  async handle(raw: unknown): Promise<FrameReply | null> {
    const rawId = raw && typeof raw === 'object' ? (raw as { id?: unknown }).id : undefined;
    const id = typeof rawId === 'number' && Number.isInteger(rawId) && rawId >= 0 && rawId <= 2 ** 31 ? rawId : null;
    if (id === null) return null;
    if (jsonSize(raw) > MODULE_FRAME_LIMITS.messageBytes) return fail(id, 'too_large', t('Die Nachricht ist zu groß'));
    const req = moduleFrameRequestSchema.safeParse(raw);
    if (!req.success) return fail(id, 'bad_request', t('Ungültige Nachricht'));
    const { method, args } = req.data;
    if (method === 'navigate') {
      const p = modulePathSchema.safeParse((args as { path?: unknown } | undefined)?.path ?? '');
      if (!p.success) return fail(id, 'bad_request', t('Ungültiger Pfad'));
      const path = p.data.replace(/^\/+|\/+$/g, '');
      if (path === this.ctx.currentPath?.()) return { type: 'reply', id, ok: true, result: null };
      // At most NAV_PER_SECOND changes a second: a loop cannot fill the history or hold the back button (Sonnet C-06).
      const tNow = this.ctx.now?.() ?? Date.now();
      this.navTimes = this.navTimes.filter((x) => tNow - x < 1000);
      if (this.navTimes.length >= NAV_PER_SECOND) return fail(id, 'busy', t('Zu viele Seitenwechsel'));
      this.navTimes.push(tNow);
      this.ctx.navigate(path);
      return { type: 'reply', id, ok: true, result: null };
    }
    if (!Object.hasOwn(MODULE_HOST_CALLS, method)) return fail(id, 'unknown_method', t('Unbekannte Methode'));
    if (this.pending >= MODULE_FRAME_LIMITS.pending) return fail(id, 'busy', t('Zu viele Anfragen gleichzeitig'));
    this.pending++;
    try {
      return { type: 'reply', id, ok: true, result: await this.ctx.call(method, args ?? {}) };
    } catch (e) {
      const err = e as { status?: number; code?: string; message?: string };
      if (err.code === 'module_gone') this.ctx.onGone?.();
      return fail(id, err.code ?? 'error', err.message ?? t('Fehler'), err.status);
    } finally {
      this.pending--;
    }
  }
}

/** The app's theme tokens right now (computed CSS variables of <html>), short values only. */
export function themeTokens(root: Element = document.documentElement): Record<string, string> {
  const css = getComputedStyle(root);
  const out: Record<string, string> = {};
  for (const name of MODULE_THEME_TOKENS) {
    const v = css.getPropertyValue(name).trim();
    if (v && v.length <= 300) out[name] = v;
  }
  return out;
}

/** The sub-address handed to a module: only what `navigate` would accept itself, else the module's start (C-09). */
export function safeModulePath(path: string | null | undefined): string {
  const p = modulePathSchema.safeParse(path ?? '');
  return p.success ? p.data.replace(/^\/+|\/+$/g, '') : '';
}
