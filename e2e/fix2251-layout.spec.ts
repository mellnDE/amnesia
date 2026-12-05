import { expect, test, type Browser, type Locator, type Page } from './pw';
import { openAppSettings } from './open-settings';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.25.1, Paket B – layout while data loads and the dialog widths:
 * - nothing jumps when data arrives late: answers are held back (`hold`) and the position of a block below the loading
 *   part is compared before and after (Benutzer bearbeiten, Konto, Einstellungen › Ask AI, Startseite), plus the
 *   layout-shift entries of the browser (largest movement of an element in px);
 * - placeholders instead of a wrong empty state ("Noch keine Gruppen.", "Noch keine Chats") or a blank tab;
 * - dialog width steps (sm/md/lg/xl) and full width on a phone; skeletons stand still with reduced motion.
 */

const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
const CONNECTION = 'Mock Layout 2251';
/** A test user of this spec only (test values for the local E2E server). */
const guest = { username: 'fix2251-gast', password: 'fix2251-gast-test-pass' };
test.describe.configure({ mode: 'serial' });

let page: Page;
let guestId = '';
let before: { ai: Record<string, unknown>; widgets: unknown[]; memory: boolean; enabled: boolean } | null = null;

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: async (url: string, data: unknown) => (await page.request.put(`/api/v1${url}`, { headers: CSRF, data })).json(),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

type Opts = { width?: number; height?: number; reducedMotion?: 'reduce' | 'no-preference' };
async function login(browser: Browser, o: Opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: o.width ?? 1280, height: o.height ?? 860 }, locale: 'de-DE', reducedMotion: o.reducedMotion });
  const p = await ctx.newPage();
  // The largest movement of an element (px) per layout shift since the last reset (`window.__shifts`).
  await p.addInitScript(() => {
    const w = window as unknown as { __shifts: number[]; __moves: { d: number; what: string }[] };
    w.__shifts = [];
    // Nachtrag BV-06: every moved element with its largest movement in either direction (columns move sideways).
    w.__moves = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as { sources?: { node?: Node; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }[] }[]) {
        const sources = (e.sources ?? []).filter((s) => s.previousRect.height && s.currentRect.height);
        w.__shifts.push(Math.max(0, ...sources.map((s) => Math.abs(s.currentRect.top - s.previousRect.top))));
        for (const s of sources) {
          const el = s.node instanceof Element ? s.node : s.node?.parentElement;
          const d = Math.max(Math.abs(s.currentRect.top - s.previousRect.top), Math.abs(s.currentRect.left - s.previousRect.left));
          // A new tab moves the tab bar's "+" (the result of opening a note, not of loading): left out.
          if (d > 1 && !el?.closest('.tabbar')) w.__moves.push({ d: Math.round(d), what: `${el?.tagName.toLowerCase()}.${String(el?.className ?? '').split(' ')[0]} ${(el?.textContent ?? '').trim().slice(0, 30)}` });
        }
      }
    }).observe({ type: 'layout-shift' });
  });
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

/** Holds back the answers of matching GET requests until `release()`. */
async function hold(p: Page, path: RegExp) {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const matcher = (url: URL) => path.test(url.pathname);
  await p.route(matcher, async (route) => {
    if (route.request().method() === 'GET') await gate;
    await route.continue().catch(() => undefined);
  });
  return {
    release: async () => {
      open();
      await p.unroute(matcher);
    },
  };
}

const top = (l: Locator) => l.evaluate((e) => Math.round(e.getBoundingClientRect().top));
/** Waits for the finite animations (the dialog's "pop" scales it: positions measured during it are off). */
const settled = (p: Page) => p.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => undefined))));
const width = async (l: Locator) => {
  await settled(l.page());
  return Math.round((await l.boundingBox())!.width);
};
const resetShifts = (p: Page) => p.evaluate(() => ((window as unknown as { __shifts: number[] }).__shifts = []));
const maxShift = (p: Page) => p.evaluate(() => Math.max(0, ...(window as unknown as { __shifts: number[] }).__shifts));
type Move = { d: number; what: string };
const resetMoves = (p: Page) => p.evaluate(() => ((window as unknown as { __moves: Move[] }).__moves = []));
/** Elements that moved by more than 1 px (up/down or sideways) since `resetMoves`, outside the tab bar. */
const moves = (p: Page) => p.evaluate(() => (window as unknown as { __moves: Move[] }).__moves);
/** Every GET of the API answers `ms` later (like a slow server); returns the undo. */
async function slowApi(p: Page, ms = 600) {
  const matcher = (u: URL) => u.pathname.startsWith('/api/');
  await p.route(matcher, async (route) => {
    if (route.request().method() === 'GET') await new Promise((r) => setTimeout(r, ms));
    await route.continue().catch(() => undefined);
  });
  return () => p.unroute(matcher);
}
/** Goes to `hash` in the app (no reload) or reloads there, and waits until all late answers are in. */
async function visit(p: Page, hash: string, how: 'hash' | 'reload') {
  if (how === 'reload') {
    await p.evaluate((h) => (location.hash = h), hash);
    await p.waitForTimeout(1500);
    await resetMoves(p);
    await p.reload();
  } else {
    await resetMoves(p);
    await p.evaluate((h) => (location.hash = h), hash);
  }
  await p.waitForTimeout(3500);
}


