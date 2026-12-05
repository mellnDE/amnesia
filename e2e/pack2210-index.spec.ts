import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.21: the index view (variant "A · Gliederung"). The ribbon button below the graph opens a tab "Index" with the
 * vault's folders and notes in the file tree's order; folders unfold, notes show their headings, "Nummerieren"
 * numbers them, the filter finds names; a click opens a note (Ctrl/Cmd+click in a new tab), a heading jumps there;
 * the tab and the options survive a reload. Uses the shared admin; its vault is deleted at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const mod = process.platform === "darwin" ? "Meta" : "Control";
let page: Page;
let vault = "";

const api = {
  get: async (url: string, p = page) => (await p.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}, p = page) => (await p.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  del: (url: string, p = page) => p.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
const hash = (p = page) => p.evaluate(() => decodeURIComponent(location.hash));

async function login(browser: Browser, width = 1280, height = 800) {
  const ctx = await browser.newContext({ viewport: { width, height }, locale: "de-DE", hasTouch: width < 600, isMobile: width < 600 });
  const p = await ctx.newPage();
  // Run on its own (fresh data): the shared admin first.
  const info = await (await p.request.get("/api/v1/info")).json();
  if (info.setupRequired) await p.request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password, displayName: admin.displayName } });
  await p.goto("/");
  const home = p.getByRole("heading", { name: /^(Meine Vaults|My vaults)$/ }).or(p.getByRole("tree"));
  const user = p.getByLabel(/^(Benutzername|Username)$/);
  // The setup signs in already.
  await expect(home.or(user).first()).toBeVisible();
  if (await user.isVisible()) {
    await user.fill(admin.username);
    await p.getByLabel(/^(Passwort|Password)$/).fill(admin.password);
    await p.getByRole("button", { name: /^(Anmelden|Sign in)$/ }).click();
  }
  await expect(home).toBeVisible();
  return p;
}

const index = (p = page) => p.getByRole("tree", { name: "Index" });
/** A row by its kind (folder, note, heading) and exact name. */
const row = (kind: string, name: string, p = page) => index(p).locator(`.index-row.${kind}`).filter({ has: p.locator(".index-name").getByText(name, { exact: true }) });

test.beforeAll(async ({ browser }) => {
  page = await login(browser);
  vault = (await api.post("/vaults", { name: "Index 2.21" })).vault.id;
  for (const e of (await api.get(`/vaults/${vault}/tree`)).entries as { path: string; type: string }[]) if (e.type !== "folder") await api.del(`/vaults/${vault}/files?path=${encodeURIComponent(e.path)}`);
  for (const folder of ["Projekte", "Projekte/Garten", "Rezepte", "Bilder"]) await api.post(`/vaults/${vault}/files`, { path: folder, type: "folder" });
  const files: Record<string, string> = {
    "Projekte/Roadmap.md": "# Roadmap\n\n## Ziele\n\nText\n\n## Meilensteine\n\nMehr\n",
    "Projekte/Garten/Saatplan.md": "## Frühjahr\n\n## Sommer\n",
    "Rezepte/Brot.md": "## Sauerteig\n\nMehl, Wasser\n",
    "Willkommen.md": "Hallo\n",
  };
  for (const [path, content] of Object.entries(files)) await api.post(`/vaults/${vault}/files`, { path, type: "file", content });
});

test.afterAll(async () => {
  if (vault) await api.del(`/vaults/${vault}`);
  await page.context().close();
});

test("the ribbon opens the index as a tab: tree in the file tree's order, folders unfold, numbering", async () => {
  await page.goto(`/#/vault/${vault}/${encodeURIComponent("Willkommen.md")}`);
  await expect(page.locator(".cm-content").or(page.locator(".reading-view"))).toBeVisible();
  const button = page.locator(".ribbon").getByRole("button", { name: "Index", exact: true });
  await button.click();
  await expect(page.locator(".tabbar .tab.active")).toContainText("Index");
  await expect(button).toHaveAttribute("aria-pressed", "true");
  expect(await hash()).toContain(":index");
  await expect(page.locator(".index-sub")).toHaveText("Index 2.21 · 4 Notizen in 3 Ordnern");
  // Top level like the file tree: folders first; "Bilder" holds no note and is left out.
  await expect(index().getByRole("treeitem")).toHaveText([/Projekte\s*2 Notizen/, /Rezepte\s*1 Notiz/, /Willkommen/]);
  // The button again: the same tab, no second one.
  await button.click();
  await expect(page.locator(".tabbar .tab", { hasText: "Index" })).toHaveCount(1);

  await row("folder", "Projekte").click();
  await expect(row("folder", "Projekte")).toHaveAttribute("aria-expanded", "true");
  await expect(index().getByRole("treeitem")).toHaveText([/Projekte/, /Garten/, /Roadmap/, /Rezepte/, /Willkommen/]);

  await page.getByRole("checkbox", { name: "Nummerieren" }).check();
  await expect(row("note", "Roadmap").locator(".index-num")).toHaveText("1.2");
  await expect(row("note", "Willkommen").locator(".index-num")).toHaveText("3");

  // Headings of a note: unfolded by its twisty (or →), loaded on demand, numbered below the note.
  await row("note", "Roadmap").locator(".index-twisty").click();
  await expect(row("note", "Roadmap")).toHaveAttribute("aria-expanded", "true");
  await expect(row("heading", "Roadmap").locator(".index-num")).toHaveText("1.2.1");
  await expect(row("heading", "Ziele").locator(".index-num")).toHaveText("1.2.1.1");
  await expect(row("heading", "Meilensteine").locator(".index-num")).toHaveText("1.2.1.2");

  // "Alle aufklappen" opens every folder (the index's own button; 2.24: the file tree's header has one, too).
  await page.locator(".index-bar").getByRole("button", { name: "Alle aufklappen" }).click();
  await expect(row("note", "Saatplan")).toBeVisible();
  await expect(row("note", "Brot")).toBeVisible();
  await page.locator(".index-bar").getByRole("button", { name: "Alle zuklappen" }).click();
  await expect(index().getByRole("treeitem")).toHaveCount(3);
});

