import { readUserItem, writeUserItem } from '../lib/user-storage';

/**
 * Where the user was in a note: reopening a vault (or switching back to a tab) continues at the same spot. Kept per
 * vault and user on this device (Q-10: the note paths are not for the next user of a shared browser), for the notes
 * looked at last.
 */

export interface ViewSpot {
  /** Editor: line at the top of the view (1-based) and the selection. */
  line?: number;
  /**
   * Editor (2.26, T2): how far that line's block was scrolled out at the top (px). A tall block (picture, embed, card,
   * table) at the top made "Zurück" land up to its height lower than before without it.
   */
  px?: number;
  anchor?: number;
  head?: number;
  /** Reading view: scroll position as share of the scrollable height (0…1). */
  share?: number;
  /** The note was switched to reading view (true) or editing (false) by hand. */
  read?: boolean;
  /** Last change (ms), for keeping the newest. */
  at: number;
}

/** Notes remembered per vault. */
const MAX_SPOTS = 50;
const key = (vaultId: string) => `vault.view.${vaultId}`;

function load(vaultId: string): Record<string, ViewSpot> {
  try {
    const v = JSON.parse(readUserItem(key(vaultId)) ?? 'null');
    return v && typeof v === 'object' ? (v as Record<string, ViewSpot>) : {};
  } catch {
    return {};
  }
}

export function recallSpot(vaultId: string, path: string): ViewSpot | null {
  return load(vaultId)[path] ?? null;
}

export function rememberSpot(vaultId: string, path: string, spot: Omit<ViewSpot, 'at'>) {
  const all = load(vaultId);
  const next: ViewSpot = { ...all[path], ...spot, at: Date.now() };
  // Reading view restores by share/line without pixel offsets; drop stale editor offsets and vice versa (R7-N05).
  if (spot.share !== undefined && spot.px === undefined && spot.anchor === undefined && spot.head === undefined) {
    delete next.px;
    delete next.anchor;
    delete next.head;
  } else if (spot.px !== undefined && spot.share === undefined) {
    delete next.share;
  }
  all[path] = next;
  const keep = Object.entries(all)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_SPOTS);
  // Storage full or blocked: the spot is simply not kept.
  writeUserItem(key(vaultId), JSON.stringify(Object.fromEntries(keep)));
}

/** A jump (search hit, heading, line) was just asked for this note: it wins over the remembered spot. */
export function jumpPending(target: { path: string; nonce: number } | null, path: string): boolean {
  return !!target && target.path === path && Date.now() - target.nonce < 3000 && !madeJumps.has(target.nonce);
}

/**
 * Jumps already made (2.26, T2): a jump (search hit from Spotlight, heading, line) is made once. The target stays in
 * the store, so an editor made again for that note ("Zurück", tab switched back) jumped to the old hit again instead
 * of continuing where the user was.
 */
const madeJumps = new Set<number>();
export function jumpMade(nonce: number): boolean {
  return madeJumps.has(nonce);
}
export function markJumpMade(nonce: number) {
  madeJumps.add(nonce);
  if (madeJumps.size > 200) madeJumps.delete(madeJumps.values().next().value!);
}

/** Reading/editing as last switched by hand, per note (the workspace starts with these). */
export function recallReadModes(vaultId: string): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [path, spot] of Object.entries(load(vaultId))) if (typeof spot.read === 'boolean') out[path] = spot.read;
  return out;
}
