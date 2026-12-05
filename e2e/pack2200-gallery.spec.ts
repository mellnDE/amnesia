import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.20 extra 3 "Meine Apps": pinning a view card from an answer, the gallery (tile, search, open with its own state,
 * rename, pin), the start page widget with the same state, deleting (the widget shows a hint) and a chat that goes
 * while its app stays. Phone width works. Admin and personal settings it changes are set back at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const CONNECTION = "Mock Galerie";
let page: Page;
let before: { settings: Record<string, any>; ai: Record<string, unknown>; widgets: unknown[]; chats: Set<string>; apps: Set<string> } | null = null;
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: async (url: string, data: unknown) => (await page.request.put(`/api/v1${url}`, { headers: CSRF, data })).json(),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "de-DE" });
  const p = await ctx.newPage();
  await p.goto("/");
  await p.getByLabel(/^(Benutzername|Username)$/).fill(admin.username);
  await p.getByLabel(/^(Passwort|Password)$/).fill(admin.password);
  await p.getByRole("button", { name: /^(Anmelden|Sign in)$/ }).click();
  await expect(p.getByRole("heading", { name: /^(Meine Vaults|My vaults)$/ }).or(p.getByRole("tree"))).toBeVisible();
  return p;
}

async function askNew(text: string) {
  await page.goto("/#/ai");
  const input = page.getByRole("textbox", { name: "Nachricht an die KI" });
  await input.fill(text);
  await input.press("Enter");
}

const myApps = async () => ((await api.get("/ai/apps")).apps ?? []) as { id: string; title: string; state: Record<string, unknown> | null; pinned: boolean; origin: unknown }[];
const newApps = async () => (await myApps()).filter((a) => !before!.apps.has(a.id));

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired) await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  const s = (await api.get("/auth/me/settings")).settings;
  before = {
    settings: (await api.get("/admin/ai")).settings,
    ai: s.ai,
    widgets: s.home.widgets,
    chats: new Set(((await api.get("/ai/chats")).chats ?? []).map((c: { id: string }) => c.id)),
    apps: new Set((await myApps()).map((a) => a.id)),
  };
  const base = new URL("/api/v1/_test", page.url()).href;
  const conn = (await api.post("/admin/ai/connections", { name: CONNECTION, type: "openai", baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === "mock-model" ? { isDefault: true } : {}) });
  await api.put("/admin/ai/settings", { enabled: true, rateLimitPerMinute: 600, followUps: false, tools: { uiEnabled: true, appsEnabled: true } });
  await api.patch("/auth/me/settings", { ai: { think: false, webSearch: false, vaultKnowledge: false, toolsUi: true, toolsApps: true }, home: { enabled: true } });
  await page.reload();
});