test("the filter finds names, marks them and opens the way there; keyboard", async () => {
  const filter = page.getByRole("searchbox", { name: "Index filtern" });
  await filter.fill("saat");
  await expect(index().getByRole("treeitem")).toHaveText([/Projekte/, /Garten/, /Saatplan/]);
  await expect(row("note", "Saatplan").locator("mark")).toHaveText("Saat");
  await filter.fill("nichts davon");
  await expect(page.getByText("Keine Treffer")).toBeVisible();
  await filter.fill("");
  await expect(index().getByRole("treeitem")).toHaveCount(3);

  // ↓ from the filter to the first row, → unfolds, ↓ moves on.
  await filter.press("ArrowDown");
  await expect(row("folder", "Projekte")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(row("folder", "Projekte")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowDown");
  await expect(row("folder", "Garten")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(row("folder", "Projekte")).toBeFocused();
});

test("click opens a note, Ctrl/Cmd+click in a new tab, a heading jumps to it; the tab survives a reload", async () => {
  await row("note", "Roadmap").locator(".index-twisty").click();
  await expect(row("heading", "Meilensteine")).toBeVisible();
  // Ctrl/Cmd+click: a new tab, the index stays.
  await row("note", "Roadmap").click({ modifiers: [mod] });
  await expect(page.locator(".tabbar .tab.active")).toContainText("Roadmap");
  await expect(page.locator(".tabbar .tab", { hasText: "Index" })).toHaveCount(1);
  await page.locator(".tabbar .tab", { hasText: "Index" }).click();
  await expect(index()).toBeVisible();
  // Unfolded headings are kept while the tab is away.
  await expect(row("heading", "Meilensteine")).toBeVisible();

  // A heading: the note at that heading (the tab that shows it already).
  await row("heading", "Meilensteine").click();
  await expect(page.locator(".tabbar .tab.active")).toContainText("Roadmap");
  expect(await hash()).toContain("Projekte/Roadmap.md");

  // A plain click opens a note not open yet in the index tab (Zurück returns to the index).
  await page.locator(".tabbar .tab", { hasText: "Index" }).click();
  await row("folder", "Rezepte").click();
  await row("note", "Brot").click();
  await expect(page.locator(".tabbar .tab", { hasText: "Index" })).toHaveCount(0);
  await expect(page.locator(".tabbar .tab.active")).toContainText("Brot");
  await page.getByRole("button", { name: "Zurück" }).first().click();
  await expect(index()).toBeVisible();

  // Reload: the tab, the open folders and the options are kept.
  await page.reload();
  await expect(index()).toBeVisible();
  await expect(page.locator(".tabbar .tab.active")).toContainText("Index");
  await expect(page.getByRole("checkbox", { name: "Nummerieren" })).toBeChecked();
  await expect(row("folder", "Projekte")).toHaveAttribute("aria-expanded", "true");
  await expect(row("note", "Brot")).toBeVisible();
  await expect(row("heading", "Meilensteine")).toBeVisible();
});

test("phone: the index from the file drawer's toolbar", async ({ browser }) => {
  const phone = await login(browser, 390, 844);
  await phone.goto(`/#/vault/${vault}`);
  const footer = phone.locator(".sidebar-footer");
  if (!(await footer.isVisible())) await phone.locator(".tabbar").getByRole("button", { name: "Dateien", exact: true }).click();
  await footer.getByRole("button", { name: "Index" }).click();
  await expect(index(phone)).toBeVisible();
  await expect(row("folder", "Projekte", phone)).toBeVisible();
  // No horizontal scrolling.
  expect(await phone.evaluate(() => document.querySelector(".index-view")!.scrollWidth <= document.querySelector(".index-view")!.clientWidth)).toBe(true);
  await phone.context().close();
});
