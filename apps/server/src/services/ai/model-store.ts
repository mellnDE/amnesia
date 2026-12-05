// Models of the connections (chat and image models, ComfyUI workflows) and which of them a user may use.
import {
  aiImageModelConfigSchema,
  capsFromSchema,
  isImageModelId,
  isImageOnlyType,
  modelSource,
  type AiComfyWorkflowDTO,
  type AiImageModelConfig,
  type AiModelDTO,
  type AiModelInfo,
  type AiModelPatch,
  type AiProviderType,
  type AiServerSettings,
  type UserDTO,
} from '@vault/shared';
import { now, type Database, type Row } from '../../db.js';
import { HttpError, badRequest, notFound } from '../../errors.js';
import { newId, type UserService } from '../users.js';
import { effortsOf, params, parseJson } from './ai-util.js';
import { AGY_KNOWN_MODELS, AGY_MODEL_ID, agyModel } from './antigravity.js';
import { CLAUDE_MODEL_ID, claudeModelName, type ClaudeCode } from './claude-code.js';
import type { AiConnections } from './connections.js';
import { USER_ACCESS_SQL, accessParams } from './model-access.js';
import { imageInputSchema } from './images/index.js';
import { workflowPlaceholders } from './images/local.js';
import type { ImageService } from './images/service.js';

/** A model row with its connection's name, type, owner and switch. */
export const MODEL_SELECT = 'SELECT m.*, c.name AS connection_name, c.type AS connection_type, c.base_url AS connection_url, c.enabled AS connection_enabled, c.owner_id AS owner_id FROM ai_models m JOIN ai_connections c ON c.id = m.connection_id';

export interface ModelStoreDeps {
  db: Database;
  users: UserService;
  connections: AiConnections;
  images: ImageService;
  claude: ClaudeCode;
  /** Test mode of the Gemini plan (AI_ANTIGRAVITY_SHARE_ALL): a connection shared with everyone counts. */
  agyShareAll?: boolean;
  /** Test mode of the ChatGPT plan (AI_CHATGPT_SHARE_ALL): a connection shared with everyone counts. */
  chatgptShareAll?: boolean;
  settings: () => AiServerSettings;
}

export class AiModels {
  private db: Database;

  constructor(private d: ModelStoreDeps) {
    this.db = d.db;
  }

  /** Sort position after the last model. */
  private nextSort(): number {
    return (this.db.get<{ n: number }>('SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM ai_models')?.n ?? 0) as number;
  }

  private dto(r: Row): AiModelDTO {
    return {
      id: r.id,
      connectionId: r.connection_id,
      connectionName: r.connection_name,
      connectionType: r.connection_type,
      modelId: r.model_id,
      displayName: r.display_name,
      enabled: !!r.enabled,
      isDefault: !!r.is_default,
      vision: !!r.vision,
      thinking: !!r.thinking,
      efforts: effortsOf(r),
      systemPrompt: r.system_prompt,
      params: params(r.params_json),
      access: r.access,
      users: this.db.all<{ user_id: string }>('SELECT user_id FROM ai_model_users WHERE model_id = ?', r.id).map((x) => x.user_id),
      groups: this.db.all<{ group_id: string }>('SELECT group_id FROM ai_model_groups WHERE model_id = ?', r.id).map((x) => x.group_id),
      sort: r.sort,
      kind: r.kind === 'image' ? 'image' : 'chat',
      image: r.kind === 'image' ? this.d.images.config(r) : null,
      imageCaps: r.kind === 'image' ? this.d.images.caps(r) : null,
    };
  }

  private byId(id: string): AiModelDTO {
    return this.dto(this.db.get(`${MODEL_SELECT} WHERE m.id = ?`, id)!);
  }

  list(): AiModelDTO[] {
    return this.db.all(`${MODEL_SELECT} ORDER BY m.sort, m.model_id`).map((r) => this.dto(r));
  }

