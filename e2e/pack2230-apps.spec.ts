import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.23 (Paket E) "Meine Apps": the full "…" menu, categories (chips, sections, new/rename/delete), dragging between
 * tiles and onto a chip, Alt+↑/↓, sort orders, "Code anzeigen" in front of an opened app and "Bearbeiten lassen" with
 * "‹ Version x von y ›" (AI_MOCK). Admin and personal settings it changes are set back at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const CONNECTION = "Mock Apps 2.23";
let page: Page;
let before: { settings: Record<string, any>; ai: Record<string, unknown>; apps: Set<string>; cats: Set<string> } | null = null;
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: async (url: string, data: unknown) => (await page.request.put(`/api/v1${url}`, { headers: CSRF, data })).json(),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

const VIEW = (title: string) =>
  JSON.stringify({
    title,
    state: { a: 2 },
    computed: { q: "=a * a" },
    body: [
      { type: "slider", var: "a", label: "Zahl", min: 0, max: 10 },
      { type: "metric", label: "Quadrat", value: "=q", format: "integer" },
    ],
  });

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

type App = { id: string; title: string; categoryId: string | null; sort: number | null; source: string; versions: { count: number; current: number } | null };
const myApps = async () => ((await api.get("/ai/apps")).apps ?? []) as App[];
const newApps = async () => (await myApps()).filter((a) => !before!.apps.has(a.id));
const myCats = async () => ((await api.get("/ai/apps/categories")).categories ?? []) as { id: string; name: string }[];
const tile = (title: string) => page.locator(".ai-app-tile", { has: page.locator(".ai-app-name", { hasText: new RegExp(`^${title}$`) }) });
const names = (scope = page.locator(".ai-apps")) => scope.locator(".ai-app-name").allTextContents();
async function gallery() {
  await page.goto("/#/ai/apps");
  await page.reload();
  await expect(page.getByRole("heading", { name: /Meine Apps/ })).toBeVisible();
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired) await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  const s = (await api.get("/auth/me/settings")).settings;
  before = { settings: (await api.get("/admin/ai")).settings, ai: s.ai, apps: new Set((await myApps()).map((a) => a.id)), cats: new Set((await myCats()).map((c) => c.id)) };
  // A clean gallery: earlier specs may have left apps behind (they stay; this spec only looks at its own).
  const base = new URL("/api/v1/_test", page.url()).href;
  const conn = (await api.post("/admin/ai/connections", { name: CONNECTION, type: "openai", baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === "mock-model" ? { isDefault: true } : {}) });
  await api.put("/admin/ai/settings", { enabled: true, rateLimitPerMinute: 600, followUps: false, tools: { uiEnabled: true, appsEnabled: true } });
  await api.patch("/auth/me/settings", { ai: { think: false, webSearch: false, vaultKnowledge: false, toolsUi: true, toolsApps: true } });
  for (const id of before.apps) await api.patch(`/ai/apps/${id}`, { pinned: false });
  // Three apps in a known own order: Alpha, Beta (cards), Gamma (mini app).
  const made: App[] = [];
  for (const [title, kind, source] of [
    ["Alpha", "ui", VIEW("Alpha")],
    ["Beta", "ui", VIEW("Beta")],
    ["Gamma", "app", "<title>Gamma</title><h1>Gamma</h1>"],
  ] as const)
    made.push((await api.post("/ai/apps", { title, kind, source })).app);
  await api.put("/ai/apps/order", { ids: made.map((a) => a.id) });
  await page.evaluate(() => localStorage.removeItem("vault.ai.apps.sort"));
});

