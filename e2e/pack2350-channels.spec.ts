import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.35 P4b v2 (plan-kanaele-v2.md): the start page in the Kanäle theme looks like vorschau-kanal-theme.html – a thin
 * title row without a surface, the grid across almost the whole width (narrow margins hold the page arrows), 3 rows of 4 (phones 4 rows of 2) with grooves,
 * pages with arrows and dots beyond one page, the bar as the last child at the bottom. Light and dark, several sizes.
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

const SIZES: [number, number, 'light' | 'dark'][] = [
  [1360, 900, 'light'],
  [1366, 768, 'dark'],
  [1920, 1080, 'light'],
  [375, 812, 'dark'],
];

for (const [width, height, scheme] of SIZES) {
  test(`Kanäle ${scheme} at ${width}×${height}: full width, thin title row, pages of places, bar at the bottom`, async ({ browser }) => {
    const p = await (await browser.newContext({ viewport: { width, height } })).newPage();
    const errors: string[] = [];
    p.on('pageerror', (e) => errors.push(String(e)));
    await signIn(p);
    const before = (await (await p.request.get('/api/v1/auth/me/settings')).json()).settings.appearance;
    const made: string[] = [];
    try {
      const have = ((await (await p.request.get('/api/v1/vaults')).json()).vaults as { role: string; groupId: string | null; course?: unknown }[]).filter((v) => v.role === 'owner' && !v.groupId && !v.course).length;
      // Enough own vaults for a second page (12 places per page on desktop, 8 on phones, plus the "+" place).
      for (let i = have; i < 13; i++) {
        const r = await p.request.post('/api/v1/vaults', { headers: CSRF, data: { name: `Kanal ${i + 1}` } });
        made.push((await r.json()).vault.id);
      }
      expect((await p.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { appearance: { appTheme: 'channels', theme: scheme } } })).status()).toBe(200);
      await p.reload();
      await expect(p.locator('.channel-home .channel-main .vault-card').first()).toBeVisible();
      await p.waitForTimeout(400);
      const m = await p.evaluate(() => {
        const grid = document.querySelector('.channel-main .vault-grid')!.getBoundingClientRect();
        const places = [...document.querySelectorAll('.channel-main .vault-grid > :is(.vault-card, .channel-slot)')];
        const last = places[places.length - 1].getBoundingClientRect();
        const dock = document.querySelector('.channel-dock')!;
        const bar = document.querySelector('.app-shell-topbar')!;
        return {
          left: grid.left,
          right: innerWidth - grid.right,
          places: places.length,
          lastBottom: last.bottom,
          dockTop: dock.getBoundingClientRect().top,
          dockBottom: dock.getBoundingClientRect().bottom,
          dockPosition: getComputedStyle(dock).position,
          barHeight: bar.getBoundingClientRect().height,
          barBg: getComputedStyle(bar).backgroundColor,
          greeting: !!document.querySelector('.channel-home .widget-greeting:not([hidden])') && getComputedStyle(document.querySelector('.widget-greeting')!).display !== 'none',
          toolbar: !!document.querySelector('.channel-home .overview-toolbar'),
          dots: document.querySelectorAll('.channel-dots button').length,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      const phone = width < 640;
      // Narrow margins like the channel menu (about 4.5 % of the width, room for the page arrows).
      expect(m.left).toBeLessThanOrEqual(Math.max(32, width * 0.07));
      expect(m.right).toBeLessThanOrEqual(Math.max(32, width * 0.07));
      expect(m.places).toBe(phone ? 8 : 12);
      expect(m.barHeight).toBeLessThanOrEqual(48);
      expect(m.barBg).toBe('rgba(0, 0, 0, 0)');
      expect(m.greeting).toBe(false);
      expect(m.toolbar).toBe(false);
      expect(m.dockPosition).not.toBe('sticky');
      expect(Math.round(m.dockBottom)).toBe(height);
      if (!phone) expect(m.lastBottom).toBeLessThanOrEqual(m.dockTop);
      expect(m.dots).toBeGreaterThanOrEqual(2);
      expect(m.overflow).toBeLessThanOrEqual(0);
      await p.screenshot({ path: `${SHOTS}/kanaele-v2-${scheme}-${width}x${height}.png` });

      // Next page: arrow, the dot follows; the last page shows the "+" place, which opens "Neuer Vault".
      await p.locator('.channel-arrow.is-next').click();
      await expect(p.locator('.channel-dots button').nth(1)).toHaveAttribute('aria-current', 'true');
      await p.locator('.channel-dots button').last().click();
      await expect(p.locator('.channel-slot-plus')).toBeVisible();
      await p.locator('.channel-slot-plus').click();
      await expect(p.getByRole('dialog')).toBeVisible();
      await p.keyboard.press('Escape');
      // Back with the keyboard (Page Up while a tile has focus).
      await p.locator('.channel-main .vault-card').first().focus();
      await p.keyboard.press('PageUp');
      await expect(p.locator('.channel-dots button').nth(Math.max(0, m.dots - 2))).toHaveAttribute('aria-current', 'true');

      // The mail button in the bar opens the notifications above the bar.
      const mail = p.locator('.channel-dock .channel-round.tb-count-host');
      await mail.click();
      const panel = p.locator('.channel-dock .notify-panel');
      await expect(panel).toBeVisible();
      const box = (await panel.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual((await mail.boundingBox())!.y);
      await p.keyboard.press('Escape');

      // Other pages keep their normal top bar and have no bar at the bottom.
      await p.goto('/#/ai');
      await expect(p.locator('.ai-page')).toBeVisible();
      await expect(p.locator('.channel-dock')).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      for (const id of made) await p.request.delete(`/api/v1/vaults/${id}`, { headers: CSRF });
      await p.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { appearance: { appTheme: before.appTheme, theme: before.theme } } });
      await p.context().close();
    }
  });
}

test('Kanäle with reduced motion: the hovered tile keeps a still glow instead of pulsing', async ({ browser }) => {
  const p = await (await browser.newContext({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' })).newPage();
  await signIn(p);
  const before = (await (await p.request.get('/api/v1/auth/me/settings')).json()).settings.appearance;
  try {
    await p.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { appearance: { appTheme: 'channels' } } });
    await p.reload();
    const target = p.locator('.channel-main :is(.vault-card, .channel-slot-plus)').first();
    await target.hover();
    expect(await target.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
  } finally {
    await p.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { appearance: { appTheme: before.appTheme } } });
    await p.context().close();
  }
});
