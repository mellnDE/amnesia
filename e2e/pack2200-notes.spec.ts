import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.20 extra 1 "Blöcke in Notizen": a ```vault-ui block of a note is its card in the live preview and the reading view,
 * moving its slider writes the state back into the block's JSON; source mode keeps the code; a ```vault-app block
 * starts only after a click; "Als Notiz speichern" from the chat card writes KI/<Titel>.md with the state.
 * Settings it changes are set back at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const CONNECTION = "Mock Notizansichten";
let page: Page;
let vault = "";
let before: { settings: Record<string, any>; ai: Record<string, unknown>; editor: Record<string, unknown>; chats: Set<string> } | null = null;
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: async (url: string, data: unknown) => (await page.request.put(`/api/v1${url}`, { headers: CSRF, data })).json(),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
const read = async (p: string) => (await api.get(`/vaults/${vault}/content?path=${encodeURIComponent(p)}`)).content as string;

const VIEW = [
  "# Rechner",
  "",
  "```vault-ui",
  "{",
  '  "title": "Notizrechner",',
  '  "state": {"a": 2},',
  '  "computed": {"q": "=a * a"},',
  '  "body": [',
  '    {"type": "slider", "var": "a", "label": "Zahl", "min": 0, "max": 10, "step": 1},',
  '    {"type": "metric", "label": "Quadrat", "value": "=q"}',
  "  ]",
  "}",
  "```",
  "",
  "Text danach.",
  "",
].join("\n");
const APP = "# Spiel\n\n```vault-app\n<title>Notizzähler</title><button id=\"b\">Plus</button><span id=\"n\">0</span><script>let n=0;b.onclick=()=>{n++;document.getElementById('n').textContent=n;};</script>\n```\n";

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

async function openNote(file: string) {
  await page.goto(`/#/vault/${vault}/${encodeURIComponent(file)}`);
  await expect(page.locator(".cm-content").or(page.locator(".reading-view"))).toBeVisible();
  if (await page.locator(".reading-view").isVisible()) await page.getByRole("button", { name: /^(Bearbeiten|Edit)/ }).first().click();
  await expect(page.locator(".cm-content")).toBeVisible();
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired) await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  const s = (await api.get("/auth/me/settings")).settings;
  before = { settings: (await api.get("/admin/ai")).settings, ai: s.ai, editor: s.editor, chats: new Set(((await api.get("/ai/chats")).chats ?? []).map((c: { id: string }) => c.id)) };
  const base = new URL("/api/v1/_test", page.url()).href;
  const conn = (await api.post("/admin/ai/connections", { name: CONNECTION, type: "openai", baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === "mock-model" ? { isDefault: true } : {}) });
  await api.put("/admin/ai/settings", { enabled: true, rateLimitPerMinute: 600, followUps: false, tools: { uiEnabled: true, appsEnabled: true } });
  await api.patch("/auth/me/settings", { ai: { think: false, webSearch: false, vaultKnowledge: false, toolsUi: true, toolsApps: true }, editor: { mode: "live", defaultView: "edit" } });
  vault = (await api.post("/vaults", { name: "Notizansichten 2.20" })).vault.id;
  await api.post(`/vaults/${vault}/files`, { path: "Rechner.md", type: "file", content: VIEW });
  await api.post(`/vaults/${vault}/files`, { path: "Spiel.md", type: "file", content: APP });
  await page.reload();
});

