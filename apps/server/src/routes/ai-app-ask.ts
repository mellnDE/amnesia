import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  aiAppAskConsentSchema,
  aiAppAskInfoSchema,
  aiAppAskSchema,
  appDataSources,
  APP_ASK_LIMITS,
  isCliPlan,
  normalizeVaultPath,
  splitUiBlocks,
  type AiAppAskInfo,
  type AiAppAskResult,
  type AiAppAskTarget,
  type AiMessageExtra,
  type AppAskTier,
  type UserDTO,
  type VaultDTO,
} from '@vault/shared';
import { now, type Row } from '../db.js';
import { parse, requireCan, vaultAccessFor, type Services } from '../app.js';
import { forbidden, HttpError, notFound, badRequest } from '../errors.js';
import { getApp } from '../services/ai/ui-apps.js';
import { parseJson } from '../services/ai/ai-util.js';
import { AppAskLimiter, NoteAskGrants, appAskKey, appAskSystem, checkJsonAnswer, dataBlock } from '../services/ai/app-ask.js';
import { DataError, uiDataLoader } from './ai-ui-data.js';
import { familyAllowed } from '../services/ai/tool-policy.js';

/**
 * Mini apps ask the AI (2.20, `vault.ai.ask`). The sandbox has no network: the app posts the question to the page,
 * which calls these routes with the app's identity – a block of one of the user's answers, an app of the user's
 * "Meine Apps", or a block of a note the user can read. One request without tools, history or web search, in the
 * user's rate limit and usage; only after the user's consent per app (answers: in the message's extra; gallery: table
 * `ai_app_consent`; notes: only in memory for this login session). Vault content goes along only from a source the app
 * declared (`vault-data`), with the viewer's rights and never protected notes (S-77).
 */

interface Resolved {
  key: string;
  /** The app's HTML (for its declared data sources). */
  source: string;
  messageId?: string;
  note?: boolean;
}

