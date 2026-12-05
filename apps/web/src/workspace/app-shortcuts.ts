import { t, type VaultDTO } from '@vault/shared';
import { api } from '../lib/connection';
import { navigate } from '../lib/router';
import { toast } from '../lib/store';
import { todaysDailyNote } from './daily-nav';
import type { WorkspaceStore } from './store';

/**
 * App shortcuts of the installed web app (manifest.webmanifest, 2.18.3, Q-170): "Heutige Notiz" (#/today) and "Neue
 * Notiz" (#/new) have no vault in their address. They go to the vault opened last (as the start page setting
 * "zuletzt geöffneter Vault" knows it from the server), replacing their own history entry, and the action runs there
 * once the vault is loaded. Without such a vault (none yet, no access any more, archived) the start page opens.
 */

export type ShortcutAction = 'today' | 'new';

/**
 * The action waiting for its vault. `loading`: when the workspace started loading the vault – the time limit counts
 * from there, not from the redirect (login, a slow list of vaults). A failed load drops it (dropShortcutAction), so it
 * never runs later when the vault is opened by hand.
 */
let pending: { vaultId: string; action: ShortcutAction; loading: number | null } | null = null;
const PENDING_MS = 60_000;
/** The shortcut being resolved: React's strict mode runs the effect twice, the shortcut counts once. */
let running: Promise<void> | null = null;

/** The vault opened last among those the user can open (archived ones stay out, like the start page setting). */
export function lastOpenedVault(vaults: readonly VaultDTO[]): VaultDTO | null {
  return (
    vaults
      .filter((v) => v.lastOpenedAt && !v.archived)
      .sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? ''))[0] ?? null
  );
}

/** Resolves #/today or #/new: to the last opened vault (the action waits there), else the start page. */
export function runAppShortcut(action: ShortcutAction): Promise<void> {
  return (running ??= resolveShortcut(action).finally(() => (running = null)));
}

async function resolveShortcut(action: ShortcutAction): Promise<void> {
  let target: VaultDTO | null = null;
  try {
    target = lastOpenedVault(await api.vaults());
  } catch {
    /* offline or refused: the start page */
  }
  if (!target) {
    pending = null;
    navigate({ name: 'home' }, true);
    return;
  }
  pending = { vaultId: target.id, action, loading: null };
  navigate({ name: 'vault', vaultId: target.id, path: null }, true);
}

/** The workspace starts loading this vault: the time limit of a waiting action starts now (once, strict mode mounts twice). */
export function shortcutVaultLoading(vaultId: string, now = Date.now()): void {
  if (pending?.vaultId === vaultId && pending.loading === null) pending.loading = now;
}

/** Loading the vault failed: its waiting action is dropped. */
export function dropShortcutAction(vaultId: string): void {
  if (pending?.vaultId === vaultId) pending = null;
}

/** An action waits for this vault (2.26: a course vault then opens in the workspace, not as a course). */
export function shortcutPending(vaultId: string): boolean {
  return pending?.vaultId === vaultId;
}

/** The shortcut action for this vault, once (the workspace takes it when its tree is there). */
export function takeShortcutAction(vaultId: string, now = Date.now()): ShortcutAction | null {
  const p = pending;
  if (p?.vaultId !== vaultId) return null;
  pending = null;
  return p.loading === null || now - p.loading <= PENDING_MS ? p.action : null;
}

/**
 * Runs the action in the loaded vault. Readers cannot create notes: today's note opens only when it exists, otherwise
 * – and for "Neue Notiz" – a hint says why; they stay in the vault.
 */
export async function applyShortcutAction(store: WorkspaceStore, action: ShortcutAction): Promise<void> {
  const s = store.getState();
  if (s.perms.write) {
    if (action === 'today') await s.dailyNote();
    else await s.createNote();
    return;
  }
  if (action === 'today') {
    const today = todaysDailyNote(s.vaultSettings.dailyNotes, (p) => s.entries.has(p));
    if (today.exists) return s.openFile(today.path);
    toast(t('Die heutige Notiz gibt es noch nicht – in „{vault}“ hast du nur Lesezugriff.', { vault: s.vault.name }), 'info');
    return;
  }
  toast(t('Keine neue Notiz möglich – in „{vault}“ hast du nur Lesezugriff.', { vault: s.vault.name }), 'info');
}
