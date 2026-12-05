import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.20 MCP Apps host: a tool of the test MCP server (`/_test/mcp-apps`) brings a view (`ui://wetter/ansicht`). The card
 * under the round of steps runs it in the sandbox: handshake (host info, theme, display mode, no network), tool input
 * and result; a tool only for views runs, one only for the model does not; a tool that asks shows the approval card in
 * the card (deny, allow); model context is kept with the answer; a link opens only after the confirmation; a message
 * of the app is a chip that sends only on click; after a reload the view is still there. With a domain on the admin's
 * allowlist the view learns it may reach it; switched off, the card says so. Settings are set back at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const CONNECTION = "Mock MCP-Apps";
const SERVER = "Wetter";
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
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "de-DE" });
  const p = await ctx.newPage();
  await p.goto("/");
  await p.getByLabel(/^(Benutzername|Username)$/).fill(admin.username);
  await p.getByLabel(/^(Passwort|Password)$/).fill(admin.password);
  await p.getByRole("button", { name: /^(Anmelden|Sign in)$/ }).click();
  await expect(p.getByRole("heading", { name: /^(Meine Vaults|My vaults)$/ }).or(p.getByRole("tree"))).toBeVisible();
  return p;
}

async function weather(ort = "Berlin") {
  await page.goto("/#/ai");
  const input = page.getByRole("textbox", { name: "Nachricht an die KI" });
  await input.fill(`ruf mcp_wetter_wetter {"ort":"${ort}"}`);
  await input.press("Enter");
  const card = page.locator(".mcp-app-card").last();
  await expect(card.locator(".iu-title")).toHaveText("Wetter");
  const app = page.frameLocator(".mcp-app-card .iu-frame").last();
  await expect(app.locator("#out")).toHaveText("Temperatur: 21 Grad");
  // The answer is through: the chat no longer scrolls under the clicks.
  await expect(page.locator(".ai-msg-assistant").last()).toHaveAttribute("data-status", "done");
  await expect(page.locator(".ai-msg-assistant").last()).toContainText("Werkzeug-Antwort");
  return { card, app };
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
  await api.put("/admin/ai/settings", { enabled: true, rateLimitPerMinute: 600, followUps: false, titleModel: "", mcp: { enabled: true, appsEnabled: true, appsCspAllowlist: [] } });
  await api.post("/admin/ai/mcp", { name: SERVER, transport: "http", url: `${base}/mcp-apps` });
  await api.patch("/auth/me/settings", { ai: { think: false, webSearch: false, vaultKnowledge: false, defaultModel: "" } });
  await page.reload();
});

