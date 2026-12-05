import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { expect, test, type Browser, type Page } from "./pw";
import { openAppSettings } from "./open-settings";
import seed from "../dev/seed.example.json" with { type: "json" };
import { searchFirstIcon, setSearchFirst } from "./web-search";

/**
 * 2.19, tester T6-B: the AI features K1–K12 in the browser against the mock LLM (AI_MOCK=1).
 * K1 notes as context (`@`/`[[` menu, chips, drag from the tree, protected "ausgelassen"), K2 vault knowledge (sources
 * "Aus dem Vault", citation opens the note, protected notes never searched), K3 folder projects (knowledge, live
 * instructions), K7 context ring, K12 thumbs with reasons and the admin statistics, K11 comparison, K5 tags and title,
 * K8 read aloud (live voice, browser voice, protected note only in the browser), K6 daily review widget, K10 import of
 * ChatGPT/Claude exports and chat tags, K4 similar notes, K9 ghost text. Admin and personal settings it changes are
 * set back at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
/** Test password of the protection made here (local E2E server only). */
const SECRET = "t6b-geheim-test-pass";
/** A word only the protected note holds (built here, so the spec's source is no match). */
const SECRET_WORD = ["Zebra", "fink", "Q9"].join("");
let page: Page;
let vault = "";
let neighbour = "";
const api = {
  get: async (url: string, p = page) => (await p.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}, p = page) => (await p.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown, p = page) => (await p.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: async (url: string, data: unknown, p = page) => (await p.request.put(`/api/v1${url}`, { headers: CSRF, data })).json(),
  del: (url: string, p = page) => p.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
/** The last request the mock LLM answered (main answers and the note tasks). */
const lastLlm = async () => (await api.get("/_test/llm/last")).last as { model: string; messages: { role: string; content: unknown }[] };
const systemOf = (b: Awaited<ReturnType<typeof lastLlm>>) => b.messages.filter((m) => m.role === "system").map((m) => String(m.content)).join("\n");
const read = async (p: string) => (await api.get(`/vaults/${vault}/content?path=${encodeURIComponent(p)}`)).content as string;

type Opts = { width?: number; height?: number; dark?: boolean; en?: boolean; touch?: boolean };
async function login(browser: Browser, o: Opts = {}) {
  const ctx = await browser.newContext({
    viewport: { width: o.width ?? 1280, height: o.height ?? 800 },
    locale: o.en ? "en-US" : "de-DE",
    colorScheme: o.dark ? "dark" : "light",
    hasTouch: !!o.touch,
    isMobile: !!o.touch,
  });
  const p = await ctx.newPage();
  await p.goto("/");
  await p.getByLabel(/^(Benutzername|Username)$/).fill(admin.username);
  await p.getByLabel(/^(Passwort|Password)$/).fill(admin.password);
  await p.getByRole("button", { name: /^(Anmelden|Sign in)$/ }).click();
  await expect(p.getByRole("heading", { name: /^(Meine Vaults|My vaults)$/ }).or(p.getByRole("tree"))).toBeVisible();
  return p;
}
const input = (p: Page) => p.getByLabel(/^(Nachricht an die KI|Message to the AI)$/).last();
async function send(p: Page, text: string) {
  await input(p).fill(text);
  await p.getByRole("button", { name: /^(Senden|Send)$/ }).last().click();
}
/** Opens a note and the AI panel beside it. */
async function openPanel(p: Page, file: string) {
  await p.goto(`/#/vault/${vault}/${encodeURIComponent(file)}`);
  await expect(p.locator(".cm-content").or(p.locator(".markdown-body")).first()).toBeVisible();
  await p.getByRole("button", { name: /^Ask AI$/ }).first().click();
  const panel = p.locator(".ai-vault-panel");
  await expect(input(p)).toBeVisible();
  return panel;
}
const doc = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    return ((el?.cmTile ?? el?.cmView)?.view?.state.doc.toString() ?? "") as string;
  });

let models: { id: string; modelId: string }[] = [];
let before: { settings: any; ai: any; editor: any; home: any; chats: Set<string>; folders: Set<string> };

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired) await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  const s = (await api.get("/auth/me/settings")).settings;
  before = {
    settings: (await api.get("/admin/ai")).settings,
    ai: s.ai,
    editor: s.editor,
    home: s.home,
    chats: new Set(((await api.get("/ai/chats")).chats ?? []).map((c: { id: string }) => c.id)),
    folders: new Set(((await api.get("/ai/folders")).folders ?? []).map((f: { id: string }) => f.id)),
  };
  const base = new URL("/api/v1/_test", page.url()).href;
  const conn = (await api.post("/admin/ai/connections", { name: "Mock 219B", type: "openai", baseUrl: `${base}/llm` })).connection;
  models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models;
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === "mock-model" ? { isDefault: true } : {}) });
  await api.put("/admin/ai/settings", { enabled: true, rateLimitPerMinute: 600, followUps: false });
  await api.patch("/auth/me/settings", { ai: { think: false, webSearch: false, vaultKnowledge: false, vaultKnowledgePanel: true } });
  vault = (await api.post("/vaults", { name: "KI 219-B" })).vault.id;
  const notes: Record<string, string> = {
    "Reise.md": "# Reise nach Kiel\n\nDie Fähre ab Kiel fährt jeden Abend um 14 Uhr nach Oslo vom Fjordkai219.\n",
    "Rezepte/Pfannkuchen.md": "# Pfannkuchen\n\nMehl, Milch, Eier und eine Prise Salz verrühren. #kochen\n",
    "Rezepte/Suppe.md": "# Kürbissuppe\n\nKürbis und Ingwer kochen. #kochen #herbst\n",
    "Projekt/Ziele.md": "# Ziele\n\nDas Projekt Leuchtturm soll bis Dezember fertig sein.\n",
    "Projekt/Team.md": "# Team\n\nAnna leitet das Projekt Leuchtturm, Ben macht das Design.\n",
    "Geheim.md": `${SECRET_WORD} steht nur hier. Fähre Kiel Oslo.\n`,
    "Eintopf.md": "Herbstlicher Eintopf\n\nMit Kürbis und Linsen kochen.\n",
  };
  for (const [p, content] of Object.entries(notes)) await api.post(`/vaults/${vault}/files`, { path: p, type: "file", content });
  // The search and the pickers go over all vaults of the user. In a full run other specs' vaults are there too, so a
  // neighbour with the same note names is always there: nothing here may rely on a single vault.
  neighbour = (await api.post("/vaults", { name: "Nachbar 219-B" })).vault.id;
  await api.post(`/vaults/${neighbour}/files`, { path: "Reise.md", type: "file", content: "# Reise nach Kiel\n\nDie Fähre ab Kiel fährt morgens.\n" });
  await api.post(`/vaults/${neighbour}/files`, { path: "Projekt/Alt.md", type: "file", content: "# Alt\n" });
  const r = await page.request.post(`/api/v1/vaults/${vault}/protections`, { headers: CSRF, data: { path: "Geheim.md", password: SECRET, lockRead: true } });
  expect(r.ok()).toBe(true);
  // The page learnt at login that Ask AI was off.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Meine Vaults" })).toBeVisible();
});