  /**
   * Fetches the provider's models and adds new ones (disabled, the admin enables them). Ollama reports
   * what a model can do: images and thinking of known models are updated from it.
   */
  async sync(id: string): Promise<{ added: number; models: AiModelDTO[]; gone?: number }> {
    const list = await this.d.connections.providerModels(id);
    const type = this.d.connections.row(id).type as AiProviderType;
    const reportsCapabilities = type === 'ollama' && list.some((m) => m.known);
    let added = 0;
    let sort = this.nextSort() - 1;
    this.db.transaction(() => {
      for (const m of list) {
        const image = m.image ?? isImageModelId(type, m.id);
        const r = this.db.run(
          'INSERT OR IGNORE INTO ai_models (id, connection_id, model_id, display_name, enabled, vision, thinking, efforts, sort, kind, image_json) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)',
          newId(),
          id,
          m.id,
          m.name !== m.id ? m.name : '',
          m.vision && !image ? 1 : 0,
          m.thinking && !image ? 1 : 0,
          (m.efforts ?? []).join(','),
          sort + 1,
          image ? 'image' : 'chat',
          image && m.caps ? JSON.stringify({ auto: m.caps }) : null,
        );
        // What the provider reports about an image model (samplers …) follows on every sync; the admin's corrections stay.
        if (!r.changes && m.caps) {
          const row = this.db.get<{ image_json: string | null }>('SELECT image_json FROM ai_models WHERE connection_id = ? AND model_id = ?', id, m.id);
          this.db.run('UPDATE ai_models SET image_json = ? WHERE connection_id = ? AND model_id = ?', JSON.stringify({ ...parseJson<AiImageModelConfig>(row?.image_json, {}), auto: m.caps }), id, m.id);
        }
        if (r.changes) {
          added++;
          sort++;
        } else if (reportsCapabilities && m.known) {
          this.db.run('UPDATE ai_models SET vision = ?, thinking = ? WHERE connection_id = ? AND model_id = ?', m.vision ? 1 : 0, m.thinking ? 1 : 0, id, m.id);
          if (m.image) this.db.run("UPDATE ai_models SET kind = 'image' WHERE connection_id = ? AND model_id = ?", id, m.id);
        }
        // Levels the provider reports (Claude Code) follow on every sync.
        if (!r.changes && m.efforts) this.db.run('UPDATE ai_models SET efforts = ? WHERE connection_id = ? AND model_id = ?', m.efforts.join(','), id, m.id);
      }
    });
    // Gemini plan (2.32 G-7): Google takes models out of the plan; one the signed-in account no longer lists is switched
    // off (an answer with it would fail), never deleted – the admin sees it and may delete it.
    let gone = 0;
    if (type === 'antigravity' && list !== AGY_KNOWN_MODELS) {
      const ids = new Set(list.map((m) => m.id));
      for (const r of this.db.all<{ id: string; model_id: string }>("SELECT id, model_id FROM ai_models WHERE connection_id = ? AND enabled = 1 AND kind = 'chat'", id)) {
        if (ids.has(r.model_id)) continue;
        this.db.run('UPDATE ai_models SET enabled = 0 WHERE id = ?', r.id);
        gone++;
      }
    }
    return { added, models: this.list().filter((m) => m.connectionId === id), ...(gone ? { gone } : {}) };
  }

  update(id: string, patch: AiModelPatch): AiModelDTO {
    const r = this.db.get(`${MODEL_SELECT} WHERE m.id = ?`, id);
    if (!r) throw notFound('Modell nicht gefunden');
    this.db.transaction(() => {
      if (patch.isDefault) this.db.run('UPDATE ai_models SET is_default = 0');
      this.db.run(
        'UPDATE ai_models SET display_name = ?, enabled = ?, is_default = ?, vision = ?, thinking = ?, system_prompt = ?, params_json = ?, access = ?, sort = ? WHERE id = ?',
        patch.displayName ?? r.display_name,
        patch.enabled === undefined ? r.enabled : patch.enabled ? 1 : 0,
        patch.isDefault === undefined ? r.is_default : patch.isDefault ? 1 : 0,
        patch.vision === undefined ? r.vision : patch.vision ? 1 : 0,
        patch.thinking === undefined ? r.thinking : patch.thinking ? 1 : 0,
        patch.systemPrompt ?? r.system_prompt,
        JSON.stringify({ ...params(r.params_json), ...(patch.params ?? {}) }),
        patch.access ?? r.access,
        patch.sort ?? r.sort,
        id,
      );
      if (patch.kind) this.db.run('UPDATE ai_models SET kind = ? WHERE id = ?', patch.kind, id);
      if (patch.image) {
        // Sections replace what was stored (the admin's form sends them whole); what the provider reported stays.
        const cur = parseJson<AiImageModelConfig>(r.image_json, {});
        const next = aiImageModelConfigSchema.parse({ ...cur, ...patch.image });
        this.db.run('UPDATE ai_models SET image_json = ? WHERE id = ?', JSON.stringify({ ...next, ...(cur.auto ? { auto: cur.auto } : {}), ...((cur as { inputKeys?: string[] }).inputKeys ? { inputKeys: (cur as { inputKeys?: string[] }).inputKeys } : {}) }), id);
      }
      if (patch.users) {
        this.db.run('DELETE FROM ai_model_users WHERE model_id = ?', id);
        for (const u of new Set(patch.users)) this.db.run('INSERT OR IGNORE INTO ai_model_users (model_id, user_id) SELECT ?, id FROM users WHERE id = ?', id, u);
      }
      if (patch.groups) {
        this.db.run('DELETE FROM ai_model_groups WHERE model_id = ?', id);
        for (const g of new Set(patch.groups)) this.db.run('INSERT OR IGNORE INTO ai_model_groups (model_id, group_id) SELECT ?, id FROM groups WHERE id = ?', id, g);
      }
    });
    return this.byId(id);
  }

