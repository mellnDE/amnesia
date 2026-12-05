// The cleaned view of someone else's chat (2.25, Paket B): what a reader of a shared chat gets, and what a fork of it
// keeps. One place for both (`readerExtra`), so the view and the copy never drift apart.
import type { AiMessageDTO, AiMessageExtra, AiNoteContext, AiSource, AiStep } from '@vault/shared';
import { hiddenPath } from './vault-knowledge.js';

/** Whether the reader may read a note now (their vaults, read protections, hidden paths): checked at reading time. */
export type NoteGate = (vaultId: string, path: string) => boolean;

/** A note gate that never lets anything through (no vault access known). */
export const NO_NOTES: NoteGate = () => false;

/** A note context of a question for a reader: only when readable, without the text it carried (the reader opens the note). */
function readerContext(c: AiNoteContext | undefined, gate: NoteGate): AiNoteContext | undefined {
  if (!c || !c.vaultId || !c.path || hiddenPath(c.path) || !gate(c.vaultId, c.path)) return undefined;
  const out: AiNoteContext = { vaultId: c.vaultId, vaultName: c.vaultName, path: c.path, title: c.title };
  if (c.kind) out.kind = c.kind;
  if (c.selection) out.selection = c.selection;
  if (c.leftOut) out.leftOut = c.leftOut;
  if (c.cut) out.cut = c.cut;
  // A folder's notes: only readable ones, by name (their texts stay out).
  if (c.notes) out.notes = c.notes.filter((n) => !hiddenPath(n.path) && gate(c.vaultId, n.path)).map((n) => ({ path: n.path, title: n.title, text: '' }));
  return out;
}

/** Sources: web pages stay; notes only while the reader may read them (the [n] of a dropped one stays without link). */
function readerSources(list: AiSource[] | undefined, gate: NoteGate): AiSource[] | undefined {
  if (!list) return undefined;
  return list.filter((s) => !s.note || (!hiddenPath(s.note.path) && gate(s.note.vaultId, s.note.path)));
}

/** Steps: thoughts, text and web searches as they are; tool calls only by name and state (no arguments, results, files, code, notes, views). */
function readerSteps(steps: AiStep[] | undefined): AiStep[] | undefined {
  if (!steps) return undefined;
  return steps.map((st) => {
    if (st.kind !== 'tool') return st;
    return {
      kind: 'tool',
      id: st.id,
      // The MCP server's id is the owner's configuration: only its kind.
      source: st.source.startsWith('mcp:') ? 'mcp' : st.source,
      sourceName: st.sourceName,
      tool: st.tool,
      args: '',
      state: st.state,
      ...(st.run ? { run: true } : {}),
      ...(st.ms !== undefined ? { ms: st.ms } : {}),
      ...(st.waitMs !== undefined ? { waitMs: st.waitMs } : {}),
    };
  });
}

/**
 * `extra` of a message as a reader sees it (allow-list: anything new stays out until named here):
 * - no rating of the owner (feedback is not part of `extra`; `readerMessage` drops it), no memories the owner saved,
 *   no approval or `ask_user` cards, no values of the owner's views, no consents, no MCP view context;
 * - note contexts, sources and the knowledge's notes only where the reader may read the note now (with their rights,
 *   read protections included), never the note texts stored with a question;
 * - tool calls only by name and state (raw results of vault, MCP, web and code tools stay out);
 * - question options only as switches (no skills, MCP servers, tool switches, scope or image references).
 */
export function readerExtra(extra: AiMessageExtra, gate: NoteGate): AiMessageExtra {
  const out: AiMessageExtra = {};
  const copy = <K extends keyof AiMessageExtra>(k: K) => {
    if (extra[k] !== undefined) out[k] = extra[k];
  };
  for (const k of ['filesDeleted', 'searchQueries', 'searchError', 'toolLimit', 'truncated', 'interrupted', 'contextTrimmed', 'followUps', 'edited', 'arena', 'quote', 'correction', 'uiInput', 'uiVersions', 'usage'] as const) copy(k);
  const sources = readerSources(extra.sources, gate);
  if (sources) out.sources = sources;
  const context = readerContext(extra.context, gate);
  if (context) out.context = context;
  if (extra.contexts) {
    const list = extra.contexts.flatMap((c) => readerContext(c, gate) ?? []);
    if (list.length) out.contexts = list;
  }
  if (extra.vaultSearch) out.vaultSearch = { queries: extra.vaultSearch.queries ?? [], vaults: extra.vaultSearch.vaults ?? 0, ...(extra.vaultSearch.protectedAreas ? { protectedAreas: true } : {}), ...(extra.vaultSearch.error ? { error: extra.vaultSearch.error } : {}) };
  if (extra.knowledge) {
    const k = extra.knowledge;
    const notes = (k.notes ?? []).filter((n) => !hiddenPath(n.path) && gate(n.vaultId, n.path));
    // The names of entries left out are the owner's knowledge: only how many.
    out.knowledge = { used: k.used, skipped: [], ...(k.moreNotes ? { moreNotes: k.moreNotes } : {}), ...(k.searched ? { searched: true } : {}), ...(notes.length ? { notes } : {}), ...(k.from ? { from: k.from } : {}) };
  }
  const steps = readerSteps(extra.steps);
  if (steps) out.steps = steps;
  if (extra.options) {
    const o = extra.options;
    const opts = { ...(o.webSearch ? { webSearch: true } : {}), ...(o.think !== undefined && o.think !== null ? { think: o.think } : {}), ...(o.effort ? { effort: o.effort } : {}) };
    if (Object.keys(opts).length) out.options = opts;
  }
  if (extra.auto) out.auto = { kind: extra.auto.kind, ...(extra.auto.turn !== undefined ? { turn: extra.auto.turn } : {}), ...(extra.auto.max !== undefined ? { max: extra.auto.max } : {}), ...(extra.auto.focus ? { focus: extra.auto.focus } : {}) };
  if (extra.image) {
    const { inputs: _inputs, ...image } = extra.image;
    out.image = image;
  }
  if (extra.live) out.live = { ...(extra.live.interrupted ? { interrupted: true } : {}), ...(extra.live.unspoken ? { unspoken: extra.live.unspoken } : {}) };
  return out;
}

/** A message as a reader sees it: `extra` cleaned, without the owner's rating. */
export function readerMessage(m: AiMessageDTO, gate: NoteGate): AiMessageDTO {
  const { feedback: _feedback, ...rest } = m;
  return { ...rest, extra: readerExtra(m.extra, gate) };
}