export async function aiAppAskRoutes(api: FastifyInstance, s: Services) {
  const { ai, db, users, protections } = s;
  const limiter = new AppAskLimiter();
  const grants = new NoteAskGrants();
  const loadData = uiDataLoader(s);

  /** `ai.use`, Ask AI on, mini apps and their questions allowed by the admin and by the user. */
  const requireAsk = (req: FastifyRequest): UserDTO => {
    const user = requireCan(req, 'ai.use');
    const set = ai.settings();
    if (!set.enabled) throw forbidden('Ask AI ist deaktiviert');
    if (!set.tools.appsEnabled || !set.tools.appsAiEnabled) throw forbidden('KI-Fragen von Mini-Apps sind von der Administration abgeschaltet');
    if (!familyAllowed(s.db, user.id, 'apps')) throw forbidden('Mini-Apps sind für deine Gruppen nicht freigegeben');
    const mine = users.userSettings(user.id).ai;
    if (mine.toolsApps === false || mine.toolsAppsAi === false) throw forbidden('KI-Fragen von Mini-Apps sind in deinen Einstellungen ausgeschaltet');
    return user;
  };

  /** The asking app: it must be the user's own (answer, gallery) or in a vault the user can read (note). */
  async function resolve(user: UserDTO, sessionId: string | null, target: AiAppAskTarget): Promise<Resolved> {
    if ('messageId' in target) {
      const m = db.get<{ role: string; content: string; extra_json: string; user_id: string }>('SELECT m.role, m.content, m.extra_json, c.user_id FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id WHERE m.id = ?', target.messageId);
      if (!m || m.user_id !== user.id) throw notFound('Nachricht nicht gefunden');
      const seg = m.role === 'assistant' ? splitUiBlocks(m.content).find((x) => x.kind === 'app' && x.index === target.block) : undefined;
      if (!seg || seg.kind !== 'app') throw notFound('Diese Mini-App gibt es nicht');
      const v = parseJson<AiMessageExtra>(m.extra_json, {}).uiVersions?.[String(target.block)];
      return { key: appAskKey(target), source: v?.sources[v.current] ?? seg.source, messageId: target.messageId };
    }
    if ('appId' in target) {
      const app = getApp(db, user.id, target.appId);
      if (app.kind !== 'app') throw badRequest('Nur Mini-Apps können die KI fragen');
      return { key: appAskKey(target), source: app.source };
    }
    // A note: the viewer must be able to read the vault (and the note, if named – never a protected one).
    vaultAccessFor(s, user, sessionId, target.vaultId, 'vault.read');
    if (target.path) {
      const path = normalizeVaultPath(target.path);
      if (!path || protections.lockChecker(target.vaultId, null, 'read')(path)) throw notFound('Notiz nicht gefunden');
      if ((await s.workspace.readText(target.vaultId, path)) === null) throw notFound('Notiz nicht gefunden');
    }
    return { key: appAskKey(target), source: target.source, note: true };
  }

  const noteKey = (user: UserDTO, sessionId: string | null, key: string) => `${user.id}|${sessionId ?? ''}|${key}`;

  function consentOf(user: UserDTO, sessionId: string | null, target: AiAppAskTarget, r: Resolved): boolean | null {
    if ('messageId' in target) return ai.appAskConsent(user.id, target.messageId, target.block);
    if ('appId' in target) {
      const row = db.get<{ allowed: number }>('SELECT allowed FROM ai_app_consent WHERE app_id = ?', target.appId);
      return row ? !!row.allowed : null;
    }
    return grants.get(noteKey(user, sessionId, r.key));
  }

  /** The model of the tier; a block of a note never uses someone else's subscription (any member can write it). */
  function modelFor(user: UserDTO, tier: AppAskTier, r: Resolved): Row {
    const model = ai.appAskModel(user, tier, r.messageId);
    if (r.note && (isCliPlan(model.connection_type) || model.connection_type === 'chatgpt')) {
      const c = db.get<{ owner_id: string | null }>('SELECT owner_id FROM ai_connections WHERE id = ?', model.connection_id);
      if (c?.owner_id !== user.id) throw forbidden('Mini-Apps aus Notizen dürfen kein fremdes Abo nutzen – wähle ein anderes Standardmodell');
    }
    return model;
  }

  const nameOf = (m: Row) => String(m.display_name || m.model_id);

  api.post('/ai/app-ask/info', async (req): Promise<AiAppAskInfo> => {
    const user = requireAsk(req);
    const input = parse(aiAppAskInfoSchema, req.body);
    const sessionId = req.auth?.sessionId ?? null;
    const r = await resolve(user, sessionId, input.target);
    const tier = input.model ?? 'standard';
    const model = modelFor(user, tier, r);
    return {
      model: nameOf(model),
      tier,
      consent: consentOf(user, sessionId, input.target, r),
      sources: Object.keys(appDataSources(r.source) ?? {}),
      plan: isCliPlan(model.connection_type) || model.connection_type === 'chatgpt',
    };
  });

  api.post('/ai/app-ask/consent', async (req) => {
    const user = requireAsk(req);
    const { target, allow } = parse(aiAppAskConsentSchema, req.body);
    const sessionId = req.auth?.sessionId ?? null;
    const r = await resolve(user, sessionId, target);
    if ('messageId' in target) ai.appAskConsent(user.id, target.messageId, target.block, allow);
    else if ('appId' in target)
      db.run('INSERT INTO ai_app_consent (app_id, allowed, updated_at) VALUES (?, ?, ?) ON CONFLICT(app_id) DO UPDATE SET allowed = excluded.allowed, updated_at = excluded.updated_at', target.appId, allow ? 1 : 0, now());
    else grants.set(noteKey(user, sessionId, r.key), allow);
    return { consent: allow };
  });

  api.post('/ai/app-ask', async (req, reply): Promise<AiAppAskResult> => {
    const user = requireAsk(req);
    const input = parse(aiAppAskSchema, req.body);
    const sessionId = req.auth?.sessionId ?? null;
    if (input.json !== undefined && input.json !== true && (input.json === null || typeof input.json !== 'object' || JSON.stringify(input.json).length > APP_ASK_LIMITS.json))
      throw badRequest(`„json“ muss ein Beispiel oder JSON-Schema sein (höchstens ${APP_ASK_LIMITS.json} Zeichen)`);
    const r = await resolve(user, sessionId, input.target);
    const consent = consentOf(user, sessionId, input.target, r);
    if (consent !== true) throw new HttpError(403, 'consent_required', consent === false ? 'Du hast dieser App KI-Fragen nicht erlaubt' : 'Diese App braucht zuerst deine Zustimmung');
    let model = modelFor(user, input.model ?? 'standard', r);

    // Vault data only from a source the app declared, read with the viewer's rights (protected notes never).
    let data = '';
    if (input.data) {
      const src = appDataSources(r.source)?.[input.data];
      if (!src) throw badRequest(`Die App hat keine Datenquelle „${input.data}“ deklariert`);
      let cached: VaultDTO[] | null = null;
      // A note's block: its own vault is the default; otherwise the vault open in the browser.
      const hint = 'source' in input.target ? input.target.vaultId : input.vaultId;
      try {
        const res = await loadData(user, sessionId, src, hint, () => (cached ??= s.vaults.listForUser(user.id)));
        data = dataBlock(input.data, res.label, res.rows);
      } catch (e) {
        if (e instanceof DataError) throw badRequest(e.message);
        throw e;
      }
    }

    const limited = limiter.take(`${user.id}|${r.key}`);
    if (limited) throw new HttpError(429, 'rate_limited', limited);

    const ctrl = new AbortController();
    reply.raw.once('close', () => !reply.raw.writableEnded && ctrl.abort());
    const system = appAskSystem({ system: input.system, json: input.json, data: !!data });
    const prompt = data ? `${data}\n\n${input.prompt}` : input.prompt;
    const run = async (p: string): Promise<string> => {
      try {
        return await ai.appAskRun(user, model, system, p, ctrl.signal);
      } catch (e) {
        if (e instanceof HttpError) throw e;
        // "schnell"/"stark" on a model that does not answer (a local task model offline): once more with the standard one.
        if (!ctrl.signal.aborted && (input.model ?? 'standard') !== 'standard') {
          const standard = modelFor(user, 'standard', r);
          if (standard.id !== model.id) {
            model = standard;
            input.model = 'standard';
            return run(p);
          }
        }
        throw new HttpError(502, 'ai_error', `Die KI hat nicht geantwortet: ${(e as Error).message}`.slice(0, 300));
      }
    };
    const text = await run(prompt);
    if (input.json === undefined) return { answer: text, model: nameOf(model) };
    let checked = checkJsonAnswer(text, input.json);
    // One more try with the error; then the app gets it.
    if (!checked.ok) checked = checkJsonAnswer(await run(`${prompt}\n\nDeine letzte Antwort passte nicht zur verlangten JSON-Form (${checked.error}). Antworte nur mit dem JSON.`), input.json);
    if (!checked.ok) throw new HttpError(422, 'invalid_json', `Die KI hat kein passendes JSON geliefert: ${checked.error}`);
    return { answer: checked.value, model: nameOf(model) };
  });
}