test.afterAll(async () => {
  if (!page || !before) return;
  for (const c of ((await api.get("/ai/chats")).chats ?? []) as { id: string }[]) if (!before.chats.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  const st = before.settings;
  await api.put("/admin/ai/settings", { enabled: st.enabled, rateLimitPerMinute: st.rateLimitPerMinute, followUps: st.followUps, tools: { uiEnabled: st.tools?.uiEnabled ?? true, appsEnabled: st.tools?.appsEnabled ?? true } });
  for (const c of ((await api.get("/admin/ai")).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(`/admin/ai/connections/${c.id}`);
  await api.patch("/auth/me/settings", { ai: before.ai, editor: before.editor });
  if (vault) await api.del(`/vaults/${vault}`);
});

test("live preview: the block is its card, the slider writes the state into the note", async () => {
  await openNote("Rechner.md");
  const card = page.locator(".cm-view-widget .iu-card");
  await expect(card.locator(".iu-title")).toHaveText("Notizrechner");
  await expect(card.locator(".iu-metric b")).toHaveText("4");
  await card.locator('input[type="range"]').fill("7");
  await expect(card.locator(".iu-metric b")).toHaveText("49");
  // Debounced into the block's JSON – only the state changes, the rest keeps its lines.
  await expect.poll(() => read("Rechner.md"), { timeout: 10_000 }).toBe(VIEW.replace('"state": {"a": 2}', '"state": {"a":7}'));
  // "Quelltext" puts the cursor into the block: the code shows.
  await card.getByRole("button", { name: "Quelltext" }).click();
  await expect(page.locator(".cm-view-widget")).toHaveCount(0);
  await expect(page.locator(".cm-content")).toContainText('"title": "Notizrechner"');
});

test("reading view: the card with the saved state; moving it writes again", async () => {
  await openNote("Rechner.md");
  await page.getByRole("button", { name: /^Leseansicht/ }).first().click();
  const card = page.locator(".reading-view .iu-card");
  await expect(card.locator(".iu-metric b")).toHaveText("49");
  await card.locator('input[type="range"]').fill("3");
  await expect(card.locator(".iu-metric b")).toHaveText("9");
  await expect.poll(() => read("Rechner.md"), { timeout: 10_000 }).toContain('"state": {"a":3}');
  // The card stays after its own write-back (no new card, the value holds).
  await expect(card.locator('input[type="range"]')).toHaveValue("3");
  await page.getByRole("button", { name: /^(Bearbeiten|Edit)/ }).first().click();
});

test("source mode keeps the code", async () => {
  await api.patch("/auth/me/settings", { editor: { mode: "source" } });
  await page.reload();
  await openNote("Rechner.md");
  await expect(page.locator(".cm-content")).toContainText("```vault-ui");
  await expect(page.locator(".cm-view-widget")).toHaveCount(0);
  await api.patch("/auth/me/settings", { editor: { mode: "live" } });
  await page.reload();
});

test("a mini app in a note starts only after a click and keeps no state", async () => {
  await openNote("Spiel.md");
  // Earlier notes stay open in hidden tabs: the card of this note.
  const card = page.locator(".cm-view-widget .iu-card", { hasText: "Notizzähler" });
  await expect(card.locator(".iu-title")).toHaveText("Notizzähler");
  await expect(card.locator(".iu-frame")).toHaveCount(0);
  await expect(card).toContainText("Der Zustand von Mini-Apps wird in Notizen nicht gespeichert.");
  await card.getByRole("button", { name: "Mini-App starten" }).click();
  const app = card.frameLocator(".iu-frame");
  await app.getByRole("button", { name: "Plus" }).click();
  await expect(app.locator("#n")).toHaveText("1");
  expect(await read("Spiel.md")).toBe(APP);
});

test("Als Notiz speichern: KI/<Titel>.md with heading, origin and the block with its state", async () => {
  await page.goto("/#/ai");
  const input = page.getByRole("textbox", { name: "Nachricht an die KI" });
  await input.fill("zeig-ansicht bitte");
  await input.press("Enter");
  const card = page.locator(".iu-card[data-block]");
  await expect(card.locator(".iu-title")).toHaveText("Testrechner");
  await card.locator('input[type="range"]').fill("5");
  // The card's state is kept with the answer first (debounced); the note takes that state.
  await expect.poll(async () => JSON.stringify((await api.get(`/ai/chats/${page.url().split("/").pop()}`)).chat.messages.map((m: any) => m.extra.uiState ?? null))).toContain('{"0":{"a":5}}');
  await card.getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "Als Notiz speichern" }).click();
  const dialog = page.getByRole("dialog", { name: "Als Notiz speichern" });
  await dialog.getByLabel("Vault").selectOption({ label: "Notizansichten 2.20" });
  await expect(dialog.getByLabel("Pfad")).toHaveValue("KI/Testrechner.md");
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("„Testrechner“ als Notiz gespeichert")).toBeVisible();
  const md = await read("KI/Testrechner.md");
  expect(md).toMatch(/^# Testrechner\n\nGespeichert aus dem Chat „.*“ am .*\.\n\n```vault-ui\n/);
  expect(md).toContain('"a":5');
  // Taken: a number is added.
  await card.getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "Als Notiz speichern" }).click();
  await page.getByRole("dialog", { name: "Als Notiz speichern" }).getByLabel("Vault").selectOption({ label: "Notizansichten 2.20" });
  await page.getByRole("dialog", { name: "Als Notiz speichern" }).getByRole("button", { name: "Speichern" }).click();
  await expect.poll(async () => (await read("KI/Testrechner 2.md")) ?? "").toContain("# Testrechner");
  // "Öffnen" in the notice goes to the note: the card shows there.
  await page.getByRole("button", { name: "Öffnen" }).last().click();
  await expect(page.locator(".cm-view-widget .iu-card .iu-title, .reading-view .iu-card .iu-title").first()).toHaveText("Testrechner");
});
