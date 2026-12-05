import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.21 in the AI mode: folders moved by dragging and by their menu (kept on reload), the presets icon only for real
 * presets, a passage of an answer quoted with "Fragen", the map card under dialogs, the memory in categories and the
 * answer's "i" with input and output apart. Admin and personal settings it changes are set back at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const CONNECTION = "Mock 2.21";
let page: Page;
let before: { settings: Record<string, any>; ai: Record<string, unknown>; chats: Set<string>; folders: Set<string>; memories: Set<string> } | null = null;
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

async function ask(text: string) {
  const input = page.getByRole("textbox", { name: "Nachricht an die KI" });
  await input.fill(text);
  await input.press("Enter");
}
const folderNames = () => page.locator(".ai-folder .ai-folder-name").allTextContents();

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
    memories: new Set(((await api.get("/ai/memories")).memories ?? []).map((c: { id: string }) => c.id)),
  };
  const base = new URL("/api/v1/_test", page.url()).href;
  const conn = (await api.post("/admin/ai/connections", { name: CONNECTION, type: "openai", baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === "mock-model" ? { isDefault: true } : {}) });
  await api.put("/admin/ai/settings", { enabled: true, rateLimitPerMinute: 600, followUps: false, memory: true, tools: { uiEnabled: true, appsEnabled: true } });
  await api.patch("/auth/me/settings", { ai: { think: false, webSearch: false, vaultKnowledge: false, toolsUi: true, toolsApps: true, memory: true } });
});

test.afterAll(async () => {
  if (!page || !before) return;
  for (const c of ((await api.get("/ai/chats")).chats ?? []) as { id: string }[]) if (!before.chats.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  for (const f of ((await api.get("/ai/folders")).folders ?? []) as { id: string }[]) if (!before.folders.has(f.id)) await api.del(`/ai/folders/${f.id}`);
  for (const m of ((await api.get("/ai/memories")).memories ?? []) as { id: string }[]) if (!before.memories.has(m.id)) await api.del(`/ai/memories/${m.id}`);
  const st = before.settings;
  await api.put("/admin/ai/settings", { enabled: st.enabled, rateLimitPerMinute: st.rateLimitPerMinute, followUps: st.followUps, memory: st.memory, tools: { uiEnabled: st.tools.uiEnabled ?? true, appsEnabled: st.tools.appsEnabled ?? true } });
  for (const c of ((await api.get("/admin/ai")).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(`/admin/ai/connections/${c.id}`);
  await api.patch("/auth/me/settings", { ai: before.ai });
});

test("folders move by dragging and by their menu; the order stays after a reload", async () => {
  const ids: string[] = [];
  for (const name of ["Erster", "Zweiter", "Dritter"]) ids.push((await api.post("/ai/folders", { name })).folder.id);
  // Only ours, in front (others of earlier tests behind).
  await api.put("/ai/folders/order", { ids });
  await page.goto("/#/ai");
  await expect.poll(async () => (await folderNames()).slice(0, 3)).toEqual(["Erster", "Zweiter", "Dritter"]);
  const head = (name: string) => page.locator(".ai-folder", { hasText: name }).locator(".ai-folder-head");
  // "Dritter" onto the upper half of "Erster": before it.
  await head("Dritter").dragTo(head("Erster"), { targetPosition: { x: 40, y: 3 } });
  await expect.poll(async () => (await folderNames()).slice(0, 3)).toEqual(["Dritter", "Erster", "Zweiter"]);
  // The menu: "Nach oben" is off for the first one, "Nach unten" moves it.
  await head("Dritter").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /Nach oben/ })).toBeDisabled();
  await page.getByRole("menuitem", { name: /Nach unten/ }).click();
  await expect.poll(async () => (await folderNames()).slice(0, 3)).toEqual(["Erster", "Dritter", "Zweiter"]);
  // Alt+↓ on a focused folder.
  await head("Erster").focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(async () => (await folderNames()).slice(0, 3)).toEqual(["Dritter", "Erster", "Zweiter"]);
  await page.reload();
  await expect.poll(async () => (await folderNames()).slice(0, 3)).toEqual(["Dritter", "Erster", "Zweiter"]);
  // Presets icon: only with a preset; a switch turned off again leaves none; the icon says what and opens the settings.
  await api.patch(`/ai/folders/${ids[1]}`, { settings: { vaultKnowledge: true } });
  await api.patch(`/ai/folders/${ids[1]}`, { settings: { vaultKnowledge: false } });
  await api.patch(`/ai/folders/${ids[2]}`, { settings: { systemPrompt: "Sei knapp." } });
  await page.reload();
  await expect(page.locator(".ai-folder", { hasText: "Zweiter" }).locator(".ai-folder-preset")).toHaveCount(0);
  const preset = page.locator(".ai-folder", { hasText: "Dritter" }).locator(".ai-folder-preset");
  await expect(preset).toHaveAttribute("title", "Voreinstellungen: Anweisungen – ändern …");
  await preset.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
});

