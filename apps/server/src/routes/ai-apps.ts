import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AI_APP_TITLE_MAX,
  aiAppCategoryCreateSchema,
  aiAppCategoryOrderSchema,
  aiAppCategoryPatchSchema,
  aiAppCreateSchema,
  aiAppEditSchema,
  aiAppOrderSchema,
  aiAppPatchSchema,
  aiAppVersionSchema,
  type AiAppDTO,
} from '@vault/shared';
import { parse, requireCan, type Services } from '../app.js';
import { forbidden } from '../errors.js';
import { addUiVersion } from '../services/ai/ui-edit.js';
import { familyAllowed } from '../services/ai/tool-policy.js';
import {
  addAppVersion,
  appForEdit,
  createApp,
  createCategory,
  deleteApp,
  deleteCategory,
  duplicateApp,
  getApp,
  listApps,
  listCategories,
  reorderApps,
  reorderCategories,
  setAppVersion,
  updateApp,
  updateCategory,
} from '../services/ai/ui-apps.js';

const duplicateSchema = z.object({ title: z.string().trim().min(1).max(AI_APP_TITLE_MAX).optional() });

type IdParams = { Params: { id: string } };

/** Ask AI, 2.20 (extra 3): the gallery "Meine Apps" – pinned views and mini apps of the user (owner only, else 404). */
export async function aiAppRoutes(api: FastifyInstance, s: Services) {
  const { ai, db } = s;

  const requireAi = (req: FastifyRequest) => {
    const user = requireCan(req, 'ai.use');
    if (!ai.settings().enabled) throw forbidden('Ask AI ist deaktiviert');
    return user;
  };

  /** Kinds the admin switched off stay listed (nothing is lost) but are marked and cannot be added. */
  const isOff = (kind: AiAppDTO['kind']) => {
    const tools = ai.settings().tools;
    return kind === 'ui' ? !tools.uiEnabled : !tools.appsEnabled;
  };
  const mark = (a: AiAppDTO): AiAppDTO => (isOff(a.kind) ? { ...a, off: true } : a);

  api.get('/ai/apps', async (req) => ({ apps: listApps(db, requireAi(req).id).map(mark) }));

  // 2.23: own categories (at most one per app) and the own order. Static paths before "/ai/apps/:id".
  api.get('/ai/apps/categories', async (req) => ({ categories: listCategories(db, requireAi(req).id) }));
  api.post('/ai/apps/categories', async (req) => {
    const user = requireAi(req);
    return { category: createCategory(db, user.id, parse(aiAppCategoryCreateSchema, req.body).name) };
  });
  api.put('/ai/apps/categories/order', async (req) => ({ categories: reorderCategories(db, requireAi(req).id, parse(aiAppCategoryOrderSchema, req.body).ids) }));
  api.patch<IdParams>('/ai/apps/categories/:id', async (req) => {
    const user = requireAi(req);
    return { category: updateCategory(db, user.id, req.params.id, parse(aiAppCategoryPatchSchema, req.body)) };
  });
  api.delete<IdParams>('/ai/apps/categories/:id', async (req) => {
    deleteCategory(db, requireAi(req).id, req.params.id);
    return { ok: true };
  });
  api.put('/ai/apps/order', async (req) => {
    const user = requireAi(req);
    return { apps: reorderApps(db, user.id, parse(aiAppOrderSchema, req.body)).map(mark) };
  });
  api.get<IdParams>('/ai/apps/:id', async (req) => ({ app: mark(getApp(db, requireAi(req).id, req.params.id)) }));
  api.post('/ai/apps', async (req) => {
    const user = requireAi(req);
    const input = parse(aiAppCreateSchema, req.body);
    if (isOff(input.kind)) throw forbidden(input.kind === 'ui' ? 'Interaktive Ansichten sind abgeschaltet' : 'Mini-Apps sind abgeschaltet');
    return { app: createApp(db, user.id, input) };
  });
  api.patch<IdParams>('/ai/apps/:id', async (req) => {
    const user = requireAi(req);
    return { app: mark(updateApp(db, user.id, req.params.id, parse(aiAppPatchSchema, req.body))) };
  });
  api.delete<IdParams>('/ai/apps/:id', async (req) => {
    deleteApp(db, requireAi(req).id, req.params.id);
    return { ok: true };
  });
  api.post<IdParams>('/ai/apps/:id/duplicate', async (req) => {
    const user = requireAi(req);
    const { title } = parse(duplicateSchema, req.body ?? {});
    const app = getApp(db, user.id, req.params.id);
    return { app: mark(duplicateApp(db, user.id, app.id, title ?? `${app.title} (Kopie)`.slice(0, AI_APP_TITLE_MAX))) };
  });
  // "Bearbeiten lassen" (2.23): like for a block of an answer; the original stays version 1.
  api.post<IdParams>('/ai/apps/:id/edit', async (req, reply) => {
    const user = requireAi(req);
    const input = parse(aiAppEditSchema, req.body);
    const app = appForEdit(db, user.id, req.params.id);
    if (isOff(app.kind)) throw forbidden(app.kind === 'ui' ? 'Interaktive Ansichten sind abgeschaltet' : 'Mini-Apps sind abgeschaltet');
    // The AI writes the new version: only with the family of the user's groups (2.25, R3-AV05).
    if (!familyAllowed(db, user.id, app.kind === 'ui' ? 'ui' : 'apps')) throw forbidden(app.kind === 'ui' ? 'Interaktive Ansichten sind für deine Gruppen nicht freigegeben' : 'Mini-Apps sind für deine Gruppen nicht freigegeben');
    // The user went away: the model stops too.
    const ctrl = new AbortController();
    reply.raw.once('close', () => !reply.raw.writableEnded && ctrl.abort());
    const source = await ai.editAppSource(user, { kind: app.kind, source: app.source, ask: input.ask, modelId: input.modelId, messageId: app.messageId }, ctrl.signal);
    return { app: mark(addAppVersion(db, user.id, req.params.id, source, input.ask, addUiVersion)) };
  });
  api.put<IdParams>('/ai/apps/:id/version', async (req) => {
    const user = requireAi(req);
    return { app: mark(setAppVersion(db, user.id, req.params.id, parse(aiAppVersionSchema, req.body).index)) };
  });
}