  delete(id: string) {
    const r = this.db.get<{ model_id: string; connection_id: string }>('SELECT model_id, connection_id FROM ai_models WHERE id = ?', id);
    this.db.run('DELETE FROM ai_models WHERE id = ?', id);
    // A ComfyUI workflow is its model: gone with it.
    if (r?.model_id.startsWith('wf:')) this.db.run('DELETE FROM ai_image_workflows WHERE id = ? AND connection_id = ?', r.model_id.slice(3), r.connection_id);
  }

  /**
   * A model added by hand (2.17.0): fal.ai and Replicate list none, other providers may know more than they list.
   * Hosted image models bring their input schema: what they can do and which fields they take.
   */
  async add(connectionId: string, input: { modelId: string; displayName?: string; kind?: 'chat' | 'image' }): Promise<AiModelDTO> {
    const c = this.d.connections.row(connectionId);
    const type = c.type as AiProviderType;
    const kind = isImageOnlyType(type) ? 'image' : (input.kind ?? (isImageModelId(type, input.modelId) ? 'image' : 'chat'));
    // Claude Code gets the id as `--model`: an alias or a full id (older models like claude-opus-4-6), nothing else.
    if (type === 'claude-code' && !CLAUDE_MODEL_ID.test(input.modelId)) throw badRequest('Ungültige Modell-ID für Claude Code (z. B. claude-opus-4-6 oder opus[1m])');
    // The Antigravity CLI gets the id as the session's model: a slug as `agy models` lists it.
    if (type === 'antigravity' && !AGY_MODEL_ID.test(input.modelId)) throw badRequest('Ungültige Modell-ID für das Gemini-Abo (ein Kürzel wie „agy models“ es nennt, z. B. gemini-4-neon)');
    if (this.db.get('SELECT 1 FROM ai_models WHERE connection_id = ? AND model_id = ?', connectionId, input.modelId)) throw badRequest('Dieses Modell gibt es schon');
    let cfg: Record<string, unknown> | null = null;
    if (kind === 'image' && (type === 'fal' || type === 'replicate')) {
      try {
        const props = await imageInputSchema(await this.d.connections.config(c), input.modelId, AbortSignal.timeout(15_000), this.d.connections.imageCtx());
        if (props) cfg = { auto: capsFromSchema(props), inputKeys: Object.keys(props).slice(0, 200) };
      } catch {
        // without the schema: the common fields (the admin can correct them)
      }
    }
    const id = newId();
    const sort = this.nextSort();
    // Every Claude model sees pictures and thinks; its name like the synced ones ("Claude Opus 4.6").
    const claude = type === 'claude-code' || type === 'antigravity';
    this.db.run(
      'INSERT INTO ai_models (id, connection_id, model_id, display_name, enabled, vision, thinking, efforts, sort, kind, image_json) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)',
      id,
      connectionId,
      input.modelId,
      input.displayName ?? (type === 'claude-code' ? claudeModelName(input.modelId) : type === 'antigravity' ? agyModel(input.modelId).name : ''),
      claude ? 1 : 0,
      claude ? 1 : 0,
      '',
      sort,
      kind,
      cfg ? JSON.stringify(cfg) : null,
    );
    return this.byId(id);
  }

  /* ---------------- ComfyUI workflows ---------------- */

  workflows(connectionId: string): AiComfyWorkflowDTO[] {
    return this.db
      .all<{ id: string; name: string; workflow_json: string; created_at: string }>('SELECT * FROM ai_image_workflows WHERE connection_id = ? ORDER BY created_at', connectionId)
      .map((w) => ({ id: w.id, name: w.name, placeholders: workflowPlaceholders(parseJson(w.workflow_json, {})), createdAt: w.created_at }));
  }

