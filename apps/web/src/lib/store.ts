import { create } from 'zustand';
import type { ServerInfo, UserDTO } from '@vault/shared';

export interface Toast {
  id: number;
  message: string;
  kind: 'info' | 'error' | 'success';
  /** A button in the notice ("Rückgängig" after deleting, Q-24); a click runs it and closes the notice. */
  action?: ToastAction;
  /** How long it stays once shown, in ms. */
  timeout?: number;
}

export interface ToastAction {
  label: string;
  run: () => void;
}

interface AppState {
  info: ServerInfo | null;
  user: UserDTO | null;
  toasts: Toast[];
  /** Open section of the personal settings dialog (null = closed). */
  settingsSection: string | null;
  openSettings(section?: string | null): void;
  setInfo(info: ServerInfo | null): void;
  setUser(user: UserDTO | null): void;
  /** Shows a notice; returns its id (for `dismiss`). */
  toast(message: string, kind?: Toast['kind'], timeout?: number, action?: ToastAction): number;
  dismiss(id: number): void;
  /** The notice is on screen (Toasts): a notice that must be seen starts its time only now (Q-188). */
  shown(id: number): void;
}

let toastId = 1;

/**
 * A notice that must be seen – with a button ("Rückgängig") or an error – never runs out unseen: when more notices are
 * waiting than fit on screen it waits, and its time starts once it is shown (2.18.3, Q-188).
 */
export const mustSee = (x: { kind?: string; action?: unknown }) => !!x.action || x.kind === 'error';
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>();

export const useApp = create<AppState>((set, get) => ({
  info: null,
  user: null,
  toasts: [],
  settingsSection: null,
  openSettings: (section = 'appearance') => set({ settingsSection: section }),
  setInfo: (info) => set({ info }),
  setUser: (user) => set({ user }),
  toast(message, kind = 'info', timeout, action) {
    // A notice with a button stays longer (B-7); hovering/focusing holds any notice (Toasts).
    timeout ??= action ? 15_000 : 4000;
    // The same notice again (same text and kind, no button): it stays one, its time starts over (Q-188).
    const same = action ? undefined : get().toasts.find((x) => !x.action && x.message === message && x.kind === kind);
    if (same) {
      const longer = Math.max(timeout, same.timeout ?? 0);
      if (longer !== same.timeout) set({ toasts: get().toasts.map((x) => (x.id === same.id ? { ...x, timeout: longer } : x)) });
      if (toastTimers.has(same.id)) {
        clearTimeout(toastTimers.get(same.id));
        toastTimers.delete(same.id);
        get().shown(same.id);
      }
      return same.id;
    }
    const id = toastId++;
    set({ toasts: [...get().toasts, { id, message, kind, timeout, ...(action ? { action } : {}) }] });
    if (!mustSee({ kind, action })) get().shown(id);
    return id;
  },
  dismiss: (id) => {
    clearTimeout(toastTimers.get(id));
    toastTimers.delete(id);
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
  },
  shown: (id) => {
    const x = get().toasts.find((t) => t.id === id);
    if (!x || toastTimers.has(id)) return;
    toastTimers.set(id, setTimeout(() => get().dismiss(id), x.timeout ?? 4000));
  },
}));

export function toast(message: string, kind?: Toast['kind'], timeout?: number, action?: ToastAction): number {
  return useApp.getState().toast(message, kind, timeout, action);
}

/** Takes a notice away before its time (2.18.2, Q-95: the rename hint once the field is closed). */
export function dismissToast(id: number | null | undefined) {
  if (id) useApp.getState().dismiss(id);
}

export function toastError(e: unknown): number {
  return toast(e instanceof Error ? e.message : String(e), 'error', 6000);
}
