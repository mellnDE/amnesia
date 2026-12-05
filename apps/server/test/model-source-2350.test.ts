import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiModelInfo } from '@vault/shared';
import { MIGRATIONS } from '../src/db.js';
import { Client, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.35 (P2): every model carries its source (whose quota, plan/API/local, client); two connections with the same quota
 * are told apart by name; "(Abo)" leaves the names of plan models, the history shows without it.
 */
describe('model source (2.35 P2)', () => {
  let srv: TestServer;
  let admin: Client;

  beforeAll(async () => {
    srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
    admin = await setupAdmin(srv);
    await admin.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  });
  afterAll(async () => {
    await srv?.close();
  });
  const db = () => srv.services.db;
  const conn = (id: string, name: string, type: string, url: string) => db().run("INSERT INTO ai_connections (id, name, type, base_url, enabled, created_at) VALUES (?, ?, ?, ?, 1, 't')", id, name, type, url);
  const model = (id: string, connection: string, modelId: string, name: string) => db().run("INSERT INTO ai_models (id, connection_id, model_id, display_name, enabled) VALUES (?, ?, ?, ?, 1)", id, connection, modelId, name);

  it('sends the source; names of the admin key connections stay with the admin (P2-01)', async () => {
    conn('k1', 'Privat', 'anthropic', 'https://api.anthropic.com');
    conn('k2', 'Firma', 'anthropic', 'https://api.anthropic.com');
    conn('k3', 'Router', 'openai', 'https://openrouter.ai/api/v1');
    conn('k4', 'Heim-GPU', 'openai', 'http://192.168.1.20:8080/v1');
    model('m1', 'k1', 'claude-sonnet-5-5', 'Claude Sonnet 5.5');
    model('m2', 'k2', 'claude-opus-5-5', 'Claude Opus 5.5');
    model('m3', 'k3', 'anthropic/claude-haiku-5-5', 'Haiku über Router');
    model('m4', 'k4', 'qwen3.8-27b', 'Qwen');
    const models = (await admin.get('/ai/config')).body.models as AiModelInfo[];
    const by = (id: string) => models.find((m) => m.id === id)!;
    expect(by('m1').source).toEqual({ vendor: 'anthropic', quota: 'anthropic', access: 'api', client: null });
    expect(by('m2').source?.account).toBeUndefined();
    expect(JSON.stringify(models)).not.toContain('Firma');
    expect(by('m3').source).toEqual({ vendor: 'anthropic', quota: 'api', access: 'api', client: null });
    expect(by('m4').source).toEqual({ vendor: 'qwen', quota: 'local', access: 'local', client: null });
    // No URL of a connection reaches users.
    expect(JSON.stringify(models)).not.toContain('192.168.1.20');
  });

  it('migration: "(Abo)" leaves plan models only; the history shows without it', async () => {
    conn('p1', 'Claude-Abo', 'claude-code', '');
    conn('p2', 'Gemini-Abo', 'antigravity', '');
    model('a1', 'p1', 'opus', 'Claude Opus (Abo)');
    model('a2', 'p2', 'gemini-4-neon', 'Gemini 4 Neon (Abo)');
    model('a3', 'k3', 'x-model', 'Mein Modell (Abo)');
    const sql = MIGRATIONS.find((m) => m.includes("display_name LIKE '% (Abo)'"))!;
    db().raw.exec(sql);
    db().raw.exec(sql);
    const name = (id: string) => db().get<{ display_name: string }>('SELECT display_name FROM ai_models WHERE id = ?', id)!.display_name;
    expect([name('a1'), name('a2'), name('a3')]).toEqual(['Claude Opus', 'Gemini 4 Neon', 'Mein Modell (Abo)']);
    // An answer recorded before keeps its name in the database and shows without "(Abo)".
    const chat = (await admin.post('/ai/chats', { title: 'Alt' })).body.chat.id as string;
    db().run("INSERT INTO ai_messages (id, chat_id, parent_id, role, content, model_id, model_name, attachments_json, status, created_at) VALUES ('old1', ?, NULL, 'assistant', 'Hallo', 'a1', 'Claude Opus 4.8 (Abo)', '[]', 'done', 't')", chat);
    db().run("UPDATE ai_chats SET current_leaf_id = 'old1' WHERE id = ?", chat);
    const msg = (await admin.get(`/ai/chats/${chat}`)).body.chat.messages[0];
    expect(msg.modelName).toBe('Claude Opus 4.8');
  });
});
