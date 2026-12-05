import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  AI_SUGGEST_VAULT_TAGS_MAX,
  aiDailyReviewSchema,
  aiReviewInsertSchema,
  isIgnoredPath,
  isMarkdown,
  normalizeVaultPath,
  REVIEW_HEADINGS,
  reviewSection,
  reviewSectionEdit,
  aiSpeakSchema,
  dayStartIn,
  LIVE_OUT_RATE,
  noteTitle,
  parseReviewItems,
  speakableText,
  type AiDailyReviewDTO,
  type AiDailyReviewState,
  type AiReviewSince,
} from '@vault/shared';
import { assertPathAccess, parse, requireCan, vaultAccess, vaultAccessFor, type Services } from '../app.js';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../errors.js';
import { ProviderError } from '../services/ai/providers.js';
import { changedNotes, keepReviewsFresh, rememberReviewNote, reviewMaterial, storedReview, storeReview, type ReviewDeps } from '../services/ai/note-ai.js';
import { speechErrorText, wav } from '../services/ai/live/speech.js';
import { speakOnce } from './ai-live.js';
import type { UserDTO } from '@vault/shared';

/**
 * What goes with a tag or title suggestion (2.19, K5): the note's title, the vault's tags – most used first, none that
 * only read-protected notes carry (those never reach a model) – and the tags the note has already.
 */