test.afterAll(async () => {
  if (!page || !before) return;
  for (const a of await newApps()) await api.del(`/ai/apps/${a.id}`);
  for (const c of await myCats()) if (!before.cats.has(c.id)) await api.del(`/ai/apps/categories/${c.id}`);
  const st = before.settings;
  await api.put("/admin/ai/settings", { enabled: st.enabled, rateLimitPerMinute: st.rateLimitPerMinute, followUps: st.followUps, tools: { uiEnabled: st.tools.uiEnabled ?? true, appsEnabled: st.tools.appsEnabled ?? true } });
  for (const c of ((await api.get("/admin/ai")).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(`/admin/ai/connections/${c.id}`);
  await api.patch("/auth/me/settings", { ai: before.ai });
});

test("the menu has all entries; kind filter and badge say Karte", async () => {
  await gallery();
  await expect(tile("Alpha").locator(".iu-badge")).toHaveText("Karte");
  await expect(tile("Gamma").locator(".iu-badge")).toHaveText("Mini-App");
  await tile("Alpha").getByRole("button", { name: "Weitere Aktionen" }).click();
  const items = page.locator(".context-menu").first().locator(":scope > .menu-row > button .menu-label");
  await expect(items).toHaveText(["Öffnen", "Umbenennen", "Anheften", "Auf die Startseite", "Bearbeiten lassen …", "Als HTML exportieren", "Als Notiz speichern …", "Code anzeigen", "Code kopieren", "Duplizieren", "In Kategorie verschieben", "Löschen"]);
  await page.keyboard.press("Escape");

  const kind = page.getByRole("radiogroup", { name: "Art" });
  await kind.getByRole("radio", { name: "Mini-Apps" }).click();
  await expect(tile("Gamma")).toBeVisible();
  await expect(tile("Alpha")).toHaveCount(0);
  await kind.getByRole("radio", { name: "Karten" }).click();
  await expect(tile("Gamma")).toHaveCount(0);
  await expect(tile("Alpha")).toBeVisible();
  await kind.getByRole("radio", { name: "Alle" }).click();
});

test("a category is made from the menu, the app moves into it; chips and sections show it", async () => {
  await gallery();
  await tile("Beta").getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "In Kategorie verschieben" }).click();
  await page.getByRole("menuitem", { name: "Neue Kategorie …" }).click();
  const dialog = page.getByRole("dialog", { name: "Neue Kategorie" });
  await dialog.getByRole("textbox").fill("Lernen");
  await dialog.getByRole("button", { name: "Anlegen" }).click();
  await expect.poll(async () => (await newApps()).find((a) => a.title === "Beta")?.categoryId).toBe((await myCats()).find((c) => c.name === "Lernen")?.id);
  const chips = page.getByRole("tablist", { name: "Kategorien" });
  await expect(chips.getByRole("tab", { name: /^Lernen/ })).toContainText("1");
  const section = page.getByRole("region", { name: "Lernen" });
  await expect(section.locator(".ai-app-name")).toHaveText(["Beta"]);
  // The submenu marks the current category.
  await tile("Beta").getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "In Kategorie verschieben" }).click();
  await expect(page.getByRole("menuitemradio", { name: "Lernen" })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  // The chip filters.
  await chips.getByRole("tab", { name: /^Lernen/ }).click();
  await expect(page.locator(".ai-app-tile")).toHaveCount(1);
  await chips.getByRole("tab", { name: /^Alle/ }).click();
});

