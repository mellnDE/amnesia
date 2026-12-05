import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.20 "Interaktive Ansichten": a view card in the answer (slider, metric, chart, sending the values back), its state after
 * a reload, a broken block, the mini app in its sandbox (runs, keeps its state, sends, has no network and no access to
 * the app), the question card of `ask_user`, and the switches (tools menu; switched off by the admin it is gone).
 * Admin and personal settings it changes are set back at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const CONNECTION = "Mock Ansichten";
let page: Page;
let before: { settings: Record<string, any>; ai: Record<string, unknown>; chats: Set<string> } | null = null;
/** A vault gives the notes tools; `ask_user` only comes next to other tools. */
let vault = "";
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
  vault = (await api.post("/vaults", { name: "Ansichten 2.20" })).vault.id;
  await page.reload();
});

test.afterAll(async () => {
  if (!page || !before) return;
  for (const c of ((await api.get("/ai/chats")).chats ?? []) as { id: string }[]) if (!before.chats.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  const st = before.settings;
  await api.put("/admin/ai/settings", { enabled: st.enabled, rateLimitPerMinute: st.rateLimitPerMinute, followUps: st.followUps, tools: { uiEnabled: st.tools.uiEnabled ?? true, appsEnabled: st.tools.appsEnabled ?? true } });
  for (const c of ((await api.get("/admin/ai")).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(`/admin/ai/connections/${c.id}`);
  await api.patch("/auth/me/settings", { ai: before.ai });
  if (vault) await api.del(`/vaults/${vault}`);
});

test("a view card computes in the browser, keeps its state and sends its values", async () => {
  await askNew("zeig-ansicht bitte");
  const card = page.locator(".iu-card[data-block]");
  await expect(card).toBeVisible();
  await expect(card.locator(".iu-title")).toHaveText("Testrechner");
  await expect(card.locator(".iu-metric b")).toHaveText("4");
  await expect(card.locator(".iu-bar")).toHaveCount(3);
  // Slider to 5: metric and chart follow at once.
  await card.locator('input[type="range"]').fill("5");
  await expect(card.locator(".iu-metric b")).toHaveText("25");
  await expect(card.locator(".iu-bar")).toHaveCount(6);
  // The state is kept on the server (debounced) and back after a reload.
  await expect.poll(async () => JSON.stringify((await api.get(`/ai/chats/${page.url().split("/").pop()}`)).chat.messages.map((m: any) => m.extra.uiState ?? null))).toContain('{"0":{"a":5}}');
  await page.reload();
  await expect(page.locator(".iu-card[data-block] .iu-metric b")).toHaveText("25");
  // Sending: a chip with the values, the model gets them as JSON.
  await page.getByRole("button", { name: "Auswerten ↗" }).click();
  const chip = page.locator(".ai-bubble.iu-sent");
  await expect(chip).toContainText("Eingaben aus „Testrechner“");
  await expect(chip).toContainText("Zahl: 5");
  const last = (await api.get("/_test/llm/last")).last as { messages: { role: string; content: unknown }[] };
  expect(JSON.stringify(last.messages.at(-1)?.content)).toContain('\\"a\\":5');
  await expect(page.locator(".ai-msg-assistant").last()).toContainText("Antwort auf: Eingaben aus „Testrechner“");
});

test("a broken block explains itself and offers a repair", async () => {
  await askNew("zeig-kaputt");
  const broken = page.locator(".iu-broken");
  await expect(broken).toContainText("Gemeint war vermutlich „slider“");
  await expect(broken.getByRole("button", { name: /Reparieren lassen/ })).toBeVisible();
});

test("the mini app runs in its sandbox: state, sending, no network, no access to the app", async () => {
  await askNew("zeig-app");
  const card = page.locator(".iu-card[data-block]");
  await expect(card.locator(".iu-title")).toHaveText("Zähler");
  const app = page.frameLocator(".iu-frame");
  await expect(app.locator("#n")).toHaveText("0");
  await expect(app.locator("#net")).toHaveText("netz-zu");
  await expect(app.locator("body")).toHaveAttribute("data-parent", "zu");
  await app.getByRole("button", { name: "Plus" }).click();
  await app.getByRole("button", { name: "Plus" }).click();
  await expect(app.locator("#n")).toHaveText("2");
  // Its state is kept and given back after a reload.
  await expect.poll(async () => JSON.stringify((await api.get(`/ai/chats/${page.url().split("/").pop()}`)).chat.messages.map((m: any) => m.extra.uiState ?? null))).toContain('"n":2');
  await page.reload();
  await expect(page.frameLocator(".iu-frame").locator("#n")).toHaveText("2");
  await page.frameLocator(".iu-frame").getByRole("button", { name: "Senden" }).click();
  await expect(page.locator(".ai-bubble.iu-sent")).toContainText("Zähler steht auf 2");
  // The frame is sandboxed without same-origin: no cookies, no app storage.
  const sandbox = await page.locator(".iu-frame").first().getAttribute("sandbox");
  expect(sandbox).toBe("allow-scripts");
  // Full screen: the card covers the window, the app keeps running; Escape ends it.
  await card.getByRole("button", { name: "Vollbild", exact: true }).click();
  await expect(card).toHaveClass(/is-big/);
  const box = (await card.boundingBox())!;
  expect(box.width).toBeGreaterThan(1000);
  expect((await card.locator(".iu-frame").boundingBox())!.height).toBeGreaterThan(500);
  await expect(page.frameLocator(".iu-frame").locator("#n")).toHaveText("2");
  await page.keyboard.press("Escape");
  await expect(card).not.toHaveClass(/is-big/);
});

test("W1-01 (2.24): a mini app that posts vault-app-send on its own is held back until the user clicks Senden", async () => {
  const sent: string[] = [];
  const watch = (req: import("@playwright/test").Request) => {
    if (req.method() === "POST" && /\/ai\/chats\/[^/]+\/messages$/.test(req.url()) && (req.postData() ?? "").includes("AUTO ohne Klick")) sent.push(req.url());
  };
  page.on("request", watch);
  await askNew("zeig-auto-app");
  const outbox = page.getByRole("group", { name: "Nachricht der Mini-App" });
  await expect(outbox).toContainText("Die Mini-App möchte senden:");
  await expect(outbox).toContainText("AUTO ohne Klick");
  // Opening the chat again: again only the chip, nothing went out.
  await page.reload();
  await expect(page.getByRole("group", { name: "Nachricht der Mini-App" })).toBeVisible();
  expect(sent).toEqual([]);
  await page.getByRole("group", { name: "Nachricht der Mini-App" }).getByRole("button", { name: "Verwerfen" }).click();
  await expect(page.getByRole("group", { name: "Nachricht der Mini-App" })).toHaveCount(0);
  expect(sent).toEqual([]);
  page.off("request", watch);
});

test("the model asks with a form and goes on with the answer", async () => {
  await askNew('ruf ask_user json<<<{"title":"Kurze Rückfrage","fields":[{"id":"dauer","label":"Wie lange?","type":"choice","options":["Wochenende","1 Woche"],"required":true}]}>>>');
  const card = page.locator(".iu-ask");
  await expect(card).toContainText("Kurze Rückfrage");
  await expect(page.getByText("Wartet auf deine Antwort").first()).toBeVisible();
  await card.getByRole("button", { name: "Antwort senden" }).click();
  await expect(card.locator(".iu-err")).toContainText("Beantworte zuerst „Wie lange?“");
  await card.getByRole("radio", { name: "1 Woche" }).click();
  await card.getByRole("button", { name: "Antwort senden" }).click();
  await expect(page.locator(".iu-ask-done")).toContainText("Wie lange?: 1 Woche");
  await expect(page.locator(".ai-msg-assistant").last()).toContainText("Antworten des Nutzers");
});

test("switches: in the tools menu, gone when the admin switches them off, blocks stay code", async () => {
  // Fresh client config (earlier specs change the admin's settings).
  await api.put("/admin/ai/settings", { tools: { uiEnabled: true, appsEnabled: true } });
  await askNew("hallo");
  await page.reload();
  await page.getByRole("button", { name: /^Werkzeuge/ }).click();
  const pop = page.getByRole("dialog", { name: "Werkzeuge für deine Fragen" });
  await expect(pop.locator('[data-tool="ui"]')).toContainText("Interaktive Ansichten");
  await expect(pop.locator('[data-tool="apps"]')).toContainText("Mini-Apps mit Code");
  await page.keyboard.press("Escape");
  await api.put("/admin/ai/settings", { tools: { uiEnabled: false } });
  await page.reload();
  await page.getByRole("button", { name: /^Werkzeuge/ }).click();
  await expect(page.getByRole("dialog", { name: "Werkzeuge für deine Fragen" }).locator('[data-tool="ui"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await askNew("zeig-ansicht");
  await expect(page.locator(".ai-msg-assistant").last()).toContainText("Ohne Ansichten");
  await api.put("/admin/ai/settings", { tools: { uiEnabled: true } });
});
