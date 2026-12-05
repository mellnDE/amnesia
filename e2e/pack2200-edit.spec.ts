import { expect, test, type Browser, type Page } from "./pw";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.20 extras 4 and 6: "Bearbeiten lassen" makes a second version of a view (kept values stay, the bar switches back
 * and the choice survives a reload), and "Als HTML exportieren" downloads a standalone file that runs from disk
 * without the server (view: interactive; mini app: in its sandboxed frame). Admin and personal settings it changes are
 * set back at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const CONNECTION = "Mock Bearbeiten";
let page: Page;
let before: { settings: Record<string, any>; ai: Record<string, unknown>; chats: Set<string> } | null = null;
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: async (url: string, data: unknown) => (await page.request.put(`/api/v1${url}`, { headers: CSRF, data })).json(),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "de-DE", acceptDownloads: true });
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

const chatId = () => page.url().split("/").pop();
const answer = async () => ((await api.get(`/ai/chats/${chatId()}`)).chat.messages as any[]).filter((m) => m.role === "assistant").at(-1);

async function menu(item: string) {
  await page.locator(".iu-card[data-block]").getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

/** Downloads the export of the card and returns the saved file. */
async function exportCard(): Promise<{ file: string; name: string; html: string }> {
  const wait = page.waitForEvent("download");
  await menu("Als HTML exportieren");
  const dl = await wait;
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "vault-export-")), dl.suggestedFilename());
  await dl.saveAs(file);
  return { file, name: dl.suggestedFilename(), html: fs.readFileSync(file, "utf8") };
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired) await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  const s = (await api.get("/auth/me/settings")).settings;
  before = { settings: (await api.get("/admin/ai")).settings, ai: s.ai, chats: new Set(((await api.get("/ai/chats")).chats ?? []).map((c: { id: string }) => c.id)) };
  const base = new URL("/api/v1/_test", page.url()).href;
  const conn = (await api.post("/admin/ai/connections", { name: CONNECTION, type: "openai", baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === "mock-model" ? { isDefault: true } : {}) });
  await api.put("/admin/ai/settings", { enabled: true, rateLimitPerMinute: 600, followUps: false, tools: { uiEnabled: true, appsEnabled: true } });
  await api.patch("/auth/me/settings", { ai: { think: false, webSearch: false, vaultKnowledge: false, toolsUi: true, toolsApps: true } });
  await page.reload();
});