export function noteSuggestContext(s: Services, vaultId: string, path: string): { title: string; vaultTags: string[]; noteTags: string[] } {
  const locked = s.protections.lockChecker(vaultId, null, 'read');
  const vaultTags = s.indexer
    .tags(vaultId, locked)
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    .slice(0, AI_SUGGEST_VAULT_TAGS_MAX)
    .map((t) => t.tag.replace(/^#/, ''));
  const noteTags = s.db.all<{ tag: string }>('SELECT tag FROM note_tags WHERE vault_id = ? AND path = ?', vaultId, path).map((r) => r.tag.replace(/^#/, ''));
  return { title: noteTitle(path), vaultTags, noteTags };
}

/** Syntheses for reading aloud on the whole server at a time (each holds the speech output for seconds). */
const SPEAK_MAX_PARALLEL = 4;

/** The AI for notes (2.19, KI-N): reading aloud with the live mode's voice (K8) and the daily review (K6). */
export async function aiNoteRoutes(api: FastifyInstance, s: Services) {
  const { ai, live, users, vaults, overview, workspace, protections, db } = s;

  const requireAi = (req: FastifyRequest) => {
    const user = requireCan(req, 'ai.use');
    if (!ai.settings().enabled) throw forbidden('Ask AI ist deaktiviert');
    return user;
  };

  /**
   * One piece of an answer or a note read aloud (K8) with the voice of the live mode: spoken text as in a conversation
   * (no Markdown, emojis or links), the live mode's guards, as WAV. The client asks piece by piece and plays the
   * next while it fetches the one after; at most two pieces per user and SPEAK_MAX_PARALLEL on the server at a time,
   * the rate limit per user (K4 of the review).
   */
  const speaking = new Map<string, number>();
  let speakingAll = 0;
  api.post('/ai/speak', { config: { rateLimit: { max: 240, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `ai-speak:${req.auth?.user.id ?? req.ip}` } } }, async (req, reply) => {
    const user = requireAi(req);
    const v = ai.settings().voice;
    if (!v.enabled) throw forbidden('Der Live-Modus ist nicht eingeschaltet');
    const input = parse(aiSpeakSchema, req.body);
    const text = speakableText(input.text);
    if (!text) throw badRequest('Nichts zum Vorlesen');
    const { tts, problem } = await live.engines();
    if (!tts) throw badRequest(problem);
    const voice = input.voice && tts.voices.includes(input.voice) ? input.voice : (tts.voices[0] ?? '');
    const busy = speaking.get(user.id) ?? 0;
    if (busy >= 2) throw conflict('Einen Moment, die Stimme spricht noch');
    if (speakingAll >= SPEAK_MAX_PARALLEL) throw conflict('Die Sprachausgabe ist gerade ausgelastet');
    speaking.set(user.id, busy + 1);
    speakingAll++;
    // The listener stopped (or went away): the speech output stops too.
    const gone = new AbortController();
    const onClose = () => !reply.raw.writableEnded && gone.abort();
    reply.raw.once('close', onClose);
    try {
      const { pcm } = await speakOnce(tts, text, { voice, speed: v.speed, language: v.language, idleMs: live.ttsIdleMs, signal: gone.signal });
      if (!pcm.length) throw badRequest('Keine Audiodaten erhalten');
      return reply.type('audio/wav').header('Cache-Control', 'no-store').send(wav(pcm, LIVE_OUT_RATE));
    } catch (e) {
      if (gone.signal.aborted) return reply.code(499).send();
      // What the speech server said goes to the log, not to the user (X-9).
      req.log.warn({ detail: speechErrorText(e, true) }, 'ai: reading aloud failed');
      throw badRequest(speechErrorText(e, user.isAdmin));
    } finally {
      reply.raw.off('close', onClose);
      speakingAll--;
      const left = (speaking.get(user.id) ?? 1) - 1;
      if (left > 0) speaking.set(user.id, left);
      else speaking.delete(user.id);
    }
  });

  /**
   * The user's vaults the review reads: readable now, not archived (archive not locked) and not hidden from the
   * search by their owner (`hideFromSearch`, like the vault tools; M1 of the review).
   */
  const reviewDeps = (user: UserDTO, sessionId: string | null): ReviewDeps => {
    const archived = overview.archivedIds(user.id);
    const mine = vaults.listForUser(user.id).filter((v) => {
      if (archived.has(v.id) || v.hideFromSearch) return false;
      try {
        vaultAccessFor(s, user, sessionId, v.id, 'vault.read');
        return true;
      } catch {
        return false;
      }
    });
    return {
      vaults: mine.map((v) => ({ id: v.id, name: v.name })),
      tree: (id) => workspace.tree(id),
      // Never read for the AI, also when this session unlocked it (S-51, S-67).
      locked: (id) => protections.lockChecker(id, null, 'read'),
      readText: (id, path) => workspace.readText(id, path),
      db,
    };
  };
  /** The range of a review in the user's time zone (the browser's when set to "auto"). */
  const rangeOf = (user: UserDTO, since: AiReviewSince, browserZone?: string) => {
    const zone = users.userSettings(user.id).locale.timeZone;
    return dayStartIn(zone && zone !== 'auto' ? zone : browserZone, Date.now(), since === 'yesterday' ? 1 : 0);
  };

  /** The stored review of the day and whether notes changed since (nothing goes to a model). */
  api.get<{ Querystring: Record<string, string | undefined> }>('/ai/daily-review', async (req): Promise<AiDailyReviewState> => {
    const user = requireAi(req);
    const input = parse(aiDailyReviewSchema, { since: req.query.since, timeZone: req.query.timeZone });
    const { day, start } = rangeOf(user, input.since, input.timeZone);
    const deps = reviewDeps(user, req.auth?.sessionId ?? null);
    const changed = await changedNotes(deps, start);
    const stored = storedReview(db, user.id, input.since, day);
    const stale = !!stored && stored.fingerprint !== changed.fingerprint;
    // Nothing changed any more (a note was taken back, a vault left): the old review does not stay until midnight.
    if (!stored || (stale && !changed.notes.length)) return { review: null, changed: changed.notes.length, protected: changed.protected, stale: false };
    // Lines of notes the user can no longer read (vault left, archived, hidden, protected since) go (K1).
    const readable = new Map(deps.vaults.map((v) => [v.id, deps.locked(v.id)]));
    const items = stored.review.items.filter((i) => !i.note || (readable.has(i.note.vaultId) && !readable.get(i.note.vaultId)!(i.note.path)));
    return { review: { ...stored.review, items }, changed: changed.notes.length, protected: changed.protected, stale };
  });

  /**
   * "In Tagesnotiz" (M2 of the review): the stored review as a section of today's daily note of a vault the user may
   * write. Computed on the live text when it is applied (`editRanges`, like block ids): what someone types meanwhile
   * stays; an earlier review section is replaced. A note that does not exist yet is made from `create` (its template
   * or date heading, made by the client) with the section.
   */
  api.post('/ai/daily-review/insert', async (req) => {
    const user = requireAi(req);
    const input = parse(aiReviewInsertSchema, req.body);
    vaultAccess(s, req, input.vaultId, 'vault.write');
    const path = normalizeVaultPath(input.path);
    if (!path || isIgnoredPath(path) || !isMarkdown(path)) throw badRequest('Ungültiger oder fehlender Pfad');
    assertPathAccess(s, req, input.vaultId, path, 'write');
    const { day } = rangeOf(user, input.since, input.timeZone);
    const stored = storedReview(db, user.id, input.since, day);
    if (!stored) throw notFound('Kein Rückblick für heute');
    // Only lines the user may still read; links in the vault's own spelling.
    const deps = reviewDeps(user, req.auth?.sessionId ?? null);
    const readable = new Map(deps.vaults.map((v) => [v.id, deps.locked(v.id)]));
    const items = stored.review.items.filter((i) => !i.note || (readable.has(i.note.vaultId) && !readable.get(i.note.vaultId)!(i.note.path)));
    await workspace.tree(input.vaultId);
    const section = reviewSection({ items }, input.vaultId, workspace.allPaths(input.vaultId), REVIEW_HEADINGS[input.language ?? 'de']);
    // Both ranges: a note written for today's review also moves in the window of yesterday's (B-23).
    const ranges = (['today', 'yesterday'] as const).map((since) => ({ since, ...rangeOf(user, since, input.timeZone) }));
    return keepReviewsFresh(deps, user.id, { vaultId: input.vaultId, path }, ranges, async () => {
      if (!workspace.allPaths(input.vaultId).includes(path)) {
        try {
          const base = input.create ? input.create.replace(/\s+$/, '') : '';
          const entry = await workspace.createEntry(input.vaultId, path, 'file', base ? `${base}\n\n${section}` : section);
          // Made by the review: its template or heading is no change of the user's (B-6).
          if (entry.id) rememberReviewNote(db, entry.id, base);
          return { path, created: true };
        } catch (e) {
          // Made meanwhile (another device): the section goes into it like into any daily note.
          if (!(e instanceof HttpError) || e.status !== 409) throw e;
        }
      }
      await workspace.editRanges(input.vaultId, path, (text) => ({ edits: [reviewSectionEdit(text, section)] }));
      return { path, created: false };
    });
  });

  /** Makes the review (on request only, no background job): the changes of the newest notes, summed up by the model. */
  const reviewing = new Set<string>();
  api.post('/ai/daily-review', async (req, reply): Promise<{ review: AiDailyReviewDTO }> => {
    const user = requireAi(req);
    const input = parse(aiDailyReviewSchema, req.body ?? {});
    if (reviewing.has(user.id)) throw conflict('Der Rückblick entsteht gerade');
    reviewing.add(user.id);
    // The page went away while the model writes: it stops.
    const ctrl = new AbortController();
    const onClose = () => !reply.raw.writableEnded && ctrl.abort();
    reply.raw.once('close', onClose);
    try {
      const { day, start } = rangeOf(user, input.since, input.timeZone);
      const deps = reviewDeps(user, req.auth?.sessionId ?? null);
      const changed = await changedNotes(deps, start);
      const material = await reviewMaterial(deps, changed.notes, start);
      const base = { day, since: input.since, changed: changed.notes.length, protected: changed.protected, createdAt: new Date().toISOString() };
      let review: AiDailyReviewDTO;
      if (!material.notes.length) review = { ...base, items: [], model: '' };
      else {
        const out = await ai.dailyReview(user, { since: input.since, language: input.language ?? 'de', material: material.text }, ctrl.signal).catch((e) => {
          // A provider's error as a message for the user (like the text actions), never a crash.
          throw e instanceof HttpError ? e : badRequest(e instanceof ProviderError ? e.message : 'Der Rückblick ist fehlgeschlagen.');
        });
        const items = parseReviewItems(out.text, material.notes);
        if (!items.length) throw badRequest('Das Modell hat keine Antwort geliefert.');
        review = { ...base, items, model: out.model };
      }
      storeReview(db, user.id, review, changed.fingerprint);
      return { review };
    } finally {
      reply.raw.off('close', onClose);
      reviewing.delete(user.id);
    }
  });
}
