import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.34 (R5-W07): the login follows the theme – before the first sign-in the server's default theme, after signing out
 * the theme and accent last used on this device. Natur and Classic show their graph with placeholder vaults; Space
 * keeps its galaxy. R5-W03 is covered in pack2340-spaces.
 */
const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
test.describe.configure({ mode: 'serial' });

const themeOf = (p: Page) =>
  p.evaluate(() => ({
    theme: document.documentElement.dataset.appTheme,
    accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    graph: document.querySelector('.galaxy-canvas')?.getAttribute('data-theme-graph') ?? 'galaxy',
  }));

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

test('a new visitor sees the server default: Honey honeycomb with placeholder vaults, the card stays usable', async ({ browser }) => {
  const p = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
  await signIn(p);
  try {
    expect((await p.request.put('/api/v1/admin/settings', { headers: CSRF, data: { defaultAppTheme: 'honey' } })).status()).toBe(200);
    const visitor = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
    await visitor.goto('/');
    await expect(visitor.getByLabel('Benutzername')).toBeVisible();
    await expect.poll(() => themeOf(visitor)).toMatchObject({ theme: 'honey', graph: 'honeycomb' });
    // The graph pans and zooms (R6-W10) but lies below the card: the form's fields still get the clicks.
    await visitor.mouse.move(80, 450);
    await visitor.mouse.down();
    await visitor.mouse.move(160, 480, { steps: 4 });
    await visitor.mouse.up();
    await visitor.getByLabel('Benutzername').click();
    await expect(visitor.getByLabel('Benutzername')).toBeFocused();
    // Full and zoom view like the Space galaxy (R6-W09), the switch holds for the tab.
    await visitor.getByRole('button', { name: 'Zoom-Ansicht' }).click();
    await expect(visitor.getByRole('button', { name: 'Vollansicht' })).toBeVisible();
    await visitor.reload();
    await expect(visitor.getByRole('button', { name: 'Vollansicht' })).toBeVisible();
    await visitor.context().close();
  } finally {
    await p.request.put('/api/v1/admin/settings', { headers: CSRF, data: { defaultAppTheme: 'space' } });
    await p.context().close();
  }
});

test('after signing out the login keeps the theme and accent last used (Classic, red)', async ({ browser }) => {
  const p = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
  await signIn(p);
  try {
    await p.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { appearance: { appTheme: 'classic', accent: '#ef4444' } } });
    await p.reload();
    await expect(p.getByTestId('app-topbar')).toBeVisible();
    await p.getByRole('button', { name: 'Konto & System' }).click();
    await p.getByRole('menuitem', { name: 'Abmelden' }).click();
    await expect(p.getByLabel('Benutzername')).toBeVisible();
    await expect.poll(() => themeOf(p)).toMatchObject({ theme: 'classic', graph: 'classic' });
    expect((await themeOf(p)).accent.toLowerCase()).toBe('#ef4444');
  } finally {
    await signIn(p);
    await p.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { appearance: { appTheme: 'server', accent: '' } } });
    await p.context().close();
  }
});

test('Space keeps its galaxy behind the login', async ({ browser }) => {
  const p = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
  await p.goto('/');
  await expect(p.getByLabel('Benutzername')).toBeVisible();
  await expect.poll(() => themeOf(p)).toMatchObject({ theme: 'space', graph: 'galaxy' });
  await expect(p.getByRole('button', { name: /Zoom-Ansicht|Vollansicht/ })).toBeVisible();
  await p.context().close();
});