test("a passage of an answer is quoted with 'Fragen' and goes with the next question", async () => {
  await page.goto("/#/ai");
  await ask("Erzähl was");
  const answer = page.locator(".ai-msg-assistant .ai-markdown").last();
  await expect(answer).toContainText("Antwort auf: Erzähl was");
  // Select "Erzähl was" in the answer.
  await answer.evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const i = node.textContent!.indexOf("Erzähl was");
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(node, i);
      r.setEnd(node, i + "Erzähl was".length);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(r);
      return;
    }
  });
  const pop = page.locator(".ai-quote-pop");
  await expect(pop).toHaveText("Fragen");
  await pop.click();
  const quote = page.locator(".ai-composer .ai-quote");
  await expect(quote).toContainText("Erzähl was");
  // Removable, and back again.
  await quote.getByRole("button", { name: "Zitat entfernen" }).click();
  await expect(quote).toHaveCount(0);
  await answer.evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el.querySelector("p") ?? el);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
  });
  await pop.click();
  await expect(quote).toContainText("Antwort auf");
  const sent = page.waitForRequest((r) => r.method() === "POST" && /\/ai\/chats\/[^/]+\/messages$/.test(r.url()));
  await ask("Was meinst du damit?");
  const body = (await sent).postDataJSON();
  expect(body.quote.text).toContain("Antwort auf: Erzähl was");
  expect(typeof body.quote.messageId).toBe("string");
  await expect(page.locator(".ai-msg-user").last().locator(".ai-quote.is-sent")).toContainText("Antwort auf");
  await expect(quote).toHaveCount(0);
  const last = (await api.get("/_test/llm/last")).last as { messages: { role: string; content: unknown }[] };
  expect(String(last.messages.filter((m) => m.role === "user").at(-1)?.content)).toMatch(/^<zitat hinweis="[^"]+">\nAntwort auf: Erzähl was/);
  // The answer's "i": output and the input of the last call apart.
  const info = await page.locator(".ai-msg-assistant").last().locator(".ai-info").getAttribute("title");
  expect(info).toMatch(/Kontext beim letzten Aufruf: [\d.]+ Tokens/);
  expect(info).toMatch(/Ausgabe: [\d.]+ Tokens/);
});

test("the map of a card stays under the delete dialog", async () => {
  await page.goto("/#/ai");
  await ask("zeig-route bitte");
  const map = page.locator(".iu-map").last();
  await expect(map).toBeVisible();
  await expect(map).toHaveCSS("isolation", "isolate");
  // The chat's delete dialog over the map: the dialog is on top where both are.
  await page.locator(".ai-chat-item.active").click({ button: "right" });
  await page.getByRole("menuitem", { name: /löschen/i }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const box = (await map.boundingBox())!;
  const top = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest(".modal-backdrop"), [box.x + box.width / 2, box.y + box.height / 2]);
  expect(top).toBe(true);
  await page.keyboard.press("Escape");
});

