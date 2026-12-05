import { describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
const api = {
  token: null,
  url: (p: string) => `/api/v1${p}`,
  linkPreview: vi.fn(async (url: string, o: { refresh?: boolean; cached?: boolean }) => {
    calls.push(`${url}${o.refresh ? ' refresh' : ''}${o.cached ? ' cached' : ''}`);
    return { preview: url.includes('kaputt') ? null : { url, kind: 'web', provider: null, title: 'T', description: '', siteName: 's', image: null, favicon: null, fetchedAt: '' } };
  }),
};
let info: { linkPreviews?: boolean } | null = { linkPreviews: true };
let editor = { linkPreviews: true, playVideos: false };
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/store', () => ({ useApp: { getState: () => ({ info }) } }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ editor }) }));
vi.mock('../src/lib/util', () => ({ openExternal: vi.fn() }));
vi.mock('../src/components/ui', () => ({ openMenu: vi.fn() }));

const { clearLinkPreviews, linkCardsOn, loadLinkPreview } = await import('../src/lib/link-cards');

/** 2.24: the client side of link cards – one request per address, refresh, cached-only, the switches. */
describe('link cards (web)', () => {
  it('one request per address; refresh asks again; AI answers ask cached-only', async () => {
    clearLinkPreviews();
    calls.length = 0;
    await Promise.all([loadLinkPreview('https://example.org/a'), loadLinkPreview('https://example.org/a')]);
    expect(calls).toEqual(['https://example.org/a']);
    await loadLinkPreview('https://example.org/a', { refresh: true });
    expect(calls).toEqual(['https://example.org/a', 'https://example.org/a refresh']);
    // Known from a note: an AI answer uses it without asking.
    await loadLinkPreview('https://example.org/a', { cached: true });
    expect(calls).toHaveLength(2);
    await loadLinkPreview('https://example.org/b', { cached: true });
    expect(calls[2]).toBe('https://example.org/b cached');
    expect(await loadLinkPreview('https://example.org/kaputt')).toBeNull();
  });
  it('on only when the admin allows and the user wants them', () => {
    expect(linkCardsOn()).toBe(true);
    editor = { ...editor, linkPreviews: false };
    expect(linkCardsOn()).toBe(false);
    editor = { ...editor, linkPreviews: true };
    info = { linkPreviews: false };
    expect(linkCardsOn()).toBe(false);
    // An older server without the field: allowed.
    info = {};
    expect(linkCardsOn()).toBe(true);
  });
});
