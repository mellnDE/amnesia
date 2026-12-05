import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.23, Paket A: the folder page with chats puts its head at the top and the list right below (desktop and 375 px,
 * an empty folder stays centred), the dialog "Notiz oder Ordner hinzufügen" has the padding of every dialog with the
 * magnifier inside the field, and a whole vault can be added to a folder's knowledge ("Ganzer Vault …"): listed with
 * "wird je Frage durchsucht", greyed out in the picker once added, and its fitting notes go with a question – never a
 * protected one. Everything it makes is removed at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const CONNECTION = "Mock 2.23 A";
let page: Page;
let before: { settings: Record<string, any>; ai: Record<string, unknown>; chats: Set<string>; folders: Set<string> } | null = null;
let vaultId = "";
let folderId = "";
let emptyId = "";
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: async (url: string, data: unknown) => (await page.request.put(`/api/v1${url}`, { headers: CSRF, data })).json(),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser, viewport = { width: 1280, height: 860 }) {
  const ctx = await browser.newContext({ viewport, locale: "de-DE" });
  const p = await ctx.newPage();
  await p.goto("/");
  await p.getByLabel(/^(Benutzername|Username)$/).fill(admin.username);
  await p.getByLabel(/^(Passwort|Password)$/).fill(admin.password);
  await p.getByRole("button", { name: /^(Anmelden|Sign in)$/ }).click();
  await expect(p.getByRole("heading", { name: /^(Meine Vaults|My vaults)$/ }).or(p.getByRole("tree"))).toBeVisible();
  return p;
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired) await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  const s = (await api.get("/auth/me/settings")).settings;
  before = {
    settings: (await api.get("/admin/ai")).settings,
    ai: s.ai,
    chats: new Set(((await api.get("/ai/chats")).chats ?? []).map((c: { id: string }) => c.id)),
    folders: new Set(((await api.get("/ai/folders")).folders ?? []).map((c: { id: string }) => c.id)),
  };
  const base = new URL("/api/v1/_test", page.url()).href;
  const conn = (await api.post("/admin/ai/connections", { name: CONNECTION, type: "openai", baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === "mock-model" ? { isDefault: true } : {}) });
  await api.put("/admin/ai/settings", { enabled: true, rateLimitPerMinute: 600, followUps: false });
  await api.patch("/auth/me/settings", { ai: { think: false, webSearch: false, vaultKnowledge: false } });
  vaultId = (await api.post("/vaults", { name: "Wissen 2230" })).vault.id;
  for (const [path, content] of [
    ["Garten/Hochbeet.md", "# Hochbeet\nDas Hochbeet bekommt Lärchenholz und eine Füllung aus Kompost (Zauberwort Salamander)."],
    ["Garten/Geheim.md", "Hochbeet Salamander GEHEIM-KANARIE-2230"],
    ["Start.md", "Willkommen"],
  ])
    await api.post(`/vaults/${vaultId}/files`, { path, type: "file", content });
  await api.post(`/vaults/${vaultId}/protections`, { path: "Garten/Geheim.md", password: "pw-2230", lockRead: true });
  folderId = (await api.post("/ai/folders", { name: "Projekt 2230" })).folder.id;
  emptyId = (await api.post("/ai/folders", { name: "Leer 2230" })).folder.id;
  for (let i = 0; i < 3; i++) await api.post("/ai/chats", { title: `Chat 2230 ${i}`, folderId });
});

