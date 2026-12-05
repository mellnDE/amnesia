import { describe, expect, it } from 'vitest';
import type { AiMessageDTO } from '@vault/shared';
import { composerFromChat } from '../src/screens/ai/input-state';

const msg = (id: string, parentId: string | null, role: 'user' | 'assistant', options?: AiMessageDTO['extra']['options']) => ({ id, parentId, role, extra: options ? { options } : {} }) as unknown as AiMessageDTO;
const config = { webSearch: true, mcp: { servers: [{ id: 's1' }, { id: 's2' }], own: false } } as never;

describe('the input of a chat comes back when it is opened again (2.14.0 fix)', () => {
  it('takes the options of the last question on the shown branch', () => {
    const chat = {
      currentLeafId: 'a2',
      messages: [
        msg('u1', null, 'user', { think: true, effort: 'high', webSearch: true, mcp: ['s2'], tools: { code: false } }),
        msg('a1', 'u1', 'assistant'),
        msg('u2', 'a1', 'user', { think: false, effort: 'low' }),
        msg('a2', 'u2', 'assistant'),
        // Another branch (not shown) with other settings.
        msg('u3', 'a1', 'user', { think: true, effort: 'max' }),
      ],
    };
    expect(composerFromChat(chat, config)).toEqual({ think: false, effort: 'low', webSearch: false, mcpOverride: {}, toolsOverride: {} });
    expect(composerFromChat({ ...chat, currentLeafId: 'a1' }, config)).toEqual({ think: true, effort: 'high', webSearch: true, mcpOverride: { s1: false, s2: true }, toolsOverride: { code: false } });
  });

  it('nothing to take: null (the defaults apply); web search only where the server has it', () => {
    expect(composerFromChat({ currentLeafId: null, messages: [] }, config)).toBeNull();
    const chat = { currentLeafId: 'u1', messages: [msg('u1', null, 'user', { webSearch: true })] };
    expect(composerFromChat(chat, { webSearch: false, mcp: { servers: [], own: false } } as never)?.webSearch).toBe(false);
  });
});