test.afterAll(async () => {
  if (!page || !before) return;
  for (const a of await newApps()) await api.del(`/ai/apps/${a.id}`);
  for (const c of ((await api.get("/ai/chats")).chats ?? []) as { id: string }[]) if (!before.chats.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  const st = before.settings;
  await api.put("/admin/ai/settings", { enabled: st.enabled, rateLimitPerMinute: st.rateLimitPerMinute, followUps: st.followUps, tools: { uiEnabled: st.tools.uiEnabled ?? true, appsEnabled: st.tools.appsEnabled ?? true } });
  for (const c of ((await api.get("/admin/ai")).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(`/admin/ai/connections/${c.id}`);
  await api.patch("/auth/me/settings", { ai: before.ai, home: { widgets: before.widgets } });
});

test("a view is pinned from the chat with its state and opens in the gallery", async () => {
  await askNew("zeig-ansicht bitte");
  const card = page.locator(".iu-card[data-block]");
  await expect(card.locator(".iu-title")).toHaveText("Testrechner");
  await card.locator('input[type="range"]').fill("5");
  await expect(card.locator(".iu-metric b")).toHaveText("25");
  await card.getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "In „Meine Apps“ anheften" }).click();
  await expect(page.getByText("In „Meine Apps“ angeheftet")).toBeVisible();
  await expect.poll(async () => (await newApps()).length).toBe(1);
  const [app] = await newApps();
  expect(app).toMatchObject({ title: "Testrechner", state: { a: 5 } });
  expect(app.origin).not.toBeNull();

  // "Öffnen" in the toast: the large view with the kept state.
  await page.getByRole("button", { name: "Öffnen" }).click();
  await expect(page).toHaveURL(new RegExp(`#/ai/apps/${app.id}$`));
  const big = page.locator(".ai-app-card");
  await expect(big.locator(".iu-title")).toHaveText("Testrechner");
  await expect(big.locator(".iu-metric b")).toHaveText("25");
  // Its own state: changed here, saved for the app (debounced), the chat's card keeps 5.
  await big.locator('input[type="range"]').fill("3");
  await expect(big.locator(".iu-metric b")).toHaveText("9");
  await expect.poll(async () => (await newApps())[0].state).toEqual({ a: 3 });
});

test("the gallery lists, searches, renames and pins", async () => {
  await page.goto("/#/ai");
  await page.locator(".ai-sidebar").getByRole("button", { name: "Meine Apps" }).click();
  await expect(page).toHaveURL(/#\/ai\/apps$/);
  await expect(page.getByRole("heading", { name: /Meine Apps/ })).toBeVisible();
  const tile = page.locator(".ai-app-tile", { hasText: "Testrechner" });
  await expect(tile).toBeVisible();
  await expect(tile).toContainText("Karte");
  await page.getByRole("searchbox", { name: "Apps durchsuchen" }).fill("gibtsnicht");
  await expect(page.getByText("Keine Apps gefunden.")).toBeVisible();
  await page.getByRole("searchbox", { name: "Apps durchsuchen" }).fill("testrech");
  await expect(tile).toBeVisible();

  await tile.getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "Umbenennen" }).click();
  const field = page.getByRole("dialog").getByRole("textbox");
  await field.fill("Quadratrechner");
  await field.press("Enter");
  // The search still says "testrech": clear it to see the renamed app.
  await page.getByRole("searchbox", { name: "Apps durchsuchen" }).fill("");
  await expect(page.locator(".ai-app-tile", { hasText: "Quadratrechner" })).toBeVisible();

  const renamed = page.locator(".ai-app-tile", { hasText: "Quadratrechner" });
  await renamed.getByRole("button", { name: "Anheften" }).click();
  await expect(renamed.getByRole("button", { name: "Lösen" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await newApps())[0].pinned).toBe(true);
});

test("the app goes on the start page with the same state", async () => {
  await page.goto("/#/ai/apps");
  const tile = page.locator(".ai-app-tile", { hasText: "Quadratrechner" });
  await tile.getByRole("button", { name: "Auf die Startseite" }).click();
  await expect(page.getByText("Auf die Startseite gelegt")).toBeVisible();
  await expect(tile.getByRole("button", { name: "Von der Startseite nehmen" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => JSON.stringify((await api.get("/auth/me/settings")).settings.home.widgets)).toContain('"type":"aiApp"');

  await page.goto("/#/");
  const widget = page.locator(".ai-app-widget");
  await expect(widget.getByRole("button", { name: /Quadratrechner/ })).toBeVisible();
  await expect(widget.locator(".iu-metric b")).toHaveText("9");
  await widget.locator('input[type="range"]').fill("4");
  await expect(widget.locator(".iu-metric b")).toHaveText("16");
  await expect.poll(async () => (await newApps())[0].state).toEqual({ a: 4 });
  // The title leads to the large view.
  await widget.getByRole("button", { name: /Quadratrechner/ }).click();
  await expect(page.locator(".ai-app-card .iu-metric b")).toHaveText("16");
});

test("the app outlives its chat; deleting it leaves a hint on the start page", async () => {
  const [app] = await newApps();
  // Its own chat (the chat list leaves out temporary chats, which earlier specs may leave switched on).
  expect((await api.del(`/ai/chats/${app.origin.chatId}`)).status()).toBe(200);
  // The page may already show this app: load it fresh.
  await page.goto(`/#/ai/apps/${app.id}`);
  await page.reload();
  await expect(page.getByText("Der Chat dieser App wurde gelöscht.")).toBeVisible();
  await expect(page.locator(".ai-app-card").getByRole("button", { name: "Zum Chat" })).toHaveCount(0);

  // Removed behind the gallery's back (another device): the widget says so.
  await api.del(`/ai/apps/${app.id}`);
  await page.goto("/#/");
  await expect(page.getByText("App nicht mehr vorhanden")).toBeVisible();
  await api.patch("/auth/me/settings", { home: { widgets: before!.widgets } });
});

test("deleting from the gallery asks, is red and takes the widget along; phones work", async () => {
  await askNew("zeig-ansicht bitte");
  const card = page.locator(".iu-card[data-block]");
  await expect(card.locator(".iu-title")).toHaveText("Testrechner");
  await card.getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "In „Meine Apps“ anheften" }).click();
  await expect.poll(async () => (await newApps()).length).toBe(1);

  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto("/#/ai/apps");
  // Loaded at phone width (the sidebar of the desktop would otherwise still lie over the page as a drawer).
  await page.reload();
  const tile = page.locator(".ai-app-tile", { hasText: "Testrechner" });
  await expect(tile).toBeVisible();
  // No horizontal scrolling at phone width.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await tile.getByRole("button", { name: "Auf die Startseite" }).click();
  await tile.getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "Löschen" }).click();
  const ok = page.getByRole("dialog").getByRole("button", { name: "Löschen" });
  await expect(ok).toHaveClass(/danger/);
  await ok.click();
  await expect(page.getByText("Noch keine Apps.").or(page.locator(".ai-app-tile", { hasText: "Testrechner" }))).toBeVisible();
  await expect.poll(async () => (await newApps()).length).toBe(0);
  await expect.poll(async () => JSON.stringify((await api.get("/auth/me/settings")).settings.home.widgets)).not.toContain('"type":"aiApp"');
  await page.setViewportSize({ width: 1280, height: 860 });
});

test("the same entry unpins a pinned block; a second pin never makes a copy", async () => {
  await askNew("zeig-ansicht bitte");
  const card = page.locator(".iu-card[data-block]");
  await expect(card.locator(".iu-title")).toHaveText("Testrechner");
  const more = card.getByRole("button", { name: "Weitere Aktionen" });
  await more.click();
  await page.getByRole("menuitem", { name: "In „Meine Apps“ anheften" }).click();
  await expect.poll(async () => (await newApps()).length).toBe(1);
  // The menu opens under its button, right-aligned to it.
  await more.click();
  const box = (await more.boundingBox())!;
  const menu = (await page.locator(".context-menu").boundingBox())!;
  expect(Math.abs(menu.x + menu.width - (box.x + box.width))).toBeLessThan(2);
  expect(menu.y).toBeGreaterThan(box.y + box.height - 1);
  await page.getByRole("menuitem", { name: "Aus „Meine Apps“ entfernen" }).click();
  await expect(page.getByText("Aus „Meine Apps“ entfernt")).toBeVisible();
  await expect.poll(async () => (await newApps()).length).toBe(0);
  await more.click();
  await expect(page.getByRole("menuitem", { name: "In „Meine Apps“ anheften" })).toBeVisible();
  await page.keyboard.press("Escape");
});
