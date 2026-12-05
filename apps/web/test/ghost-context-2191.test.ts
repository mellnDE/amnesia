import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ghostContextEnough } from '@vault/shared';

// 2.19.1 B-18: nothing to continue yet (a heading, one or two words, frontmatter) → no request at all.
const api = vi.hoisted(() => ({ aiConfig: vi.fn(), aiTransform: vi.fn() }));
vi.mock('../src/lib/connection', () => ({ api }));
vi.mock('../src/lib/ai', () => ({ aiAvailable: () => true }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ editor: { ghostText: true } }) }));
vi.mock('../src/workspace/ai-panel', () => ({ readProtected: () => false }));
const { fetchGhost, forgetGhostConfig } = await import('../src/workspace/ghost-text');

describe('ghostContextEnough', () => {
  it.each(['', '   \n', '# Zaun bauen', '## Zaun selber bauen und planen', 'Zaun', 'Zaun bauen', '- Zaun', '> Zaun bauen', '---\ntitle: Ein langer Titel hier\ntags: [a, b]\n---\n', '---\ntitle: Ein langer Titel hier\n---\n# Überschrift mit vielen Wörtern\n\nZaun'])('not for %j', (s) => {
    expect(ghostContextEnough(s)).toBe(false);
  });
  it.each(['Heute gehe ich', 'Ich trinke Kaffee', 'A fence needs', '# Titel\n\nDie Löcher sollten', 'Der Text davor ist da.\n\n## Nächster Abschnitt', '---\ntitle: x\n---\nHeute gehe ich', '--- kein Frontmatter hier'])('for %j', (s) => {
    expect(ghostContextEnough(s)).toBe(true);
  });
});

describe('ghostContextEnough (R4)', () => {
  it.each(['---\nHeute gehe ich', '---\nDie Löcher sollten tief', '今天我去花园', '今日は庭に行く', 'วันนี้ฉันไปสวนสาธารณะ', 'आज मैं बगीचे में'])('counts %j as text', (s) => {
    expect(ghostContextEnough(s)).toBe(true);
  });
  it.each(['---\nZaun', '今天', 'วันนี้', '# 今天我去花园和公园'])('not yet %j', (s) => {
    expect(ghostContextEnough(s)).toBe(false);
  });
});

describe('fetchGhost', () => {
  beforeEach(() => {
    forgetGhostConfig();
    api.aiConfig.mockReset().mockResolvedValue({ ghostText: { model: 'm', local: true } });
    api.aiTransform.mockReset().mockImplementation(async function* () {
      yield { type: 'done', text: ' weiter' };
    });
  });
  it('does not ask for a heading alone', async () => {
    expect(await fetchGhost('v', 'a.md', '# Zaun bauen', new AbortController().signal)).toBe('');
    expect(api.aiTransform).not.toHaveBeenCalled();
  });
  it('asks once there is text', async () => {
    expect(await fetchGhost('v', 'a.md', 'Heute gehe ich', new AbortController().signal)).toBe(' weiter');
    expect(api.aiTransform).toHaveBeenCalledOnce();
  });
});
