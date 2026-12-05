import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.19, U-H: page preview (variant A, like Obsidian). Reading view on hover, editor only with Ctrl/Cmd, touch by a long
 * press as a sheet. Review U-H: read-locked notes are never asked for, embedded notes appear in the window, a change of
 * the same length (`[ ]` → `[x]`) shows, "Entsperren" in the window/sheet leaves the password dialog on top.
 * Uses the shared admin: the personal settings it changes are set back at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
/** Test password of the protection made here (local E2E server only). */
const SECRET = "uh-preview-test-pass";
/** A text that only the note "Wieder" holds (built here, so the spec's own source is no match). */
const MARK = ["WIEDER", "MARKE", "Q7Z"].join("");
let page: Page;
let vault = "";

/** How often MARK is in the page's JS heap (after a garbage collection). */
async function heapCount(p: Page): Promise<number> {
  const cdp = await p.context().newCDPSession(p);
  await cdp.send("HeapProfiler.enable");
  await cdp.send("HeapProfiler.collectGarbage");
  let data = "";
  cdp.on("HeapProfiler.addHeapSnapshotChunk", (e) => (data += e.chunk));
  await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
  await cdp.detach();
  return data.split(MARK).length - 1;
}

const api = {
  post: async (url: string, data: unknown = {}, p = page) => (await p.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: (url: string, data: unknown, p = page) => p.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown, p = page) => p.request.put(`/api/v1${url}`, { headers: CSRF, data }),
};
const mkFile = (p: string, content = "") => api.post(`/vaults/${vault}/files`, { path: p, type: "file", content });
const editor = (data: Record<string, unknown>, p = page) => api.patch("/auth/me/settings", { editor: data }, p);

async function login(browser: Browser, o: { width?: number; height?: number; touch?: boolean } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: o.width ?? 1280, height: o.height ?? 800 },
    locale: "de-DE",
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

/** Opens the start note in the reading view. */
async function openReading(p: Page) {
  await p.goto(`/#/vault/${vault}/${encodeURIComponent("Start.md")}`);
  await expect(p.locator(".cm-content").or(p.locator(".reading-view"))).toBeVisible();
  if (!(await p.locator(".reading-view").isVisible())) await p.getByRole("button", { name: /^Leseansicht/ }).first().click();
  await expect(p.locator(".reading-view a.internal-link").first()).toBeVisible();
}

const readingLink = (p: Page, text: string) => p.locator(".reading-view a.internal-link", { hasText: text }).first();

/** Rests the mouse on a link (a few small moves, like a hand). */
async function hover(p: Page, text: string) {
  const box = (await readingLink(p, text).boundingBox())!;
  for (let i = 0; i < 4; i++) await p.mouse.move(box.x + 3 + i, box.y + box.height / 2);
}
/** Hovers until the window shows `text` (a scroll right after a reload – the view restoring its place – closes it). */
async function hoverUntil(p: Page, link: string, text: string) {
  await expect(async () => {
    await p.mouse.move(5, 790);
    await p.waitForTimeout(350);
    await hover(p, link);
    await expect(p.locator(".page-preview")).toContainText(text, { timeout: 2500 });
  }).toPass({ timeout: 20_000 });
}
async function away(p: Page) {
  await p.mouse.move(5, 790);
  await expect(p.locator(".page-preview")).toHaveCount(0);
}

test.beforeAll(async ({ browser }) => {
  page = await login(browser);
  vault = (await api.post("/vaults", { name: "Seitenvorschau E2E" })).vault.id;
  await mkFile("Eingebettet.md", "EINGEBETTET-INHALT steht hier.");
  await mkFile("Ziel.md", "# Ziel\n\nZIEL-ANFANG\n\n![[Eingebettet]]\n\n- [ ] Aufgabe offen\n\nMit Fußnote[^1].\n\n" + "Füllzeile.\n\n".repeat(40) + "[^1]: FUSSNOTE-TEXT\n");
  await mkFile("Geheim.md", "GEHEIM-INHALT darf nie erscheinen");
  await mkFile("Wieder.md", `Inhalt ${MARK} Ende`);
  await mkFile("Kaputt.md", "kaputt");
  await mkFile("Start.md", "# Start\n\nSiehe [[Ziel]] und [[Geheim]] und [[Fehlt noch]].\n\nAuch [[Wieder]] und [[Kaputt]].\n");
  const r = await page.request.post(`/api/v1/vaults/${vault}/protections`, { headers: CSRF, data: { path: "Geheim.md", password: SECRET, lockRead: true } });
  expect(r.ok()).toBe(true);
  await editor({ pagePreview: true, mode: "live" });
});

