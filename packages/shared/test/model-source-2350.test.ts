import { describe, expect, it } from 'vitest';
import { isLocalUrl, modelSource, modelVendor, planlessName } from '../src/ai';

/** 2.35 (P2): whose quota a model draws from and how it is reached – symbols in the picker instead of "(Abo)". */
describe('model source', () => {
  it('names the family by the id, also behind a router or a plan of another company', () => {
    expect(modelVendor('claude-opus-5-5')).toBe('anthropic');
    expect(modelVendor('opus')).toBe('anthropic');
    expect(modelVendor('anthropic/claude-sonnet-5')).toBe('anthropic');
    expect(modelVendor('claude-opus-5-5-thinking')).toBe('anthropic');
    expect(modelVendor('gemini-4-neon')).toBe('google');
    expect(modelVendor('gemma3:27b')).toBe('google');
    expect(modelVendor('gpt-oss:120b')).toBe('openai');
    expect(modelVendor('gpt-oss-120b-medium')).toBe('openai');
    expect(modelVendor('o4-mini')).toBe('openai');
    expect(modelVendor('qwen3.8-27b')).toBe('qwen');
    expect(modelVendor('ministral-3:3b')).toBe('mistral');
    expect(modelVendor('llama3.3:70b')).toBe('meta');
    expect(modelVendor('deepseek-r2')).toBe('deepseek');
    expect(modelVendor('orchestrator-carbon')).toBe('other');
  });

  it('tells local servers from services on the internet', () => {
    for (const u of ['http://localhost:11434', 'http://127.0.0.1:8080/v1', 'http://192.168.1.20:11434', 'http://10.0.0.5', 'http://172.20.1.1', 'http://ollama:11434', 'http://gpu.lan:8000', 'http://host.docker.internal:11434', 'http://[::1]:8080', 'http://100.101.1.2']) expect(isLocalUrl(u), u).toBe(true);
    for (const u of ['https://api.openai.com/v1', 'https://openrouter.ai/api/v1', 'https://172.32.0.1', 'not a url', '', 'example.com:443/v1']) expect(isLocalUrl(u), u).toBe(false);
  });

  it('quota from the connection, family from the model: Opus over Antigravity draws from Google', () => {
    expect(modelSource('claude-code', '', 'opus')).toEqual({ vendor: 'anthropic', quota: 'anthropic', access: 'plan', client: 'claude-code' });
    expect(modelSource('antigravity', '', 'claude-opus-5-5')).toEqual({ vendor: 'anthropic', quota: 'google', access: 'plan', client: 'antigravity' });
    expect(modelSource('antigravity', '', 'gemini-3-8-flash')).toMatchObject({ vendor: 'google', quota: 'google', access: 'plan' });
    expect(modelSource('chatgpt', '', 'gpt-5.5')).toMatchObject({ quota: 'openai', access: 'plan', client: 'chatgpt' });
    expect(modelSource('anthropic', 'https://api.anthropic.com', 'claude-sonnet-5-5')).toMatchObject({ quota: 'anthropic', access: 'api', client: null });
    expect(modelSource('google', 'https://generativelanguage.googleapis.com', 'gemini-4-neon')).toMatchObject({ quota: 'google', access: 'api' });
    expect(modelSource('openai', 'https://api.openai.com/v1', 'gpt-5.5')).toMatchObject({ quota: 'openai', access: 'api' });
    expect(modelSource('openai', 'https://openrouter.ai/api/v1', 'anthropic/claude-opus-5')).toMatchObject({ vendor: 'anthropic', quota: 'api', access: 'api' });
    expect(modelSource('openai', 'http://192.168.1.20:8080/v1', 'qwen3.8-27b')).toMatchObject({ quota: 'local', access: 'local' });
    expect(modelSource('ollama', 'http://192.168.1.20:11434', 'gpt-oss:120b')).toMatchObject({ vendor: 'openai', quota: 'local', access: 'local' });
    // Ollama's cloud is someone's quota (P2-05).
    expect(modelSource('ollama', 'https://ollama.com', 'gpt-oss:120b')).toMatchObject({ quota: 'api', access: 'api' });
  });

  it('drops the old "(Abo)" of the history', () => {
    expect(planlessName('Claude Opus 4.8 (Abo)')).toBe('Claude Opus 4.8');
    expect(planlessName('Orchestrator (Carbon) (Abo)')).toBe('Orchestrator (Carbon)');
    expect(planlessName('Claude Opus')).toBe('Claude Opus');
  });
});