test("the memory in the settings in categories: move, topic, sort in", async () => {
  await api.post("/ai/memories", { content: "Ich mag kurze Antworten.", category: "antwortstil", topic: "Länge" });
  const loose = (await api.post("/ai/memories", { content: "Der Nutzer arbeitet am Projekt Garten.", category: "sonstiges" })).memory;
  await page.goto("/#/ai");
  await ask("Merk dir: ich heiße Kategorie");
  const note = page.locator(".ai-msg-assistant").last().locator(".ai-remembered");
  await expect(note).toContainText("Person › Name");
  await expect(note).toContainText("Gemerkt: Der Nutzer heißt Kategorie.");
  await note.getByRole("button", { name: "Gedächtnis verwalten" }).click();
  const groups = page.getByRole("group", { name: "Einträge im Gedächtnis" });
  const group = (name: string) => groups.locator(".ai-memory-group", { has: page.locator(".ai-memory-group-head", { hasText: name }) });
  await expect(group("Antwortstil")).toContainText("Länge");
  await expect(group("Person")).toContainText("Der Nutzer heißt Kategorie.");
  await expect(group("Sonstiges")).toContainText("Projekt Garten");
  // Move by the menu.
  await group("Sonstiges").locator("li", { hasText: "Projekt Garten" }).getByRole("button", { name: "Eintrag verschieben" }).click();
  await page.locator(".context-menu").getByText("Arbeit & Projekte", { exact: true }).click();
  await expect(group("Arbeit & Projekte")).toContainText("Projekt Garten");
  await expect(group("Sonstiges")).toHaveCount(0);
  // Fold a group.
  await group("Antwortstil").locator(".ai-memory-group-head").click();
  await expect(group("Antwortstil").locator("li")).toHaveCount(0);
  // Sort in: the topic comes from the (mock) model.
  await api.patch(`/ai/memories/${loose.id}`, { category: "sonstiges", topic: "" });
  await page.getByRole("button", { name: "Einsortieren" }).click();
  await expect(group("Arbeit & Projekte").locator(".ai-memory-topic")).toHaveText("Garten");
  await page.keyboard.press("Escape");
});

