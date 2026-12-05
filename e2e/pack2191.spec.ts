import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Browser, type Locator, type Page } from "./pw";
import { openAppSettings } from "./open-settings";
import seed from "../dev/seed.example.json" with { type: "json" };
import { searchFirstIcon, setSearchFirst } from "./web-search";

/**
 * 2.19.1, tester T7: browser regressions of the bug fixes B-1…B-13 where a unit test cannot show them. B-1 fast typing
 * after a pick in the @ menu, B-3 ticking a task and switching the filter at once, B-4 an embed in a list item's
 * continuation line, B-10 Enter with a tag list on screen (line break and list continuation stay), B-13 "Ziel > Teil"
 * in live preview, B-6 the daily review into the daily note (no feedback, text under the section stays).
 * B-2, B-5 and the alias Enter of B-10 are checked in `pack219-a`, B-9 in `pack219-b`.
 * Tester T8: B-16 the switch in the tools menu, B-17 the settings page, B-18 chat answers as suggestions (against a small
 * LLM of this spec: the mock has no trigger for one), B-19 a model that is not local, B-22 the ring with an estimated window.
 * Admin and personal settings it changes are set back at the end, its vault is deleted.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const VAULT_NAME = "T7 Bugfix 2.19.1";
let page: Page;
let vault = "";
const api = {
  get: async (url: string, p = page) => (await p.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}, p = page) => (await p.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown, p = page) => (await p.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: async (url: string, data: unknown, p = page) => (await p.request.put(`/api/v1${url}`, { headers: CSRF, data })).json(),
  del: (url: string, p = page) => p.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
const read = async (p: string) => (await api.get(`/vaults/${vault}/content?path=${encodeURIComponent(p)}`)).content as string;
const write = (p: string, content: string) => page.request.put(`/api/v1/vaults/${vault}/content?path=${encodeURIComponent(p)}`, { headers: CSRF, data: { content } });
/** The last request the mock LLM answered. */
const lastLlm = async () => (await api.get("/_test/llm/last")).last as { messages: { role: string; content: unknown }[] };

async function login(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "de-DE" });
  const p = await ctx.newPage();
  await p.goto("/");
  await p.getByLabel(/^(Benutzername|Username)$/).fill(admin.username);
  await p.getByLabel(/^(Passwort|Password)$/).fill(admin.password);
  await p.getByRole("button", { name: /^(Anmelden|Sign in)$/ }).click();
  await expect(p.getByRole("heading", { name: /^(Meine Vaults|My vaults)$/ }).or(p.getByRole("tree"))).toBeVisible();
  return p;
}

const doc = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    return ((el?.cmTile ?? el?.cmView)?.view?.state.doc.toString() ?? "") as string;
  });
/** Replaces the editor's text, puts the cursor at its end and focuses the editor. */
const setDoc = (p: Page, text: string) =>
  p.evaluate((text) => {
    const el = document.querySelector(".cm-content") as any;
    const v = (el.cmTile ?? el.cmView).view;
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text }, selection: { anchor: text.length } });
    v.focus();
  }, text);
async function openNote(p: Page, file: string) {
  await p.goto(`/#/vault/${vault}/${encodeURIComponent(file)}`);
  await expect(p.locator(".cm-content").or(p.locator(".reading-view"))).toBeVisible();
  if (await p.locator(".reading-view").isVisible()) await p.getByRole("button", { name: /^(Bearbeiten|Edit)/ }).first().click();
  await expect(p.locator(".cm-content")).toBeVisible();
}
const input = (p: Page) => p.getByLabel(/^(Nachricht an die KI|Message to the AI)$/).last();