test("dragging onto a chip moves into its category; between tiles it changes the order; Alt+↑/↓ too", async () => {
  await gallery();
  const chips = page.getByRole("tablist", { name: "Kategorien" });
  // Alpha onto the chip "Lernen": shows the hint while hovering, lands behind Beta.
  await tile("Alpha").dragTo(chips.locator('.ai-cat[data-cat]', { hasText: "Lernen" }));
  await expect.poll(async () => (await newApps()).find((a) => a.title === "Alpha")?.categoryId).toBe((await myCats()).find((c) => c.name === "Lernen")?.id);
  const section = page.getByRole("region", { name: "Lernen" });
  await expect(section.locator(".ai-app-name")).toHaveText(["Beta", "Alpha"]);
  // Alpha before Beta by dragging onto Beta's left half.
  const beta = (await tile("Beta").boundingBox())!;
  await tile("Alpha").dragTo(tile("Beta"), { targetPosition: { x: 10, y: beta.height / 2 } });
  await expect(section.locator(".ai-app-name")).toHaveText(["Alpha", "Beta"]);
  // Alt+↓ moves it back after Beta.
  await tile("Alpha").locator(".ai-app-open").focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(section.locator(".ai-app-name")).toHaveText(["Beta", "Alpha"]);
  // Once more down: over the edge into "Ohne Kategorie".
  await tile("Alpha").locator(".ai-app-open").focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(page.getByRole("region", { name: "Ohne Kategorie" }).locator(".ai-app-name").first()).toHaveText("Alpha");
  await expect.poll(async () => (await newApps()).find((a) => a.title === "Alpha")?.categoryId).toBeNull();
  // Kept after a reload.
  await gallery();
  await expect(page.getByRole("region", { name: "Lernen" }).locator(".ai-app-name")).toHaveText(["Beta"]);
});

test("sorting by name shows one grid without grips; the choice is kept", async () => {
  await gallery();
  await expect(page.locator(".ai-app-grip").first()).toBeVisible();
  await page.getByRole("button", { name: /^Sortieren:/ }).click();
  await expect(page.getByRole("menuitemradio", { name: "Eigene Reihenfolge" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: "Name" }).click();
  await expect(page.locator(".ai-apps-section")).toHaveCount(0);
  await expect(page.locator(".ai-app-grip")).toHaveCount(0);
  const shown = (await names()).filter((n) => ["Alpha", "Beta", "Gamma"].includes(n));
  expect(shown).toEqual(["Alpha", "Beta", "Gamma"]);
  await gallery();
  await expect(page.getByRole("button", { name: "Sortieren: Name" })).toBeVisible();
  await page.getByRole("button", { name: /^Sortieren:/ }).click();
  await page.getByRole("menuitemradio", { name: "Eigene Reihenfolge" }).click();
  await expect(page.locator(".ai-apps-section").first()).toBeVisible();
});

test("an opened app: the back button and a dialog are in front; Code anzeigen; duplicate", async () => {
  await gallery();
  await tile("Alpha").locator(".ai-app-open").click();
  const back = page.locator(".ai-app-page-head").getByRole("button", { name: "Meine Apps" });
  await expect(back).toBeVisible();
  // Nothing lies over the back button any more (the card flows in the page).
  const box = (await back.boundingBox())!;
  expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest(".ai-app-page-head"), [box.x + box.width / 2, box.y + box.height / 2])).toBe(true);
  const card = page.locator(".ai-app-card");
  await card.getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "Code anzeigen" }).click();
  const dialog = page.getByRole("dialog", { name: "Code: Alpha" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".ai-code-meta")).toHaveText("Karte · JSON · 1 Zeile");
  await expect(dialog.locator("pre code")).toContainText('"title":"Alpha"');
  // The dialog is on top of the card: a click in its middle reaches it.
  const d = (await dialog.boundingBox())!;
  expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest(".ai-code-dialog"), [d.x + d.width / 2, d.y + 40])).toBe(true);
  await dialog.getByRole("button", { name: "Fertig" }).click();
  // Fullscreen still works and a dialog shows above it.
  await card.getByRole("button", { name: "Vollbild" }).click();
  await expect(card).toHaveCSS("position", "fixed");
  await card.getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "Umbenennen" }).click();
  const rename = page.getByRole("dialog", { name: "Umbenennen" });
  const r = (await rename.boundingBox())!;
  expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest(".modal"), [r.x + r.width / 2, r.y + r.height / 2])).toBe(true);
  await rename.getByRole("button", { name: "Abbrechen" }).click();
  await card.getByRole("button", { name: "Vollbild beenden" }).click();
  await expect(card).toHaveCSS("position", "relative");

  await card.getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "Duplizieren" }).click();
  await expect.poll(async () => (await newApps()).filter((a) => a.title === "Alpha (Kopie)").length).toBe(1);
});

