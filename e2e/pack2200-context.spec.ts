import fs from "node:fs";
import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.20 silent context, picture export and text alternatives of views: a changed slider goes with the next question as
 * `uiContext` (no chip; the model gets an `<ansicht>` block), the "…" menu saves the card as PNG and its chart as SVG,
 * the chart has a visually hidden text. Admin and personal settings it changes are set back at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const CONNECTION = "Mock Kontext";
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

async function ask(text: string) {
  const input = page.getByRole("textbox", { name: "Nachricht an die KI" });
  await input.fill(text);
  await input.press("Enter");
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

test("a changed slider goes silently with the next question; the chart has a text for screen readers", async () => {
  await page.goto("/#/ai");
  await ask("zeig-ansicht bitte");
  const card = page.locator(".iu-card[data-block]");
  await expect(card.locator(".iu-title")).toHaveText("Testrechner");
  // Text alternative: visually hidden, with kind, series and values.
  const alt = card.locator(".iu-chart-text");
  await expect(alt).toHaveClass(/sr-only/);
  await expect(alt).toContainText("Balkendiagramm");
  await expect(alt).toContainText("Quadrate: Minimum 0");
  await expect(card.locator("svg.iu-chart")).toHaveAttribute("aria-hidden", "true");
  await card.locator('input[type="range"]').fill("7");
  await expect(card.locator(".iu-metric b")).toHaveText("49");
  // The next question: the request carries the card's values, no chip appears.
  const sent = page.waitForRequest((r) => r.method() === "POST" && /\/ai\/chats\/[^/]+\/messages$/.test(r.url()));
  await ask("Und mit dem neuen Wert?");
  const body = (await sent).postDataJSON();
  expect(body.uiInput).toBeUndefined();
  expect(body.uiContext).toHaveLength(1);
  expect(body.uiContext[0]).toMatchObject({ block: 0, kind: "ui", title: "Testrechner", values: { a: 7 }, computed: { q: 49 } });
  await expect(page.locator(".ai-msg-assistant")).toHaveCount(2);
  await expect(page.locator(".ai-msg-assistant").last()).toContainText("Antwort auf: Und mit dem neuen Wert?");
  // The (mock) model refers to the value.
  await expect(page.locator(".ai-msg-assistant").last()).toContainText('Laut Ansicht „Testrechner“: {"eingaben":{"a":7},"berechnet":{"q":49}}');
  await expect(page.locator(".ai-bubble.iu-sent")).toHaveCount(0);
  // Kept with the question and given to the model as marked data.
  const chat = (await api.get(`/ai/chats/${page.url().split("/").pop()}`)).chat;
  const question = chat.messages.find((m: any) => m.role === "user" && m.content === "Und mit dem neuen Wert?");
  expect(question.extra.uiContext[0].values).toEqual({ a: 7 });
  const last = (await api.get("/_test/llm/last")).last as { messages: { role: string; content: unknown }[] };
  const user = String(last.messages.filter((m) => m.role === "user").at(-1)?.content);
  expect(user).toContain('<ansicht titel="Testrechner"');
  expect(user).toContain('"eingaben":{"a":7}');
});

test("the card's menu saves a PNG of the card and an SVG of its chart", async () => {
  const card = page.locator(".iu-card[data-block]").first();
  await card.getByRole("button", { name: "Weitere Aktionen" }).click();
  await expect(page.getByRole("menuitem", { name: "Bild kopieren" })).toBeVisible();
  const png = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Als PNG speichern" }).click();
  const file = await png;
  expect(file.suggestedFilename()).toBe("Testrechner.png");
  const bytes = fs.readFileSync((await file.path())!);
  expect(bytes.subarray(1, 4).toString()).toBe("PNG");
  expect(bytes.length).toBeGreaterThan(2000);
  // Twice the size of the card plus its margin.
  const box = (await card.boundingBox())!;
  expect(bytes.readUInt32BE(16)).toBeGreaterThanOrEqual(Math.floor(box.width * 2));

  await card.getByRole("button", { name: "Weitere Aktionen" }).click();
  const svg = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Als SVG speichern" }).click();
  const svgFile = await svg;
  expect(svgFile.suggestedFilename()).toBe("Testrechner.svg");
  const text = fs.readFileSync((await svgFile.path())!, "utf8");
  expect(text).toContain("<svg");
  expect(text).toContain("Testrechner");
  expect(text).toContain("Quadrate");
  expect(text).not.toContain("class=");
  expect((text.match(/<rect /g) ?? []).length).toBeGreaterThanOrEqual(8);
});