test.afterAll(async () => {
  await editor({ pagePreview: true, mode: "live", defaultView: "edit" });
});

test("read-locked note: only the notice, its text is never asked for", async () => {
  const asked: string[] = [];
  page.on("request", (r) => r.url().includes("/content?") && asked.push(decodeURIComponent(r.url())));
  await openReading(page);
  await hover(page, "Geheim");
  const pop = page.locator(".page-preview");
  await expect(pop).toHaveAttribute("role", "dialog");
  await expect(pop).toContainText("Kennwortgeschützt");
  await expect(pop).toContainText("Der Inhalt erscheint erst nach dem Entsperren.");
  expect(await page.content()).not.toContain("GEHEIM-INHALT");
  expect(asked.filter((u) => u.includes("Geheim.md"))).toEqual([]);
  await away(page);
  await hover(page, "Fehlt noch");
  await expect(page.locator(".page-preview")).toContainText("Noch nicht erstellt");
  await away(page);
});

test("the embedded note appears in the window, footnotes scroll inside it", async () => {
  await openReading(page);
  await hover(page, "Ziel");
  const pop = page.locator(".page-preview");
  await expect(pop).toContainText("ZIEL-ANFANG");
  await expect(pop.locator(".embed-note")).toContainText("EINGEBETTET-INHALT");
  // Again from the cache: still with the embed.
  await away(page);
  await hover(page, "Ziel");
  await expect(page.locator(".page-preview .embed-note")).toContainText("EINGEBETTET-INHALT");
  const body = page.locator(".page-preview .page-preview-body");
  expect(await body.evaluate((el) => el.scrollTop)).toBe(0);
  await page.locator(".page-preview sup a").first().click();
  await expect(page.locator(".page-preview")).toHaveCount(1);
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await away(page);
});

test("a change of the same length ([ ] → [x]) shows in the window", async () => {
  await openReading(page);
  await hover(page, "Ziel");
  await expect(page.locator(".page-preview input[type=checkbox]").first()).not.toBeChecked();
  await away(page);
  const content = "# Ziel\n\nZIEL-ANFANG\n\n![[Eingebettet]]\n\n- [x] Aufgabe offen\n\nMit Fußnote[^1].\n\n" + "Füllzeile.\n\n".repeat(40) + "[^1]: FUSSNOTE-TEXT\n";
  expect((await api.put(`/vaults/${vault}/content?path=${encodeURIComponent("Ziel.md")}`, { content })).ok()).toBe(true);
  await expect(async () => {
    await page.mouse.move(5, 790);
    await page.waitForTimeout(400);
    await hover(page, "Ziel");
    await expect(page.locator(".page-preview input[type=checkbox]").first()).toBeChecked({ timeout: 1500 });
  }).toPass({ timeout: 15_000 });
  await away(page);
});

test("editor: only with Ctrl/Cmd, the focus stays in the editor; Escape closes", async () => {
  await page.goto(`/#/vault/${vault}/${encodeURIComponent("Start.md")}`);
  await expect(page.locator(".cm-content").or(page.locator(".reading-view"))).toBeVisible();
  if (await page.locator(".reading-view").isVisible()) await page.getByRole("button", { name: /^Bearbeiten/ }).first().click();
  const link = page.locator(".cm-wikilink", { hasText: "Ziel" }).first();
  await expect(link).toBeVisible();
  await page.locator(".cm-content").click({ position: { x: 5, y: 5 } });
  const box = (await link.boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + box.height / 2);
  await page.mouse.move(box.x + 6, box.y + box.height / 2);
  await page.waitForTimeout(800);
  await expect(page.locator(".page-preview")).toHaveCount(0);
  await page.keyboard.down("Control");
  await expect(page.locator(".page-preview")).toContainText("ZIEL-ANFANG");
  await page.keyboard.up("Control");
  expect(await page.evaluate(() => !!document.activeElement?.closest(".cm-editor"))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator(".page-preview")).toHaveCount(0);
});

