import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.20: the graph view as a tab (variant A "schwebend wie Obsidian"). The ribbon opens the tab (no dialog), the header
 * has no graph button and the right panel no local graph any more; filter with the search syntax, legend chips,
 * Global/Lokal with depth, click / Ctrl+click / Enter open notes, "Lokalen Graph öffnen", the settings as a bottom
 * sheet on phones. Uses the shared admin; its vault is deleted at the end.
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

async function openNote(p: Page, file: string) {
  await p.goto(`/#/vault/${vault}/${encodeURIComponent(file)}`);
  await expect(p.locator(".cm-content").or(p.locator(".reading-view"))).toBeVisible();
}

async function command(p: Page, name: string) {
  const input = p.getByLabel(/^(Befehl suchen|Search commands)$/);
  await expect(async () => {
    if (!(await input.isVisible())) await p.locator("body").press(`${mod}+p`);
    await expect(input).toBeVisible({ timeout: 1000 });
  }).toPass();
  await input.fill(name);
  await expect(p.locator(".palette-item").first()).toBeVisible();
  await p.keyboard.press("Enter");
}

/**
 * Where a node is on screen: opaque pixels of the canvas (nodes; links are faint) as candidate spots, then the mouse
 * rests on each until the hover card names the node.
 */
async function nodeAt(p: Page, title: string): Promise<{ x: number; y: number }> {
  // The view moves for a moment after a change of scope (fitting): wait until it rests.
  await p.waitForTimeout(1200);
  let found: { x: number; y: number } | null = null;
  await expect(async () => {
    const spots = await p.evaluate(() => {
      const c = document.querySelector(".gv-stage canvas") as HTMLCanvasElement;
      const r = c.getBoundingClientRect();
      const dpr = c.width / r.width;
      const data = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      const cells = new Map<string, { x: number; y: number; n: number }>();
      const step = Math.max(1, Math.round(2 * dpr));
      for (let y = 0; y < c.height; y += step)
        for (let x = 0; x < c.width; x += step) {
          if (data[(y * c.width + x) * 4 + 3] < 250) continue;
          const key = `${Math.floor(x / (8 * dpr))}:${Math.floor(y / (8 * dpr))}`;
          const cell = cells.get(key) ?? { x: 0, y: 0, n: 0 };
          cell.x += x;
          cell.y += y;
          cell.n++;
          cells.set(key, cell);
        }
      // Only spots not covered by the floating cards.
      return [...cells.values()]
        .filter((c) => c.n >= 3)
        .map((cell) => ({ x: r.left + cell.x / cell.n / dpr, y: r.top + cell.y / cell.n / dpr }))
        .filter((pt) => document.elementFromPoint(pt.x, pt.y) === c);
    });
    for (const s of spots) {
      await p.mouse.move(s.x, s.y);
      // The card follows the hover after React's next render.
      const name = await p.evaluate(
        () => new Promise<string | null>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(document.querySelector(".gv-card.show b")?.textContent ?? null)))),
      );
      if (name === title) {
        found = s;
        return;
      }
    }
    await p.mouse.move(5, 5);
    throw new Error(`node ${title} not found`);
  }).toPass({ timeout: 15_000 });
  return found!;
}

test.beforeAll(async ({ browser }) => {
  page = await login(browser);
  vault = (await api.post("/vaults", { name: "Graph 2.20" })).vault.id;
  for (const e of (await api.get(`/vaults/${vault}/tree`)).entries as { path: string; type: string }[]) if (e.type !== "folder") await api.del(`/vaults/${vault}/files?path=${encodeURIComponent(e.path)}`);
  await api.post(`/vaults/${vault}/files`, { path: "Reisen", type: "folder" });
  const files: Record<string, string> = {
    "Start.md": "# Start\n\n[[Alpha]] [[Beta]] [[Neu]]\n",
    "Alpha.md": "Weiter zu [[Gamma]] #projekt\n",
    "Beta.md": "Nur Beta\n",
    "Gamma.md": "Ende\n",
    "Reisen/Lissabon.md": "Zurück zu [[Start]] #reise\n",
    "Einsam.md": "Ohne Links\n",
  };
  for (const [path, content] of Object.entries(files)) await api.post(`/vaults/${vault}/files`, { path, type: "file", content });
  await expect.poll(async () => ((await api.get(`/vaults/${vault}/graph`)).edges ?? []).length, { timeout: 15_000 }).toBe(4);
});

test.afterAll(async () => {
  if (vault) await api.del(`/vaults/${vault}`);
  await page.context().close();
});

