import { expect, test, type Browser } from './pw';
import { openAppSettings } from './open-settings';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * R3-P06 (2.25): the English texts are an own chunk. German users never fetch it; an English interface waits for it
 * before the first render (no German flash); switching the language in the settings loads it and the interface follows.
 */

test.describe.configure({ mode: 'serial' });
const CSRF = { 'X-Requested-With': 'vault' };
const isEnglishChunk = (url: string) => /\/assets\/i18n-en-[^/]+\.js$/.test(url);

test.beforeAll(async ({ request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: seed.admin.username, password: seed.admin.password } });
});

async function open(browser: Browser, locale: string) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => {
    throw e;
  });
  const chunks: string[] = [];
  p.on('request', (r) => {
    if (isEnglishChunk(r.url())) chunks.push(r.url());
  });
  return { p, chunks };
}

test('German: no English chunk; switching to English in the settings loads it, a reload starts in English', async ({ browser }) => {
  const { p, chunks } = await open(browser, 'de-DE');
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(seed.admin.username);
  await p.getByLabel('Passwort').fill(seed.admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  // Explicitly German first (the account may carry another choice from earlier specs).
  await p.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { locale: { language: 'de' } } });
  await p.reload();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  expect(chunks).toEqual([]);
  // Switch live.
  await openAppSettings(p);
  await p.locator('.settings-nav').getByRole('button', { name: 'Sprache & Region' }).click();
  await p.getByRole('radio', { name: 'English' }).click();
  await expect(p.locator('.settings-nav').getByRole('button', { name: 'Language & region' })).toBeVisible();
  expect(chunks.length).toBe(1);
  await p.keyboard.press('Escape');
  await expect(p.getByRole('heading', { name: 'My vaults' })).toBeVisible();
  // Reload: the first render is already English (the heading never shows in German).
  await p.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __seen: string[] }).__seen = seen;
    new MutationObserver(() => {
      for (const h of document.querySelectorAll('h1, h2')) if (h.textContent) seen.push(h.textContent);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await p.reload();
  await expect(p.getByRole('heading', { name: 'My vaults' })).toBeVisible();
  const seen = await p.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
  expect(seen.filter((s) => s.includes('Meine Vaults'))).toEqual([]);
  // Back to German for the other specs.
  await p.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { locale: { language: 'auto' } } });
  await p.context().close();
});

test('English browser: the sign-in page is English from the start', async ({ browser }) => {
  const { p, chunks } = await open(browser, 'en-US');
  await p.goto('/');
  await expect(p.getByLabel('Username')).toBeVisible();
  await expect(p.getByRole('button', { name: 'Sign in' })).toBeVisible();
  expect(chunks.length).toBe(1);
  await p.context().close();
});