test("locked again: the text read while unlocked leaves memory (review N1)", async () => {
  // Two heap snapshots (slow on a busy machine).
  test.setTimeout(300_000);
  const r = await page.request.post(`/api/v1/vaults/${vault}/protections`, { headers: CSRF, data: { path: "Wieder.md", password: SECRET, lockRead: true } });
  const pid = (await r.json()).protection.id;
  expect((await page.request.post(`/api/v1/vaults/${vault}/protections/${pid}/unlock`, { headers: CSRF, data: { password: SECRET } })).ok()).toBe(true);
  await openReading(page);
  await page.reload();
  await expect(page.locator(".reading-view a.internal-link").first()).toBeVisible();
  await hoverUntil(page, "Wieder", MARK);
  await away(page);
  expect(await heapCount(page)).toBeGreaterThan(0);
  // "Wieder sperren" from the file tree.
  await page.locator('.tree-item[data-path="Wieder.md"]').click({ button: "right" });
  await page.locator(".context-menu button", { hasText: "Wieder sperren" }).first().click();
  await hoverUntil(page, "Wieder", "Kennwortgeschützt");
  await away(page);
  // One measurement (a snapshot takes long on a busy machine; a poll would time out before its second try).
  await page.waitForTimeout(500);
  expect(await heapCount(page)).toBe(0);
});

test("a note that cannot be read: one request, then the notice (review N2)", async () => {
  let asked = 0;
  await page.route("**/content?*", (route) => {
    if (!route.request().url().includes("Kaputt")) return route.continue();
    asked++;
    return route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"kaputt"}' });
  });
  await openReading(page);
  await hover(page, "Kaputt");
  await expect(page.locator(".page-preview")).toContainText("Die Notiz konnte nicht geladen werden.");
  await page.waitForTimeout(2000);
  expect(asked).toBe(1);
  // A new window tries once more.
  await away(page);
  await hover(page, "Kaputt");
  await expect(page.locator(".page-preview")).toContainText("Die Notiz konnte nicht geladen werden.");
  await page.waitForTimeout(1000);
  expect(asked).toBe(2);
  await away(page);
  await page.unroute("**/content?*");
});

test("desktop: Entsperren closes the window first, one Escape closes the password dialog", async () => {
  await openReading(page);
  await hover(page, "Geheim");
  await page.locator(".page-preview").getByRole("button", { name: "Entsperren" }).click();
  const field = page.getByLabel(/^Kennwort für/);
  await expect(field).toBeVisible();
  await expect(page.locator(".page-preview")).toHaveCount(0);
  await expect(field).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
});

test("touch: long press opens the sheet; Entsperren leaves the password field on top and focused", async ({ browser }) => {
  const phone = await login(browser, { width: 375, height: 760, touch: true });
  await editor({ pagePreview: true }, phone);
  await phone.goto(`/#/vault/${vault}/${encodeURIComponent("Start.md")}`);
  await expect(phone.locator(".cm-content").or(phone.locator(".reading-view"))).toBeVisible();
  if (!(await phone.locator(".reading-view").isVisible())) await phone.getByRole("button", { name: /^Leseansicht/ }).first().click();
  const box = (await readingLink(phone, "Geheim").boundingBox())!;
  const cdp = await phone.context().newCDPSession(phone);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 8, y: box.y + box.height / 2 }] });
  await phone.waitForTimeout(800);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  const sheet = phone.locator(".page-preview-sheet");
  await expect(sheet).toBeVisible();
  // The long press did not follow the link.
  expect(await phone.evaluate(() => decodeURIComponent(location.hash))).toContain("Start.md");
  await expect(sheet).toContainText("Kennwortgeschützt");
  await sheet.getByRole("button", { name: "Entsperren" }).tap();
  const field = phone.getByLabel(/^Kennwort für/);
  await expect(field).toBeVisible();
  await expect(phone.locator(".page-preview-sheet, .page-preview-scrim")).toHaveCount(0);
  await expect(field).toBeFocused();
  await field.fill(SECRET);
  await phone.getByRole("button", { name: /^Entsperren$/ }).last().tap();
  await expect(field).toHaveCount(0);
  // Unlocked now (this sign-in): a long press shows the text (again until the unlock has arrived everywhere).
  await expect(async () => {
    if (await phone.locator(".page-preview-sheet").count()) await phone.keyboard.press("Escape");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 8, y: box.y + box.height / 2 }] });
    await phone.waitForTimeout(800);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(phone.locator(".page-preview-sheet")).toContainText("GEHEIM-INHALT", { timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await phone.context().close();
});