test("no graph button in the header, no local graph in the right panel", async () => {
  await openNote(page, "Start.md");
  // Only the ribbon has a graph button (the tab bar and the note header have none).
  await expect(page.locator(".view-header, .tabbar, .right-header").getByRole("button", { name: /graph/i })).toHaveCount(0);
  if (!(await page.locator("aside.sidebar.right").isVisible())) await page.locator(".tabbar").getByRole("button", { name: "Seitenleiste rechts" }).click();
  await expect(page.locator(".right-tabs").getByRole("tab")).not.toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Lokaler Graph" })).toHaveCount(0);
  await expect(page.locator(".right-tabs").getByRole("tab", { name: "Details" })).toBeVisible();
});

test("the ribbon opens the graph as a tab; filter, orphans and legend chips", async () => {
  await openNote(page, "Start.md");
  const ribbon = page.locator(".ribbon").getByRole("button", { name: "Graph-Ansicht" });
  await ribbon.click();
  await expect.poll(() => hash()).toContain(`/vault/${vault}/:graph`);
  await expect(page.locator(".modal")).toHaveCount(0);
  await expect(page.locator(".tabbar .tab.active")).toContainText("Graph");
  await expect(ribbon).toHaveAttribute("aria-pressed", "true");
  const stage = page.locator(".gv-stage");
  await expect(stage.getByRole("application")).toBeVisible();
  const count = stage.locator(".gv-count");
  // 6 notes; Start–Alpha, Start–Beta, Start–Neu (no note yet), Alpha–Gamma, Lissabon–Start.
  await expect(count).toHaveText("6 Notizen · 5 Verbindungen");
  // Clicking the ribbon again keeps one graph tab.
  await ribbon.click();
  await expect(page.locator(".tabbar .tab", { hasText: "Graph" })).toHaveCount(1);

  const panel = stage.getByRole("region", { name: "Graph-Einstellungen" });
  await expect(panel).toBeVisible();
  const search = panel.getByRole("searchbox", { name: "Graph filtern" });
  await search.fill("path:Reisen");
  await expect(count).toHaveText("1 Notiz · 0 Verbindungen");
  await search.fill("tag:#projekt");
  await expect(count).toHaveText("1 Notiz · 0 Verbindungen");
  await search.fill("-path:Reisen -Einsam");
  await expect(count).toHaveText("4 Notizen · 4 Verbindungen");
  await search.fill("gibt es nicht");
  await expect(stage.locator(".gv-empty")).toContainText("Keine Notiz passt zum Filter.");
  await search.fill("");
  await panel.getByRole("switch", { name: "Verwaiste Notizen" }).uncheck();
  await expect(count).toHaveText(/^5 Notizen/);
  await panel.getByRole("switch", { name: "Verwaiste Notizen" }).check();
  await panel.getByRole("switch", { name: "Nur vorhandene Dateien" }).check();
  await expect(count).toHaveText("6 Notizen · 4 Verbindungen");
  await panel.getByRole("switch", { name: "Nur vorhandene Dateien" }).uncheck();
  // Legend: the folder chip filters, a second click clears.
  const chip = stage.locator(".gv-legend").getByRole("button", { name: "Reisen" });
  await chip.click();
  await expect(search).toHaveValue("path:Reisen/");
  await expect(count).toHaveText("1 Notiz · 0 Verbindungen");
  await chip.click();
  await expect(search).toHaveValue("");
  // The settings are kept (per user and vault): after a reload the filter section is still as left.
  await panel.getByRole("button", { name: "Kräfte" }).click();
  await expect(panel.getByRole("slider", { name: "Abstoßung" })).toBeVisible();
  await page.reload();
  await expect(page.locator(".gv-stage").getByRole("slider", { name: "Abstoßung" })).toBeVisible();
});