test("Bearbeiten lassen makes versions: ‹ Version x von y ›, back to the original", async () => {
  await gallery();
  await tile("Beta").getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: "Bearbeiten lassen …" }).click();
  const card = page.locator(".ai-app-card");
  const field = card.getByRole("textbox", { name: "Was soll anders werden?" });
  await expect(field).toBeFocused();
  await card.locator('input[type="range"]').fill("5");
  await expect(card.locator(".iu-metric b")).toHaveText("25");
  await field.fill("neue-variable bitte");
  await card.getByRole("button", { name: "Ändern ↗" }).click();
  await expect(card.locator(".iu-title")).toHaveText("Beta");
  const bar = card.getByRole("group", { name: "Versionen" });
  await expect(bar.locator(".iu-vnav-label")).toHaveText("Version 2 von 2");
  await expect(card.locator(".iu-edit-what")).toHaveText("Geändert: neue-variable bitte");
  // The value of the same variable stays.
  await expect(card.locator(".iu-metric b")).toHaveText("25");
  await expect.poll(async () => JSON.parse((await newApps()).find((a) => a.title === "Beta")!.source).title).toBe("Beta (geändert)");
  await card.getByRole("button", { name: "Zurücksetzen auf Original" }).click();
  await expect(bar.locator(".iu-vnav-label")).toHaveText("Version 1 von 2");
  await expect(card.locator(".iu-edit-what")).toHaveText("Original");
  await expect(card.getByRole("button", { name: "Zurücksetzen auf Original" })).toHaveCount(0);
  await bar.getByRole("button", { name: "Nächste Version" }).click();
  await expect(bar.locator(".iu-vnav-label")).toHaveText("Version 2 von 2");
  await expect.poll(async () => (await newApps()).find((a) => a.title === "Beta")!.versions).toEqual({ count: 2, current: 1, asks: ["neue-variable bitte"] });
});

test("a category is renamed and deleted from its section; its apps stay without category", async () => {
  await gallery();
  const section = page.getByRole("region", { name: "Lernen" });
  await section.getByRole("button", { name: "Kategorie „Lernen“ bearbeiten" }).click();
  await page.getByRole("menuitem", { name: "Umbenennen" }).click();
  const dialog = page.getByRole("dialog", { name: "Kategorie umbenennen" });
  await dialog.getByRole("textbox").fill("Schule");
  await dialog.getByRole("button", { name: "Umbenennen" }).click();
  const renamed = page.getByRole("region", { name: "Schule" });
  await expect(renamed).toBeVisible();
  // The menu of the active chip.
  const chips = page.getByRole("tablist", { name: "Kategorien" });
  await chips.getByRole("tab", { name: /^Schule/ }).click();
  await chips.getByRole("button", { name: "Kategorie „Schule“ bearbeiten" }).click();
  await page.getByRole("menuitem", { name: "Kategorie löschen …" }).click();
  const confirm = page.getByRole("dialog", { name: "Kategorie „Schule“ löschen?" });
  await expect(confirm).toContainText("Apps bleiben erhalten (Ohne Kategorie).");
  await confirm.getByRole("button", { name: "Kategorie löschen" }).click();
  await expect(chips.getByRole("tab", { name: /^Schule/ })).toHaveCount(0);
  await expect(tile("Beta")).toBeVisible();
  await expect.poll(async () => (await newApps()).find((a) => a.title === "Beta")?.categoryId).toBeNull();
});

