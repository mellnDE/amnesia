import { expect, test, type Browser, type Page } from "./pw";
import { openAppSettings } from "./open-settings";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.20 `vault.ai.ask`: a mini app asks the AI. The first question shows the consent bar in the card (model named);
 * "Erlauben" lets the waiting question through and the answer appears in the app (JSON and text), the counter under
 * the card lists the questions; the consent is kept with the answer (no bar after a reload); "Nicht erlauben" rejects
 * in the app; switched off by the admin the setting is gone and the app gets an error. Settings are set back at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const CONNECTION = "Mock KI-Fragen";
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
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "de-DE" });
  const p = await ctx.newPage();
  await p.goto("/");
  await p.getByLabel(/^(Benutzername|Username)$/).fill(admin.username);
  await p.getByLabel(/^(Passwort|Password)$/).fill(admin.password);
  await p.getByRole("button", { name: /^(Anmelden|Sign in)$/ }).click();
  await expect(p.getByRole("heading", { name: /^(Meine Vaults|My vaults)$/ }).or(p.getByRole("tree"))).toBeVisible();
  return p;
}

async function quizAnswer() {
  await page.goto("/#/ai");
  const input = page.getByRole("textbox", { name: "Nachricht an die KI" });
  await input.fill("zeig-quizapp");
  await input.press("Enter");
  const card = page.locator(".iu-card[data-block]").last();
  await expect(card.locator(".iu-title")).toHaveText("KI-Quiz");
  return card;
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
  await api.put("/admin/ai/settings", { enabled: true, rateLimitPerMinute: 600, followUps: false, titleModel: "", tools: { uiEnabled: true, appsEnabled: true, appsAiEnabled: true, appsAiModel: "" } });
  await api.patch("/auth/me/settings", { ai: { think: false, webSearch: false, vaultKnowledge: false, toolsUi: true, toolsApps: true, toolsAppsAi: true, defaultModel: "" } });
  await page.reload();
});

test.afterAll(async () => {
  if (!page || !before) return;
  for (const c of ((await api.get("/ai/chats")).chats ?? []) as { id: string }[]) if (!before.chats.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  const st = before.settings;
  await api.put("/admin/ai/settings", {
    enabled: st.enabled,
    rateLimitPerMinute: st.rateLimitPerMinute,
    followUps: st.followUps,
    titleModel: st.titleModel,
    tools: { uiEnabled: st.tools.uiEnabled ?? true, appsEnabled: st.tools.appsEnabled ?? true, appsAiEnabled: st.tools.appsAiEnabled ?? true, appsAiModel: st.tools.appsAiModel ?? "" },
  });
  for (const c of ((await api.get("/admin/ai")).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(`/admin/ai/connections/${c.id}`);
  await api.patch("/auth/me/settings", { ai: before.ai });
});

test("consent bar, allow: the answers appear in the app, the counter lists the questions", async () => {
  const card = await quizAnswer();
  const app = page.frameLocator(".iu-card[data-block] .iu-frame").last();
  await app.getByRole("button", { name: "Neue Frage" }).click();
  // The question waits for the consent; the bar names the model.
  const bar = card.locator(".iu-ask-consent");
  await expect(bar).toContainText("Diese App möchte die KI fragen (mock-model)");
  await expect(app.locator("#frage")).toHaveText("Noch keine Frage");
  await expect(card.locator(".iu-ask-log-toggle")).toHaveText(/1 KI-Frage/);
  await bar.getByRole("button", { name: "Erlauben", exact: true }).click();
  await expect(bar).toHaveCount(0);
  // JSON in the form the app asked for (the mock fills it in).
  await expect(app.locator("#frage")).toHaveText("Mock-frage");
  await expect(app.locator("#antworten li")).toHaveCount(3);
  // A second question needs no consent; text comes back as text.
  await app.getByRole("button", { name: "Freie Frage" }).click();
  await expect(app.locator("#out")).toHaveText("KI-Antwort: Wie heißt die Hauptstadt von Frankreich?");
  await expect(app.locator("#err")).toHaveText("");
  // The log under the card.
  const toggle = card.locator(".iu-ask-log-toggle");
  await expect(toggle).toHaveText(/2 KI-Fragen/);
  await toggle.click();
  await expect(card.locator(".iu-ask-log li")).toHaveCount(2);
  await expect(card.locator(".iu-ask-log li").first()).toContainText("Stell mir eine Quizfrage zu Hauptstädten");
  await expect(card.locator(".iu-ask-log li").nth(1)).toContainText("→ KI-Antwort");
  // Kept with the answer: after a reload the app asks without a bar.
  const chatId = page.url().split("/").pop()!;
  const chat = (await api.get(`/ai/chats/${chatId}`)).chat;
  expect(chat.messages.some((m: any) => m.extra.appAi?.["0"] === true)).toBe(true);
  await page.reload();
  const again = page.frameLocator(".iu-card[data-block] .iu-frame").last();
  await again.getByRole("button", { name: "Freie Frage" }).click();
  await expect(again.locator("#out")).toHaveText(/^KI-Antwort/);
  await expect(page.locator(".iu-ask-consent")).toHaveCount(0);
});

test("not allowed: the app gets an error, nothing is asked", async () => {
  const card = await quizAnswer();
  const app = page.frameLocator(".iu-card[data-block] .iu-frame").last();
  await app.getByRole("button", { name: "Freie Frage" }).click();
  const bar = card.locator(".iu-ask-consent");
  await expect(bar).toBeVisible();
  await bar.getByRole("button", { name: "Nicht erlauben" }).click();
  await expect(app.locator("#err")).toHaveText("Fehler: Du hast dieser App KI-Fragen nicht erlaubt");
  await expect(app.locator("#out")).toHaveText("");
  await expect(card.locator(".iu-ask-log-toggle")).toHaveText("KI-Fragen nicht erlaubt");
  // Further questions are rejected right away.
  await app.getByRole("button", { name: "Neue Frage" }).click();
  await expect(bar).toHaveCount(0);
  // Allowed after all from the log.
  await card.locator(".iu-ask-log-toggle").click();
  await card.getByRole("button", { name: "KI-Fragen doch erlauben" }).click();
  await app.getByRole("button", { name: "Freie Frage" }).click();
  await expect(app.locator("#out")).toHaveText(/^KI-Antwort/);
});

test("switched off by the admin: no setting, the app gets an error", async () => {
  await api.put("/admin/ai/settings", { tools: { appsAiEnabled: false } });
  await page.reload();
  const card = await quizAnswer();
  const app = page.frameLocator(".iu-card[data-block] .iu-frame").last();
  await app.getByRole("button", { name: "Freie Frage" }).click();
  await expect(app.locator("#err")).toHaveText("Fehler: KI-Fragen von Mini-Apps sind ausgeschaltet");
  await expect(card.locator(".iu-ask-consent")).toHaveCount(0);
  const settings = async () => {
    await page.goto("/");
    await openAppSettings(page);
    await page.locator(".settings-nav").getByRole("button", { name: "Werkzeuge & Skills" }).click();
    await expect(page.getByText("Mini-Apps mit Code", { exact: true }).first()).toBeVisible();
  };
  await settings();
  await expect(page.getByText("Mini-Apps dürfen die KI fragen", { exact: true })).toHaveCount(0);
  await api.put("/admin/ai/settings", { tools: { appsAiEnabled: true } });
  await page.reload();
  await settings();
  await expect(page.getByText("Mini-Apps dürfen die KI fragen", { exact: true })).toBeVisible();
});