test("local graph with depth around the note opened last; click, Ctrl/Cmd+click and Enter open notes", async () => {
  await openNote(page, "Alpha.md");
  await page.locator(".ribbon").getByRole("button", { name: "Graph-Ansicht" }).click();
  const stage = page.locator(".gv-stage");
  const count = stage.locator(".gv-count");
  await expect(count).toHaveText(/^6 Notizen/);
  await stage.getByRole("radio", { name: "Lokal" }).click();
  // Depth 1 around Alpha: Start, Gamma.
  await expect(count).toHaveText("3 Notizen · 2 Verbindungen");
  await expect(stage.locator(".gv-status")).toContainText("Tiefe 1 um „Alpha“");
  await stage.getByRole("radio", { name: "2" }).click();
  await expect(stage.getByRole("radio", { name: "2" })).toHaveAttribute("aria-checked", "true");
  // Depth 2: Beta and Lissabon via Start (and the link without a note).
  await expect(count).toHaveText("5 Notizen · 5 Verbindungen");
  await stage.getByRole("radio", { name: "3" }).click();
  await expect(count).toHaveText(/^5 Notizen/);
  await stage.getByRole("radio", { name: "1" }).click();
  await expect(count).toHaveText(/^3 Notizen/);

  // Ctrl/Cmd+click: a new tab, the graph stays.
  const tabs = page.locator(".tabbar .tab");
  const before = await tabs.count();
  let at = await nodeAt(page, "Gamma");
  await page.keyboard.down(mod);
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up(mod);
  await expect(tabs).toHaveCount(before + 1);
  // Like Ctrl/Cmd+click elsewhere: the new tab comes to the front, the graph tab stays.
  await expect(page.locator(".tabbar .tab.active")).toContainText("Gamma");
  await page.locator(".tabbar .tab", { hasText: "Graph" }).click();
  // The local graph follows the note opened last: now Gamma (and Alpha).
  await expect(stage.locator(".gv-status")).toContainText("um „Gamma“");
  await expect(stage.locator(".gv-count")).toHaveText("2 Notizen · 1 Verbindung");
  // Click: opens the note in the tab.
  at = await nodeAt(page, "Alpha");
  await page.mouse.click(at.x, at.y);
  await expect.poll(() => hash()).toContain("/Alpha.md");
  // Back to the graph (tab history): now local around Alpha; the keyboard picks and opens nodes.
  await page.goBack();
  await expect.poll(() => hash()).toContain("/:graph");
  await expect(stage.locator(".gv-status")).toContainText("um „Alpha“");
  const canvas = stage.getByRole("application");
  await canvas.focus();
  await page.keyboard.press("ArrowRight");
  await expect(stage.locator(".sr-only[aria-live]")).toHaveText("Alpha, 2 Verbindungen");
  await page.keyboard.press("?");
  await expect(stage.getByRole("dialog", { name: "Tasten im Graphen" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(stage.getByRole("dialog", { name: "Tasten im Graphen" })).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect.poll(() => hash()).toContain("/Alpha.md");
  await page.goBack();
  await expect.poll(() => hash()).toContain("/:graph");
  await stage.getByRole("radio", { name: "Global" }).click();
  await expect(count).toHaveText(/^6 Notizen/);
});

test('"Lokalen Graph öffnen" opens the tab in the local mode for the open note; right-click menu', async () => {
  await openNote(page, "Reisen/Lissabon.md");
  await command(page, "Lokalen Graph öffnen");
  await expect.poll(() => hash()).toContain("/:graph");
  const stage = page.locator(".gv-stage");
  await expect(stage.getByRole("radio", { name: "Lokal" })).toHaveAttribute("aria-checked", "true");
  await expect(stage.locator(".gv-status")).toContainText("um „Lissabon“");
  await expect(stage.locator(".gv-count")).toHaveText("2 Notizen · 1 Verbindung");
  const at = await nodeAt(page, "Start");
  await page.mouse.click(at.x, at.y, { button: "right" });
  await page.getByRole("menuitem", { name: "Lokaler Graph dieser Notiz" }).click();
  await expect(stage.locator(".gv-status")).toContainText("um „Start“");
  await expect(stage.locator(".gv-count")).toHaveText(/^4 Notizen/);
  await stage.getByRole("radio", { name: "Global" }).click();
});

test("phones: the settings are a sheet from the bottom, closed at first", async ({ browser }) => {
  const phone = await login(browser, 375, 800);
  try {
    await phone.goto(`/#/vault/${vault}/:graph`);
    const stage = phone.locator(".gv-stage");
    await expect(stage.locator(".gv-count")).toHaveText(/Notizen/);
    const panel = stage.getByRole("region", { name: "Graph-Einstellungen" });
    await expect(panel.getByRole("searchbox")).toHaveCount(0);
    await panel.getByRole("button", { name: "Graph-Einstellungen ein-/ausklappen" }).click();
    await expect(panel.getByRole("searchbox", { name: "Graph filtern" })).toBeVisible();
    const box = (await panel.boundingBox())!;
    expect(box.x).toBeLessThan(12);
    expect(box.width).toBeGreaterThan(340);
    // At the bottom of the graph area (the status bar of the app stays below it).
    const area = (await stage.boundingBox())!;
    expect(area.y + area.height - (box.y + box.height)).toBeLessThan(12);
    expect(box.y).toBeGreaterThan(area.y + area.height * 0.3);
    // Nothing sticks out sideways.
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  } finally {
    await phone.context().close();
  }
});
