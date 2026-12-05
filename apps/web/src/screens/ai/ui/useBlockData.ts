import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { appDataSources, t, type UiDataResult, type UiDataSource, type UiValue } from '@vault/shared';
import { api } from '../../../lib/connection';
import { parseRoute } from '../../../lib/router';

/**
 * Data from the vault for views and mini apps (2.20 extra "Daten aus dem Vault"): the declared sources load in the
 * browser with the viewer's session (`POST /ai/ui-data`, read only, protected notes left out), never via the model.
 * A short cache keeps re-renders and the same block shown twice from loading again.
 */

const CACHE_MS = 15_000;
const cache = new Map<string, { at: number; promise: Promise<Record<string, UiDataResult>> }>();

/** The vault open in the browser (`#/vault/<id>`): the default for sources without "vault". */
function vaultHint(): string | undefined {
  const r = parseRoute(location.hash);
  return r.name === 'vault' || r.name === 'course' ? r.vaultId : undefined;
}

function fetchData(sources: Record<string, UiDataSource>, fresh: boolean): Promise<Record<string, UiDataResult>> {
  const hint = vaultHint();
  const key = JSON.stringify([sources, hint ?? null]);
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.promise;
  const promise = api.aiUiData(sources, hint);
  cache.set(key, { at: Date.now(), promise });
  promise.catch(() => cache.delete(key));
  if (cache.size > 50) cache.delete(cache.keys().next().value!);
  return promise;
}

export interface UiDataState {
  /** Results by name (null until loaded). */
  results: Record<string, UiDataResult> | null;
  loading: boolean;
  /** The request failed as a whole (network, signed out). */
  error: string | null;
  reload: () => void;
}

/** Loads the declared sources of a view (none: nothing happens). */
export function useUiData(sources: Record<string, UiDataSource> | undefined | null): UiDataState {
  const key = sources ? JSON.stringify(sources) : '';
  const [state, setState] = useState<{ results: Record<string, UiDataResult> | null; loading: boolean; error: string | null }>({ results: null, loading: !!key, error: null });
  const run = useRef(0);
  const load = useCallback(
    (fresh: boolean) => {
      if (!key) return;
      const id = ++run.current;
      setState((s) => ({ ...s, loading: true, error: null }));
      fetchData(JSON.parse(key) as Record<string, UiDataSource>, fresh).then(
        (results) => id === run.current && setState({ results, loading: false, error: null }),
        (e: unknown) => id === run.current && setState({ results: null, loading: false, error: e instanceof Error ? e.message : t('Daten konnten nicht geladen werden') }),
      );
    },
    [key],
  );
  useEffect(() => {
    load(false);
    return () => {
      run.current++;
    };
  }, [load]);
  return { ...state, reload: () => load(true) };
}

/** The rows as variables for formulas (`=projekte`); sources with an error give an empty list. */
export function dataVars(results: Record<string, UiDataResult> | null, sources: Record<string, UiDataSource> | undefined): Record<string, UiValue> {
  const out: Record<string, UiValue> = {};
  for (const name of Object.keys(sources ?? {})) out[name] = (results?.[name]?.rows ?? []) as unknown as UiValue;
  return out;
}

/**
 * Data a mini app declared in its HTML (`<script type="application/json" id="vault-data">`): `pending` while it
 * loads (the app starts once it is there), then `{ name: rows, _errors?: { name: message } }` for `vault.data`.
 */
export function useBlockData(html: string): { data: Record<string, unknown> | undefined; pending: boolean } {
  const sources = useMemo(() => appDataSources(html), [html]);
  const { results, loading, error } = useUiData(sources);
  return useMemo(() => {
    if (!sources) return { data: undefined, pending: false };
    if (loading && !results && !error) return { data: undefined, pending: true };
    const data: Record<string, unknown> = dataVars(results, sources);
    const errors: Record<string, string> = {};
    for (const name of Object.keys(sources)) {
      const msg = error ?? results?.[name]?.error;
      if (msg) errors[name] = msg;
    }
    if (Object.keys(errors).length) data._errors = errors;
    return { data, pending: false };
  }, [sources, results, loading, error]);
}