test.afterAll(async () => {
  for (const c of ((await api.get("/ai/chats")).chats ?? []) as { id: string }[]) if (!before.chats.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  for (const c of ((await api.get("/ai/chats?archived=1")).chats ?? []) as { id: string }[]) if (!before.chats.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  for (const f of ((await api.get("/ai/folders")).folders ?? []) as { id: string }[]) if (!before.folders.has(f.id)) await api.del(`/ai/folders/${f.id}`);
  const st = before.settings;
  await api.put("/admin/ai/settings", { enabled: st.enabled, rateLimitPerMinute: st.rateLimitPerMinute, followUps: st.followUps, embeddings: st.embeddings, ghostText: st.ghostText, voice: st.voice });
  for (const c of ((await api.get("/admin/ai")).connections ?? []).filter((c: { name: string }) => c.name === "Mock 219B")) await api.del(`/admin/ai/connections/${c.id}`);
  await api.patch("/auth/me/settings", { ai: before.ai, editor: before.editor, ...(before.home ? { home: before.home } : {}) });
  await api.del(`/vaults/${vault}`);
  await api.del(`/vaults/${neighbour}`);
});

/* ---------------- K1 ---------------- */

test("K1: @ and [[ pick notes as chips, a protected note is only shown as left out and never sent", async () => {
  const panel = await openPanel(page, "Reise.md");
  const box = input(page);
  await box.click();
  await box.pressSequentially("Was steht in @Pfann", { delay: 20 });
  const menu = page.locator("#ai-note-menu");
  await expect(menu.getByRole("option", { name: /Pfannkuchen/ })).toBeVisible();
  await box.press("Enter");
  await expect(panel.locator(".ai-note-chip", { hasText: "Pfannkuchen" })).toContainText("Notiz · KI 219-B");
  await expect(box).toHaveValue("Was steht in ");
  // A protected note shows a lock and cannot be taken.
  await box.pressSequentially(" [[Geh", { delay: 40 });
  // Other specs' vaults can hold a "Geheim" too; the first one is the selection Enter acts on.
  const locked = menu.getByRole("option", { name: /Geheim/ }).first();
  await expect(locked).toHaveAttribute("aria-disabled", "true");
  await expect(locked).toContainText("geschützt");
  await box.press("Enter");
  await expect(panel.locator(".ai-note-chip")).toHaveCount(1);
  await box.press("Escape");
  await expect(menu).toHaveCount(0);
  await box.fill("Was steht in den Notizen");
  // Dragged from the tree: the protected note becomes a chip "geschützt · ausgelassen", a folder its notes.
  await page.getByRole("treeitem", { name: /Geheim/ }).dragTo(box);
  await expect(panel.locator(".ai-note-chip.is-locked")).toContainText("geschützt · ausgelassen");
  await page.getByRole("treeitem", { name: /^Projekt/ }).dragTo(box);
  await expect(panel.locator(".ai-note-chip", { hasText: "Projekt" })).toContainText("Ordner");
  await expect(searchFirstIcon(panel)).toHaveCount(1);
  await setSearchFirst(panel, false);
  await page.getByRole("button", { name: /^Senden$/ }).last().click();
  // The question carries the notes; the protected one never reaches the model.
  await expect(panel.locator(".ai-msg-notes")).toContainText("Pfannkuchen");
  await expect(panel.locator(".ai-msg-assistant").last()).toContainText("Antwort auf");
  const sent = JSON.stringify((await lastLlm()).messages);
  expect(sent).toContain("Prise Salz");
  expect(sent).toContain("Projekt Leuchtturm");
  expect(sent).not.toContain(SECRET_WORD);
  await setSearchFirst(panel, true);
  await expect.poll(async () => (await api.get("/auth/me/settings")).settings.ai.vaultKnowledgePanel).toBe(true);
});

/* ---------------- K2 ---------------- */

test("K2: vault knowledge finds the note, cites it, opens it at the place; protected notes are never searched", async () => {
  await page.goto("/#/ai");
  await expect(input(page)).toBeVisible();
  await expect(searchFirstIcon(page)).toHaveCount(0);
  await setSearchFirst(page, true);
  await expect.poll(async () => (await api.get("/auth/me/settings")).settings.ai.vaultKnowledge).toBe(true);
  // The word only this vault's note holds puts it first, whatever else the other vaults hold.
  await send(page, "Wann fährt die Fähre ab Kiel Fjordkai219");
  const sources = page.locator(".ai-vault-sources").last();
  await expect(sources).toContainText(/Aus (dem Vault|\d+ Vaults) · gesucht nach/);
  const ours = sources.locator(".ai-source.is-note").filter({ hasText: "KI 219-B" });
  await expect(ours).toHaveCount(1);
  await expect(ours).toContainText("Reise");
  await expect(sources.locator(".ai-source.is-note").first()).toContainText("KI 219-B");
  await expect(sources).toContainText("Geschützte Bereiche werden nie durchsucht.");
  expect(JSON.stringify((await lastLlm()).messages)).not.toContain(SECRET_WORD);
  // The citation [1] opens the note at the found place.
  await page.locator(".ai-cite.is-note").first().click();
  await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash))).toBe(`#/vault/${vault}/Reise.md`);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("Kiel");
  await page.goBack();
  // A word only the protected note holds: nothing found, the same fixed hint.
  await send(page, `Was weißt du über ${SECRET_WORD}`);
  const second = page.locator(".ai-vault-sources").last();
  await expect(second).toContainText("Vault-Wissen: Keine passenden Notizen gefunden");
  await expect(second).toContainText("Geschützte Bereiche werden nie durchsucht.");
  await expect(second.locator(".ai-source.is-note")).toHaveCount(0);
  const asked = (await lastLlm()).messages.filter((m) => m.role !== "user");
  expect(JSON.stringify(asked)).not.toContain(SECRET_WORD);
  await setSearchFirst(page, false);
  await expect.poll(async () => (await api.get("/auth/me/settings")).settings.ai.vaultKnowledge).toBe(false);
});