test.afterAll(async () => {
  if (!page || !before) return;
  for (const c of ((await api.get("/ai/chats")).chats ?? []) as { id: string }[]) if (!before.chats.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  for (const s of ((await api.get("/admin/ai/mcp")).servers ?? []).filter((s: { name: string }) => s.name === SERVER)) await api.del(`/admin/ai/mcp/${s.id}`);
  const st = before.settings;
  await api.put("/admin/ai/settings", { enabled: st.enabled, rateLimitPerMinute: st.rateLimitPerMinute, followUps: st.followUps, titleModel: st.titleModel, mcp: st.mcp });
  for (const c of ((await api.get("/admin/ai")).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(`/admin/ai/connections/${c.id}`);
  await api.patch("/auth/me/settings", { ai: before.ai });
});

test("the view runs in the sandbox: handshake, tool input and result, no network", async () => {
  const { card, app } = await weather();
  await expect(app.locator("#input")).toHaveText("Ort: Berlin");
  await expect(app.locator("#host")).toHaveText(/^Host: vault-server · (light|dark) · inline · Netz: keins$/);
  await expect(card.locator(".iu-foot")).toContainText("läuft abgeschottet ohne Internet");
  await expect(card.locator(".iu-foot")).toContainText("3 Adressen gesperrt");
  // The frame grew to the size the view reported.
  await expect.poll(async () => (await card.locator(".iu-frame").boundingBox())?.height).toBeGreaterThan(250);
  await app.getByRole("button", { name: "Netz testen" }).click();
  await expect(app.locator("#log")).toHaveText("Netz: gesperrt");
});

test("tools/call: only tools for views of its server; a tool that asks shows the approval card in the card", async () => {
  const { card, app } = await weather();
  await app.getByRole("button", { name: "Nachladen" }).click();
  await expect(app.locator("#log")).toHaveText("nachladen: Neu: Berlin 22 Grad");
  await app.getByRole("button", { name: "Verboten" }).click();
  await expect(app.locator("#log")).toHaveText(/^nur_modell Fehler: .*nicht für Apps freigegeben/);
  await app.getByRole("button", { name: "Fremd" }).click();
  await expect(app.locator("#log")).toHaveText(/^echo Fehler:/);
  // Asks: deny, then allow.
  await app.getByRole("button", { name: "Speichern" }).click();
  const approval = card.locator(".ai-approval");
  await expect(approval).toContainText("speichern");
  await expect(approval).toContainText('"ort": "Berlin"');
  await approval.getByRole("button", { name: "Ablehnen" }).click();
  await expect(app.locator("#log")).toHaveText("speichern Fehler: Vom Nutzer abgelehnt");
  await expect(approval).toHaveCount(0);
  await app.getByRole("button", { name: "Speichern" }).click();
  await approval.getByRole("button", { name: "Erlauben", exact: true }).click();
  await expect(app.locator("#log")).toHaveText("speichern: Gespeichert: Berlin");
});

test("model context, link with confirmation, message as a chip, kept after a reload", async () => {
  const { card, app } = await weather();
  await app.getByRole("button", { name: "Kontext setzen" }).click();
  await expect(app.locator("#log")).toHaveText("Kontext gesetzt");
  const chatId = page.url().split("/").pop()!;
  const answer = (await api.get(`/ai/chats/${chatId}`)).chat.messages.find((m: any) => m.role === "assistant");
  expect(Object.values(answer.extra.mcpAppContext)[0]).toMatchObject({ structuredContent: { ort: "Berlin", einheit: "Celsius" } });
  // A link needs the user's OK.
  await app.getByRole("button", { name: "Link öffnen" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("https://example.com/wetter");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(app.locator("#log")).toHaveText("Link: Link opening denied by user");
  // A message only goes out with a click.
  await app.getByRole("button", { name: "Frage senden" }).click();
  const outbox = card.locator(".mcp-app-outbox");
  await expect(outbox).toContainText("Wie wird das Wetter morgen in Berlin?");
  await outbox.getByRole("button", { name: "Senden" }).click();
  await expect(app.locator("#log")).toHaveText("gesendet");
  await expect(page.locator(".ai-msg-user").last()).toContainText("Wie wird das Wetter morgen in Berlin?");
  await expect(page.locator(".ai-msg-assistant").last()).toHaveAttribute("data-status", "done");
  // Reload: the view comes back from the stored answer.
  await page.reload();
  const again = page.frameLocator(".mcp-app-card .iu-frame").first();
  await expect(again.locator("#out")).toHaveText("Temperatur: 21 Grad");
});

test("allowlist: the view learns the allowed domain; switched off, the card says so", async () => {
  await api.put("/admin/ai/settings", { mcp: { appsCspAllowlist: ["https://api.wetter.example"] } });
  await page.reload();
  const { card, app } = await weather("Köln");
  await expect(app.locator("#host")).toHaveText(/Netz: https:\/\/api\.wetter\.example$/);
  await expect(card.locator(".iu-foot")).toContainText("darf nur https://api.wetter.example erreichen");
  await expect(card.locator(".iu-foot")).toContainText("2 Adressen gesperrt");
  await api.put("/admin/ai/settings", { mcp: { appsEnabled: false, appsCspAllowlist: [] } });
  await page.reload();
  await expect(page.locator(".mcp-app-card.is-off")).toHaveText("Interaktive Ansichten von MCP-Servern sind abgeschaltet.");
  await expect(page.locator(".mcp-app-card .iu-frame")).toHaveCount(0);
  await api.put("/admin/ai/settings", { mcp: { appsEnabled: true } });
});
