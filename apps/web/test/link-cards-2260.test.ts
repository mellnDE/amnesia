import { describe, expect, it, vi } from 'vitest';
import type { LinkPreviewDTO } from '@vault/shared';

const api = { token: null, url: (p: string) => `/api/v1${p}`, linkPreview: vi.fn() };
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/store', () => ({ useApp: { getState: () => ({ info: { linkPreviews: true } }) } }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ editor: { linkPreviews: true, playVideos: false } }) }));
vi.mock('../src/lib/util', () => ({ openExternal: vi.fn() }));
vi.mock('../src/components/ui', () => ({ openMenu: vi.fn() }));

const { ageText, cardFacts, compactNumber, durationText } = await import('../src/lib/link-cards');

/** 2.26 (T4): what the cards say by site (the editor's click behaviour: E2E pack2260-links). */

const NOW = Date.UTC(2026, 10, 10, 12);
const base: LinkPreviewDTO = { url: 'https://example.org/a', kind: 'web', provider: null, title: 'Titel', description: 'Beschreibung', siteName: 'example.org', image: null, favicon: null, fetchedAt: '' };

describe('card facts', () => {
  it('age, numbers and length in German', () => {
    expect(ageText(new Date(NOW - 90 * 86400_000).toISOString(), NOW)).toBe('vor 3 Monaten');
    expect(ageText(new Date(NOW - 2 * 365 * 86400_000).toISOString(), NOW)).toBe('vor 2 Jahren');
    expect(ageText(new Date(NOW - 86400_000).toISOString(), NOW)).toBe('gestern');
    expect(compactNumber(2412)).toBe('2412');
    expect(compactNumber(1_834_567)).toMatch(/^1,8\s?Mio\.$/);
    expect(durationText(724)).toBe('12:04');
    expect(durationText(3723)).toBe('1:02:03');
  });

  it('Reddit: subreddit, author and age above; votes, comments and ratio below; picture left', () => {
    const f = cardFacts({ ...base, provider: 'reddit', community: 'r/selfhosted', author: 'u/homelab_hero', publishedAt: new Date(NOW - 90 * 86400_000).toISOString(), body: 'Text', stats: { score: 2412, comments: 318, upvoteRatio: 0.96 } }, NOW);
    expect(f.meta).toEqual(['r/selfhosted', 'u/homelab_hero', 'vor 3 Monaten']);
    expect(f.stats.map((s) => s.kind)).toEqual(['score', 'comments', 'ratio']);
    expect(f.stats[2].text).toBe('96 %');
    expect(f.stats[1].label).toBe('318 Kommentare');
    expect(f.media).toBe('left');
    expect(f.text).toBe('Text');
  });

  it('X: handle and age; replies, reposts, likes, views', () => {
    const f = cardFacts({ ...base, provider: 'x', author: 'Jane', authorHandle: 'janedev', publishedAt: new Date(NOW - 2 * 86400_000).toISOString(), stats: { replies: 1, reposts: 2, likes: 3, views: 4 } }, NOW);
    expect(f.meta).toEqual(['@janedev', 'vorgestern']);
    expect(f.stats.map((s) => s.kind)).toEqual(['replies', 'reposts', 'likes', 'views']);
  });

  it('YouTube: channel, age, length; views; an article: site, author, date, reading time', () => {
    expect(cardFacts({ ...base, kind: 'video', provider: 'youtube', author: 'Fireship', duration: 724, stats: { views: 10 } }, NOW).meta).toEqual(['YouTube · Fireship', '12:04']);
    const a = cardFacts({ ...base, provider: 'article', author: 'Max', readingMinutes: 6, publishedAt: new Date(NOW - 20 * 86400_000).toISOString() }, NOW);
    expect(a.meta).toEqual(['example.org', 'von Max', 'vor 20 Tagen', '6 min Lesezeit']);
    expect(a.media).toBe('right');
  });
});