  /** Stores a workflow (API format) and adds it as an image model of its connection (disabled until the admin enables it). */
  addWorkflow(connectionId: string, name: string, workflow: Record<string, unknown>): { workflow: AiComfyWorkflowDTO; model: AiModelDTO } {
    const c = this.d.connections.row(connectionId);
    if (c.type !== 'comfyui') throw badRequest('Workflows gibt es nur bei ComfyUI-Verbindungen');
    // The API format: nodes by id, each with class_type and inputs (the UI format has "nodes" and "links").
    const nodes = Object.values(workflow);
    if (!nodes.length || Array.isArray((workflow as { nodes?: unknown }).nodes) || !nodes.every((n) => n && typeof n === 'object' && typeof (n as { class_type?: unknown }).class_type === 'string'))
      throw badRequest('Das ist kein Workflow im API-Format. In ComfyUI: Workflow → Export (API).');
    const holders = workflowPlaceholders(workflow);
    if (!holders.includes('prompt')) throw badRequest('Der Workflow braucht den Platzhalter {{prompt}} (z. B. im Text des CLIPTextEncode-Knotens).');
    const id = newId();
    this.db.run('INSERT INTO ai_image_workflows (id, connection_id, name, workflow_json, created_at) VALUES (?, ?, ?, ?, ?)', id, connectionId, name, JSON.stringify(workflow), now());
    // What the workflow takes decides what the model can do.
    const has = (k: string) => holders.includes(k);
    const auto = {
      size: has('width') || has('height') ? 'free' : 'aspect',
      ...(has('width') || has('height') ? {} : { aspects: ['1:1'] }),
      negative: has('negative'),
      seed: has('seed'),
      ...(has('steps') ? { steps: [1, 150] } : { steps: undefined }),
      ...(has('cfg') ? { guidance: [0, 30] } : { guidance: undefined }),
      edit: has('image'),
      maxInputs: has('image') ? 1 : 0,
      requiresInput: has('image') && !has('width'),
      mask: has('mask'),
      strength: has('strength') || has('denoise'),
      maxN: has('batch') ? 4 : 1,
    };
    const sort = this.nextSort();
    const modelId = newId();
    this.db.run(
      "INSERT INTO ai_models (id, connection_id, model_id, display_name, enabled, vision, thinking, efforts, sort, kind, image_json) VALUES (?, ?, ?, ?, 0, 0, 0, '', ?, 'image', ?)",
      modelId,
      connectionId,
      `wf:${id}`,
      name,
      sort,
      JSON.stringify({ auto: JSON.parse(JSON.stringify(auto)) }),
    );
    return { workflow: this.workflows(connectionId).find((w) => w.id === id)!, model: this.byId(modelId) };
  }

  deleteWorkflow(connectionId: string, id: string) {
    this.db.run('DELETE FROM ai_image_workflows WHERE id = ? AND connection_id = ?', id, connectionId);
    this.db.run('DELETE FROM ai_models WHERE connection_id = ? AND model_id = ?', connectionId, `wf:${id}`);
  }

  /* ---------------- what a user may use ---------------- */

  /**
   * Enabled models the user may use: model and connection switched on, the model's access list AND the connection's
   * (2.25.1, `model-access.ts`) let the user in. `onlyId`: just that model (one row or none).
   */
  userRows(user: UserDTO, onlyId?: string): Row[] {
    return this.db.all(
      `${MODEL_SELECT}
       WHERE m.enabled = 1 AND c.enabled = 1 ${onlyId ? 'AND m.id = ?' : ''}
       -- Connections owned by a user are exclusively for their owner (bypassing connection/model access lists).
       -- Shared connections (owner_id IS NULL) require test-mode flags when shared_all = 1 and pass USER_ACCESS_SQL.
       AND (
         c.owner_id = ?
         OR (
           c.owner_id IS NULL
           AND (
             (c.shared_all = 1 AND (
               (c.type = 'claude-code' AND ? = 1)
               OR (c.type = 'antigravity' AND ? = 1)
               OR (c.type = 'chatgpt' AND ? = 1)
             ))
             OR (c.shared_all = 0 AND c.type NOT IN ('claude-code', 'antigravity'))
           )
           AND ${USER_ACCESS_SQL}
         )
       )
       ORDER BY m.sort, m.model_id`,
      ...(onlyId ? [onlyId] : []),
      user.id,
      this.d.claude.shareAll ? 1 : 0,
      this.d.agyShareAll ? 1 : 0,
      this.d.chatgptShareAll ? 1 : 0,
      ...accessParams(user.id),
    );
  }

