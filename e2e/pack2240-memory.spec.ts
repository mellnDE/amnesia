import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.24: own categories of the memory. A learned fact lands in an own category (shown by its name under the answer),
 * "Kategorie anlegen" with description, adding to and moving into an own category, the "…" menu (rename, describe,
 * delete → entries go to „Sonstiges“) and the description hidden at phone width. Everything it adds is removed at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const CONNECTION = "Mock 2.24 Gedächtnis";
let page: Page;
let before: { settings: Record<string, any>; ai: Record<string, unknown>; chats: Set<string>; memories: Set<string>; categories: Set<string> } | null = null;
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

const ownIds = async () => ((await api.get("/ai/memory-categories")).categories ?? []).filter((c: { own: boolean }) => c.own).map((c: { id: string }) => c.id) as string[];

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired) await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  const s = (await api.get("/auth/me/settings")).settings;
  const settings = (await api.get("/admin/ai")).settings;
  await api.put("/admin/ai/settings", { enabled: true, rateLimitPerMinute: 600, followUps: false, memory: true });
  before = {
    settings,
    ai: s.ai,
    chats: new Set(((await api.get("/ai/chats")).chats ?? []).map((c: { id: string }) => c.id)),
    memories: new Set(((await api.get("/ai/memories")).memories ?? []).map((c: { id: string }) => c.id)),
    categories: new Set(await ownIds()),
  };
  const base = new URL("/api/v1/_test", page.url()).href;
  const conn = (await api.post("/admin/ai/connections", { name: CONNECTION, type: "openai", baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === "mock-model" ? { isDefault: true } : {}) });
  await api.patch("/auth/me/settings", { ai: { think: false, webSearch: false, vaultKnowledge: false, memory: true } });
});

