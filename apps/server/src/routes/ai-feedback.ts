import type { FastifyInstance, FastifyRequest } from 'fastify';
import { aiArenaPickSchema, aiContextQuerySchema, aiFeedbackSchema, type AiNoteContext } from '@vault/shared';
import { noteContextFor, notesContextFor, parse, requireCan, type Services } from '../app.js';
import { forbidden } from '../errors.js';

type IdParams = { Params: { id: string } };

/**
 * Ask AI, 2.19 (KI-C): ratings of answers (K12), the choice in a comparison of two models (K11) and the estimate of
 * the context window for the ring at the input (K7). The comparison itself starts with `regenerate` (`compare`).
 */
export async function aiFeedbackRoutes(api: FastifyInstance, s: Services) {
  const { ai } = s;

  const requireAi = (req: FastifyRequest) => {
    const user = requireCan(req, 'ai.use');
    if (!ai.settings().enabled) throw forbidden('Ask AI ist deaktiviert');
    return user;
  };

  api.put<IdParams>('/ai/messages/:id/feedback', async (req) => {
    const user = requireAi(req);
    return { feedback: ai.rateAnswer(user.id, req.params.id, parse(aiFeedbackSchema, req.body)) };
  });

  api.delete<IdParams>('/ai/messages/:id/feedback', async (req) => {
    ai.unrateAnswer(requireAi(req).id, req.params.id);
    return { ok: true };
  });

  api.post<IdParams>('/ai/messages/:id/arena', async (req) => {
    const user = requireAi(req);
    const { verdict } = parse(aiArenaPickSchema, req.body);
    return { chat: ai.pickArena(user.id, req.params.id, verdict) };
  });

  /** How full the context window of the next answer would be (without the typed text, which the client adds). */
  api.post('/ai/context', async (req) => {
    const user = requireAi(req);
    const input = parse(aiContextQuerySchema, req.body ?? {});
    // The open note counts as it would go along – a protected or missing note does not go, so it does not count.
    let context: AiNoteContext | undefined;
    if (input.context) context = await noteContextFor(s, user, req.auth?.sessionId ?? null, input.context).catch(() => undefined);
    // The picked notes (K1) as sending reads them: same rights and budget, protected ones left out; a vault no longer
    // readable leaves them all out (sending would refuse) instead of failing the ring.
    const contexts = await notesContextFor(s, user, req.auth?.sessionId ?? null, input.notes, ai.noteBudget(user, input.chatId ?? '', input.modelId)).catch(() => undefined);
    return { usage: await ai.contextUsage(user, { ...input, context, contexts }) };
  });
}
