import type { FastifyInstance } from 'fastify';
import { mockEmbedding } from '../services/ai/embed-mock.js';

/**
 * Fake embedding endpoints for the end-to-end tests (2.19, K4; only with AI_MOCK=1): OpenAI-compatible
 * `/_test/llm/v1/embeddings` and Ollama's `/_test/llm/api/embed`, both with deterministic word-hash vectors
 * (`mockEmbedding`): notes with the same words come out similar. The model "kaputt" fails.
 */
export async function aiMockEmbedRoutes(api: FastifyInstance) {
  const inputs = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : [String(v ?? '')]);
  api.post('/_test/llm/v1/embeddings', async (req, reply) => {
    const body = req.body as { model?: string; input?: unknown };
    if (body.model === 'kaputt') return reply.code(500).send({ error: { message: 'Mock-Embeddings kaputt' } });
    return { object: 'list', model: body.model, data: inputs(body.input).map((t, index) => ({ object: 'embedding', index, embedding: mockEmbedding(t) })) };
  });
  api.post('/_test/llm/api/embed', async (req, reply) => {
    const body = req.body as { model?: string; input?: unknown };
    if (body.model === 'kaputt') return reply.code(500).send({ error: 'Mock-Embeddings kaputt' });
    return { model: body.model, embeddings: inputs(body.input).map((t) => mockEmbedding(t)) };
  });
}
