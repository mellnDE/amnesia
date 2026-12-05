import { expect, test, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.20 road routes: a view's map with `route: true` follows the roads when the admin set up a routing server
 * (here the fake OSRM of the mock, /_test/osrm), shows distance and time, falls back to the straight line with a small
 * "Luftlinie" when the server fails, and `route: "line"` never asks. The mock answers "zeig-route" with three stops.
 * Settings it changes are set back at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const CONNECTION = "Mock Routen";
let page: Page;
let before: { settings: Record<string, any>; ai: Record<string, unknown>; chats: Set<string> } | null = null;
let base = "";
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: async (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function askNew(text: string) {
  await page.goto("/#/ai");
  await page.reload();
  const input = page.getByRole("textbox", { name: "Nachricht an die KI" });
  await input.fill(text);
  await input.press("Enter");
}

/** Number of points of the drawn route line (Leaflet's SVG path: one M, then L per point). */
async function linePoints() {
  const d = (await page.locator("path.iu-map-route").getAttribute("d")) ?? "";
  return (d.match(/[ML]/g) ?? []).length;
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired) await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "de-DE" });
  page = await ctx.newPage();
  await page.goto("/");
  await page.getByLabel(/^(Benutzername|Username)$/).fill(admin.username);
  await page.getByLabel(/^(Passwort|Password)$/).fill(admin.password);
  await page.getByRole("button", { name: /^(Anmelden|Sign in)$/ }).click();
  await expect(page.getByRole("heading", { name: /^(Meine Vaults|My vaults)$/ }).or(page.getByRole("tree"))).toBeVisible();
  const s = (await api.get("/auth/me/settings")).settings;
  before = { settings: (await api.get("/admin/ai")).settings, ai: s.ai, chats: new Set(((await api.get("/ai/chats")).chats ?? []).map((c: { id: string }) => c.id)) };
  base = new URL("/api/v1/_test", page.url()).href;
  const conn = (await api.post("/admin/ai/connections", { name: CONNECTION, type: "openai", baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === "mock-model" ? { isDefault: true } : {}) });
  await api.put("/admin/ai/settings", { enabled: true, rateLimitPerMinute: 600, followUps: false, tools: { uiEnabled: true }, routing: { url: "", profile: "driving" } });
  await api.patch("/auth/me/settings", { ai: { think: false, webSearch: false, vaultKnowledge: false, toolsUi: true } });
});

test.afterAll(async () => {
  if (!page || !before) return;
  for (const c of ((await api.get("/ai/chats")).chats ?? []) as { id: string }[]) if (!before.chats.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  const st = before.settings;
  await api.put("/admin/ai/settings", { enabled: st.enabled, rateLimitPerMinute: st.rateLimitPerMinute, followUps: st.followUps, tools: { uiEnabled: st.tools.uiEnabled ?? true }, routing: st.routing ?? { url: "", profile: "driving" } });
  for (const c of ((await api.get("/admin/ai")).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(`/admin/ai/connections/${c.id}`);
  await api.patch("/auth/me/settings", { ai: before.ai });
  await page.context().close();
});

test("admin: routing server field with privacy hint, only http(s), profile once set", async () => {
  await page.goto("/#/admin/ki/werkzeuge");
  const field = page.getByLabel("Routen-Server für Karten");
  await expect(field).toBeVisible();
  await expect(page.getByText("Datenschutz: Die Koordinaten der Stopps gehen an diesen Server.")).toBeVisible();
  await expect(page.getByLabel("Fortbewegung für Routen")).toHaveCount(0);
  // Not http(s): not saved, the field falls back.
  await field.fill("file:///etc/passwd");
  await field.blur();
  await expect(field).toHaveValue("");
  await field.fill(`${base}/osrm`);
  await field.blur();
  await expect.poll(async () => (await api.get("/admin/ai")).settings.routing.url).toBe(`${base}/osrm`);
  await expect(page.getByLabel("Fortbewegung für Routen")).toBeVisible();
  await page.getByLabel("Fortbewegung für Routen").selectOption("cycling");
  await expect.poll(async () => (await api.get("/admin/ai")).settings.routing.profile).toBe("cycling");
  await api.put("/admin/ai/settings", { routing: { profile: "driving" } });
});

test("a route follows the roads: road line, numbered stops, distance and time", async () => {
  const asked: string[] = [];
  page.on("request", (r) => r.url().includes("/api/v1/ai/route") && asked.push(r.postData() ?? ""));
  await askNew("zeig-route");
  const card = page.locator(".iu-card[data-block]");
  await expect(card.locator(".iu-title")).toHaveText("Ausflug");
  await expect(card.locator(".iu-map-num")).toHaveCount(3);
  await expect(card.locator(".iu-map-info")).toHaveText(/^\d+(,\d)? km · (\d+ h )?\d+ min$/);
  await expect(card.locator("path.iu-map-route")).not.toHaveClass(/is-pending/);
  // The mock's road line has 20 points per leg, the straight line 3.
  await expect.poll(linePoints).toBeGreaterThan(10);
  expect(asked.length).toBe(1);
  expect(JSON.parse(asked[0]).points).toEqual([
    [52.52, 13.405],
    [52.39, 13.065],
    [52.41, 12.55],
  ]);
  await expect(card.locator(".iu-map-info.is-muted")).toHaveCount(0);
});

test("the routing server fails: straight line with a small \"Luftlinie\"", async () => {
  expect((await api.put("/admin/ai/settings", { routing: { url: `${base}/osrm-kaputt` } })).status()).toBe(200);
  await askNew("zeig-route");
  const card = page.locator(".iu-card[data-block]");
  await expect(card.locator(".iu-map-num")).toHaveCount(3);
  await expect(card.locator(".iu-map-info.is-muted")).toHaveText("Luftlinie");
  await expect(card.locator("path.iu-map-route")).not.toHaveClass(/is-pending/);
  expect(await linePoints()).toBe(3);
});

test("route \"line\" and routing off: always the straight line, no request", async () => {
  expect((await api.put("/admin/ai/settings", { routing: { url: `${base}/osrm` } })).status()).toBe(200);
  const asked: string[] = [];
  page.on("request", (r) => r.url().includes("/api/v1/ai/route") && asked.push(r.url()));
  await askNew("zeig-route luftlinie");
  const card = page.locator(".iu-card[data-block]");
  await expect(card.locator(".iu-map-num")).toHaveCount(3);
  await expect(card.locator("path.iu-map-route")).toBeVisible();
  expect(await linePoints()).toBe(3);
  await expect(card.locator(".iu-map-info")).toHaveCount(0);
  expect((await api.put("/admin/ai/settings", { routing: { url: "" } })).status()).toBe(200);
  await askNew("zeig-route");
  await expect(page.locator(".iu-card[data-block] .iu-map-num")).toHaveCount(3);
  expect(await linePoints()).toBe(3);
  await expect(page.locator(".iu-card[data-block] .iu-map-info")).toHaveCount(0);
  expect(asked).toEqual([]);
});
