import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { redditPost, xPost } from '@vault/shared';
import { Database } from '../src/db.js';
import type { FetchedPage, FetchOptions } from '../src/services/ai/web.js';
import { LinkPreviewService, PREVIEW_FORMAT, cleanBody, count, isoDate, parseJsonLd } from '../src/services/link-preview.js';

/**
 * 2.26 (T4): richer link cards – Reddit through its JSON, X through fxtwitter (admin switch) or X's oEmbed, YouTube
 * with date/length/views, articles and forums by their meta tags and JSON-LD. A fake fetcher, never the internet.
 */

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

type Page = { type?: string; body: string | object; status?: number };
function service(pages: Record<string, Page>, o: { xViaFx?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp2260-'));
  dirs.push(dir);
  const db = new Database(path.join(dir, 'db.sqlite'));
  const asked: string[] = [];
  const fetch = async (url: string, _o: FetchOptions): Promise<FetchedPage> => {
    asked.push(url);
    const key = Object.keys(pages).find((k) => url.startsWith(k));
    const p = key ? pages[key] : undefined;
    if (!p || (p.status ?? 200) >= 400) throw new Error('HTTP 404');
    const body = typeof p.body === 'string' ? p.body : JSON.stringify(p.body);
    return { url, contentType: p.type ?? (typeof p.body === 'string' ? 'text/html; charset=utf-8' : 'application/json'), body: Buffer.from(body) };
  };
  const svc = new LinkPreviewService(db, dir, {
    fetch,
    redditBase: 'https://reddit.api',
    fxBase: 'https://fx.api',
    xOembedUrl: 'https://xo.api/oembed',
    oembedUrl: 'https://yt.api/oembed',
    youtubeWatchUrl: 'https://yt.api/watch',
    xViaFx: () => o.xViaFx !== false,
  });
  return { svc, db, asked };
}

const reddit = (over: Record<string, unknown> = {}) => [
  {
    data: {
      children: [
        {
          data: {
            title: 'Mein Setup',
            selftext: 'Erste Zeile\n\n\n\nZweite Zeile',
            subreddit_name_prefixed: 'r/selfhosted',
            author: 'homelab_hero',
            score: 2412,
            upvote_ratio: 0.96,
            num_comments: 318,
            created_utc: 1786320000,
            preview: { images: [{ source: { url: 'https://i.redd.it/bild.jpg' } }] },
            ...over,
          },
        },
      ],
    },
  },
];

describe('addresses of posts', () => {
  it('knows Reddit and X posts, not their other pages', () => {
    expect(redditPost('https://www.reddit.com/r/selfhosted/comments/abc123/mein_setup/')).toEqual({ id: 'abc123', sub: 'selfhosted', slug: 'mein_setup' });
    expect(redditPost('https://old.reddit.com/comments/abc123')).toEqual({ id: 'abc123', sub: '', slug: '' });
    expect(redditPost('https://redd.it/abc123')).toEqual({ id: 'abc123', sub: '', slug: '' });
    expect(redditPost('https://www.reddit.com/r/selfhosted/')).toBeNull();
    expect(redditPost('https://reddit.com.evil.test/r/x/comments/abc123')).toBeNull();
    expect(xPost('https://x.com/janedev/status/1234567890')).toEqual({ user: 'janedev', id: '1234567890' });
    expect(xPost('https://mobile.twitter.com/janedev/status/1234567890?s=20')).toEqual({ user: 'janedev', id: '1234567890' });
    expect(xPost('https://x.com/jack/status/20')).toEqual({ user: 'jack', id: '20' });
    expect(xPost('https://x.com/janedev')).toBeNull();
    expect(xPost('https://x.com.evil.test/a/status/1234567890')).toBeNull();
  });
});

describe('Reddit', () => {
  it('title, text, subreddit, author, votes, comments, age and picture from the JSON', async () => {
    const { svc, asked } = service({ 'https://reddit.api/comments/abc123.json': { body: reddit() } });
    const { preview } = await svc.get('https://www.reddit.com/r/selfhosted/comments/abc123/mein_setup/');
    expect(asked[0]).toBe('https://reddit.api/comments/abc123.json?raw_json=1&limit=1');
    expect(preview).toMatchObject({
      provider: 'reddit',
      title: 'Mein Setup',
      siteName: 'Reddit',
      community: 'r/selfhosted',
      author: 'u/homelab_hero',
      body: 'Erste Zeile\n\nZweite Zeile',
      stats: { score: 2412, upvoteRatio: 0.96, comments: 318 },
      publishedAt: new Date(1786320000 * 1000).toISOString(),
    });
    expect(preview!.image).toMatch(/^\/link-preview\/image\?u=[0-9a-f]{64}$/);
  });

  it('no picture of adult or spoiler posts; a negative score stays', async () => {
    const { svc } = service({ 'https://reddit.api/comments/nsfw01.json': { body: reddit({ over_18: true, score: -12 }) } });
    const { preview } = await svc.get('https://www.reddit.com/r/test/comments/nsfw01/');
    expect(preview!.image).toBeNull();
    expect(preview!.stats!.score).toBe(-12);
  });

  it('the JSON refused (Reddit turns servers away): its oEmbed – title, author, subreddit', async () => {
    const { svc, asked } = service({ 'https://reddit.api/oembed': { body: { title: 'Aus dem oEmbed', author_name: 'homelab_hero', html: '<a href="https://www.reddit.com/r/selfhosted/comments/weg404/">x</a>' } } });
    const { preview } = await svc.get('https://www.reddit.com/r/selfhosted/comments/weg404/titel/?utm=x');
    expect(asked[1]).toBe(`https://reddit.api/oembed?url=${encodeURIComponent('https://www.reddit.com/r/selfhosted/comments/weg404/')}`);
    expect(preview).toMatchObject({ provider: 'reddit', title: 'Aus dem oEmbed', author: 'u/homelab_hero', community: 'r/selfhosted' });
  });

  it('nothing from Reddit at all: a card from the address itself, no disguised fetch', async () => {
    const { svc, asked } = service({});
    const { preview } = await svc.get('https://www.reddit.com/r/selfhosted/comments/weg404/mein_unraid_setup/');
    expect(preview).toMatchObject({ provider: 'reddit', title: 'Mein unraid setup', community: 'r/selfhosted', image: null });
    expect(asked).toHaveLength(2);
  });
});

describe('X', () => {
  const fx = { tweet: { text: 'Hallo\nWelt', author: { name: 'Jane Dev', screen_name: 'janedev', avatar_url: 'https://pbs.twimg.com/a.jpg' }, created_timestamp: 1786320000, replies: 1, retweets: 2, likes: 3, views: 4, media: { photos: [{ url: 'https://pbs.twimg.com/p.jpg' }] } } };
  const oembed = { author_name: 'Jane Dev', author_url: 'https://twitter.com/janedev', html: '<blockquote><p lang="de">Nur &amp; oEmbed<br>Zeile 2</p>&mdash; Jane Dev (@janedev) <a href="x">November 8, 2025</a></blockquote>' };

  it('through fxtwitter: text, author, handle, date, numbers, picture and avatar', async () => {
    const { svc, asked } = service({ 'https://fx.api/janedev/status/1111111111': { body: fx } });
    const { preview } = await svc.get('https://x.com/janedev/status/1111111111');
    expect(asked).toEqual(['https://fx.api/janedev/status/1111111111']);
    expect(preview).toMatchObject({ provider: 'x', siteName: 'X', title: 'Jane Dev', author: 'Jane Dev', authorHandle: 'janedev', body: 'Hallo\nWelt', stats: { replies: 1, reposts: 2, likes: 3, views: 4 } });
    expect(preview!.image).toMatch(/^\/link-preview\/image/);
    expect(preview!.favicon).toMatch(/^\/link-preview\/image/);
  });

  it('fxtwitter off (admin): X itself, nothing goes to the third party', async () => {
    const { svc, asked } = service({ 'https://fx.api/': { body: fx }, 'https://xo.api/oembed': { body: oembed } }, { xViaFx: false });
    const { preview } = await svc.get('https://twitter.com/janedev/status/2222222222');
    expect(asked.some((u) => u.startsWith('https://fx.api'))).toBe(false);
    expect(preview).toMatchObject({ provider: 'x', author: 'Jane Dev', authorHandle: 'janedev', body: 'Nur & oEmbed\nZeile 2', publishedAt: new Date('November 8, 2025').toISOString(), image: null });
  });

  it('fxtwitter fails: falls back to X itself', async () => {
    const { svc } = service({ 'https://fx.api/': { body: {}, status: 500 }, 'https://xo.api/oembed': { body: oembed } });
    const { preview } = await svc.get('https://x.com/janedev/status/2222222222');
    expect(preview!.body).toBe('Nur & oEmbed\nZeile 2');
  });
});

describe('YouTube, articles, forums', () => {
  it('a video gets date, length and views from its watch page (only the id goes there)', async () => {
    const { svc, asked } = service({
      'https://yt.api/oembed': { body: { title: 'Javafarn', author_name: 'Grünes Becken', thumbnail_url: 'https://i.ytimg.com/vi/x/hq.jpg' } },
      'https://yt.api/watch': { body: '<html><body><meta itemprop="duration" content="PT12M4S"><meta itemprop="interactionCount" content="1834567"><meta itemprop="datePublished" content="2025-10-01"></body></html>' },
    });
    const { preview } = await svc.get('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=geheim');
    expect(asked[1]).toBe('https://yt.api/watch?v=dQw4w9WgXcQ&hl=de');
    expect(preview).toMatchObject({ provider: 'youtube', author: 'Grünes Becken', duration: 724, stats: { views: 1834567 }, publishedAt: '2025-10-01T00:00:00.000Z' });
  });

  it('a video whose watch page fails keeps its card', async () => {
    const { svc } = service({ 'https://yt.api/oembed': { body: { title: 'Javafarn', author_name: 'Kanal' } } });
    const { preview } = await svc.get('https://youtu.be/dQw4w9WgXcQ');
    expect(preview).toMatchObject({ title: 'Javafarn', siteName: 'YouTube · Kanal' });
    expect(preview!.duration).toBeUndefined();
  });

  it('an article: author, date and reading time from the meta tags', async () => {
    const { svc } = service({
      'https://blog.test/': {
        body: '<html><head><meta property="og:title" content="Lokale KI"><meta property="og:type" content="article"><meta property="article:published_time" content="2026-10-14T08:00:00Z"><meta name="author" content="Max Muster"><meta name="twitter:label1" content="Geschätzte Lesezeit"><meta name="twitter:data1" content="6 Minuten"></head></html>',
      },
    });
    const { preview } = await svc.get('https://blog.test/ki');
    expect(preview).toMatchObject({ provider: 'article', author: 'Max Muster', publishedAt: '2026-10-14T08:00:00.000Z', readingMinutes: 6 });
  });

  it('a forum post: JSON-LD in the body gives author, date and comments', async () => {
    const ld = { '@type': 'DiscussionForumPosting', headline: 'Container startet nicht', author: { name: 'tux42' }, datePublished: '2026-09-01T10:00:00Z', commentCount: 27 };
    const { svc } = service({ 'https://forum.test/': { body: `<html><head><title>Container startet nicht - Forum</title></head><body><script type="application/ld+json">${JSON.stringify(ld)}</script></body></html>` } });
    const { preview } = await svc.get('https://forum.test/t/123');
    expect(preview).toMatchObject({ provider: 'forum', author: 'tux42', stats: { comments: 27 }, publishedAt: '2026-09-01T10:00:00.000Z' });
  });

  it('a stored preview of the older format is fetched again once; cache-only callers keep it', async () => {
    const { svc, db, asked } = service({ 'https://blog.test/': { body: '<html><head><meta property="og:title" content="Neu"></head></html>' } });
    const old = { url: 'https://blog.test/a', kind: 'web', provider: null, title: 'Alt', description: '', siteName: 'blog.test', image: null, favicon: null, fetchedAt: new Date().toISOString() };
    db.run('INSERT INTO link_previews (url_hash, url, json, error, fetched_at) VALUES (?, ?, ?, NULL, ?)', (await import('node:crypto')).createHash('sha256').update(old.url).digest('hex'), old.url, JSON.stringify(old), Date.now());
    expect((await svc.get(old.url, { cachedOnly: true })).preview!.title).toBe('Alt');
    expect(asked).toEqual([]);
    expect((await svc.get(old.url)).preview!.title).toBe('Neu');
    expect((await svc.get(old.url)).preview!.title).toBe('Neu');
    expect(asked).toHaveLength(1);
    expect(JSON.parse(db.get<{ json: string }>('SELECT json FROM link_previews WHERE url = ?', old.url)!.json).v).toBe(PREVIEW_FORMAT);
    expect((await svc.get(old.url)).preview).not.toHaveProperty('v');
  });
});

describe('helpers', () => {
  it('dates, counts and post text', () => {
    expect(isoDate(1786320000)).toBe(new Date(1786320000 * 1000).toISOString());
    expect(isoDate('2999-01-01')).toBe('');
    expect(isoDate('quatsch')).toBe('');
    expect(count('1.234')).toBe(1234);
    expect(count('1,2K')).toBe(1200);
    expect(count(-3)).toBeUndefined();
    expect(cleanBody('a\u0000b\n\n\n\nc  d', 100)).toBe('a b\n\nc d');
    expect(parseJsonLd('<script type="application/ld+json">{kaputt</script>')).toBeNull();
    expect(parseJsonLd('<script type="application/ld+json">{"@graph":[{"@type":"WebPage"},{"@type":"BlogPosting","author":[{"name":"A"},{"name":"B"}],"wordCount":1000}]}</script>')).toMatchObject({ provider: 'article', author: 'A, B', readingMinutes: 5 });
  });
});