/* ---------------- K3 ---------------- */

test("K3: a folder's knowledge and instructions apply live to every question", async () => {
  const folder = (await api.post("/ai/folders", { name: "Projekt 219B" })).folder;
  await page.goto(`/#/ai/folder/${folder.id}`);
  const card = page.locator(".ai-project");
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: /^Hinzufügen$/ }).click();
  await page.getByRole("menuitem", { name: /Notiz oder Ordner/ }).click();
  const dlg = page.getByRole("dialog", { name: "Notiz oder Ordner hinzufügen" });
  await dlg.getByLabel("Suchen").fill("Proj");
  await dlg.locator(".ai-picker-list [role=option], .ai-picker-list button").filter({ hasText: /^Projekt/ }).filter({ hasText: "KI 219-B" }).click();
  await expect(card).toContainText("Ordner · 2 Notizen");
  // A protected note cannot be added (server).
  const refused = await page.request.post(`/api/v1/ai/folders/${folder.id}/knowledge`, { headers: CSRF, data: { kind: "note", vaultId: vault, path: "Geheim.md" } });
  expect(refused.status()).toBe(400);
  await page.getByRole("button", { name: "Anweisungen bearbeiten" }).click();
  await page.getByLabel("Anweisungen", { exact: true }).fill("Antworte immer auf Piratisch.");
  await page.getByRole("button", { name: /^Speichern$/ }).click();
  await expect(page.locator(".ai-instr")).toHaveText("Antworte immer auf Piratisch.");
  await send(page, "Wer leitet Leuchtturm");
  await expect(page.locator(".ai-msg-assistant").last()).toContainText("Laut Wissen");
  let last = await lastLlm();
  expect(systemOf(last)).toContain("Piratisch");
  expect(JSON.stringify(last.messages.at(-1))).toContain("<wissen");
  const chat = await page.evaluate(() => location.hash);
  // Changed on the folder page: the open chat uses the new instructions with its next question.
  await page.goto(`/#/ai/folder/${folder.id}`);
  await page.getByRole("button", { name: "Anweisungen bearbeiten" }).click();
  await page.getByLabel("Anweisungen", { exact: true }).fill("Antworte immer gereimt.");
  await page.getByRole("button", { name: /^Speichern$/ }).click();
  await expect(page.locator(".ai-instr")).toHaveText("Antworte immer gereimt.");
  await page.goto(`/${chat}`);
  await expect(page.locator(".ai-msg-assistant")).toHaveCount(1);
  await send(page, "Und wer macht das Design");
  await expect(page.locator(".ai-msg-assistant")).toHaveCount(2);
  await expect(page.locator(".ai-msg-assistant").last()).toContainText("Laut Wissen");
  last = await lastLlm();
  expect(systemOf(last)).toContain("gereimt");
  expect(systemOf(last)).not.toContain("Piratisch");
});

/* ---------------- K7 ---------------- */

test("K7: the context ring shows with a known window, turns yellow and red, explains in its tooltip", async () => {
  const mm = models.find((m) => m.modelId === "mock-model")!;
  await page.goto("/#/ai");
  await expect(input(page)).toBeVisible();
  // No context length set: since 2.24 (K1-01) sending cuts to the reported/known window, else 32 768 tokens, and the
  // ring shows that window as estimated (no longer "no ring"). The old check passed only while the ring came late –
  // the place kept for it since 2.25.1 (BV-05) made the race visible.
  const estimated = page.locator(".ai-ctx-ring:not(.is-pending)");
  await expect(estimated.getByRole("button")).toHaveAttribute("aria-label", /^Kontext: ~\d+ von 32\.768 Tokens/);
  await api.patch(`/admin/ai/models/${mm.id}`, { params: { contextLength: 2048 } });
  await page.reload();
  const ring = page.locator(".ai-ctx-ring");
  await expect(ring).toHaveClass(/is-ok/);
  await expect(ring.getByRole("button")).toHaveAttribute("aria-label", /^Kontext: ~\d+ von 2\.048 Tokens \(0 %\)$/);
  await input(page).fill("x".repeat(6800));
  await expect(ring).toHaveClass(/is-warn/);
  await ring.getByRole("button").hover();
  const tip = page.locator(".ai-ctx-tip");
  await expect(tip).toContainText(/Kontext 8\d %/);
  await expect(tip).toContainText("Eingabe");
  await expect(tip).toContainText("Nicht mitgezählt");
  await input(page).fill("x".repeat(8000));
  await expect(ring).toHaveClass(/is-full/);
  await expect(tip).toContainText("Das Kontextfenster ist bald voll");
  await input(page).fill("");
  await expect(ring).toHaveClass(/is-ok/);
  // In the vault's panel a note chip counts.
  const panel = await openPanel(page, "Reise.md");
  const pr = panel.locator(".ai-ctx-ring button");
  await expect(pr).toHaveAttribute("aria-label", /Kontext/);
  const n = async () => Number(/~([\d.]+)/.exec((await pr.getAttribute("aria-label")) ?? "")![1].replace(/\./g, ""));
  await expect.poll(n).toBeGreaterThan(0);
  const without = await n();
  await input(page).pressSequentially("@Suppe", { delay: 30 });
  await expect(page.locator("#ai-note-menu").getByRole("option", { name: /Kürbissuppe|Suppe/ })).toBeVisible();
  await input(page).press("Enter");
  await expect.poll(n).toBeGreaterThan(without);
  await api.patch(`/admin/ai/models/${mm.id}`, { params: { contextLength: null } });
});

