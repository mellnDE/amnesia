import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';

/**
 * Fake web sites for the link cards (only with AI_MOCK=1, 2.24): the link preview loads https://<name>.linkmock.test/…
 * from here (routes/link-preview.ts, no network). `seite`: a page with Open Graph tags, picture and favicon; `boese`:
 * a title with HTML in it; `yt`: YouTube's oEmbed; `img`: pictures; `kaputt`: 500. GET /_test/links-count says how
 * often each host was asked (the server cache).
 */
export async function aiMockLinkRoutes(api: FastifyInstance) {
  const count = new Map<string, number>();
  const png = (r: number, g: number, b: number) => sharp({ create: { width: 320, height: 180, channels: 3, background: { r, g, b } } }).png().toBuffer();
  const pictures: Record<string, Buffer> = { 'og.png': await png(45, 106, 159), 'thumb.png': await png(29, 111, 122), 'fav.png': await png(230, 120, 20), 'anubias.png': await png(60, 140, 60) };
  api.get('/_test/links-count', async () => Object.fromEntries(count));
  api.get<{ Params: { name: string; '*': string } }>('/_test/links/:name/*', async (req, reply) => {
    const { name } = req.params;
    const rest = req.params['*'];
    count.set(name, (count.get(name) ?? 0) + 1);
    if (name === 'kaputt') return reply.code(500).send('kaputt');
    // 2.26: Reddit's JSON, fxtwitter, X's oEmbed and YouTube's watch page.
    if (name === 'reddit') {
      const id = /^comments\/([a-z0-9]+)\.json/.exec(rest)?.[1];
      if (!id || id === 'weg404') return reply.code(404).send({ message: 'Not Found' });
      const post = {
        title: 'Mein Unraid-Setup nach 2 Jahren – was ich anders machen würde',
        selftext: 'Nach zwei Jahren mit 14 Containern habe ich einiges gelernt:\n\n1. Backups zuerst\n2. Reverse Proxy früh einrichten',
        subreddit: 'selfhosted',
        subreddit_name_prefixed: 'r/selfhosted',
        author: 'homelab_hero',
        score: 2412,
        upvote_ratio: 0.96,
        num_comments: 318,
        created_utc: Math.floor(Date.UTC(2026, 7, 10) / 1000),
        over_18: id === 'nsfw01',
        preview: { images: [{ source: { url: 'https://img.linkmock.test/og.png' } }] },
      };
      return [{ data: { children: [{ data: post }] } }, { data: { children: [] } }];
    }
    if (name === 'fx') {
      const id = /status\/(\d+)/.exec(rest)?.[1];
      if (id?.endsWith('222')) return reply.code(500).send({ code: 500 });
      return {
        code: 200,
        tweet: {
          text: 'SQLite ist für 95 % aller Web-Apps völlig ausreichend.\nDie meisten brauchen kein Postgres-Cluster.',
          author: { name: 'Jane Dev', screen_name: 'janedev', avatar_url: 'https://img.linkmock.test/fav.png' },
          created_timestamp: Math.floor(Date.UTC(2026, 10, 8, 12) / 1000),
          replies: 142,
          retweets: 890,
          likes: 5100,
          views: 120000,
          media: { photos: [{ url: 'https://img.linkmock.test/og.png' }] },
        },
      };
    }
    if (name === 'xoembed') {
      return {
        author_name: 'Jane Dev',
        author_url: 'https://twitter.com/janedev',
        html: '<blockquote class="twitter-tweet"><p lang="de" dir="ltr">Nur über oEmbed: Text &amp; Autor<br>zweite Zeile</p>&mdash; Jane Dev (@janedev) <a href="https://twitter.com/janedev/status/222">November 8, 2026</a></blockquote>',
      };
    }
    if (name === 'yt' && rest.startsWith('watch')) {
      return reply
        .type('text/html; charset=utf-8')
        .send('<html><head><meta name="description" content="Wie man Javafarn aufbindet."></head><body><div id="watch7-content"><meta itemprop="duration" content="PT12M4S"><meta itemprop="interactionCount" content="1834567"><meta itemprop="datePublished" content="2025-10-01"></div></body></html>');
    }
    if (name === 'blog') {
      return reply
        .type('text/html; charset=utf-8')
        .send(
          '<!doctype html><html><head><meta charset="utf-8"><title>Lokale KI</title>' +
            '<meta property="og:title" content="Warum lokale KI-Modelle jetzt alltagstauglich sind">' +
            '<meta property="og:description" content="Mit 16 GB VRAM lassen sich inzwischen Modelle betreiben, die vor einem Jahr noch ein Rechenzentrum brauchten.">' +
            '<meta property="og:type" content="article"><meta property="og:site_name" content="technik-blog.de">' +
            '<meta property="article:published_time" content="2026-10-14T08:00:00Z"><meta name="author" content="Max Muster">' +
            '<meta name="twitter:label1" content="Geschätzte Lesezeit"><meta name="twitter:data1" content="6 Minuten">' +
            '</head><body><p>x</p></body></html>',
        );
    }
    if (name === 'forum') {
      const ld = { '@context': 'https://schema.org', '@type': 'DiscussionForumPosting', headline: 'Docker-Container startet nach Update nicht mehr', author: { '@type': 'Person', name: 'tux42' }, datePublished: '2026-09-01T10:00:00Z', commentCount: 27, text: 'Seit dem letzten Update startet mein Container nicht mehr.' };
      return reply
        .type('text/html; charset=utf-8')
        .send(`<!doctype html><html><head><title>Docker-Container startet nach Update nicht mehr - Forum</title><meta property="og:site_name" content="Homelab-Forum"></head><body><script type="application/ld+json">${JSON.stringify(ld)}</script><p>x</p></body></html>`);
    }
    if (name === 'yt' && rest.startsWith('oembed')) {
      return { title: 'Javafarn richtig aufbinden – auf Stein und Wurzel in 5 Minuten', author_name: 'Grünes Becken', provider_name: 'YouTube', thumbnail_url: 'https://img.linkmock.test/thumb.png' };
    }
    if (name === 'img') {
      const pic = pictures[rest];
      if (!pic) return reply.code(404).send('nein');
      return reply.type('image/png').send(pic);
    }
    if (name === 'boese') {
      return reply
        .type('text/html; charset=utf-8')
        .send('<html><head><title>&lt;img src=x onerror="window.__xss=1"&gt;Böse Seite</title><meta property="og:description" content="<script>window.__xss=2</script>Beschreibung"></head><body>x</body></html>');
    }
    if (name === 'seite') {
      return reply
        .type('text/html; charset=utf-8')
        .send(
          '<!doctype html><html><head><meta charset="utf-8"><title>Fallback</title>' +
            '<meta property="og:title" content="Gesamthärte und Karbonathärte einfach erklärt">' +
            '<meta property="og:description" content="Was GH und KH bedeuten, wie du sie misst und welche Werte Pflanzen und Fische mögen.">' +
            '<meta property="og:site_name" content="wasserwerte-ratgeber.de">' +
            '<meta property="og:image" content="https://img.linkmock.test/og.png">' +
            '<link rel="icon" href="https://img.linkmock.test/fav.png" sizes="32x32">' +
            '</head><body><p>Inhalt</p></body></html>',
        );
    }
    return reply.code(404).send('unbekannt');
  });
}