let before: { settings: any; ai: any; editor: any; home: any; chats: Set<string> };
const CONNECTIONS = ["Mock T7", "Vorschlag T7", "Claude T7"];
let mockModels: { id: string; modelId: string }[] = [];
let ghostLlm: http.Server | undefined;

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
  };
  const base = new URL("/api/v1/_test", page.url()).href;
  const conn = (await api.post("/admin/ai/connections", { name: "Mock T7", type: "openai", baseUrl: `${base}/llm` })).connection;
  const models = (mockModels = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[]);
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === "mock-model" ? { isDefault: true } : {}) });
  await api.put("/admin/ai/settings", { enabled: true, rateLimitPerMinute: 600, followUps: false });
  await api.patch("/auth/me/settings", { ai: { think: false, webSearch: false, vaultKnowledge: false, vaultKnowledgePanel: false }, editor: { mode: "live", defaultView: "edit" } });
  vault = (await api.post("/vaults", { name: VAULT_NAME })).vault.id;
  const notes: Record<string, string> = {
    "Ziel.md": "# Ziel\n\nEinleitung vom Ziel.\n\n## Abschnitt Eins\n\nInhalt eins.\n\n## Abschnitt Zwei\n\nInhalt zwei.\n",
    "Liste.md": "# Liste\n\n![[Ziel#Abschnitt Eins]]\n\n- Punkt mit Einbettung\n  ![[Ziel#Abschnitt Zwei]]\n- Nächster Punkt\n\nEnde\n",
    "Verweise.md": "# Verweise\n\nSiehe [[Ziel#Abschnitt Zwei]] und [[#Lokal]].\n\n## Lokal\n\nText.\n",
    "Aufgaben.md": "# Aufgaben\n\n- [ ] Offene Aufgabe eins\n- [x] Erledigte Aufgabe\n- [ ] Zweite offene Aufgabe\n- [ ] Ohne Datum\n",
    "Tags.md": "# Tags\n\n#tagliste #tagzwei #projekt\n",
    "Tippen.md": "# Tippen\n",
    "Reise.md": "# Reise nach Kiel\n\nDie Fähre fährt am Abend.\n",
    "Pfannkuchen.md": "# Pfannkuchen\n\nMehl, Milch, Eier.\n",
    "Suppe.md": "# Kürbissuppe\n\nKürbis und Ingwer.\n",
    "Garten.md": "# Garten\n\nTomaten gießen.\n",
    "Fjord.md": "# Fjord\n\nDie Fähre legt am T7fjordkai ab.\n",
    "Ghost.md": "",
  };
  for (const [p, content] of Object.entries(notes)) await api.post(`/vaults/${vault}/files`, { path: p, type: "file", content });
  // The page learnt at login that Ask AI was off.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Meine Vaults" })).toBeVisible();
});