/* ---------------- K12 / K11 ---------------- */

test("K12/K11: thumbs with reasons, admin statistics; compare with a second model and take one", async () => {
  await page.goto("/#/ai");
  // The hash change does not reload: the previous test's vault panel may still hold the input for a moment.
  await expect(page.locator(".ai-vault-panel")).toHaveCount(0);
  await send(page, "Erste Frage zum Bewerten");
  const msg = page.locator(".ai-msg-assistant").last();
  await expect(msg.getByRole("button", { name: "Gute Antwort" })).toBeVisible();
  const saved = page.waitForResponse((r) => /\/ai\/messages\/[^/]+\/feedback$/.test(r.url()) && r.request().method() === "PUT");
  await msg.getByRole("button", { name: "Schlechte Antwort" }).click();
  await saved;
  await expect(page.getByText("Was war nicht gut?")).toBeVisible();
  await page.getByRole("button", { name: /^Zu lang$/ }).click();
  await page.getByRole("button", { name: /^Falsch$/ }).click();
  await page.getByLabel("Mehr dazu (optional)").fill("zu ausführlich");
  const withReasons = page.waitForResponse((r) => /\/feedback$/.test(r.url()) && r.request().method() === "PUT" && /zu ausführlich/.test(r.request().postData() ?? ""));
  await page.getByRole("button", { name: /^Fertig$/ }).last().click();
  const body = JSON.parse((await withReasons).request().postData()!);
  expect(body).toMatchObject({ rating: -1, comment: "zu ausführlich" });
  expect(body.reasons.sort()).toEqual(["long", "wrong"]);
  await expect(msg.getByRole("button", { name: "Schlechte Antwort" })).toHaveAttribute("aria-pressed", "true");
  await msg.getByRole("button", { name: "Gute Antwort" }).click();
  await expect(msg.getByRole("button", { name: "Gute Antwort" })).toHaveAttribute("aria-pressed", "true");
  await expect(msg.getByRole("button", { name: "Schlechte Antwort" })).toHaveAttribute("aria-pressed", "false");
  // K11 at the answer: both side by side, "Diese nehmen" keeps one, the other stays a variant.
  await msg.getByRole("button", { name: "Antwort neu erzeugen" }).click();
  await page.getByRole("menuitem", { name: /Mit anderem Modell vergleichen/ }).hover();
  await page.getByRole("menuitem", { name: /^mock-reasoner$/ }).click();
  const arena = page.locator(".ai-arena");
  await expect(arena.locator(".ai-arena-col")).toHaveCount(2);
  await expect(arena.getByRole("button", { name: "Diese nehmen" })).toHaveCount(2);
  await expect(arena.getByRole("button", { name: "Diese nehmen" }).last()).toBeEnabled({ timeout: 15_000 });
  await arena.getByRole("button", { name: "Diese nehmen" }).last().click();
  await expect(arena).toHaveCount(0);
  await expect(page.getByText("2/2")).toBeVisible();
  await page.getByRole("button", { name: "Vorherige Variante" }).last().click();
  await expect(page.getByText("1/2")).toBeVisible();
  // As a mode of the model menu: every question goes to both; "Beide gleich gut" rates both.
  await page.goto("/#/ai");
  await page.getByRole("button", { name: /mock-model/ }).first().click();
  await page.getByRole("menuitem", { name: /Mit zweitem Modell vergleichen/ }).click();
  await page.getByRole("menuitemradio", { name: /^mock-vision/ }).click();
  await expect(page.locator(".ai-arena-chip")).toContainText("Vergleich mit mock-vision");
  await send(page, "Zweite Frage im Vergleichsmodus");
  await expect(page.locator(".ai-arena .ai-arena-col")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Beide gleich gut" })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole("button", { name: "Beide gleich gut" }).click();
  await expect(page.locator(".ai-arena")).toHaveCount(0);
  await page.getByRole("button", { name: "Vergleich beenden" }).click();
  await expect(page.locator(".ai-arena-chip")).toHaveCount(0);
  // Admin statistics: ratings per model (numbers only).
  await page.goto("/#/admin/ki/statistik");
  const title = page.locator(".ai-stats-title", { hasText: "Bewertungen je Modell" });
  await expect(title).toBeVisible();
  const table = title.locator("xpath=following-sibling::*[1]");
  await expect(table).toContainText("mock-model");
  await expect(table).toContainText("mock-vision");
  await expect(table).not.toContainText("zu ausführlich");
});

/* ---------------- K5 ---------------- */

test("K5: tags and a title suggested for a note; chips take tags, the title renames after asking", async () => {
  await page.goto(`/#/vault/${vault}/${encodeURIComponent("Eintopf.md")}`);
  await expect(page.locator(".cm-content")).toBeVisible();
  const more = page.getByRole("button", { name: "Weitere Aktionen" }).first();
  await more.click();
  await page.getByRole("menuitem", { name: /^Tags vorschlagen$/ }).click();
  const chips = page.locator(".ai-sugg-chip");
  await expect(chips).toHaveText(["#kochen", "#herbst", /#mock-neu\s*NEU/i]);
  await expect(page.locator(".ai-sugg-bar")).toContainText("3 Vorschläge · 2 schon im Vault benutzt");
  await page.getByRole("button", { name: "Tag #kochen übernehmen" }).click();
  await expect.poll(() => read("Eintopf.md")).toContain("tags:\n  - kochen");
  await page.getByRole("button", { name: /^Alle übernehmen$/ }).click();
  await expect.poll(() => read("Eintopf.md")).toMatch(/- kochen\n\s+- herbst\n\s+- mock-neu/);
  await expect(chips).toHaveCount(0);
  await more.click();
  await page.getByRole("menuitem", { name: /^Titel vorschlagen$/ }).click();
  const sugg = page.locator(".ai-title-sugg");
  await expect(sugg).toContainText("Titelvorschlag: Herbstlicher Eintopf");
  await sugg.getByRole("button", { name: /^Übernehmen$/ }).click();
  const dlg = page.getByRole("dialog", { name: "Notiz umbenennen?" });
  await expect(dlg).toContainText("„Eintopf“ wird zu „Herbstlicher Eintopf“");
  await dlg.getByRole("button", { name: /^Umbenennen$/ }).click();
  await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash))).toBe(`#/vault/${vault}/Herbstlicher Eintopf.md`);
  // A read-protected note offers neither.
  await page.goto(`/#/vault/${vault}/${encodeURIComponent("Geheim.md")}`);
  await expect(page.getByRole("button", { name: /^Entsperren$/ }).last()).toBeVisible();
  await more.click();
  await expect(page.getByRole("menuitem").first()).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /vorschlagen/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

/* ---------------- K8 ---------------- */

test("K8: read aloud with a live voice in pieces, the browser voice, a protected note only in the browser", async ({ browser }) => {
  const base = new URL("/api/v1/_test", page.url()).href;
  await api.put("/admin/ai/settings", { voice: { enabled: true, sttEngine: "server", ttsEngine: "server", tone: "neutral", url: `${base}/voice/v1`, sttModel: "mock-stt", ttsModel: "mock-tts", voices: "eva, kerstin" } });
  await api.patch("/auth/me/settings", { ai: { readAloud: "live" } });
  const p = await login(browser);
  // The browser's voice is counted, not played (headless Chrome has none).
  await p.addInitScript(() => {
    (window as any).__spoken = [];
    if (window.speechSynthesis)
      window.speechSynthesis.speak = (u: SpeechSynthesisUtterance) => {
        (window as any).__spoken.push(u.text);
        setTimeout(() => u.onend?.(new Event("end") as SpeechSynthesisEvent), 30);
      };
  });
  const speaks: string[] = [];
  p.on("request", (r) => r.url().includes("/ai/speak") && speaks.push(String(r.postDataJSON()?.text ?? "")));
  const spoken = () => p.evaluate(() => (window as any).__spoken as string[]);
  await p.goto("/#/ai");
  await p.reload();
  await send(p, "Lies mir das vor.");
  const msg = p.locator(".ai-msg-assistant").last();
  await expect(msg).toContainText("Antwort auf");
  await msg.getByRole("button", { name: "Stimme wählen" }).click();
  await expect(p.getByRole("menuitemradio")).toHaveText(["Eva", "Kerstin", "Browser-Stimme"]);
  await p.getByRole("menuitemradio", { name: "Kerstin" }).click();
  await msg.getByRole("button", { name: /^Vorlesen$/ }).click();
  await expect.poll(() => speaks.length).toBeGreaterThan(0);
  expect(speaks[0]).toContain("Antwort auf");
  expect(await spoken()).toEqual([]);
  await expect(msg.getByRole("button", { name: /^Vorlesen$/ })).toBeVisible({ timeout: 15_000 });
  await msg.getByRole("button", { name: "Stimme wählen" }).click();
  await p.getByRole("menuitemradio", { name: "Browser-Stimme" }).click();
  // The choice is saved 400 ms later: under load that save came after the "live" patch below and won (2.25.1).
  await expect.poll(async () => (await (await p.request.get("/api/v1/auth/me/settings")).json()).settings?.ai?.readAloud).toBe("browser");
  speaks.length = 0;
  await msg.getByRole("button", { name: /^Vorlesen$/ }).click();
  await expect.poll(spoken).toEqual([expect.stringContaining("Antwort auf")]);
  expect(speaks).toEqual([]);
  // Live again; an unlocked protected note never goes to the server's voice.
  await api.patch("/auth/me/settings", { ai: { readAloud: "live" } }, p);
  await p.goto(`/#/vault/${vault}/${encodeURIComponent("Geheim.md")}`);
  await p.reload();
  await p.getByRole("button", { name: /^Entsperren$/ }).last().click();
  await p.getByRole("dialog").locator("input[type=password]").fill(SECRET);
  await p.getByRole("dialog").locator("input[type=password]").press("Enter");
  await expect(p.locator(".cm-content")).toContainText(SECRET_WORD);
  await p.evaluate(() => ((window as any).__spoken = []));
  speaks.length = 0;
  await p.getByRole("button", { name: "Weitere Aktionen" }).first().click();
  await p.getByRole("menuitem", { name: /^Notiz vorlesen$/ }).click();
  await expect.poll(spoken).toEqual([expect.stringContaining(SECRET_WORD)]);
  expect(speaks).toEqual([]);
  // An open note is read by the live voice.
  await p.goto(`/#/vault/${vault}/${encodeURIComponent("Reise.md")}`);
  await expect(p.locator(".cm-content")).toContainText("Fähre");
  await p.getByRole("button", { name: "Weitere Aktionen" }).first().click();
  await p.getByRole("menuitem", { name: /^Notiz vorlesen$/ }).click();
  await expect.poll(() => speaks.join(" ")).toContain("Fähre ab Kiel");
  await p.context().close();
  await api.put("/admin/ai/settings", { voice: before.settings.voice });
  await api.patch("/auth/me/settings", { ai: { readAloud: before.ai.readAloud, liveVoice: before.ai.liveVoice } });
});

/* ---------------- K6 ---------------- */

test("K6: the daily review widget sums up today's notes and goes into the daily note", async () => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Meine Vaults" })).toBeVisible();
  const add = page.getByRole("button", { name: /^Widgets hinzufügen$/ });
  if (await add.isVisible()) await add.click();
  else await page.getByRole("button", { name: "Widgets anpassen" }).click({ force: true });
  await page.locator(".home-widgets-bar").getByRole("button", { name: /^Widget$/ }).click();
  await page.getByRole("menuitem", { name: /^Tagesrückblick$/ }).click();
  await page.locator(".home-widgets-bar").getByRole("button", { name: /^Fertig$/ }).click();
  const widget = page.locator(".widget-review");
  await expect(widget).toContainText("Notizen geändert");
  // A review made earlier today (another run) offers "Neu" instead.
  await widget.getByRole("button", { name: /^(Zusammenfassen|Neu)$/ }).click();
  await expect(widget.getByRole("button", { name: /^In Tagesnotiz$/ })).toBeVisible({ timeout: 15_000 });
  // The neighbour's "Reise" is in the review too; the link's title names the vault.
  await expect(widget.locator('a[title="KI 219-B"]', { hasText: "Reise" })).toBeVisible();
  await expect(widget).not.toContainText(SECRET_WORD);
  await widget.getByRole("button", { name: /^In Tagesnotiz$/ }).click();
  // With several writable vaults a menu asks which one. isVisible() does not wait: first wait for one of the two.
  const inVault = page.getByRole("menuitem", { name: /KI 219-B/ });
  const inserted = page.locator(".toast", { hasText: "Rückblick in die Tagesnotiz eingefügt." });
  await expect(inVault.or(inserted).first()).toBeVisible();
  if (await inVault.isVisible()) await inVault.click();
  await expect(inserted).toBeVisible();
  const daily = ((await api.get(`/vaults/${vault}/tree`)).entries as { path: string }[]).map((e) => e.path).find((x) => /\d{4}-\d{2}-\d{2}\.md$/.test(x));
  expect(daily).toBeTruthy();
  await expect.poll(() => read(daily!)).toMatch(/## Tagesrückblick \(KI\)\n\n- \[\[[^\]]+\]\]: Mock-Änderung/);
  expect(await read(daily!)).not.toContain(SECRET_WORD);
  await api.patch("/auth/me/settings", { home: before.home ?? { widgets: [] } });
});

/* ---------------- K10 ---------------- */

/** A small ChatGPT export (two chats, the first with two variants of an answer) and a Claude export as ZIP. */
function exportFiles() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t6b-import-"));
  const t = Math.floor(Date.now() / 1000) - 3600;
  const node = (id: string, parent: string | null, children: string[], role: string | null, text = "", ct = t) => ({
    id,
    parent,
    children,
    message: role ? { id, author: { role }, create_time: ct, content: { content_type: "text", parts: [text] }, metadata: role === "assistant" ? { model_slug: "gpt-4o" } : {} } : null,
  });
  const chatgpt = [
    {
      title: "Import Brotbacken",
      create_time: t,
      update_time: t + 5,
      current_node: "a2",
      id: "conv-219b-1",
      mapping: {
        root: node("root", null, ["u1"], null),
        u1: node("u1", "root", ["a1", "a1b"], "user", "Wie backe ich Brot?", t + 1),
        a1: node("a1", "u1", ["u2"], "assistant", "Mit Mehl, Wasser und Hefe.", t + 2),
        a1b: node("a1b", "u1", [], "assistant", "Sauerteig ist besser.", t + 3),
        u2: node("u2", "a1", ["a2"], "user", "Wie lange gehen lassen?", t + 4),
        a2: node("a2", "u2", [], "assistant", "Etwa eine Stunde.", t + 5),
      },
    },
    { title: "Import Zweiter", create_time: t, update_time: t + 9, current_node: "y", id: "conv-219b-2", mapping: { r: node("r", null, ["x"], null), x: node("x", "r", ["y"], "user", "Hallo", t + 6), y: node("y", "x", [], "assistant", "Hallo zurück", t + 7) } },
  ];
  fs.writeFileSync(path.join(dir, "conversations.json"), JSON.stringify(chatgpt));
  const claudeDir = path.join(dir, "claude");
  fs.mkdirSync(claudeDir);
  const iso = (s: number) => new Date((t + s) * 1000).toISOString();
  const claude = [
    {
      uuid: "cl-219b-1",
      name: "Import Haiku",
      created_at: iso(0),
      updated_at: iso(10),
      chat_messages: [
        { uuid: "c1", sender: "human", text: "Was ist ein Haiku?", content: [{ type: "text", text: "Was ist ein Haiku?" }], created_at: iso(1), attachments: [], files: [] },
        { uuid: "c2", sender: "assistant", content: [{ type: "thinking", thinking: "Kurz erklären." }, { type: "text", text: "Ein Gedicht mit 5-7-5 Silben." }], created_at: iso(2), attachments: [], files: [{ file_name: "bild.png" }] },
      ],
    },
  ];
  fs.writeFileSync(path.join(claudeDir, "conversations.json"), JSON.stringify(claude));
  execFileSync("zip", ["-q", path.join(dir, "claude-export.zip"), "conversations.json"], { cwd: claudeDir });
  return { chatgpt: path.join(dir, "conversations.json"), claude: path.join(dir, "claude-export.zip"), dir };
}

test("K10: import ChatGPT (with a branch) and Claude exports; tag chips filter, tag: searches", async () => {
  const files = exportFiles();
  await page.goto("/#/ai");
  await expect(input(page)).toBeVisible();
  for (const [file, label, n] of [
    [files.chatgpt, "ChatGPT", 2],
    [files.claude, "Claude", 1],
  ] as const) {
    await page.getByRole("button", { name: "Chats importieren …" }).first().click();
    const dlg = page.getByRole("dialog", { name: "Chats importieren" });
    await dlg.locator("input[type=file]").setInputFiles(file);
    await expect(dlg.locator(".ai-import-list")).toBeVisible();
    await expect(dlg).toContainText(n === 1 ? "1 Chat gefunden" : `${n} Chats gefunden`);
    if (label === "Claude") await expect(dlg).toContainText("1 Anhang (nicht übernommen)");
    await expect(dlg.getByRole("combobox")).toHaveValue(/.+/);
    await dlg.getByRole("button", { name: n === 1 ? "1 Chat importieren" : `${n} Chats importieren` }).click();
    await expect(dlg).toContainText(n === 1 ? "1 Chat importiert" : `${n} Chats importiert`, { timeout: 20_000 });
    await dlg.getByRole("button", { name: /^Fertig$/ }).click();
  }
  const chats = ((await api.get("/ai/chats")).chats as { id: string; title: string; tags?: string[] }[]).filter((c) => c.title.startsWith("Import "));
  expect(chats.map((c) => `${c.title}:${(c.tags ?? []).join(",")}`).sort()).toEqual(["Import Brotbacken:chatgpt", "Import Haiku:claude", "Import Zweiter:chatgpt"]);
  // The same export again: everything is known.
  await page.getByRole("button", { name: "Chats importieren …" }).first().click();
  const again = page.getByRole("dialog", { name: "Chats importieren" });
  await again.locator("input[type=file]").setInputFiles(files.chatgpt);
  await expect(again.getByText("schon importiert")).toHaveCount(2);
  await expect(again.getByRole("button", { name: /^Importieren$/ })).toBeDisabled();
  await again.getByRole("button", { name: /^Abbrechen$/ }).click();
  // The branch: the visible path, the other answer as variant 2.
  const brot = chats.find((c) => c.title === "Import Brotbacken")!;
  await page.goto(`/#/ai/${brot.id}`);
  await expect(page.locator(".ai-msg-assistant")).toHaveCount(2);
  await expect(page.locator(".ai-msg-assistant").first()).toContainText("Mit Mehl, Wasser und Hefe.");
  await expect(page.getByText("1/2")).toBeVisible();
  await page.getByRole("button", { name: "Nächste Variante" }).first().click();
  await expect(page.locator(".ai-msg-assistant")).toHaveCount(1);
  await expect(page.locator(".ai-msg-assistant")).toContainText("Sauerteig ist besser.");
  // Tag chips filter the list; tag: searches.
  await page.goto("/#/ai");
  const filter = page.locator(".ai-tag-filter");
  await expect(filter.getByRole("button")).toHaveText(["#chatgpt", "#claude"]);
  await filter.getByRole("button", { name: "#claude" }).click();
  const side = page.locator(".ai-sidebar").first();
  await expect(side.getByText("Import Haiku")).toBeVisible();
  await expect(side.getByText("Import Brotbacken")).toHaveCount(0);
  await filter.getByRole("button", { name: "#claude" }).click();
  await page.getByRole("searchbox", { name: "Chats durchsuchen" }).fill("tag:chatgpt");
  await expect(side).toContainText("2 Treffer");
  await expect(side.getByText("Import Brotbacken")).toBeVisible();
  await expect(side.getByText("Import Haiku")).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Chats durchsuchen" }).fill("");
  fs.rmSync(files.dir, { recursive: true, force: true });
});

/* ---------------- K4 ---------------- */

test("K4: similar notes over (mock) embeddings, linking one, protected notes never indexed", async () => {
  await page.goto("/#/admin/ki/aehnlich");
  const on = page.getByRole("switch", { name: "Ähnliche Notizen anbieten" });
  await expect(on).not.toBeChecked();
  await on.locator("xpath=..").click();
  await expect(on).toBeChecked();
  await page.getByRole("combobox", { name: "Verbindung" }).selectOption({ label: "Mock 219B" });
  const model = page.getByRole("combobox", { name: "Embedding-Modell" });
  await model.fill("mock-embed");
  await model.blur();
  await expect.poll(async () => (await api.get("/admin/ai")).settings.embeddings).toMatchObject({ enabled: true, model: "mock-embed" });
  // The index runs in the background; the protected note is left out.
  await expect
    .poll(async () => {
      const s = await api.get("/admin/ai/embeddings");
      const v = (s.vaults ?? []).find((x: { vaultId: string }) => x.vaultId === vault);
      return v ? `${v.embedded}/${v.notes - v.protectedNotes}/${v.protectedNotes}` : "";
    }, { timeout: 30_000 })
    .toMatch(/^(\d+)\/\1\/1$/);
  await page.goto(`/#/vault/${vault}/${encodeURIComponent("Projekt/Ziele.md")}`);
  await expect(page.locator(".cm-content")).toBeVisible();
  await page.getByRole("tab", { name: "Ähnliche Notizen" }).click();
  const panel = page.locator("#right-tabpanel");
  await expect(panel.getByRole("button", { name: "Team verlinken" })).toBeVisible();
  await expect(panel).not.toContainText("Geheim");
  // B-9: without a click into the text (the cursor never placed) the link goes on a line of its own at the end – the
  // heading at the start stays whole; the linked note leaves the list at once.
  await panel.getByRole("button", { name: "Team verlinken" }).click();
  await expect(panel.getByRole("button", { name: "Team verlinken" })).toHaveCount(0, { timeout: 2000 });
  await expect.poll(() => read("Projekt/Ziele.md")).toContain("[[Team]]");
  expect(await read("Projekt/Ziele.md")).toMatch(/^# Ziele\n\nDas Projekt Leuchtturm soll bis Dezember fertig sein\.\n\n\[\[Team\]\]\n?$/);
  expect(await doc(page)).toMatch(/^# Ziele\n[\s\S]*\n\n\[\[Team\]\]\n?$/);
  await page.goto(`/#/vault/${vault}/${encodeURIComponent("Geheim.md")}`);
  await expect(panel).toContainText("Geschützte Notizen werden nicht indexiert.");
  await api.put("/admin/ai/settings", { embeddings: before.settings.embeddings });
});

/* ---------------- K9 ---------------- */

test("K9: ghost text with a local model; Tab takes it, Esc drops it, Tab after a bare list marker indents", async () => {
  const mm = models.find((m) => m.modelId === "mock-model")!;
  await page.goto("/#/admin/ki/schreibvorschlaege");
  const sel = page.locator(".setting-item", { hasText: "Jedes aktivierte Chat-Modell" }).locator("select");
  await sel.selectOption(mm.id);
  const allow = page.getByRole("switch", { name: "Schreibvorschläge erlauben" });
  await allow.locator("xpath=..").click();
  await expect(allow).toBeChecked();
  await expect.poll(async () => (await api.get("/admin/ai")).settings.ghostText).toMatchObject({ enabled: true, modelId: mm.id });
  // The personal switch (Einstellungen → Ask AI → Schreibvorschläge, B-17).
  await page.goto("/");
  await openAppSettings(page);
  const dlg = page.getByRole("dialog");
  await dlg.getByRole("button", { name: /^Ask AI$/ }).or(dlg.getByRole("tab", { name: /^Ask AI$/ })).first().click();
  await dlg.getByRole("button", { name: /^Schreibvorschläge$/ }).or(dlg.getByRole("tab", { name: /^Schreibvorschläge$/ })).first().click();
  const mine = dlg.getByRole("switch", { name: /^Schreibvorschläge$/ });
  await mine.scrollIntoViewIfNeeded();
  await expect(mine).toBeEnabled();
  await mine.locator("xpath=..").click();
  await expect(mine).toBeChecked();
  await expect.poll(async () => (await api.get("/auth/me/settings")).settings.editor.ghostText).toBe(true);
  await page.keyboard.press("Escape");
  await api.post(`/vaults/${vault}/files`, { path: "Ghost.md", type: "file", content: "" });
  await page.goto(`/#/vault/${vault}/Ghost.md`);
  await page.reload();
  await page.locator(".cm-content").click();
  await page.keyboard.type("Heute gehe ich", { delay: 30 });
  const ghost = page.locator(".cm-ghost");
  await expect(ghost).toContainText("und dann geht es weiter.");
  await page.keyboard.press("Tab");
  await expect(ghost).toHaveCount(0);
  await expect.poll(() => doc(page)).toBe("Heute gehe ich und dann geht es weiter.");
  await page.keyboard.type(" Noch", { delay: 30 });
  await expect(ghost).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ghost).toHaveCount(0);
  await expect.poll(() => doc(page)).toBe("Heute gehe ich und dann geht es weiter. Noch");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- ");
  await page.waitForTimeout(1200);
  await expect(ghost).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect.poll(() => doc(page)).toMatch(/\n\n(\t| {2,})- $/);
  await api.put("/admin/ai/settings", { ghostText: before.settings.ghostText });
  await api.patch("/auth/me/settings", { editor: { ghostText: before.editor.ghostText } });
});

/* ---------------- phone, dark, English ---------------- */

test("375 px, dark, English: note menu, vault sources and the ring label", async ({ browser }) => {
  const mm = models.find((m) => m.modelId === "mock-model")!;
  await api.patch(`/admin/ai/models/${mm.id}`, { params: { contextLength: 4096 } });
  const p = await login(browser, { width: 375, height: 760, touch: true, dark: true, en: true });
  await p.goto("/#/ai");
  await expect(input(p)).toBeVisible();
  // "+" → "Add note …" puts an @ and opens the menu (no drag on phones).
  await p.getByRole("button", { name: /^Attach$/ }).last().click();
  await p.getByRole("menuitem", { name: /^Add note/ }).click();
  await expect(input(p)).toHaveValue("@");
  await input(p).pressSequentially("Pfann", { delay: 40 });
  await expect(p.locator("#ai-note-menu").getByRole("option", { name: /Pfannkuchen/ })).toBeVisible();
  await input(p).press("Enter");
  await expect(p.locator(".ai-note-chip")).toContainText("Note · KI 219-B");
  await expect(p.locator(".ai-ctx-ring button")).toHaveAttribute("aria-label", /^Context: ~[\d,]+ of 4,096 tokens/);
  // The switch in the tools menu (B-16): the menu fits the phone, the row sits below the vault tool (2.24: with
  // "Search files" for the library "Dateien" in between).
  await p.locator(".ai-tools-chip").click();
  const menu = (await p.locator(".ai-mcp-pop").boundingBox())!;
  expect(menu.x).toBeGreaterThanOrEqual(0);
  expect(menu.x + menu.width).toBeLessThanOrEqual(375);
  await expect(p.locator('.ai-mcp-row[data-tool="knowledge"]:is([data-tool="vault"] + *, [data-tool="vault"] + [data-tool="files"] + *)')).toContainText("searches the vaults automatically and cites them");
  await p.locator(".ai-tools-chip").click();
  await setSearchFirst(p, true, "Search before every answer");
  await input(p).fill("When does the ferry leave Kiel");
  await p.getByRole("button", { name: /^Send$/ }).last().click();
  const sources = p.locator(".ai-vault-sources").last();
  await expect(sources).toContainText(/From (the vault|\d+ vaults)/);
  await expect(sources).toContainText("Protected areas are never searched.");
  const box = await sources.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await p.context().close();
  await api.patch(`/admin/ai/models/${mm.id}`, { params: { contextLength: null } });
  await api.patch("/auth/me/settings", { ai: { vaultKnowledge: before.ai.vaultKnowledge } });
});
