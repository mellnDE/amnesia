import { describe, expect, it } from 'vitest';
import { filterByTitle, folderPreview } from '../src/screens/ai/sidebar-list';

const chats = Array.from({ length: 13 }, (_, i) => ({ id: `c${i}`, title: `Chat ${i}` }));

describe('folder preview in the AI column (2.35 P1c)', () => {
  it('shows at most ten and keeps the rest hidden', () => {
    const p = folderPreview(chats, null);
    expect(p.shown.map((c) => c.id)).toEqual(chats.slice(0, 10).map((c) => c.id));
    expect(p.extraActive).toBeNull();
    expect(p.hidden).toHaveLength(3);
    expect(p.total).toBe(13);
  });

  it('adds the open chat beyond the first ten on its own line', () => {
    const p = folderPreview(chats, 'c11');
    expect(p.extraActive?.id).toBe('c11');
    expect(p.hidden.map((c) => c.id)).toEqual(['c10', 'c12']);
    expect(folderPreview(chats, 'c3').extraActive).toBeNull();
    // Eleven chats with the eleventh open: everything is visible, nothing hidden (no link).
    const eleven = folderPreview(chats.slice(0, 11), 'c10');
    expect(eleven.extraActive?.id).toBe('c10');
    expect(eleven.hidden).toHaveLength(0);
    expect(folderPreview(chats, null, 3).shown).toHaveLength(3);
  });

  it('shows small folders fully', () => {
    const p = folderPreview(chats.slice(0, 4), 'c2');
    expect(p.shown).toHaveLength(4);
    expect(p.hidden).toHaveLength(0);
  });

  it('filters the folder page by title, ignoring case', () => {
    expect(filterByTitle(chats, ' CHAT 1', (c) => c.title).map((c) => c.id)).toEqual(['c1', 'c10', 'c11', 'c12']);
    expect(filterByTitle(chats, '', (c) => c.title)).toHaveLength(13);
  });
});