test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  const ai = (await api.get('/admin/ai')).settings;
  const me = (await api.get('/auth/me/settings')).settings;
  before = { ai: me.ai, widgets: me.home.widgets, memory: ai.memory, enabled: ai.enabled };
  await api.put('/admin/ai/settings', { enabled: true, memory: true });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: CONNECTION, type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true });
  const existing = ((await api.get('/admin/users')).users ?? []).find((u: { username: string }) => u.username === guest.username);
  guestId = existing?.id ?? (await api.post('/admin/users', { username: guest.username, displayName: 'Gast 2251', password: guest.password })).user.id;
});

/** Data of the Nachtrag BV-06/07/09 (made in its first test, removed in afterAll). */
const late = { vault: '', folder: '', chat: '', spotlight: null as boolean | null };

test.afterAll(async () => {
  if (!page || !before) return;
  if (late.vault) await api.del(`/vaults/${late.vault}`);
  if (late.folder) await api.del(`/ai/folders/${late.folder}`);
  if (late.chat) await api.del(`/ai/chats/${late.chat}`);
  if (late.spotlight !== null) await api.patch('/auth/me/settings', { spotlight: { searchChats: late.spotlight } });
  if (guestId) await api.del(`/admin/users/${guestId}`);
  for (const c of ((await api.get('/admin/ai')).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(`/admin/ai/connections/${c.id}`);
  await api.put('/admin/ai/settings', { enabled: before.enabled, memory: before.memory });
  await api.patch('/auth/me/settings', { ai: before.ai, home: { widgets: before.widgets } });
  await page.context().close();
});

test('Benutzer bearbeiten: groups, sources and the KI part load late without moving anything', async () => {
  await page.goto('/#/admin');
  const row = page.locator('tr', { hasText: `@${guest.username}` });
  await expect(row).toBeVisible();
  const access = await hold(page, /\/admin\/users\/[^/]+\/access$/);
  await resetShifts(page);
  await row.click();
  const dialog = page.getByRole('dialog', { name: 'Benutzer bearbeiten' });
  await expect(dialog).toBeVisible();
  // While loading: chips, a line under each right and the KI box hold their place.
  await expect(dialog.locator('.ud-groups .skel-chips')).toBeVisible();
  await expect(dialog.getByText('In keiner Gruppe.')).toHaveCount(0);
  const rights = dialog.getByRole('heading', { name: 'Rechte', exact: true });
  const last = dialog.locator('.setting-item', { hasText: 'Eigene MCP-Server verbinden' });
  const ki = dialog.getByRole('heading', { name: 'KI', exact: true });
  await settled(page);
  const [r0, l0, k0] = [await top(rights), await top(last), await top(ki)];
  await access.release();
  await expect(dialog.locator('.ud-chip', { hasText: 'Standard' })).toBeVisible();
  await expect(dialog.locator('.eff-ai')).toBeVisible();
  expect(Math.abs((await top(rights)) - r0)).toBeLessThanOrEqual(1);
  expect(Math.abs((await top(last)) - l0)).toBeLessThanOrEqual(1);
  expect(Math.abs((await top(ki)) - k0)).toBeLessThanOrEqual(1);
  expect(await maxShift(page)).toBeLessThanOrEqual(1);
  // Width step "lg" like the other forms with many settings.
  expect(await width(dialog)).toBe(860);
  await dialog.getByRole('button', { name: 'Fertig' }).click();
});

test('Administration: placeholders instead of a wrong empty state or a blank tab', async () => {
  await page.goto('/#/admin');
  await expect(page.getByRole('tab', { name: 'Gruppen' })).toBeVisible();

  const groups = await hold(page, /\/admin\/groups$/);
  await page.getByRole('tab', { name: 'Gruppen' }).click();
  await expect(page.locator('.groups-skel')).toBeVisible();
  await expect(page.getByText('Noch keine Gruppen.')).toHaveCount(0);
  await groups.release();
  await expect(page.locator('.group-item', { hasText: 'Standard' })).toBeVisible();
  await expect(page.locator('.groups-skel')).toHaveCount(0);

  const server = await hold(page, /\/admin\/settings$/);
  await page.getByRole('tab', { name: 'Server' }).click();
  await expect(page.locator('.settings-page-skeleton')).toBeVisible();
  await server.release();
  await expect(page.locator('.settings-page-skeleton')).toHaveCount(0);

  const ai = await hold(page, /\/admin\/ai$/);
  await page.getByRole('tab', { name: 'Ask AI' }).click();
  // The page list is there at once, the settings as placeholders.
  await expect(page.locator('.admin-ai-layout .settings-nav')).toBeVisible();
  await expect(page.locator('.admin-ai-layout .settings-page-skeleton')).toBeVisible();
  await ai.release();
  await expect(page.getByRole('switch', { name: 'Ask AI aktivieren' })).toBeVisible();

  const audit = await hold(page, /\/admin\/audit$/);
  await page.getByRole('tab', { name: 'Protokoll' }).click();
  await expect(page.locator('.pl-table .skel-tr').first()).toBeVisible();
  // The retention line waits for the list (it showed below the empty table and jumped away).
  await expect(page.locator('.pl-retention')).toHaveCount(0);
  await audit.release();
  await expect(page.locator('.pl-table .skel-tr')).toHaveCount(0);
  await expect(page.locator('.pl-retention')).toBeVisible();
});

test('Einstellungen › Ask AI: no half page while the config loads, the list keeps its rows', async ({ browser }) => {
  // A fresh tab that has not seen the config yet.
  const p = await login(browser);
  const config = await hold(p, /\/ai\/config$/);
  await p.reload();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await openAppSettings(p);
  const nav = p.locator('.settings-nav');
  await nav.getByRole('button', { name: 'Ask AI', exact: true }).click();
  const content = p.locator('.settings-content');
  // Placeholders, not the page without its config-dependent rows (they popped in and pushed the rest down).
  await expect(content.locator('.settings-page-skeleton')).toBeVisible();
  await expect(content.getByText('Standardmodell')).toHaveCount(0);
  await expect(nav.locator('.settings-nav-item.is-pending')).toHaveCount(1);
  const galaxy = nav.getByRole('button', { name: 'Graph-Ansicht' });
  await settled(p);
  const g0 = await top(galaxy);
  await resetShifts(p);
  await config.release();
  await expect(content.getByText('Standardmodell')).toBeVisible();
  await expect(nav.getByRole('button', { name: 'Gedächtnis' })).toBeVisible();
  await expect(nav.locator('.settings-nav-item.is-pending')).toHaveCount(0);
  expect(Math.abs((await top(galaxy)) - g0)).toBeLessThanOrEqual(1);
  expect(await maxShift(p)).toBeLessThanOrEqual(1);
  // Width step "xl" of the settings.
  expect(await width(p.getByRole('dialog', { name: 'Einstellungen' }))).toBe(1020);
  // A second open already knows the config: the page is there from the first frame.
  await p.getByRole('button', { name: 'Fertig' }).click();
  await openAppSettings(p);
  await nav.getByRole('button', { name: 'Werkzeuge & Skills' }).click();
  await expect(content.locator('.settings-page-skeleton')).toHaveCount(0);
  await expect(content.getByRole('heading', { name: 'Freigaben für Werkzeuge' })).toBeVisible();
  await p.context().close();
});

test('Konto: groups and the KI part load late without moving anything; sessions read while it opens', async () => {
  await page.goto('/#/');
  const access = await hold(page, /\/auth\/me\/access$/);
  // 2.33: the account button of the app bar opens the account/system menu first.
  await page.getByRole('button', { name: 'Konto' }).first().click();
  await page.getByRole('menuitem', { name: 'Konto & Profil' }).click();
  const dialog = page.getByRole('dialog', { name: 'Konto' });
  await expect(dialog).toBeVisible();
  const rights = dialog.locator('.setting-item', { hasText: 'Rechte' });
  const logout = dialog.getByRole('button', { name: 'Abmelden' });
  await expect(rights.locator('.skel-bar')).toBeVisible();
  await settled(page);
  const [r0, o0] = [await top(rights.locator('.badge-row')), await top(logout)];
  await resetShifts(page);
  await access.release();
  await expect(rights.locator('.setting-desc')).toHaveText(/Gruppen: |In keiner Gruppe\./);
  await expect(dialog.locator('.eff-ai')).toBeVisible();
  expect(Math.abs((await top(rights.locator('.badge-row'))) - r0)).toBeLessThanOrEqual(1);
  expect(Math.abs((await top(logout)) - o0)).toBeLessThanOrEqual(1);
  expect(await maxShift(page)).toBeLessThanOrEqual(1);
  expect(await width(dialog)).toBe(860);

  // The sessions are read while the dialog opens (2.25.2, Prüfbericht P6-b): „Geräte“ shows them at once, the
  // dialog keeps its height.
  const before = (await dialog.boundingBox())!.height;
  await dialog.getByRole('tab', { name: 'Geräte' }).click();
  await expect(dialog.getByText('Dieses Gerät')).toBeVisible();
  await expect(dialog.locator('.account-sessions-skel')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Fertig' }).click();
  // Slow server: placeholder rows on the tab until the list comes.
  const sessions = await hold(page, /\/auth\/sessions$/);
  await page.getByRole('button', { name: 'Konto' }).first().click();
  await page.getByRole('menuitem', { name: 'Konto & Profil' }).click();
  await dialog.getByRole('tab', { name: 'Geräte' }).click();
  await expect(dialog.locator('.account-sessions-skel')).toBeVisible();
  await sessions.release();
  await expect(dialog.getByText('Dieses Gerät')).toBeVisible();
  await expect(dialog.locator('.account-sessions-skel')).toHaveCount(0);
  expect(before).toBeGreaterThan(0);
  await dialog.getByRole('button', { name: 'Fertig' }).click();
});

test('Startseite: „Zuletzt bearbeitet“ and „Weitermachen“ hold their height while loading', async ({ browser }) => {
  const widgets = (before!.widgets as { id: string }[]).filter((w) => w.id !== 'fix2251-recent' && w.id !== 'fix2251-continue');
  await api.patch('/auth/me/settings', {
    home: {
      widgets: [
        ...widgets,
        { id: 'fix2251-recent', type: 'recent', enabled: true, size: 'medium', stackWithPrev: false, groupWithPrev: false, config: { count: 3, mode: 'edited' } },
        { id: 'fix2251-continue', type: 'continue', enabled: true, size: 'medium', stackWithPrev: false, groupWithPrev: false, config: { mode: 'edited' } },
      ],
    },
  });
  const p = await login(browser);
  const recent = await hold(p, /\/auth\/me\/recent$/);
  await p.reload();
  const heading = p.getByRole('heading', { name: 'Meine Vaults' });
  await expect(heading).toBeVisible();
  await expect(p.locator('.widget-skel').first()).toBeVisible();
  await settled(p);
  const h0 = await top(heading);
  await recent.release();
  await expect(p.locator('.widget-skel')).toHaveCount(0);
  // Without edited notes both show one line ("Noch keine Notizen bearbeitet."): at most smaller, never pushed down.
  expect((await top(heading)) - h0).toBeLessThanOrEqual(1);
  await p.context().close();
});

test('KI-Seitenleiste: placeholder rows instead of „Noch keine Chats“ while the list loads', async ({ browser }) => {
  const p = await login(browser);
  await p.goto('/#/ai');
  await expect(p.getByRole('button', { name: 'Neuer Chat' }).first()).toBeVisible();
  const chats = await hold(p, /\/ai\/(config|chats)$/);
  await p.reload();
  await expect(p.locator('.ai-chats-skel')).toBeVisible();
  await expect(p.getByText('Noch keine Chats', { exact: true })).toHaveCount(0);
  await chats.release();
  await expect(p.locator('.ai-chats-skel')).toHaveCount(0);
  await p.context().close();
});

test('Dialog widths: steps on the desktop, full width on a phone', async ({ browser }) => {
  // Desktop: confirmations narrow (sm), the user dialog and the folder settings like the other forms (lg).
  await page.goto('/#/admin');
  await page.locator('tr', { hasText: `@${guest.username}` }).getByRole('button', { name: /Aktionen für/ }).click();
  await page.getByRole('menuitem', { name: 'Löschen' }).click();
  const confirmBox = page.getByRole('dialog', { name: 'Benutzer löschen?' });
  await expect(confirmBox).toBeVisible();
  expect(await width(confirmBox)).toBe(460);
  await confirmBox.getByRole('button', { name: 'Abbrechen' }).click();

  const folder = (await api.post('/ai/folders', { name: 'Ordner 2251' })).folder;
  try {
    await page.goto(`/#/ai/folder/${folder.id}`);
    await page.getByRole('button', { name: 'Ordner-Einstellungen' }).first().click();
    const settings = page.getByRole('dialog', { name: 'Ordner-Einstellungen: Ordner 2251' });
    await expect(settings).toBeVisible();
    expect(await width(settings)).toBe(860);
    await settings.getByRole('button', { name: 'Fertig' }).click();

    // Phone: every step as wide as the screen allows (8 px gutter), no horizontal scrolling.
    const phone = await login(browser, { width: 375, height: 812 });
    await phone.goto(`/#/ai/folder/${folder.id}`);
    await phone.getByRole('button', { name: 'Ordner-Einstellungen' }).first().click();
    const box = phone.getByRole('dialog', { name: 'Ordner-Einstellungen: Ordner 2251' });
    await expect(box).toBeVisible();
    expect(await width(box)).toBe(375 - 16);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await phone.context().close();
  } finally {
    await api.del(`/ai/folders/${folder.id}`);
  }
});

test('Skeletons: calm shimmer, standing still with reduced motion', async ({ browser }) => {
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    const p = await login(browser, { reducedMotion });
    await p.goto('/#/admin');
    await expect(p.getByRole('tab', { name: 'Gruppen' })).toBeVisible();
    const groups = await hold(p, /\/admin\/groups$/);
    await p.getByRole('tab', { name: 'Gruppen' }).click();
    const bar = p.locator('.groups-skel .skel-bar').first();
    await expect(bar).toBeVisible();
    const names = await bar.evaluate((e) => getComputedStyle(e).animationName);
    if (reducedMotion === 'reduce') expect(names).not.toContain('skel-shimmer');
    else expect(names).toContain('skel-shimmer');
    // Screen readers hear "Lädt …" once for the placeholder.
    await expect(p.locator('.groups-skel')).toHaveAttribute('aria-label', 'Lädt …');
    await groups.release();
    await p.context().close();
  }
});

// Gegenprüfung B (BV-03): a failed request ends the placeholders – no grey bars shimmering forever.
test('Placeholders go when the data does not come (500)', async ({ browser }) => {
  const p = await login(browser);
  const fail = (path: RegExp) => p.route((url) => path.test(url.pathname), (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"kaputt"}' }));
  await fail(/\/auth\/me\/access$/);
  await fail(/\/auth\/sessions$/);
  await fail(/\/admin\/(settings|vaults|invites|ai|users\/[^/]+\/access)$/);
  await p.getByRole('button', { name: 'Konto' }).first().click();
  await p.getByRole('menuitem', { name: 'Konto & Profil' }).click();
  const konto = p.getByRole('dialog', { name: 'Konto' });
  await expect(konto.getByRole('button', { name: 'Abmelden' })).toBeVisible();
  await expect(konto.locator('.skel')).toHaveCount(0);
  await konto.getByRole('tab', { name: 'Geräte' }).click();
  await expect(konto.locator('.account-sessions-skel')).toHaveCount(0);
  await konto.getByRole('button', { name: 'Fertig' }).click();

  await p.goto('/#/admin');
  await p.locator('tr', { hasText: `@${guest.username}` }).click();
  const user = p.getByRole('dialog', { name: 'Benutzer bearbeiten' });
  await expect(user.getByRole('heading', { name: 'Rechte', exact: true })).toBeVisible();
  await expect(user.locator('.skel')).toHaveCount(0);
  await user.getByRole('button', { name: 'Fertig' }).click();
  for (const tab of ['Alle Vaults', 'Einladungen', 'Server', 'Ask AI']) {
    await p.getByRole('tab', { name: tab }).click();
    await expect(p.getByText('Seite konnte nicht geladen werden').first()).toBeVisible();
    await expect(p.locator('main .skel')).toHaveCount(0);
  }
  await p.context().close();
});

// Gegenprüfung B (BV-01): signing out and in as someone else in the same tab shows nothing of the previous account.
test('Another account in the same tab sees no chats of the previous one', async ({ browser }) => {
  const p = await login(browser);
  const chat = (await (await p.request.post('/api/v1/ai/chats', { headers: CSRF, data: { title: 'Geheim 2251' } })).json()).chat;
  try {
    await p.goto('/#/ai');
    await expect(p.getByText('Geheim 2251').first()).toBeVisible();
    // Opens the settings once, so the Ask AI config is remembered too.
    await p.goto('/#/');
    await p.getByRole('button', { name: 'Konto' }).first().click();
    await p.getByRole('menuitem', { name: 'Konto & Profil' }).click();
    await p.getByRole('dialog', { name: 'Konto' }).getByRole('button', { name: 'Abmelden' }).click();
    await p.getByLabel('Benutzername').fill(guest.username);
    await p.getByLabel('Passwort').fill(guest.password);
    await p.evaluate(() => {
      const w = window as unknown as { __seen: number };
      w.__seen = 0;
      new MutationObserver(() => {
        if (document.body.innerText.includes('Geheim 2251')) w.__seen++;
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await p.getByRole('button', { name: 'Anmelden' }).click();
    await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
    await p.evaluate(() => (location.hash = '#/ai'));
    await expect(p.getByRole('button', { name: 'Neuer Chat' }).first()).toBeVisible();
    await p.waitForTimeout(500);
    expect(await p.evaluate(() => (window as unknown as { __seen: number }).__seen)).toBe(0);
  } finally {
    await api.del(`/ai/chats/${chat.id}`);
    await p.context().close();
  }
});

// Gegenprüfung B (BV-05): the context ring's place is kept until its numbers come; dictation beside it stays put.
test('Composer: the buttons beside the context ring do not move when its numbers arrive', async ({ browser }) => {
  const p = await login(browser);
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  await p.route((u) => u.pathname.endsWith('/ai/context'), async (route) => {
    await gate;
    await route.continue().catch(() => undefined);
  });
  await p.goto('/#/ai');
  await expect(p.locator('.ai-composer .ai-ctx-ring.is-pending')).toHaveCount(1);
  const mic = p.locator('.ai-composer .ai-mic');
  const x0 = (await mic.count()) ? await mic.evaluate((e) => Math.round(e.getBoundingClientRect().left)) : null;
  open();
  await expect(p.locator('.ai-composer .ai-ctx-ring.is-pending')).toHaveCount(0);
  if (x0 !== null) expect(Math.abs((await mic.evaluate((e) => Math.round(e.getBoundingClientRect().left))) - x0)).toBeLessThanOrEqual(1);
  await p.context().close();
});

/* ---------------- Nachtrag BV-06/07/09: further places that jumped while data loaded ---------------- */

test('Nachtrag BV-06: a slow server moves nothing on the AI pages, in the administration and in a note (1280 px)', async ({ browser }) => {
  test.setTimeout(180_000);
  // Test data: a vault with a note with properties and links, an AI folder and a chat with answers.
  late.vault = (await api.post('/vaults', { name: 'Layout 2251' })).vault.id;
  const notes: Record<string, string> = {
    'Reise.md': '---\ntags: [reise, kiel]\nstatus: offen\ndatum: 2026-11-07\n---\n# Reise nach Kiel\n\nDie Fähre ab Kiel fährt nach Oslo. [[Suppe]]\n\n## Packliste\n\nJacke #kiel\n',
    'Suppe.md': '# Kürbissuppe\n\nKürbis und Ingwer. Kiel [[Reise]] #kochen\n',
    'Kiel 1.md': '# Kiel 1\n\nNoch mehr über Kiel. [[Reise]]\n',
  };
  for (const [path, content] of Object.entries(notes)) await api.post(`/vaults/${late.vault}/files`, { path, type: 'file', content });
  late.folder = (await api.post('/ai/folders', { name: 'Ordner Layout 2251' })).folder.id;
  late.chat = (await api.post('/ai/chats', { title: 'Layout 2251 Kiel' })).chat.id;
  await page.request.post(`/api/v1/ai/chats/${late.chat}/messages`, { headers: CSRF, data: { parentId: null, content: 'Was weißt du über Kiel?' }, timeout: 60_000 }).then((r) => r.text());

  const p = await login(browser);
  await slowApi(p);
  const places: [string, string, 'hash' | 'reload'][] = [
    // BV-06e: the admin's note under the input came with the config and pushed the input 19 px up.
    ['chat', `#/ai/${late.chat}`, 'reload'],
    // BV-06c: the toolbar of a full library first, then the empty state; "Hochladen" came with the config.
    ['library', '#/ai/dateien', 'reload'],
    // BV-06f: the columns of Benutzer and Protokoll took other widths with the rows; the user filter grew.
    ['users', '#/admin', 'reload'],
    ['audit', '#/admin/protokoll', 'reload'],
    // BV-06b: inline title (+48 px), text and properties (+130 px), the right panel's sections (+126 px).
    ['note', `#/vault/${late.vault}/Reise.md`, 'hash'],
    ['note', `#/vault/${late.vault}/Reise.md`, 'reload'],
    // Found while at it: the graph's status line, the task view's switch.
    ['graph', `#/vault/${late.vault}/${encodeURIComponent(':graph')}`, 'reload'],
    ['tasks', `#/vault/${late.vault}/${encodeURIComponent(':tasks')}`, 'reload'],
  ];
  const found: string[] = [];
  for (const [name, hash, how] of places) {
    await p.evaluate(() => (location.hash = '#/'));
    await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
    await p.waitForTimeout(1500);
    await visit(p, hash, how);
    for (const m of await moves(p)) found.push(`${name} (${how}): ${m.d} px ${m.what}`);
  }
  expect(found).toEqual([]);
  // The note is all there, its editor visible.
  await expect(p.locator('.editor-host[data-loading]')).toHaveCount(0);
  await p.context().close();
});

test('Nachtrag BV-06: the reading view and the folder page on a phone stay put while loading', async ({ browser }) => {
  test.setTimeout(120_000);
  const p = await login(browser);
  // Reading view: the properties pushed the text 169 px down when the note's text came.
  await p.goto(`/#/vault/${late.vault}/Reise.md`);
  await p.getByRole('button', { name: 'Leseansicht' }).click();
  await expect(p.locator('.reading-view .markdown-body')).toContainText('Fähre');
  await slowApi(p);
  await visit(p, `#/vault/${late.vault}/Reise.md`, 'reload');
  await expect(p.locator('.reading-view .markdown-body')).toContainText('Fähre');
  expect(await moves(p)).toEqual([]);
  await p.getByRole('button', { name: 'Bearbeiten' }).click();
  await p.context().close();

  // BV-06d: on a phone the knowledge card's line came with the list and moved the input and the chats 34 px.
  const phone = await login(browser, { width: 375, height: 812 });
  await slowApi(phone);
  await visit(phone, `#/ai/folder/${late.folder}`, 'reload');
  await expect(phone.getByText('Notizen, Ordner und Dateien, die jeder Chat in diesem Ordner kennt.')).toBeVisible();
  expect(await moves(phone)).toEqual([]);
  // The file library on a phone (34 px: "Hochladen" took its own row).
  await visit(phone, '#/ai/dateien', 'reload');
  await expect(phone.getByText('Noch keine Dateien.').or(phone.locator('.ai-lib-bar'))).toBeVisible();
  expect(await moves(phone)).toEqual([]);
  await phone.context().close();
});

test('Nachtrag BV-06a: in Spotlight the chats wait for the text passages above them', async ({ browser }) => {
  late.spotlight = (await api.get('/auth/me/settings')).settings.spotlight.searchChats;
  await api.patch('/auth/me/settings', { spotlight: { searchChats: true } });
  const p = await login(browser);
  const texts = await hold(p, /\/vaults\/search$/);
  await p.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+K' : 'Control+Shift+K');
  const spotlight = p.locator('.spotlight');
  await spotlight.getByRole('combobox', { name: 'Vaults durchsuchen' }).fill('Kiel');
  // The chats are found already, the passages not yet: no "KI-Chats" that the passages would push down (168 px).
  await expect.poll(() => p.evaluate(() => performance.getEntriesByType('resource').some((e) => e.name.includes('/ai/search')))).toBe(true);
  await p.waitForTimeout(800);
  await expect(spotlight.getByRole('heading', { name: 'KI-Chats' })).toHaveCount(0);
  await expect(spotlight.getByText('Suche …')).toBeVisible();
  await resetMoves(p);
  await texts.release();
  await expect(spotlight.getByRole('listbox', { name: 'Layout 2251' })).toBeVisible();
  await expect(spotlight.getByRole('heading', { name: 'KI-Chats' })).toBeVisible();
  await expect(spotlight.getByRole('listbox', { name: 'KI-Chats' })).toContainText('Layout 2251 Kiel');
  await p.waitForTimeout(300);
  expect(await moves(p)).toEqual([]);
  await p.context().close();
});

test('Nachtrag BV-06b: the right panel builds from top to bottom – nothing below the links jumps when they come', async ({ browser }) => {
  const p = await login(browser);
  const links = await hold(p, /\/vaults\/[^/]+\/links$/);
  await p.goto(`/#/vault/${late.vault}/Reise.md`);
  const panel = p.locator('.sidebar-body[aria-labelledby="right-tab-details"]');
  await expect(panel).toBeVisible();
  await expect(p.locator('.cm-content')).toContainText('Fähre');
  // Outline and tags are known from the text, "Alle Tags" and the statistics come after 0.5/1.5 s – all wait below the
  // place of the backlinks.
  await p.waitForTimeout(2500);
  await expect(panel.getByRole('heading', { name: 'Online (1)' })).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Gliederung' })).toHaveCount(0);
  await expect(panel.getByRole('heading', { name: 'Alle Tags' })).toHaveCount(0);
  await resetMoves(p);
  await links.release();
  await expect(panel.getByRole('heading', { name: /Backlinks/ })).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Gliederung' })).toBeVisible();
  await p.waitForTimeout(2500);
  expect(await moves(p)).toEqual([]);
  await p.context().close();
});

test('Restbefund rechtes Panel: switching notes on a slow server – the old sections stay until the new ones come all at once, nothing moves', async ({ browser }) => {
  test.setTimeout(90_000);
  const p = await login(browser);
  await p.goto(`/#/vault/${late.vault}/Reise.md`);
  const panel = p.locator('.sidebar-body[aria-labelledby="right-tab-details"]');
  await expect(panel.getByRole('heading', { name: 'Backlinks (2)' })).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Alle Tags' })).toBeVisible();
  await p.waitForTimeout(2000);
  await slowApi(p, 900);
  const outline = () => panel.locator('.outline-item').allTextContents();
  for (const [note, backlinks, heading] of [
    ['Suppe.md', 'Backlinks (1)', 'Kürbissuppe'],
    ['Kiel 1.md', 'Backlinks (0)', 'Kiel 1'],
    ['Reise.md', 'Backlinks (2)', 'Packliste'],
  ] as const) {
    const before = await outline();
    await resetMoves(p);
    await p.evaluate((h) => (location.hash = h), `#/vault/${late.vault}/${encodeURIComponent(note)}`);
    // Meanwhile the previous note's sections (not the new outline under the old links), not clickable.
    await expect(panel.locator('.right-note[aria-busy="true"]')).toHaveCount(1);
    expect(await outline()).toEqual(before);
    await expect(p.locator('.cm-content')).toContainText(heading === 'Packliste' ? 'Fähre' : heading);
    await expect(panel.getByRole('heading', { name: backlinks })).toBeVisible();
    expect(await outline()).toContain(heading);
    await expect(panel.locator('.right-note[aria-busy="true"]')).toHaveCount(0);
    await expect(panel.getByRole('heading', { name: 'Alle Tags' })).toBeVisible();
    await p.waitForTimeout(2500);
    expect(await moves(p)).toEqual([]);
  }
  await p.context().close();
});

test('Nachtrag BV-07/BV-09: Verbindungen at 320 px without sideways scrolling; „Eigenschaften“ never breaks inside the word', async ({ browser }) => {
  const narrow = await login(browser, { width: 320, height: 700 });
  await narrow.goto('/#/admin/ki/verbindungen');
  await expect(narrow.locator('.ai-connection', { hasText: CONNECTION })).toBeVisible();
  expect(await narrow.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await narrow.context().close();

  // A narrow note: the Ask AI panel open beside it (and the right panel).
  const p = await login(browser);
  await p.goto(`/#/vault/${late.vault}/Reise.md`);
  const toggle = p.locator('.cm-content .properties-toggle');
  await expect(toggle).toBeVisible();
  await p.getByRole('button', { name: 'Ask AI' }).first().click();
  await expect(p.locator('.ai-vault-panel')).toBeVisible();
  await settled(p);
  const box = (await toggle.boundingBox())!;
  // One line of 12 px text (a broken word is two lines, ~36 px).
  expect(box.height).toBeLessThan(26);
  expect(await toggle.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  await p.context().close();
});
