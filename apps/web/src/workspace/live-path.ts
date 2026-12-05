import { useSyncExternalStore } from 'react';

/**
 * The current path of an open file (Q-103): renamed or moved elsewhere, the editor stays (same file id) and only
 * the parts showing or using the path follow – title, links relative to the note, link format.
 */
export interface LivePath {
  get(): string;
  /** New path; listeners only hear about a real change. */
  set(path: string): void;
  subscribe(fn: () => void): () => void;
}

export function createLivePath(initial: string): LivePath {
  let path = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => path,
    set(next) {
      if (next === path) return;
      path = next;
      for (const l of [...listeners]) l();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
}

/** The path, re-rendering when it changes. */
export function useLivePath(source: LivePath): string {
  return useSyncExternalStore(source.subscribe, source.get);
}
