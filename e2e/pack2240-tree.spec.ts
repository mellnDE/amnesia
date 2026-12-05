import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.24: the file tree header (variant A of the preview). "Alle einklappen/aufklappen" and "Sortieren nach" have their
 * own place next to the vault name (no longer laid over it); the button toggles and opens every folder, nested ones
 * too, and that survives a reload; folder, base and upload sit behind one "+"; on a phone the buttons are always there.
 * Uses the shared admin; its vault is deleted at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
let page: Page;
let vault = "";

const api = {
  get: async (url: string, p = page) => (await p.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}, p = page) => (await p.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  del: (url: string, p = page) => p.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser, width = 1280, height = 800) {
  const ctx = await browser.newContext({ viewport: { width, height }, locale: "de-DE", hasTouch: width < 600, isMobile: width < 600 });
  const p = await ctx.newPage();
  const info = await (await p.request.get("/api/v1/info")).json();
  if (info.setupRequired) await p.request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password, displayName: admin.displayName } });
  await p.goto("/");
  const home = p.getByRole("heading", { name: /^(Meine Vaults|My vaults)$/ }).or(p.getByRole("tree"));
  const user = p.getByLabel(/^(Benutzername|Username)$/);
  await expect(home.or(user).first()).toBeVisible();
  if (await user.isVisible()) {
    await user.fill(admin.username);
    await p.getByLabel(/^(Passwort|Password)$/).fill(admin.password);
    await p.getByRole("button", { name: /^(Anmelden|Sign in)$/ }).click();
  }
  await expect(home).toBeVisible();
  return p;
}

const header = (p = page) => p.locator(".sidebar.left .sidebar-header");
const toggle = (p = page) => header(p).locator(".tree-collapse-all");
const folderRow = (path: string, p = page) => p.locator(`.tree-item[data-path="${path}"]`);
const FOLDERS = ["Projekte", "Projekte/Garten", "Projekte/Garten/Beete", "Rezepte"];

test.beforeAll(async ({ browser }) => {
  page = await login(browser);
  vault = (await api.post("/vaults", { name: "Baumkopf 2.24 mit einem recht langen Namen" })).vault.id;
  for (const folder of FOLDERS) await api.post(`/vaults/${vault}/files`, { path: folder, type: "folder" });
  await api.post(`/vaults/${vault}/files`, { path: "Projekte/Garten/Beete/Tomaten.md", type: "file", content: "Rot\n" });
  await api.post(`/vaults/${vault}/files`, { path: "Rezepte/Brot.md", type: "file", content: "Mehl\n" });
});

test.afterAll(async () => {
  if (vault) await api.del(`/vaults/${vault}`);
  await page.context().close();
});

test("the header buttons have their own place; one button opens every folder and folds them in again", async () => {
  await page.goto(`/#/vault/${vault}`);
  await expect(folderRow("Projekte")).toBeVisible();
  // Nothing open yet: the button offers "Alle aufklappen"; without the mouse over the header it is invisible.
  await page.mouse.move(900, 500);
  await expect(toggle()).toHaveAttribute("aria-label", "Alle aufklappen");
  await expect(toggle()).toHaveCSS("opacity", "0");
  await header().hover();
  await expect(toggle()).toHaveCSS("opacity", "1");
  // The name ends with "…" in front of the buttons, nothing lies over it.
  const name = await header().locator(".vault-name").boundingBox();
  const btn = await toggle().boundingBox();
  expect(name!.x + name!.width).toBeLessThanOrEqual(btn!.x + 0.5);
  expect(await header().locator(".vault-name-text").evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow)).toBe("ellipsis");

  await toggle().click();
  for (const f of FOLDERS) await expect(folderRow(f)).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator('.tree-item[data-path="Projekte/Garten/Beete/Tomaten.md"]')).toBeVisible();
  await expect(toggle()).toHaveAttribute("aria-label", "Alle einklappen");
  await expect(toggle()).toHaveAttribute("title", "Alle einklappen");

  // Stored like a single folder: still open after a reload.
  await page.reload();
  await expect(folderRow("Projekte/Garten/Beete")).toHaveAttribute("aria-expanded", "true");
  await expect(toggle()).toHaveAttribute("aria-label", "Alle einklappen");

  await header().hover();
  await toggle().click();
  for (const f of ["Projekte", "Rezepte"]) await expect(folderRow(f)).toHaveAttribute("aria-expanded", "false");
  await expect(folderRow("Projekte/Garten")).toHaveCount(0);
  await expect(toggle()).toHaveAttribute("aria-label", "Alle aufklappen");

  // The header's context menu has both.
  await header().locator(".vault-name").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Alle einklappen" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Alle aufklappen" }).click();
  await expect(folderRow("Rezepte")).toHaveAttribute("aria-expanded", "true");
  await expect(folderRow("Projekte/Garten/Beete")).toHaveAttribute("aria-expanded", "true");
});

test('folder, base and upload behind one "+", the new note keeps its own button', async () => {
  await page.goto(`/#/vault/${vault}`);
  await expect(folderRow("Projekte")).toBeVisible();
  await expect(header().getByRole("button", { name: "Neue Notiz" })).toBeVisible();
  await expect(header().getByRole("button", { name: "Neuer Ordner" })).toHaveCount(0);
  await expect(header().getByRole("button", { name: "Neue Base" })).toHaveCount(0);
  const plus = header().getByRole("button", { name: "Neu …" });
  await expect(plus).toHaveAttribute("title", "Neu: Ordner, Base, Hochladen");
  await plus.click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText(["Neuer Ordner", "Neue Base", "Dateien hochladen …"]);
  const before = (await api.get(`/vaults/${vault}/tree`)).entries.filter((e: { type: string }) => e.type === "folder").length;
  await menu.getByRole("menuitem", { name: "Neuer Ordner" }).click();
  const dialog = page.getByRole("dialog", { name: "Neuer Ordner" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("Aus dem Plus");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await api.get(`/vaults/${vault}/tree`)).entries.filter((e: { type: string }) => e.type === "folder").length).toBe(before + 1);
  await expect(folderRow("Aus dem Plus")).toBeVisible();
});

test("on a phone the header buttons are always there", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, locale: "de-DE", hasTouch: true, isMobile: true, storageState: await page.context().storageState() });
  const phone = await ctx.newPage();
  await phone.goto(`/#/vault/${vault}`);
  const head = header(phone);
  // The drawer may need opening on a phone.
  await expect(phone.locator(".tabbar")).toBeVisible();
  if (!(await head.isVisible())) await phone.locator(".tabbar").getByRole("button", { name: "Dateien", exact: true }).click();
  await expect(head).toBeVisible();
  await expect(toggle(phone)).toBeVisible();
  await expect(toggle(phone)).toHaveCSS("opacity", "1");
  await expect(head.locator(".tree-sort")).toHaveCSS("opacity", "1");
  await expect(head.getByRole("button", { name: "Neu …" })).toBeVisible();
  // The header fits the phone: nothing sticks out.
  expect(await head.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await ctx.close();
});