  /** One model the user may use (any kind), or null. */
  userRow(user: UserDTO, id: string): Row | null {
    return this.userRows(user, id)[0] ?? null;
  }

  info(r: Row, userId?: string): AiModelInfo {
    const image = r.kind === 'image';
    const isOwn = !!(userId && r.owner_id && r.owner_id === userId);
    return {
      id: r.id,
      name: r.display_name || r.model_id,
      modelId: r.model_id,
      vision: !!r.vision && !image,
      thinking: !!r.thinking && !image,
      efforts: image ? [] : effortsOf(r),
      isDefault: !!r.is_default,
      provider: r.connection_type,
      source: modelSource(r.connection_type, r.connection_url ?? '', r.model_id),
      ...(isOwn ? { isOwn: true } : {}),
      kind: image ? 'image' : 'chat',
      ...(image ? { image: { caps: this.d.images.caps(r), defaults: this.d.images.config(r).defaults ?? {} } } : {}),
    };
  }

  /** Image models the user may use (2.17.0): the user's choice, then the admin's default first. */
  imageRows(user: UserDTO): Row[] {
    if (!this.d.settings().imageGen.enabled) return [];
    const rows = this.userRows(user).filter((r) => r.kind === 'image');
    const first = this.d.users.userSettings(user.id).ai.imageModel || this.d.settings().imageGen.defaultModel;
    const i = rows.findIndex((r) => r.id === first);
    return i > 0 ? [rows[i], ...rows.slice(0, i), ...rows.slice(i + 1)] : rows;
  }

  /** The user's chat model for small tasks of an image chat (titles): their default, else the first. */
  private chatModelFor(user: UserDTO): Row | null {
    const rows = this.userRows(user).filter((r) => r.kind !== 'image');
    const preferred = this.d.users.userSettings(user.id).ai.defaultModel;
    return rows.find((m) => m.id === preferred) ?? rows.find((m) => m.is_default) ?? rows[0] ?? null;
  }

  usable(user: UserDTO, modelId: string | null | undefined, kind: 'chat' | 'image' | 'any' = 'any'): Row {
    const s = this.d.settings();
    const rows = this.userRows(user).filter((m) => (kind === 'any' ? m.kind !== 'image' || s.imageGen.enabled : kind === 'image' ? m.kind === 'image' && s.imageGen.enabled : m.kind !== 'image'));
    const preferred = this.d.users.userSettings(user.id).ai.defaultModel;
    // Without a choice: a chat model (image models only when picked).
    const chats = rows.filter((m) => m.kind !== 'image');
    const r = (modelId && rows.find((m) => m.id === modelId)) || (!modelId && (rows.find((m) => m.id === preferred) ?? chats.find((m) => m.is_default) ?? chats[0] ?? rows[0]));
    // A model the user may not (or no longer) use: its own code, so clients can offer another one (2.25.1).
    if (!r) throw modelId ? modelUnavailable() : new HttpError(400, 'bad_request', 'Kein Modell verfügbar');
    return r;
  }

  /** The first remembered model (of a chat or an answer) the user may still use; null: the default is taken. */
  stillUsable(user: UserDTO, ...ids: (string | null | undefined)[]): string | null {
    for (const id of ids) {
      if (!id) continue;
      try {
        return this.usable(user, id).id as string;
      } catch {
        // switched off or withdrawn: the next one
      }
    }
    return null;
  }

  /**
   * Model for small tasks (titles, search queries, follow-ups, memories): set by the admin, else the chat's. Only one the
   * user may use (2.25.1, S-194: access lists of model and connection, never someone else's Claude plan) – else the
   * chat's model does the task.
   */
  taskModel(fallback: Row, user: UserDTO): Row {
    // An image model writes no titles or prompts: the user's chat model does.
    if (fallback.kind === 'image') fallback = this.chatModelFor(user) ?? fallback;
    const s = this.d.settings();
    const m = s.titleModel ? this.userRow(user, s.titleModel) : null;
    return m && m.kind !== 'image' ? m : fallback;
  }
}

/** 403 with its own code (2.25.1): the model is restricted to others, switched off or gone. */
export function modelUnavailable(): HttpError {
  return new HttpError(403, 'model_unavailable', 'Dieses Modell steht dir nicht zur Verfügung. Wähle ein anderes Modell.');
}