test("every category chip has its “…” on hover; an empty category is a section to drag into; a submenu click keeps it open", async () => {
  const leer = (await api.post("/ai/apps/categories", { name: "Leer" })).category as { id: string };
  await gallery();
  const chips = page.getByRole("tablist", { name: "Kategorien" });
  const chip = chips.locator('.ai-cat[data-cat]', { hasText: "Leer" });
  const more = chip.getByRole("button", { name: "Kategorie „Leer“ bearbeiten" });
  // Hidden but in place (the chip does not jump), shown on hover.
  // Layout width (offsetWidth ignores the fade-in transform of the page).
  const width = () => chip.evaluate((e: HTMLElement) => e.offsetWidth);
  const w = await width();
  await expect(more).toHaveCSS("opacity", "0");
  await chip.hover();
  await expect(more).toHaveCSS("opacity", "1");
  expect(await width()).toBe(w);
  await more.click();
  await expect(page.getByRole("menuitem", { name: "Kategorie löschen …" })).toBeVisible();
  await page.keyboard.press("Escape");
  // The empty category as a section with a drop area; dragging a tile in moves it there.
  const section = page.getByRole("region", { name: "Leer" });
  await expect(section.locator(".ai-apps-drop")).toHaveText("Hierher ziehen");
  await tile("Gamma").dragTo(section.locator(".ai-apps-drop"));
  await expect.poll(async () => (await newApps()).find((a) => a.title === "Gamma")?.categoryId).toBe(leer.id);
  await expect(section.locator(".ai-app-name")).toHaveText(["Gamma"]);
  // Back out via the menu; a click on the submenu entry (already open from hovering) keeps it open.
  await tile("Gamma").getByRole("button", { name: "Weitere Aktionen" }).click();
  const sub = page.getByRole("menuitem", { name: "In Kategorie verschieben" });
  await sub.hover();
  await expect(page.getByRole("menuitemradio", { name: "Leer" })).toBeVisible();
  await sub.click();
  await expect(page.getByRole("menuitemradio", { name: "Leer" })).toBeVisible();
  await sub.click();
  await expect(page.getByRole("menuitemradio", { name: "Leer" })).toBeVisible();
  // Keyboard: ← closes the submenu, Enter opens it again with the focus inside.
  await page.getByRole("menuitemradio", { name: "Leer" }).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("menuitemradio", { name: "Leer" })).toHaveCount(0);
  await expect(sub).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitemradio").first()).toBeFocused();
  await page.getByRole("menuitemradio", { name: "Ohne Kategorie" }).click();
  await expect(section.locator(".ai-apps-drop")).toBeVisible();
  // A search hides empty sections.
  await page.getByRole("searchbox", { name: "Apps durchsuchen" }).fill("Gamma");
  await expect(page.getByRole("region", { name: "Leer" })).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Apps durchsuchen" }).fill("");
  await expect(section).toBeVisible();
  await api.del(`/ai/apps/categories/${leer.id}`);
});

test("pinned apps lead only in the own order", async () => {
  const gamma = (await newApps()).find((a) => a.title === "Gamma")!;
  await api.patch(`/ai/apps/${gamma.id}`, { pinned: true });
  try {
    await gallery();
    const own = (await names(page.getByRole("region", { name: "Ohne Kategorie" }))).filter((n) => ["Alpha", "Beta", "Gamma"].includes(n));
    expect(own[0]).toBe("Gamma");
    await page.getByRole("button", { name: /^Sortieren:/ }).click();
    await page.getByRole("menuitemradio", { name: "Name" }).click();
    expect((await names()).filter((n) => ["Alpha", "Beta", "Gamma"].includes(n))).toEqual(["Alpha", "Beta", "Gamma"]);
  } finally {
    await page.getByRole("button", { name: /^Sortieren:/ }).click();
    await page.getByRole("menuitemradio", { name: "Eigene Reihenfolge" }).click();
    await api.patch(`/ai/apps/${gamma.id}`, { pinned: false });
  }
});

test("phones: two columns, no horizontal scrolling", async () => {
  await page.setViewportSize({ width: 375, height: 760 });
  try {
    await gallery();
    const a = (await tile("Alpha").boundingBox())!;
    const b = (await tile("Beta").boundingBox())!;
    expect(a.width).toBeLessThan(190);
    expect(b.width).toBeLessThan(190);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  } finally {
    await page.setViewportSize({ width: 1280, height: 860 });
  }
});
