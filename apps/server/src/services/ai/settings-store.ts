// The AI server settings (row `ai` of `settings`): read over the defaults with per-field healing, and written.
import { AI_SERVER_DEFAULTS, aiServerSettingsSchema, migrateVoiceSettings, type AiServerSettings, type AiServerSettingsPatch } from '@vault/shared';
import type { Database } from '../../db.js';
import { parseJson } from './ai-util.js';

/**
 * Puts the default back at `path` (a field that failed the schema). A field the defaults do not have (optional) is
 * removed; inside lists the nearest parent the defaults know is reset. The other fields stay as they are.
 */
function healField(target: Record<string, any>, defaults: unknown, fullPath: readonly PropertyKey[]) {
  // A bad entry of a list resets the whole list (not mixed with the defaults' entry at the same place).
  const inList = fullPath.findIndex((k) => typeof k === 'number');
  const path = inList > 0 ? fullPath.slice(0, inList) : fullPath;
  const isObj = (v: unknown): v is Record<string, any> => v !== null && typeof v === 'object';
  const lookup = (n: number) => {
    let d: any = defaults;
    for (const k of path.slice(0, n)) d = isObj(d) ? d[k as any] : undefined;
    return d;
  };
  let at = path.length;
  while (at > 0 && lookup(at) === undefined) at--;
  // An optional field without a default (its parent is a plain object of the defaults): drop it.
  const parent = lookup(path.length - 1);
  const drop = at === path.length - 1 && isObj(parent) && !Array.isArray(parent);
  const n = drop ? path.length : at;
  if (n === 0) return;
  let t: any = target;
  for (const k of path.slice(0, n - 1)) {
    if (!isObj(t)) return;
    t = t[k as any];
  }
  if (!isObj(t)) return;
  if (drop) delete t[path[n - 1] as any];
  else t[path[n - 1] as any] = structuredClone(lookup(n));
}

/**
 * Stored settings over the defaults. A field that fails the schema (old or hand-edited value) falls back to its
 * default on its own – the other fields keep their values.
 */
export function readAiSettings(db: Database): AiServerSettings {
  const stored = parseJson<unknown>(db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'ai'")?.value, {});
  const raw: Record<string, any> = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, any>) : {};
  const sub = (k: string) => (raw[k] && typeof raw[k] === 'object' && !Array.isArray(raw[k]) ? raw[k] : {});
  const merged = {
    ...AI_SERVER_DEFAULTS,
    ...raw,
    params: { ...AI_SERVER_DEFAULTS.params, ...sub('params') },
    files: { ...AI_SERVER_DEFAULTS.files, ...sub('files') },
    webSearch: { ...AI_SERVER_DEFAULTS.webSearch, ...sub('webSearch') },
    tools: { ...AI_SERVER_DEFAULTS.tools, ...sub('tools') },
    skills: { ...AI_SERVER_DEFAULTS.skills, ...sub('skills') },
    mcp: { ...AI_SERVER_DEFAULTS.mcp, ...sub('mcp') },
    imageGen: { ...AI_SERVER_DEFAULTS.imageGen, ...sub('imageGen') },
    // Old tone settings (`ttsStyle`, `toneMode`) become `tone` (2.18.1, L-48).
    voice: { ...AI_SERVER_DEFAULTS.voice, ...migrateVoiceSettings(sub('voice')) },
    embeddings: { ...AI_SERVER_DEFAULTS.embeddings, ...sub('embeddings') },
    ghostText: { ...AI_SERVER_DEFAULTS.ghostText, ...sub('ghostText') },
    routing: { ...AI_SERVER_DEFAULTS.routing, ...sub('routing') },
    automation: { ...AI_SERVER_DEFAULTS.automation, ...sub('automation') },
  };
  for (let round = 0; round < 50; round++) {
    const r = aiServerSettingsSchema.safeParse(merged);
    if (r.success) return r.data;
    for (const issue of r.error.issues) healField(merged, AI_SERVER_DEFAULTS, issue.path);
  }
  return AI_SERVER_DEFAULTS;
}

/** Writes `patch` over the current settings (sections merged); throws when the result fails the schema. */
export function writeAiSettings(db: Database, cur: AiServerSettings, patch: AiServerSettingsPatch) {
  const next = aiServerSettingsSchema.parse({
    ...cur,
    ...patch,
    params: { ...cur.params, ...(patch.params ?? {}) },
    files: { ...cur.files, ...(patch.files ?? {}) },
    webSearch: { ...cur.webSearch, ...(patch.webSearch ?? {}) },
    tools: { ...cur.tools, ...(patch.tools ?? {}) },
    skills: { ...cur.skills, ...(patch.skills ?? {}) },
    mcp: { ...cur.mcp, ...(patch.mcp ?? {}) },
    imageGen: { ...cur.imageGen, ...(patch.imageGen ?? {}) },
    voice: { ...cur.voice, ...(patch.voice ?? {}) },
    embeddings: { ...cur.embeddings, ...(patch.embeddings ?? {}) },
    ghostText: { ...cur.ghostText, ...(patch.ghostText ?? {}) },
    routing: { ...cur.routing, ...(patch.routing ?? {}) },
    automation: { ...cur.automation, ...(patch.automation ?? {}) },
  });
  db.run("INSERT INTO settings(key, value) VALUES ('ai', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(next));
}