test.afterAll(async () => {
  if (!page || !before) return;
  for (const c of ((await api.get("/ai/chats")).chats ?? []) as { id: string }[]) if (!before.chats.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  const st = before.settings;
  await api.put("/admin/ai/settings", { enabled: st.enabled, rateLimitPerMinute: st.rateLimitPerMinute, followUps: st.followUps });
  await api.put("/admin/ai/settings", { ghostText: st.ghostText });
  for (const c of ((await api.get("/admin/ai")).connections ?? []).filter((c: { name: string }) => CONNECTIONS.includes(c.name))) await api.del(`/admin/ai/connections/${c.id}`);
  // Later specs expect Claude Code not to be installed (pack260 installs it through the UI).
  await api.del("/admin/ai/claude-code");
  await new Promise((r) => (ghostLlm ? ghostLlm.close(r) : r(null)));
  await api.patch("/auth/me/settings", { ai: before.ai, editor: before.editor, ...(before.home ? { home: before.home } : { home: { widgets: [] } }) });
  if (vault) await api.del(`/vaults/${vault}`);
});

test("B-1: typing fast right after picking a note in the @ menu keeps the text in order", async () => {
  await page.goto(`/#/vault/${vault}/${encodeURIComponent("Reise.md")}`);
  await expect(page.locator(".cm-content")).toBeVisible();
  await page.getByRole("button", { name: /^Ask AI$/ }).first().click();
  const box = input(page);
  await expect(box).toBeVisible();
  const menu = page.locator("#ai-note-menu");
  for (const [query, note, words] of [
    ["@Pfann", /Pfannkuchen/, "schnell getippt ohne jede Pause"],
    ["@Supp", /Kürbissuppe|Suppe/, "und noch einmal 123 xyz"],
    ["@Gart", /Garten/, "dritter Lauf: äöü ß!"],
  ] as const) {
    await box.fill("");
    await box.click();
    await box.pressSequentially(`Frage zu ${query}`, { delay: 20 });
    // Other specs' vaults may hold such a note too; Enter takes the first.
    await expect(menu.getByRole("option", { name: note }).first()).toBeVisible();
    await box.press("Enter");
    // No delay: the keys come before the next frame (the caret was put back there and scrambled the text).
    await box.pressSequentially(words);
    await expect(box).toHaveValue(`Frage zu ${words}`);
  }
  await expect(page.locator(".ai-vault-panel .ai-note-chip")).toHaveCount(3);
  await box.fill("");
});

test("B-6: the daily review into the daily note does not count as a change; text under the section stays", async () => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Meine Vaults" })).toBeVisible();
  const add = page.getByRole("button", { name: /^Widgets hinzufügen$/ });
  if (await add.isVisible()) await add.click();
  else await page.getByRole("button", { name: "Widgets anpassen" }).click({ force: true });
  await page.locator(".home-widgets-bar").getByRole("button", { name: /^Widget$/ }).click();
  await page.getByRole("menuitem", { name: /^Tagesrückblick$/ }).click();
  await page.locator(".home-widgets-bar").getByRole("button", { name: /^Fertig$/ }).click();
  const widget = page.locator(".widget-review");
  const foot = widget.locator(".ai-review-foot > span").first();
  await expect(foot).toContainText("Notizen geändert");
  const intoDaily = async () => {
    await widget.getByRole("button", { name: /^In Tagesnotiz$/ }).click();
    // With several writable vaults a menu asks which one.
    const item = page.getByRole("menuitem", { name: new RegExp(VAULT_NAME) });
    const inserted = page.locator(".toast", { hasText: "Rückblick in die Tagesnotiz eingefügt." }).last();
    // isVisible() does not wait: first wait for one of the two.
    await expect(item.or(inserted).first()).toBeVisible();
    if (await item.isVisible()) await item.click();
    await expect(inserted).toBeVisible();
  };
  /** "Zusammenfassen" or "Neu", then until the new review is shown. */
  const make = async (name: RegExp) => {
    const done = page.waitForResponse((r) => /\/ai\/daily-review$/.test(new URL(r.url()).pathname) && r.request().method() === "POST", { timeout: 20_000 });
    await widget.getByRole("button", { name }).click();
    expect((await done).ok()).toBe(true);
    await expect(widget.getByRole("status")).toHaveCount(0);
    await expect(widget.getByRole("button", { name: /^In Tagesnotiz$/ })).toBeEnabled();
  };
  // A review made earlier today (another spec) offers "Neu" instead.
  await make(/^(Zusammenfassen|Neu)$/);
  const changed = (await foot.textContent())!.trim();
  // Protected notes of other specs' vaults are counted apart.
  expect(changed).toMatch(/^\d+ Notizen geändert( · \+\d+ geschützte)?$/);
  await intoDaily();
  const daily = ((await api.get(`/vaults/${vault}/tree`)).entries as { path: string }[]).map((e) => e.path).find((x) => /\d{4}-\d{2}-\d{2}\.md$/.test(x))!;
  expect(daily).toBeTruthy();
  await expect.poll(() => read(daily)).toContain("## Tagesrückblick (KI)");
  // Loaded again: the same number, not n+1 and "seitdem geändert" (the insert fed back as a change).
  await page.reload();
  await expect(foot).toHaveText(changed);

  // The user writes under the section: a change of their own, it counts and goes to the model – without the section.
  const withNote = (await read(daily)).replace(/\n*$/, "\n\nMein Nachtrag bleibt.\n");
  expect((await write(daily, withNote)).ok()).toBe(true);
  await page.reload();
  await expect(foot).toContainText("seitdem geändert");
  await make(/^Neu$/);
  const sent = JSON.stringify((await lastLlm()).messages);
  expect(sent).toContain("Mein Nachtrag bleibt.");
  expect(sent).not.toContain("Mock-Änderung");
  const second = (await foot.textContent())!.trim();
  // The second insert replaces the section and keeps the text under it.
  await intoDaily();
  await expect.poll(async () => (await read(daily)).split("## Tagesrückblick (KI)").length - 1).toBe(1);
  await expect.poll(() => read(daily)).toMatch(/## Tagesrückblick \(KI\)\n\n- \[\[[^\]]+\]\]: Mock-Änderung[^]*\n\nMein Nachtrag bleibt\.\n$/);
  await page.reload();
  await expect(foot).toHaveText(second);
  await api.patch("/auth/me/settings", { home: before.home ?? { widgets: [] } });
});

test("B-3: ticking a task and switching the filter at once keeps the row and the counts", async () => {
  await page.goto(`/#/vault/${vault}/:tasks`);
  const tv = page.locator(".tasks-view");
  await expect(tv.getByRole("radio", { name: /^Offen 3/ })).toHaveAttribute("aria-checked", "true");
  await expect(tv.getByRole("radio", { name: /^Erledigt 1/ })).toBeVisible();
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  const state = async () =>
    [norm(await tv.getByRole("radio", { name: /^Offen/ }).innerText()), norm(await tv.getByRole("radio", { name: /^Erledigt/ }).innerText()), (await tv.locator(".task-row .task-text").allInnerTexts()).sort().join("|")].join(" / ");
  /** The state right away (well before the index follows, ~4–5 s) and steady for 5 s while it does. */
  const steady = async (want: string) => {
    await expect.poll(state, { timeout: 1500 }).toBe(want);
    for (let end = Date.now() + 5000; Date.now() < end; ) {
      expect(await state()).toBe(want);
      await page.waitForTimeout(200);
    }
  };
  await tv.locator(".task-row", { hasText: "Zweite offene" }).getByRole("checkbox").click();
  await tv.getByRole("radio", { name: /^Erledigt/ }).click();
  await steady("Offen 2 / Erledigt 2 / Erledigte Aufgabe|Zweite offene Aufgabe");
  expect(await read("Aufgaben.md")).toContain("- [x] Zweite offene Aufgabe");
  // And back: unticked in "Erledigt", "Offen" at once.
  await tv.locator(".task-row", { hasText: "Zweite offene" }).getByRole("checkbox").click();
  await tv.getByRole("radio", { name: /^Offen/ }).click();
  await steady("Offen 3 / Erledigt 1 / Offene Aufgabe eins|Ohne Datum|Zweite offene Aufgabe");
  expect(await read("Aufgaben.md")).toContain("- [ ] Zweite offene Aufgabe");
});

test("B-4 and B-13: an embed in a list item's continuation line is indented; [[Ziel#Teil]] reads Ziel > Teil", async () => {
  await openNote(page, "Liste.md");
  const embeds = page.locator(".cm-note-embed");
  await expect(embeds).toHaveCount(2);
  await expect(embeds.nth(0)).toContainText("Inhalt eins.");
  await expect(embeds.nth(1)).toContainText("Inhalt zwei.");
  const left = async (e: Locator) => (await e.locator(".embed-note").boundingBox())!.x;
  // Inside the list item behind its indentation (two blanks, ~8 px), not at the left edge like the embed of its own.
  expect(await left(embeds.nth(1))).toBeGreaterThan((await left(embeds.nth(0))) + 4);
  expect(await doc(page)).toContain("- Punkt mit Einbettung\n  ![[Ziel#Abschnitt Zwei]]\n- Nächster Punkt");

  await openNote(page, "Verweise.md");
  const line = page.locator(".cm-line", { hasText: "Siehe" });
  await expect(line).toHaveText("Siehe Ziel > Abschnitt Zwei und Lokal.");
  await expect(line.locator(".cm-wikilink", { hasText: ">" })).toHaveCount(1);
  // The reading view says the same.
  await page.getByRole("button", { name: /^Leseansicht/ }).first().click();
  await expect(page.locator(".reading-view p", { hasText: "Siehe" })).toHaveText("Siehe Ziel > Abschnitt Zwei und Lokal.");
});

test("B-10: Enter with a tag list on screen keeps the line break and the list continuation, typed fast", async () => {
  await openNote(page, "Tippen.md");
  const list = page.locator(".cm-tooltip-autocomplete");
  const cases: [string, string, string[], string, string][] = [
    ["foo #tag", " bar", ["Enter"], "next", "foo #tag bar\nnext"],
    ["foo #tag", " bar", ["Enter", "Enter"], "next", "foo #tag bar\n\nnext"],
    ["- Punkt #proj", " ok", ["Enter"], "zwei", "- Punkt #proj ok\n- zwei"],
  ];
  for (const [first, then, keys, next, want] of cases) {
    for (let i = 0; i < 3; i++) {
      await setDoc(page, "# Tippen\n");
      await page.keyboard.type(first, { delay: 30 });
      await expect(list.locator("li").first()).toBeVisible();
      // Fast like a hand (no delay), Enter while the list is still being refreshed.
      await page.keyboard.type(then);
      for (const k of keys) await page.keyboard.press(k);
      await page.keyboard.type(next);
      await expect.poll(() => doc(page), { message: `${JSON.stringify(want)} (run ${i + 1})` }).toBe(`# Tippen\n${want}`);
    }
  }
});

test("B-15: the tab row only exists with bookmarks; the first one brings it up, removing the last goes back to the tree", async () => {
  await openNote(page, "Ziel.md");
  const row = page.locator(".left-tabs");
  const tree = page.locator("#left-panel-files");
  await expect(tree).toBeVisible();
  await expect(row).toHaveCount(0);
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+Shift+d");
  await expect(row.getByRole("tab", { name: "Lesezeichen" })).toBeVisible();
  await expect(tree).toBeVisible();
  await row.getByRole("tab", { name: "Lesezeichen" }).click();
  await expect(page.locator(".bm-item")).toHaveCount(1);
  await expect(tree).toBeHidden();
  // Loaded again the saved tab opens the list.
  await page.reload();
  await expect(page.locator(".bm-item")).toHaveCount(1);
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+Shift+d");
  await expect(row).toHaveCount(0);
  await expect(tree).toBeVisible();
  await expect(page.locator(".bm-item")).toHaveCount(0);
  // Saved tab on a vault that has none now: the tree, without the row.
  await page.reload();
  await expect(tree).toBeVisible();
  await expect(row).toHaveCount(0);
});

test("B-20: the text beside the tabs is right-aligned in all three, a long one ends in an ellipsis", async () => {
  await openNote(page, "Ziel.md");
  const title = page.locator(".right-header > .file-title");
  const check = async (t: typeof title) => {
    await expect(t).toHaveCSS("text-align", "right");
    const m = await t.locator(".file-title-text").evaluate((el) => ({ end: el.getBoundingClientRect().right, box: el.parentElement!.getBoundingClientRect().right, overflow: getComputedStyle(el).textOverflow }));
    expect(m.end).toBeCloseTo(m.box, 0);
    expect(m.overflow).toBe("ellipsis");
  };
  if (!(await title.isVisible())) await page.getByRole("button", { name: "Rechte Seitenleiste umschalten" }).first().click();
  await check(title);
  // 2.20: the local graph moved into the graph view.
  for (const name of ["Ähnliche Notizen"]) {
    await page.getByRole("tab", { name }).click();
    await check(title);
  }
  await page.getByRole("tab", { name: "Details" }).click();
});

/* ---------------- tools menu, writing suggestions, ring (T8) ---------------- */

const ghost = (p: Page) => p.locator(".cm-ghost");
/** The next writing suggestion the server answers; `.text()` of it holds the SSE events. */
const nextGhost = (p: Page) => p.waitForResponse((r) => new URL(r.url()).pathname.endsWith("/ai/transform") && !!r.request().postData()?.includes('"ghost":true'));
/** Types into the (emptied) note and returns what the server made of the pause after it. */
async function typeForGhost(p: Page, text: string) {
  await setDoc(p, "");
  const answer = nextGhost(p);
  await p.keyboard.type(text, { delay: 30 });
  return (await answer).text();
}
/** Where the question's request carries the switch. */
const askRequest = (p: Page) => p.waitForRequest((r) => r.method() === "POST" && !!r.postData()?.includes('"vaultKnowledge"'));
const setGhost = async (modelId: string) => {
  await api.put("/admin/ai/settings", { ghostText: { enabled: true, modelId } });
  await api.patch("/auth/me/settings", { editor: { ghostText: true } });
};
/** Einstellungen → Ask AI → Schreibvorschläge. */
async function openSuggestions(p: Page) {
  await openAppSettings(p);
  const dlg = p.getByRole("dialog");
  await dlg.getByRole("button", { name: /^Ask AI$/ }).or(dlg.getByRole("tab", { name: /^Ask AI$/ })).first().click();
  await dlg.getByRole("button", { name: /^Schreibvorschläge$/ }).or(dlg.getByRole("tab", { name: /^Schreibvorschläge$/ })).first().click();
  return dlg;
}
/** Signs in the fake Claude CLI and returns its models (non-local connection). */
async function claudeModels() {
  await api.post("/admin/ai/claude-code/install");
  await expect.poll(async () => (await api.get("/admin/ai/claude-code")).installed, { timeout: 30_000 }).toBeTruthy();
  const known = ((await api.get("/admin/ai")).connections as { id: string; name: string }[]).find((c) => c.name === "Claude T7");
  const id = known?.id ?? (await api.post("/admin/ai/connections", { name: "Claude T7", type: "claude-code", baseUrl: "https://claude.ai" })).connection.id;
  await api.post(`/admin/ai/connections/${id}/claude/login/start`);
  await api.post(`/admin/ai/connections/${id}/claude/login/complete`, { code: "mock-code" });
  const models = (await api.post(`/admin/ai/connections/${id}/sync`)).models as { id: string; modelId: string }[];
  const haiku = models.find((m) => m.modelId === "haiku")!;
  await api.patch(`/admin/ai/models/${haiku.id}`, { enabled: true });
  return haiku;
}

test("B-16: the vault search is a switch below the vault tool; the button is gone and the value reaches the server", async () => {
  // Another spec may have left the admin's vault tool off.
  await api.put("/admin/ai/settings", { tools: { vaultEnabled: true } });
  await page.goto("/#/ai");
  await expect(input(page)).toBeVisible();
  await expect(page.locator(".ai-tools-chip")).toBeVisible();
  await expect(page.getByRole("button", { name: /Vault-Wissen/ })).toHaveCount(0);
  await page.locator(".ai-tools-chip").click();
  await expect(page.locator('.ai-mcp-row[data-tool="knowledge"]:is([data-tool="vault"] + *, [data-tool="vault"] + [data-tool="files"] + *)')).toContainText("Vor jeder Antwort suchen");
  await page.locator(".ai-tools-chip").click();

  await setSearchFirst(page, true);
  await expect.poll(async () => (await api.get("/auth/me/settings")).settings.ai.vaultKnowledge).toBe(true);
  await input(page).fill("Wo legt die Fähre ab T7fjordkai");
  let asked = askRequest(page);
  await page.getByRole("button", { name: /^Senden$/ }).last().click();
  expect((await asked).postDataJSON()).toMatchObject({ vaultKnowledge: true });
  await expect(page.locator(".ai-vault-sources").last().locator(".ai-source.is-note").filter({ hasText: "Fjord" })).toContainText(VAULT_NAME);
  expect(JSON.stringify((await lastLlm()).messages)).toContain("<notiz-quelle");
  await expect(page.locator(".ai-msg-assistant").last()).toContainText("Antwort auf");

  // Off: the same question goes without a search.
  await setSearchFirst(page, false);
  await expect.poll(async () => (await api.get("/auth/me/settings")).settings.ai.vaultKnowledge).toBe(false);
  await input(page).fill("Und noch einmal T7fjordkai");
  asked = askRequest(page);
  await page.getByRole("button", { name: /^Senden$/ }).last().click();
  expect((await asked).postDataJSON()).toMatchObject({ vaultKnowledge: false });
  await expect(page.locator(".ai-msg-assistant").last()).toContainText("Antwort auf: Und noch einmal");
  expect(JSON.stringify((await lastLlm()).messages)).not.toContain("<notiz-quelle");

  // In a vault's panel it has its own value and searches that vault only.
  await page.goto(`/#/vault/${vault}/${encodeURIComponent("Reise.md")}`);
  await expect(page.locator(".cm-content")).toBeVisible();
  await page.getByRole("button", { name: /^Ask AI$/ }).first().click();
  const panel = page.locator(".ai-vault-panel");
  await expect(input(page)).toBeVisible();
  await setSearchFirst(panel, true);
  await expect.poll(async () => (await api.get("/auth/me/settings")).settings.ai.vaultKnowledgePanel).toBe(true);
  await input(page).fill("Wo legt die Fähre ab T7fjordkai");
  asked = askRequest(page);
  await page.getByRole("button", { name: /^Senden$/ }).last().click();
  expect((await asked).postDataJSON()).toMatchObject({ vaultKnowledge: true, vaultScope: vault });
  await expect(panel.locator(".ai-msg-assistant").last()).toContainText("Antwort auf");
  await setSearchFirst(panel, false);
  await page.getByRole("button", { name: /^Ask AI$/ }).first().click();
});

test("B-17: the suggestions have their own page under Ask AI, not under Editor; the switch works", async () => {
  const mm = mockModels.find((m) => m.modelId === "mock-model")!;
  await api.put("/admin/ai/settings", { ghostText: { enabled: false, modelId: "" } });
  await api.patch("/auth/me/settings", { editor: { ghostText: false } });
  await page.goto("/");
  await page.reload();
  let dlg = await openSuggestions(page);
  const mine = dlg.getByRole("switch", { name: /^Schreibvorschläge$/ });
  await expect(mine).toBeDisabled();
  await expect(dlg).toContainText("Für dich nicht verfügbar");
  await dlg.getByRole("button", { name: /^Editor$/ }).or(dlg.getByRole("tab", { name: /^Editor$/ })).first().click();
  await expect(dlg.getByRole("switch", { name: /^Schreibvorschläge$/ })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await api.put("/admin/ai/settings", { ghostText: { enabled: true, modelId: mm.id } });
  await openNote(page, "Ghost.md");
  await page.reload();
  await expect(page.locator(".cm-content")).toBeVisible();
  dlg = await openSuggestions(page);
  await expect(mine).toBeEnabled();
  await expect(mine).not.toBeChecked();
  await expect(dlg).toContainText("Lokal; der Administrator wählt es aus.");
  await mine.locator("xpath=..").click();
  await expect(mine).toBeChecked();
  await expect.poll(async () => (await api.get("/auth/me/settings")).settings.editor.ghostText).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  // On: a suggestion, without loading the page again.
  await page.locator(".cm-content").click();
  await typeForGhost(page, "Heute gehe ich");
  await expect(ghost(page)).toContainText("und dann geht es weiter.");
  await page.keyboard.press("Escape");

  // Off: nothing is asked. A negative: it holds for well over the pause (600 ms), no wait for a result.
  dlg = await openSuggestions(page);
  await mine.locator("xpath=..").click();
  await expect(mine).not.toBeChecked();
  await expect.poll(async () => (await api.get("/auth/me/settings")).settings.editor.ghostText).toBe(false);
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  let asked = 0;
  const count = (r: { url(): string; postData(): string | null }) => void (r.url().endsWith("/ai/transform") && r.postData()?.includes('"ghost":true') && asked++);
  page.on("request", count);
  await page.locator(".cm-content").click();
  await setDoc(page, "");
  await page.keyboard.type("Morgen gehe ich", { delay: 30 });
  for (let end = Date.now() + 1500; Date.now() < end; await page.waitForTimeout(100)) {
    expect(asked).toBe(0);
    await expect(ghost(page)).toHaveCount(0);
  }
  page.off("request", count);
  await setDoc(page, "");
});

test("B-18: a chat answer of the model gives no suggestion, a continuation does", async () => {
  // The mock always continues; this small LLM answers like a chat for the word "chatwort".
  let asked = 0;
  ghostLlm = http.createServer((req, res) => {
    if (req.url?.endsWith("/models")) return void res.setHeader("Content-Type", "application/json").end(JSON.stringify({ object: "list", data: [{ id: "t7-llm" }] }));
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      asked++;
      const body = JSON.parse(raw);
      const answer = JSON.stringify(body.messages.at(-1).content).includes("chatwort") ? "Gerne, hier ist die Fortsetzung:" : " mit Milch und Zucker.";
      if (!body.stream) return void res.setHeader("Content-Type", "application/json").end(JSON.stringify({ choices: [{ message: { role: "assistant", content: answer }, finish_reason: "stop" }] }));
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((r) => ghostLlm!.listen(0, "127.0.0.1", r));
  const conn = (await api.post("/admin/ai/connections", { name: "Vorschlag T7", type: "openai", baseUrl: `http://127.0.0.1:${(ghostLlm.address() as AddressInfo).port}` })).connection;
  const [model] = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string }[];
  await api.patch(`/admin/ai/models/${model.id}`, { enabled: true });
  await setGhost(model.id);
  await openNote(page, "Ghost.md");
  await page.reload();
  await expect(page.locator(".cm-content")).toBeVisible();
  await page.locator(".cm-content").click();

  const chat = await typeForGhost(page, "Schreib mir bitte etwas chatwort");
  expect(asked).toBeGreaterThan(0);
  expect(chat).toMatch(/"type":"done","text":""/);
  await expect(ghost(page)).toHaveCount(0);

  const on = await typeForGhost(page, "Ich trinke meinen Kaffee");
  expect(on).toContain("mit Milch und Zucker.");
  await expect(ghost(page)).toContainText("mit Milch und Zucker.");
  await page.keyboard.press("Tab");
  await expect.poll(() => doc(page)).toBe("Ich trinke meinen Kaffee mit Milch und Zucker.");
  await setDoc(page, "");
});

test("B-19: the admin can pick a model that is not local; admin and user are told the text leaves the server", async () => {
  const haiku = await claudeModels();
  const mm = mockModels.find((m) => m.modelId === "mock-model")!;
  await api.put("/admin/ai/settings", { ghostText: { enabled: true, modelId: mm.id } });
  await page.goto("/#/admin/ki/schreibvorschlaege");
  const item = page.locator(".setting-item", { hasText: "Jedes aktivierte Chat-Modell" });
  const warning = "Achtung: Der Text vor dem Cursor und der Notiztitel gehen bei jeder Tipp-Pause an diesen Dienst";
  await expect(item.locator("select")).toHaveValue(mm.id);
  await expect(item).not.toContainText(warning);
  await expect(item.locator(`option[value="${haiku.id}"]`)).toContainText("nicht lokal");
  await expect(item.locator(`option[value="${mm.id}"]`)).not.toContainText("nicht lokal");
  await item.locator("select").selectOption(haiku.id);
  await expect(item).toContainText(warning);
  await expect.poll(async () => (await api.get("/admin/ai")).settings.ghostText.modelId).toBe(haiku.id);

  await api.patch("/auth/me/settings", { editor: { ghostText: true } });
  await openNote(page, "Ghost.md");
  await page.reload();
  await expect(page.locator(".cm-content")).toBeVisible();
  const dlg = await openSuggestions(page);
  await expect(dlg).toContainText("außerhalb dieses Servers");
  await expect(dlg).toContainText("Nicht lokal; der Administrator wählt es aus.");
  // The switch alone sends nothing: the user agrees to this recipient first.
  await expect(dlg).toContainText("Noch keine Zustimmung");
  await dlg.getByRole("button", { name: "Zustimmen", exact: true }).click();
  await expect(dlg).toContainText("Du hast zugestimmt");
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  // The suggestion really comes from that model (the fake CLI answers with its name).
  await page.locator(".cm-content").click();
  await typeForGhost(page, "Heute gehe ich");
  await expect(ghost(page)).toContainText("Claude sagt (haiku)");
  await page.keyboard.press("Escape");
  await setDoc(page, "");
  await api.put("/admin/ai/settings", { ghostText: { enabled: false, modelId: "" } });
  await api.patch("/auth/me/settings", { editor: { ghostText: false, ghostCloudConsent: "" } });
});

test("B-22: the ring shows with a Claude model without a set window, its tooltip says estimated", async () => {
  const mm = mockModels.find((m) => m.modelId === "mock-model")!;
  // The comparison (same page, same chat): the mock model reports no window, so since 2.24 (K1-01) the ring shows the
  // default window the history is cut to (32 768 tokens), also marked as estimated.
  await page.goto("/#/ai");
  await page.reload();
  await expect(input(page)).toBeVisible();
  await input(page).fill("Eine Frage");
  await expect(page.locator(".ai-tools-chip")).toBeVisible();
  await expect(page.locator(".ai-ctx-ring button")).toHaveAttribute("aria-label", /^Kontext: ~[\d.]+ von 32\.768 Tokens/);

  const haiku = await claudeModels();
  await api.patch(`/admin/ai/models/${haiku.id}`, { isDefault: true });
  try {
    await page.reload();
    await expect(input(page)).toBeVisible();
    await input(page).fill("Eine Frage");
    const ring = page.locator(".ai-ctx-ring");
    await expect(ring.locator("button")).toHaveAttribute("aria-label", /^Kontext: ~[\d.]+ von 1\.000\.000 Tokens/);
    await ring.hover();
    await expect(page.locator(".ai-ctx-tip")).toContainText("Geschätztes Fenster");
    // 2.24 (K1-01): without a set length the history is cut to the estimated window, too.
    await expect(page.locator(".ai-ctx-tip")).toContainText("ältere Nachrichten gehen ab hier nicht mehr mit");
  } finally {
    await api.patch(`/admin/ai/models/${mm.id}`, { isDefault: true });
  }
});
