import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.35 P4: Frutiger Aero in the real app – glass surfaces, sky, bubbles, aqua buttons, the bubble graph and the
 * login with aurora and meadow; light and dark at 1360 and 375 px without page errors or horizontal overflow.
 * Screens go to docs/plans/2026-11-30-2.35/screens/ (compared by eye with vorschau-frutiger-aero.html).
 */
const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
const SHOTS = 'docs/plans/2026-11-30-2.35/screens';
test.describe.configure({ mode: 'serial' });

async function signIn(p: Page) {
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByTestId('app-topbar')).toBeVisible();
}

test.beforeAll(async ({ request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
});

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [1360, 375]) {
    test(`Aero ${scheme} at ${width} px: glass, sky, bubbles, graph – no errors, no overflow`, async ({ browser }) => {
      const p = await (await browser.newContext({ viewport: { width, height: width > 400 ? 900 : 812 } })).newPage();
      const errors: string[] = [];
      p.on('pageerror', (e) => errors.push(String(e)));
      await signIn(p);
      const before = (await (await p.request.get('/api/v1/auth/me/settings')).json()).settings.appearance;
      try {
        expect((await p.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { appearance: { appTheme: 'aero', theme: scheme, aeroGlass: 'soft' } } })).status()).toBe(200);
        await p.reload();
        await expect.poll(() => p.evaluate(() => document.documentElement.dataset.appTheme)).toBe('aero');
        const look = await p.evaluate(() => {
          const page = document.querySelector('.page')!;
          const bar = document.querySelector('.app-shell-topbar, .topbar');
          return {
            sky: getComputedStyle(page).backgroundImage,
            bubbles: getComputedStyle(document.querySelector('.theme-bubbles')!).display,
            blur: bar ? getComputedStyle(bar).backdropFilter : 'none',
            anim: document.documentElement.dataset.aiAnim,
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        });
        expect(look.sky).toContain('gradient');
        expect(look.bubbles).toBe('block');
        expect(look.anim).toBe('aero');
        expect(look.overflow).toBeLessThanOrEqual(0);
        await p.screenshot({ path: `${SHOTS}/aero-start-${scheme}-${width}.png` });

        // Strong glass lets more sky through (P4-01).
        await p.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { appearance: { aeroGlass: 'strong' } } });
        await p.reload();
        await expect.poll(() => p.evaluate(() => document.documentElement.dataset.aeroGlass)).toBe('strong');

        // The vault graph shows bubbles.
        if (width > 400) {
          await p.getByRole('button', { name: 'Vault-Graph' }).click();
          await expect(p.locator('.galaxy-canvas[data-theme-graph="bubbles"]')).toBeVisible();
          await p.waitForTimeout(600);
          await p.screenshot({ path: `${SHOTS}/aero-graph-${scheme}-${width}.png` });
          await p.keyboard.press('Escape');
        }

        // Ask AI keeps the sky (the composer needs a model; the e2e server may have none).
        await p.goto('/#/ai');
        await expect(p.locator('.ai-page')).toBeVisible();
        expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
        await p.waitForTimeout(500);
        await p.screenshot({ path: `${SHOTS}/aero-ai-${scheme}-${width}.png` });

        // Signed out: the login keeps Aero (last theme on this device) with the bubble graph, aurora and meadow.
        await p.request.post('/api/v1/auth/logout', { headers: CSRF, data: {} });
        await p.goto('/');
        await expect(p.getByLabel('Benutzername')).toBeVisible();
        await expect(p.locator('.galaxy-canvas[data-theme-graph="bubbles"]')).toBeVisible();
        await expect(p.locator('.aero-meadow .aero-hill')).toBeVisible();
        await p.screenshot({ path: `${SHOTS}/aero-login-${scheme}-${width}.png` });
        await signIn(p);
        expect(errors).toEqual([]);
      } finally {
        await p.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { appearance: { appTheme: before.appTheme, theme: before.theme, aeroGlass: 'soft' } } });
        await p.context().close();
      }
    });
  }
}