test.afterAll(async () => {
  if (!page || !before) return;
  for (const c of ((await api.get("/ai/chats")).chats ?? []) as { id: string }[]) if (!before.chats.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  for (const f of ((await api.get("/ai/folders")).folders ?? []) as { id: string }[]) if (!before.folders.has(f.id)) await api.del(`/ai/folders/${f.id}`);
  if (vaultId) await api.del(`/vaults/${vaultId}`);
  const st = before.settings;
  await api.put("/admin/ai/settings", { enabled: st.enabled, rateLimitPerMinute: st.rateLimitPerMinute, followUps: st.followUps });
  for (const c of ((await api.get("/admin/ai")).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(`/admin/ai/connections/${c.id}`);
  await api.patch("/auth/me/settings", { ai: before.ai });
});

/** Where the list's heading and the input end, in the viewport. */
const layout = (p: Page) =>
  p.locator(".ai-folder-page").evaluate((root) => ({
    head: root.querySelector(".ai-folder-chats h2")!.getBoundingClientRect().top,
    input: root.querySelector(".ai-folder-hero .ai-composer")!.getBoundingClientRect().bottom,
    title: root.querySelector("h1")!.getBoundingClientRect().top,
    visiblePlaceholders: [...root.querySelectorAll<HTMLElement>(".is-placeholder")].filter((e) => e.getClientRects().length > 0).length,
    height: window.innerHeight,
  }));

test("with chats the head is at the top and the list right below, also at 375 px; an empty folder stays centred", async ({ browser }) => {
  await page.goto(`/#/ai/folder/${folderId}`);
  await expect(page.locator(".ai-folder-page.has-chats h1")).toHaveText("Projekt 2230");
  await expect(page.locator(".ai-folder-chat")).toHaveCount(3);
  await page.waitForTimeout(300);
  const d = await layout(page);
  expect(d.visiblePlaceholders).toBe(0);
  expect(d.title).toBeLessThan(140);
  expect(d.head - d.input).toBeGreaterThan(10);
  expect(d.head - d.input).toBeLessThan(90);
  expect(d.head).toBeLessThan(d.height);
  await expect(page.locator(".ai-folder-chat").first()).toBeInViewport();

  const phone = await login(browser, { width: 375, height: 812 });
  await phone.goto(`/#/ai/folder/${folderId}`);
  await expect(phone.locator(".ai-folder-chat")).toHaveCount(3);
  await phone.waitForTimeout(300);
  const m = await layout(phone);
  expect(m.visiblePlaceholders).toBe(0);
  expect(m.head - m.input).toBeLessThan(90);
  // No horizontal scrolling on the phone.
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await phone.context().close();

  // An empty folder: centred like a new chat (the hero fills the page, the list below it).
  await page.goto(`/#/ai/folder/${emptyId}`);
  await expect(page.locator(".ai-folder-page:not(.has-chats) h1")).toHaveText("Leer 2230");
  await page.waitForTimeout(300);
  const e = await layout(page);
  expect(e.title).toBeGreaterThan(140);
  expect(e.head).toBeGreaterThan(e.height - 140);
});

test("the note picker has the dialog padding and the magnifier inside the field", async () => {
  await page.goto(`/#/ai/folder/${folderId}`);
  await page.locator(".ai-project-card").getByRole("button", { name: "Hinzufügen" }).click();
  await page.getByRole("menuitem", { name: "Notiz oder Ordner …" }).click();
  const dialog = page.getByRole("dialog", { name: "Notiz oder Ordner hinzufügen" });
  await expect(dialog.locator(".modal-body")).toBeVisible();
  const box = await dialog.evaluate((d) => {
    const body = d.querySelector(".modal-body")!;
    const input = d.querySelector(".ai-picker-search input")!.getBoundingClientRect();
    const icon = d.querySelector(".ai-picker-search svg")!.getBoundingClientRect();
    return { pad: getComputedStyle(body).paddingLeft, inside: icon.left > input.left && icon.right < input.left + 40 && icon.top > input.top && icon.bottom < input.bottom, inputLeft: input.left - d.getBoundingClientRect().left };
  });
  expect(box.pad).toBe("18px");
  expect(box.inside).toBe(true);
  expect(box.inputLeft).toBeGreaterThanOrEqual(17);
  await dialog.getByRole("button", { name: "Schließen" }).click();
  await expect(dialog).toBeHidden();
});

test("a whole vault as knowledge: added once, searched per question, protected notes never go along", async () => {
  await page.goto(`/#/ai/folder/${folderId}`);
  const card = page.locator(".ai-project-card").first();
  await card.getByRole("button", { name: "Hinzufügen" }).click();
  await page.getByRole("menuitem", { name: "Ganzer Vault …" }).click();
  const dialog = page.getByRole("dialog", { name: "Vault hinzufügen" });
  const option = dialog.getByRole("option", { name: /Wissen 2230/ });
  // Two visible notes (the protected one is not counted).
  await expect(option).toContainText("2 Notizen");
  await option.click();
  await expect(dialog).toBeHidden();
  const item = card.locator(".ai-kn-item.is-vault");
  await expect(item).toContainText("Wissen 2230");
  await expect(item).toContainText("ganzer Vault · wird je Frage durchsucht");
  await expect(card.locator(".ai-kn-meter-label")).toContainText("„Wissen 2230“");
  // Once added it is greyed out in the picker.
  await card.getByRole("button", { name: "Hinzufügen" }).click();
  await page.getByRole("menuitem", { name: "Ganzer Vault …" }).click();
  const again = page.getByRole("dialog", { name: "Vault hinzufügen" }).getByRole("option", { name: /Wissen 2230/ });
  await expect(again).toBeDisabled();
  await expect(again).toContainText("bereits hinzugefügt");
  await page.getByRole("dialog", { name: "Vault hinzufügen" }).getByRole("button", { name: "Schließen" }).click();

  // A question in the folder: the fitting note goes along, the protected one never.
  const input = page.getByRole("textbox", { name: "Nachricht an die KI" });
  await input.fill("Was kommt ins Hochbeet mit dem Salamander?");
  await input.press("Enter");
  await expect(page.locator(".ai-msg-assistant").first()).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(async () => String(((await api.get("/_test/llm/last")).last?.messages ?? []).filter((m: { role: string }) => m.role === "user").at(-1)?.content ?? ""))
    .toContain("Lärchenholz");
  const sent = JSON.stringify((await api.get("/_test/llm/last")).last);
  expect(sent).toContain('pfad=\\"Garten/Hochbeet.md\\"');
  expect(sent).not.toContain("GEHEIM-KANARIE-2230");
});

test("vault tools switched off by the admin: the knowledge says so, only uploads can be added, no note goes along", async () => {
  await api.put("/admin/ai/settings", { tools: { vaultEnabled: false } });
  try {
    await page.goto(`/#/ai/folder/${folderId}`);
    await page.reload();
    const card = page.locator(".ai-project-card").first();
    await expect(card.getByRole("note")).toContainText("Vom Admin abgeschaltet – Notizen gehen nicht an die KI");
    await expect(card.locator(".ai-kn-item.is-vault")).toHaveClass(/is-off/);
    await expect(card.locator(".ai-kn-item.is-vault")).toContainText("abgeschaltet · wird nicht genutzt");
    await card.getByRole("button", { name: "Hinzufügen" }).click();
    await expect(page.getByRole("menuitem", { name: "Datei hochladen …" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Ganzer Vault …" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Notiz oder Ordner …" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    const input = page.getByRole("textbox", { name: "Nachricht an die KI" });
    await input.fill("Was kommt ins Hochbeet, Salamander?");
    await input.press("Enter");
    await expect.poll(async () => String(((await api.get("/_test/llm/last")).last?.messages ?? []).filter((m: { role: string }) => m.role === "user").at(-1)?.content ?? ""), { timeout: 20_000 }).toContain("Hochbeet, Salamander?");
    expect(JSON.stringify((await api.get("/_test/llm/last")).last)).not.toContain("Lärchenholz");
  } finally {
    await api.put("/admin/ai/settings", { tools: { vaultEnabled: true } });
  }
});