test.afterAll(async () => {
  if (!page || !before) return;
  for (const c of ((await api.get("/ai/chats")).chats ?? []) as { id: string }[]) if (!before.chats.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  const st = before.settings;
  await api.put("/admin/ai/settings", { enabled: st.enabled, rateLimitPerMinute: st.rateLimitPerMinute, followUps: st.followUps, tools: { uiEnabled: st.tools.uiEnabled ?? true, appsEnabled: st.tools.appsEnabled ?? true } });
  for (const c of ((await api.get("/admin/ai")).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(`/admin/ai/connections/${c.id}`);
  await api.patch("/auth/me/settings", { ai: before.ai });
});

test("Bearbeiten lassen makes version 2, keeps the values and switches back to version 1", async () => {
  await askNew("zeig-ansicht bitte");
  const card = page.locator(".iu-card[data-block]");
  await expect(card.locator(".iu-title")).toHaveText("Testrechner");
  await card.locator('input[type="range"]').fill("5");
  await expect(card.locator(".iu-metric b")).toHaveText("25");
  await expect.poll(async () => JSON.stringify((await answer())?.extra.uiState ?? null)).toContain('"a":5');

  // Escape closes the field without a change.
  await menu("Bearbeiten lassen …");
  const field = card.getByRole("textbox", { name: "Was soll anders werden?" });
  await expect(field).toBeFocused();
  await field.press("Escape");
  await expect(field).toHaveCount(0);

  await menu("Bearbeiten lassen …");
  await card.getByRole("textbox", { name: "Was soll anders werden?" }).fill("neue-variable bitte");
  await card.getByRole("button", { name: "Ändern ↗" }).click();
  await expect(card.locator(".iu-title")).toHaveText("Testrechner (geändert)");
  // 2.23: "‹ Version x von y ›" instead of "v1 v2".
  const bar = card.getByRole("group", { name: "Versionen" });
  await expect(bar.locator(".iu-vnav-label")).toHaveText("Version 2 von 2");
  await expect(bar.getByRole("button", { name: "Nächste Version" })).toBeDisabled();
  await expect(card.locator(".iu-edit-what")).toHaveText("Geändert: neue-variable bitte");
  await expect(card.getByRole("textbox", { name: "Was soll anders werden?" })).toHaveCount(0);
  // The slider's value stays (same variable).
  await expect(card.locator(".iu-metric b")).toHaveText("25");
  // The answer's text keeps the original block.
  expect((await answer()).content).toContain('"title":"Testrechner"');

  await bar.getByRole("button", { name: "Vorherige Version" }).click();
  await expect(bar.locator(".iu-vnav-label")).toHaveText("Version 1 von 2");
  await expect(card.locator(".iu-title")).toHaveText("Testrechner");
  await expect(card.locator(".iu-edit-what")).toHaveText("Original");
  await expect(card.locator(".iu-metric b")).toHaveText("25");
  await expect.poll(async () => (await answer())?.extra.uiVersions?.["0"]?.current).toBe(0);
  await page.reload();
  await expect(page.locator(".iu-card[data-block] .iu-title")).toHaveText("Testrechner");
  await expect(page.getByRole("group", { name: "Versionen" }).locator(".iu-vnav-label")).toHaveText("Version 1 von 2");
});

test("a view exported as HTML runs from disk without the server", async ({ browser }) => {
  await askNew("zeig-ansicht");
  const card = page.locator(".iu-card[data-block]");
  await card.locator('input[type="range"]').fill("3");
  await expect(card.locator(".iu-metric b")).toHaveText("9");
  const { file, name, html } = await exportCard();
  expect(name).toBe("Testrechner.html");
  expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">`);

  const ctx = await browser.newContext({ colorScheme: "dark" });
  const offline = await ctx.newPage();
  const requests: string[] = [];
  const errors: string[] = [];
  offline.on("request", (r) => !/^(file|data|about):/.test(r.url()) && requests.push(r.url()));
  offline.on("pageerror", (e) => errors.push(e.message));
  await offline.goto(`file://${file}`);
  await expect(offline.locator("h1")).toHaveText("Testrechner");
  // The kept value came along; formulas compute in the file.
  await expect(offline.locator(".iu-metric b")).toHaveText("9");
  await expect(offline.locator(".iu-bar")).toHaveCount(4);
  await offline.locator('input[type="range"]').fill("6");
  await expect(offline.locator(".iu-metric b")).toHaveText("36");
  await expect(offline.locator(".iu-bar")).toHaveCount(7);
  await offline.getByRole("button", { name: "Auswerten ↗" }).click();
  await expect(offline.getByText("Im Export nicht verfügbar", { exact: true })).toHaveText("Im Export nicht verfügbar");
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
  await ctx.close();
});

test("a mini app exported as HTML runs in its sandboxed frame", async ({ browser }) => {
  await askNew("zeig-app");
  await expect(page.frameLocator(".iu-frame").locator("#n")).toHaveText("0");
  await page.frameLocator(".iu-frame").getByRole("button", { name: "Plus" }).click();
  await expect.poll(async () => JSON.stringify((await answer())?.extra.uiState ?? null)).toContain('"n":1');
  const { file, name, html } = await exportCard();
  expect(name).toBe("Zähler.html");
  expect(html).toContain('sandbox="allow-scripts"');

  const ctx = await browser.newContext();
  const offline = await ctx.newPage();
  await offline.goto(`file://${file}`);
  const app = offline.frameLocator("iframe.iu-frame");
  await expect(app.locator("#n")).toHaveText("1");
  await expect(app.locator("#net")).toHaveText("netz-zu");
  // Right after the frame shows up Chrome may not have painted it yet and drops the click (full run 2.25.1: the screen
  // 3 ms before the click still showed an empty frame). Clicked again only while the count did not move.
  await expect(async () => {
    if ((await app.locator("#n").textContent()) === "1") await app.getByRole("button", { name: "Plus" }).click();
    await expect(app.locator("#n")).toHaveText("2", { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await app.getByRole("button", { name: "Senden" }).click();
  await expect(app.locator("#vault-export-note")).toHaveText("Im Export nicht verfügbar");
  await ctx.close();
});