test("chat settings with tabs and the preset bar; the preset menu applies, edits, stars; the manager edits and sorts", async () => {
  for (const p of (await api.get("/ai/presets")).presets as { id: string }[]) await api.del(`/ai/presets/${p.id}`);
  const kurz = (await api.post("/ai/presets", { name: "Kurz", symbol: "⚡", description: "Drei Sätze", systemPrompt: "Sei knapp.", params: { temperature: 0.3 }, think: false })).preset;
  await api.post("/ai/presets", { name: "Code", symbol: "🔍", systemPrompt: "Prüfe Code." });
  // The presets are loaded with the page.
  await page.goto("/#/ai");
  await page.reload();
  await page.locator(".ai-header").getByRole("button", { name: "Presets", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Presets" });
  await expect(menu.getByRole("menuitemradio")).toHaveCount(3);
  await expect(menu.getByRole("menuitemradio", { name: /Kurz/ })).toContainText("Drei Sätze");
  await expect(menu.getByRole("menuitemradio", { name: /Kein Preset/ })).toHaveAttribute("aria-checked", "true");
  await menu.getByRole("menuitemradio", { name: /Kurz/ }).click();
  await expect(menu).toHaveCount(0);
  // The settings show the preset; a changed prompt says "geändert" and offers to update it.
  await page.getByRole("button", { name: "Chat-Einstellungen" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator(".ai-preset-bar")).toContainText("Preset „Kurz“");
  await expect(dialog.getByLabel("System-Prompt")).toHaveValue("Sei knapp.");
  await expect(dialog.getByRole("tab")).toHaveText(["Allgemein", "Parameter"]);
  await dialog.getByLabel("System-Prompt").fill("Sei sehr knapp.");
  await dialog.getByRole("tab", { name: "Parameter" }).click();
  await expect(dialog.getByLabel("Temperatur", { exact: true })).toHaveValue("0.3");
  await expect(dialog.locator(".ai-preset-bar .badge")).toHaveText("geändert");
  await dialog.locator(".ai-preset-bar").getByRole("button", { name: "Aktualisieren" }).click();
  await expect(dialog.locator(".ai-preset-bar .badge")).toHaveCount(0);
  await expect.poll(async () => (await api.get("/ai/presets")).presets.find((p: any) => p.id === kurz.id).systemPrompt).toBe("Sei sehr knapp.");
  // A question: the new chat keeps the preset.
  await dialog.getByRole("button", { name: "Fertig" }).click();
  await ask("Hallo Preset");
  await expect(page.locator(".ai-msg-assistant").last()).toContainText("Antwort auf: Hallo Preset");
  const chatId = page.url().split("/").pop()!;
  await expect.poll(async () => (await api.get(`/ai/chats/${chatId}`)).chat.presetId).toBe(kurz.id);
  const last = (await api.get("/_test/llm/last")).last;
  expect(last.messages[0].content).toContain("Sei sehr knapp.");
  expect(last.temperature).toBe(0.3);

  // The pencil opens the manager on that preset: rename, star, sort by keyboard, duplicate, delete with undo.
  await page.locator(".ai-header").getByRole("button", { name: "Presets", exact: true }).click();
  await page.locator(".ai-preset-row-wrap", { hasText: "Code" }).hover();
  await page.getByRole("button", { name: "„Code“ bearbeiten" }).click();
  const manager = page.getByRole("dialog");
  await expect(manager.getByRole("option", { name: /Code/ })).toHaveAttribute("aria-selected", "true");
  await manager.getByLabel("Name", { exact: true }).fill("Code-Review");
  await manager.getByLabel("Name", { exact: true }).press("Enter");
  await expect(manager.getByRole("option", { name: /Code-Review/ })).toBeVisible();
  await manager.getByRole("button", { name: "Als Standard für neue Chats" }).click();
  await expect(manager.getByRole("button", { name: "Standard für neue Chats" })).toHaveAttribute("aria-pressed", "true");
  await manager.getByRole("option", { name: /Code-Review/ }).press("Alt+ArrowUp");
  await expect.poll(async () => ((await api.get("/ai/presets")).presets as { name: string }[]).map((p) => p.name)).toEqual(["Code-Review", "Kurz"]);
  await manager.getByRole("button", { name: "Duplizieren" }).click();
  await expect(manager.locator(".ai-presets-item")).toHaveCount(3);
  await expect(manager.getByRole("option", { name: /Code-Review \(Kopie\)/ })).toHaveAttribute("aria-selected", "true");
  await manager.getByRole("button", { name: "Löschen" }).click();
  await expect(manager.locator(".ai-presets-item")).toHaveCount(2);
  await page.locator(".toast").getByRole("button", { name: "Rückgängig" }).click();
  await expect(manager.locator(".ai-presets-item")).toHaveCount(3);
  await manager.getByRole("button", { name: "Fertig" }).click();

  // A new chat takes the default preset.
  await page.goto("/#/ai");
  await page.reload();
  await page.getByRole("button", { name: "Chat-Einstellungen" }).click();
  await expect(page.getByRole("dialog").locator(".ai-preset-bar")).toContainText("Preset „Code-Review“");
  await expect(page.getByRole("dialog").getByLabel("System-Prompt")).toHaveValue("Prüfe Code.");
  await page.keyboard.press("Escape");
  for (const p of (await api.get("/ai/presets")).presets as { id: string }[]) await api.del(`/ai/presets/${p.id}`);
});