test.afterAll(async () => {
  if (!page || !before) return;
  for (const c of ((await api.get("/ai/chats")).chats ?? []) as { id: string }[]) if (!before.chats.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  for (const m of ((await api.get("/ai/memories")).memories ?? []) as { id: string }[]) if (!before.memories.has(m.id)) await api.del(`/ai/memories/${m.id}`);
  for (const id of await ownIds()) if (!before.categories.has(id)) await api.del(`/ai/memory-categories/${id}`);
  const st = before.settings;
  await api.put("/admin/ai/settings", { enabled: st.enabled, rateLimitPerMinute: st.rateLimitPerMinute, followUps: st.followUps, memory: st.memory });
  for (const c of ((await api.get("/admin/ai")).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(`/admin/ai/connections/${c.id}`);
  await api.patch("/auth/me/settings", { ai: before.ai });
});

const groups = () => page.getByRole("group", { name: "Einträge im Gedächtnis" });
const group = (name: string) => groups().locator(".ai-memory-group", { has: page.locator(".ai-memory-group-head > span").getByText(name, { exact: true }) });
const more = (name: string) => group(name).getByRole("button", { name: `Kategorie „${name}“ bearbeiten` });

test("own memory categories: learn into one, create, add, move, rename, describe, delete", async () => {
  await api.post("/ai/memory-categories", { name: "Laufen", description: "Training, Wettkämpfe, Schuhe" });
  await page.goto("/#/ai");
  const input = page.getByRole("textbox", { name: "Nachricht an die KI" });
  await input.fill("Merk dir: ich gehe gern Laufen");
  await input.press("Enter");
  // Under the answer the own category by its name.
  const note = page.locator(".ai-msg-assistant").last().locator(".ai-remembered");
  await expect(note).toContainText("Laufen › Training");
  await note.getByRole("button", { name: "Gedächtnis verwalten" }).click();
  await expect(group("Laufen")).toContainText("Der Nutzer mag Laufen.");
  await expect(group("Laufen").locator(".ai-memory-group-desc")).toHaveText("Training, Wettkämpfe, Schuhe");
  // Fixed categories have no "…".
  await expect(groups().locator(".ai-memory-group:not(.is-own) .ai-memory-group-more")).toHaveCount(0);

  // "Kategorie anlegen": a name that exists is refused before sending.
  await page.getByRole("button", { name: "Kategorie anlegen" }).click();
  let dialog = page.getByRole("dialog", { name: "Kategorie anlegen" });
  await dialog.getByLabel("Name").fill("laufen");
  await expect(dialog).toContainText("Die Kategorie gibt es schon.");
  await expect(dialog.getByRole("button", { name: "Anlegen" })).toBeDisabled();
  await dialog.getByLabel("Name").fill("Aquaristik");
  await dialog.getByLabel(/Beschreibung/).fill("Becken, Fische, Pflanzen");
  await expect(dialog).toContainText("Hilft der KI beim Einsortieren");
  await dialog.getByRole("button", { name: "Anlegen" }).click();
  await expect(dialog).toHaveCount(0);
  // Empty own categories show (between "Vorlieben" and "Sonstiges").
  await expect(group("Aquaristik")).toContainText("0");
  await expect(group("Aquaristik").locator(".ai-memory-group-desc")).toHaveText("Becken, Fische, Pflanzen");
  const order = await groups().locator(".ai-memory-group").evaluateAll((els) => els.map((e) => e.getAttribute("data-category")));
  expect(order.indexOf("sonstiges") === -1 || order.indexOf("sonstiges") === order.length - 1).toBe(true);

  // Adding straight into an own category.
  await page.getByRole("textbox", { name: "Neuer Eintrag" }).fill("Mein Becken hat 120 Liter.");
  await page.getByRole("combobox", { name: "Kategorie" }).selectOption({ label: "Aquaristik" });
  await page.getByRole("button", { name: "Hinzufügen" }).click();
  await expect(group("Aquaristik")).toContainText("Mein Becken hat 120 Liter.");

  // Moving an entry into an own category.
  await group("Laufen").locator("li", { hasText: "Der Nutzer mag Laufen." }).getByRole("button", { name: "Eintrag verschieben" }).click();
  await page.locator(".context-menu").getByText("Aquaristik", { exact: true }).click();
  await expect(group("Aquaristik")).toContainText("Der Nutzer mag Laufen.");
  await expect(group("Laufen")).toContainText("0");

  // "…" → rename.
  await more("Aquaristik").click();
  await page.getByRole("menuitem", { name: "Umbenennen …" }).click();
  dialog = page.getByRole("dialog", { name: "Kategorie umbenennen" });
  await dialog.getByRole("textbox").fill("Aquarium");
  await dialog.getByRole("button", { name: "Umbenennen" }).click();
  await expect(group("Aquarium")).toContainText("Mein Becken hat 120 Liter.");

  // "…" → description.
  await more("Aquarium").click();
  await page.getByRole("menuitem", { name: "Beschreibung …" }).click();
  dialog = page.getByRole("dialog", { name: "Beschreibung" });
  await dialog.getByRole("textbox").fill("Fische und Wasserwerte");
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(group("Aquarium").locator(".ai-memory-group-desc")).toHaveText("Fische und Wasserwerte");

  // Kept after a reload of the list (from the server).
  const cats = (await api.get("/ai/memory-categories")).categories as { name: string; description: string }[];
  expect(cats.find((c) => c.name === "Aquarium")?.description).toBe("Fische und Wasserwerte");

  // "…" → delete: the entries go to „Sonstiges“.
  await more("Aquarium").click();
  await page.getByRole("menuitem", { name: "Löschen …" }).click();
  dialog = page.getByRole("dialog", { name: "Kategorie „Aquarium“ löschen?" });
  await expect(dialog).toContainText("Die 2 Einträge bleiben erhalten und wandern nach „Sonstiges“.");
  await dialog.getByRole("button", { name: "Löschen" }).click();
  await expect(group("Aquarium")).toHaveCount(0);
  await expect(group("Sonstiges")).toContainText("Mein Becken hat 120 Liter.");
  await expect(group("Sonstiges")).toContainText("Der Nutzer mag Laufen.");
  expect(((await api.get("/ai/memory-categories")).categories as { name: string }[]).some((c) => c.name === "Aquarium")).toBe(false);
});

test("at phone width the description is hidden, the „…“ stays", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(group("Laufen")).toBeVisible();
  await expect(group("Laufen").locator(".ai-memory-group-desc")).toBeHidden();
  await expect(more("Laufen")).toBeVisible();
  // Nothing sticks out sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.keyboard.press("Escape");
});
