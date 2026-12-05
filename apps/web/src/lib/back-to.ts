import { create } from 'zustand';
import { noteTitle, t } from '@vault/shared';
import { parseRoute, type Route } from './router';

/**
 * "Back to …" after a jump to another place (a link into another vault, a node of the vault graph): the page
 * remembers where it was, and a notice at the top offers the way back for a few seconds. Notes of the same vault
 * are the same place (tabs cover them).
 */
export interface BackTo {
  id: number;
  /** Where the way back leads (the hash of the page left). */
  href: string;
  /** Name of the page left: the note, the vault, the overview … */
  label: string;
  /** Place of the page left: reaching it otherwise (browser back) closes the notice. */
  from: string;
}

export const useBackTo = create<{ back: BackTo | null }>(() => ({ back: null }));

/** How long the notice stays (its bar runs down meanwhile). */
export const BACK_MS = 8000;

/** The place of a route: the vault for every note in it, else the page. */
export function placeOf(r: Route): string {
  switch (r.name) {
    case 'vault':
      return `vault:${r.vaultId}`;
    case 'invite':
      return 'home';
    default:
      return r.name;
  }
}

/** Name of a route for "Back to …": the note, else the vault (by `vaultName`), else the page. */
export function placeLabel(r: Route, vaultName: (id: string) => string | undefined = () => undefined): string {
  switch (r.name) {
    case 'vault':
      return r.path ? noteTitle(r.path) : (vaultName(r.vaultId) ?? t('Vault'));
    case 'admin':
      return t('Administration');
    case 'archive':
      return t('Archiv');
    case 'ai':
      return 'Ask AI';
    default:
      return t('Meine Vaults');
  }
}

let origin: string | null = null;
let nextId = 1;

/** Remembers the page shown now as the start of a jump. */
export function rememberHere() {
  origin = location.hash || '#/';
}

/** After the jump: offers the way back when it led to another place. */
export function jumped(vaultName?: (id: string) => string | undefined) {
  const href = origin;
  origin = null;
  if (!href) return;
  const from = parseRoute(href);
  if (placeOf(from) === placeOf(parseRoute(location.hash))) return;
  useBackTo.setState({ back: { id: nextId++, href, label: placeLabel(from, vaultName), from: placeOf(from) } });
}

export function dismissBack() {
  useBackTo.setState({ back: null });
}

/** Returns to the page left and closes the notice. */
export function goBack() {
  const back = useBackTo.getState().back;
  dismissBack();
  if (back) location.hash = back.href;
}
