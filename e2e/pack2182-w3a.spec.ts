import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Browser, type BrowserContext, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.18.2, wave 3 (tester A: robustness and design). Q-63: an own rename is no external change; Q-64: an external
 * change merges three-way with unsaved typing; Q-65: long names say so, a failing store says so and keeps a version;
 * Q-66: offline edits stay with their user after the session ended; Q-68: the tree follows deletes and renames made
 * while offline; Q-69: names with `#` give a warning and Markdown links; Q-70: NFD names from outside resolve;
 * Q-71: races, "Server nicht erreichbar", a note deleted elsewhere; Q-87: "Gelöschte Dateien"; Q-93: segmented settings.
 */

const admin = seed.admin;
const tom = seed.users.find((u) => u.username === "tom")!;
const lena = seed.users.find((u) => u.username === "lena")!;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
let page: Page;
const api = {
  get: async (url: string, p = page) => (await p.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}, p = page) =>
    (await p.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: (url: string, data: unknown, p = page) =>
    p.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown, p = page) =>
    p.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string, p = page) => p.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function newContext(browser: Browser, opts: { width?: number; height?: number } = {}) {
  return browser.newContext({
    viewport: { width: opts.width ?? 1400, height: opts.height ?? 1000 },
    locale: "de-DE",
  });
}
/**
 * Offline per context: `setOffline` stops HTTP, but Chrome does not reliably close an open WebSocket – so every
 * realtime connection goes through a route that is cut while offline (and refuses new ones until online again).
 */
const offline = new WeakMap<BrowserContext, { on: boolean; sockets: Set<{ close(): Promise<void> }> }>();
async function routeSockets(ctx: BrowserContext) {
  const state = { on: false, sockets: new Set<{ close(): Promise<void> }>() };
  offline.set(ctx, state);
  await ctx.routeWebSocket(/.*/, (ws) => {
    if (state.on) return void ws.close();
    const server = ws.connectToServer();
    const pair = { close: async () => void (await Promise.all([ws.close(), server.close()])) };
    state.sockets.add(pair);
    ws.onClose(() => state.sockets.delete(pair));
  });
}
async function setNetwork(ctx: BrowserContext, online: boolean) {
  const state = offline.get(ctx)!;
  state.on = !online;
  await ctx.setOffline(!online);
  if (!online) for (const ws of [...state.sockets]) await ws.close().catch(() => {});
}

async function login(browser: Browser, user = admin, opts: { width?: number; height?: number } = {}) {
  const ctx = await newContext(browser, opts);
  await routeSockets(ctx);
  const p = await ctx.newPage();
  await signIn(p, user);
  return p;
}
async function signIn(p: Page, user: { username: string; password: string }) {
  if (!(await p.getByLabel("Benutzername").isVisible().catch(() => false))) await p.goto("/");
  await p.getByLabel("Benutzername").fill(user.username);
  await p.getByLabel("Passwort").fill(user.password);
  await p.getByRole("button", { name: "Anmelden" }).click();
  // Signed in again after the session ended, the app goes back to where it was (the vault).
  await expect(p.getByRole("heading", { name: "Meine Vaults" }).or(p.getByRole("tree", { name: "Dateien" }))).toBeVisible();
}

let vault = "";
let vaultDir = "";

/** The vault's folder on disk (the E2E server's DATA_DIR is os.tmpdir()/vault-e2e-<pid>). */
function findVaultDir(id: string): string {
  const tmp = os.tmpdir();
  const candidates = fs
    .readdirSync(tmp)
    .filter((d) => d.startsWith("vault-e2e-"))
    .map((d) => path.join(tmp, d, "vaults", id))
    .filter((d) => fs.existsSync(d));
  if (!candidates.length) throw new Error(`vault folder of ${id} not found in ${tmp}`);
  return candidates[0];
}
const disk = (p: string) => path.join(vaultDir, ...p.split("/"));

const read = async (p: string, v = vault, pg = page) =>
  (await api.get(`/vaults/${v}/content?path=${encodeURIComponent(p)}`, pg)).content as string;
const tree = async (pg = page) =>
  ((await api.get(`/vaults/${vault}/tree`, pg)).entries as { path: string }[]).map((e) => e.path);
const put = (p: string, content: string, pg = page) =>
  api.put(`/vaults/${vault}/content?path=${encodeURIComponent(p)}`, { content }, pg);
const versions = async (p: string) =>
  (await api.get(`/vaults/${vault}/history?path=${encodeURIComponent(p)}`)).versions as {
    id: number;
    author: string | null;
  }[];

async function openNote(p: Page, file: string, v = vault) {
  await p.goto(`/#/vault/${v}/${encodeURIComponent(file)}`);
  await expect(p.locator(".cm-content").or(p.locator(".markdown-body"))).toBeVisible();
  // goto to another address of the same page returns at once: the reading view seen may still be the note before,
  // whose "Bearbeiten" goes away with it (2.25.1, serial full run). Tried again until the editor shows.
  await expect(async () => {
    if (await p.locator(".markdown-body").isVisible()) await p.getByRole("button", { name: "Bearbeiten" }).click({ timeout: 1000 });
    await expect(p.locator(".cm-content")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(p.locator(".cm-content")).toBeVisible();
  await expect.poll(() => doc(p)).not.toBe("");
}
async function readingView(p: Page) {
  await expect(p.locator(".cm-content").or(p.locator(".markdown-body"))).toBeVisible();
  if (await p.locator(".cm-content").isVisible()) await p.getByRole("button", { name: "Leseansicht" }).click();
  await expect(p.locator(".markdown-body")).toBeVisible();
}
const doc = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    return ((el?.cmTile ?? el?.cmView)?.view?.state.doc.toString() ?? "") as string;
  });
const cursor = (p: Page, pos: number) =>
  p.evaluate((pos) => {
    const el = document.querySelector(".cm-content") as any;
    const v = (el.cmTile ?? el.cmView).view;
    v.dispatch({ selection: { anchor: pos < 0 ? v.state.doc.length : pos } });
    v.focus();
  }, pos);
const cursorLine = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    const v = (el.cmTile ?? el.cmView).view;
    return v.state.doc.lineAt(v.state.selection.main.head).text as string;
  });
const row = (p: Page, file: string) => p.locator(`.tree-item[data-path="${file}"]`);
const toast = (p: Page, text: string | RegExp) => p.locator(".toast", { hasText: text });
async function expand(p: Page, folder: string) {
  await expect(row(p, folder)).toBeVisible();
  if ((await row(p, folder).getAttribute("aria-expanded")) !== "true") await row(p, folder).click();
  await expect(row(p, folder)).toHaveAttribute("aria-expanded", "true");
}
async function palette(p: Page, command: string) {
  // By its key: on phones the ribbon button sits in the closed sidebar.
  await p.locator("body").press(process.platform === "darwin" ? "Meta+p" : "Control+p");
  await p.getByLabel("Befehl suchen").fill(command);
}
/** Waits until the server has the note's text (the store debounce is 300 ms in the E2E server). */
const onDisk = (p: string) => () => {
  try {
    return fs.readFileSync(disk(p), "utf8");
  } catch {
    return "";
  }
};

const LONG_UML = "ä".repeat(120);

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired)
    await request.post("/api/v1/setup", {
      headers: CSRF,
      data: { username: admin.username, password: admin.password },
    });
  page = await login(browser);
  vault = (await api.post("/vaults", { name: "Paket 2182 W3A" })).vault.id;
  vaultDir = findVaultDir(vault);
  // tom and lena edit the vault (Q-66, Q-68, Q-71 e).
  for (const u of [tom, lena]) {
    await page.request.post("/api/v1/admin/users", {
      headers: CSRF,
      data: { username: u.username, password: u.password, displayName: u.displayName },
    });
    const id = ((await api.get("/admin/users")).users as { id: string; username: string }[]).find((x) => x.username === u.username)!.id;
    await api.put(`/vaults/${vault}/members/${id}`, { role: "editor" });
  }
  for (const f of ["Ordner63", "Schreib65", "Lang", "Geist"])
    await api.post(`/vaults/${vault}/files`, { path: f, type: "folder" });
  const notes: Record<string, string> = {
    "Umben63.md": "# Umben63\n\nErste Zeile.\n",
    "Ordner63/Innen.md": "# Innen\n\nText.\n",
    "Extern64.md": "# Extern64\n\nAbsatz eins.\n\nAbsatz zwei.\n",
    "Schreib65/Notiz.md": "# Notiz\n\nAnfang.\n",
    "Ziel69.md": "# Ziel69\n",
    "Quelle69.md": "# Quelle69\n\nSiehe [[Ziel69]] und [[Rechnung]].\n",
    "Rechnung.md": "# Rechnung\n",
    "Quelle70.md": "# Quelle70\n\nSiehe [[Käse]].\n",
    "Weg71.md": "# Weg71\n\nInhalt.\n",
    "Race71.md": "# Race71\n",
    "Neu71d.md": "# Neu71d\n\nVom Server.\n",
    "Geist/Weg.md": "# Weg\n",
    "Geist/Alt.md": "# Alt\n",
    "Offline66.md": "# Offline66\n\nServertext.\n",
    "Papier1.md": "# Papier1\n\nEins.\n",
    "Papier2.md": "# Papier2\n\nZwei mit viel mehr Text.\n\n" + "Zeile.\n\n".repeat(40),
  };
  for (const [p, content] of Object.entries(notes))
    await api.post(`/vaults/${vault}/files`, { path: p, type: "file", content });
});

test.afterAll(async () => {
  // The folder made read-only (Q-65) must not keep the E2E data directory from being deleted.
  try {
    fs.chmodSync(disk("Schreib65"), 0o755);
  } catch {
    /* gone */
  }
});

/* ---------------- Q-63 ---------------- */

test("Q-63: renaming the open note or its folder while typing keeps every character, no „Externe Änderung“", async ({ browser }) => {
  await openNote(page, "Umben63.md");
  const original = await doc(page);
  await cursor(page, original.indexOf("Erste Zeile.") + "Erste Zeile.".length);
  await page.keyboard.type(" Vorher");
  // Renamed by the server (another window, the AI) while typing goes on without a pause.
  const typed = " Vorher" + " waehrend des Umbenennens getippt" + " Danach";
  const typing = page.keyboard.type(" waehrend des Umbenennens getippt", { delay: 25 });
  await page.waitForTimeout(150);
  expect((await api.patch(`/vaults/${vault}/files`, { from: "Umben63.md", to: "Umben63 neu.md" })).status()).toBe(200);
  await typing;
  await page.keyboard.type(" Danach", { delay: 25 });
  // Past the watcher's window (~1 s): every character is there, in the editor and in the file.
  await page.waitForTimeout(2500);
  const sorted = (x: string) => [...x].sort().join("");
  expect(sorted(await doc(page))).toBe(sorted(original + typed));
  await expect.poll(() => read("Umben63 neu.md")).toBe(await doc(page));
  expect(onDisk("Umben63 neu.md")()).toBe(await doc(page));
  expect((await versions("Umben63 neu.md")).map((v) => v.author)).not.toContain("Externe Änderung");

  // The folder of the open note, renamed in the tree (double click), typing right after Enter.
  await openNote(page, "Ordner63/Innen.md");
  await row(page, "Ordner63").dblclick();
  const field = page.locator(".tree-item input.inline-rename-input");
  await field.fill("Ordner63 neu");
  await page.keyboard.press("Enter");
  await expect(row(page, "Ordner63 neu")).toBeVisible();
  await cursor(page, (await doc(page)).indexOf("Text.") + 5);
  await page.keyboard.type(" Gleich nach dem Ordner", { delay: 20 });
  await page.waitForTimeout(2500);
  expect(await doc(page)).toContain("Text. Gleich nach dem Ordner");
  expect(onDisk("Ordner63 neu/Innen.md")()).toContain("Text. Gleich nach dem Ordner");
  expect((await versions("Ordner63 neu/Innen.md")).map((v) => v.author)).not.toContain("Externe Änderung");

  // Offline edits that arrive by the reconnect right after a rename made meanwhile stay too.
  const p = await login(browser, tom);
  await openNote(p, "Ordner63 neu/Innen.md");
  await setNetwork(p.context(), false);
  await cursor(p, (await doc(p)).indexOf("Text.") + 5);
  await p.keyboard.type(" Offline von Tom.");
  expect((await api.patch(`/vaults/${vault}/files`, { from: "Ordner63 neu/Innen.md", to: "Ordner63 neu/Innen2.md" })).status()).toBe(200);
  await setNetwork(p.context(), true);
  await expect.poll(() => read("Ordner63 neu/Innen2.md"), { timeout: 20_000 }).toContain("Offline von Tom.");
  await page.waitForTimeout(2500);
  expect(await read("Ordner63 neu/Innen2.md")).toContain("Offline von Tom.");
  expect(onDisk("Ordner63 neu/Innen2.md")()).toContain("Offline von Tom.");
  expect((await versions("Ordner63 neu/Innen2.md")).map((v) => v.author)).not.toContain("Externe Änderung");
  await p.context().close();
});

// Tester W3-A (Q-103): the editor of the open note was rebuilt when its path changed – the cursor landed at 0 and
// the next characters went to the top of the note. Now the editor stays (key = file id), only the path follows.
test("W3A-1: a rename of the open note made elsewhere keeps the cursor where the user types", async () => {
  await openNote(page, "Umben63 neu.md");
  // The end of the line typed into above (it holds all of Q-63's text now).
  const text = await doc(page);
  const start = text.indexOf("Erste Zeile.");
  const end = text.indexOf("\n", start) < 0 ? text.length : text.indexOf("\n", start);
  await cursor(page, end);
  const line = await cursorLine(page);
  expect(line.startsWith("Erste Zeile.")).toBe(true);
  expect((await api.patch(`/vaults/${vault}/files`, { from: "Umben63 neu.md", to: "Umben63 drei.md" })).status()).toBe(200);
  await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash))).toContain("Umben63 drei.md");
  await page.waitForTimeout(500);
  await page.keyboard.type("X");
  expect(await cursorLine(page)).toBe(line + "X");
});

/* ---------------- Q-64 ---------------- */

test("Q-64: an external change right after typing (before it is stored) keeps both; the cursor stays in its line", async () => {
  await openNote(page, "Extern64.md");
  await expect.poll(onDisk("Extern64.md")).toContain("Absatz zwei.");
  await page.locator(".cm-line", { hasText: "Absatz eins." }).click();
  await cursor(page, (await doc(page)).indexOf("Absatz eins.") + "Absatz eins.".length);
  await page.keyboard.type(" Schnell getippt", { delay: 5 });
  // Within a few ms (the store debounce has not run): Obsidian/SMB inserts a line at the top.
  const before = fs.readFileSync(disk("Extern64.md"), "utf8");
  fs.writeFileSync(disk("Extern64.md"), "Von aussen oben\n" + before);
  await page.keyboard.type(" weiter", { delay: 5 });
  await expect.poll(() => doc(page), { timeout: 15_000 }).toContain("Von aussen oben");
  await expect.poll(onDisk("Extern64.md"), { timeout: 15_000 }).toContain("Absatz eins. Schnell getippt weiter");
  const text = await doc(page);
  expect(text).toContain("Absatz eins. Schnell getippt weiter");
  expect(text.startsWith("Von aussen oben\n# Extern64")).toBe(true);
  expect(onDisk("Extern64.md")()).toContain("Von aussen oben");
  expect(await cursorLine(page)).toBe("Absatz eins. Schnell getippt weiter");
});

/* ---------------- Q-65 ---------------- */

test("Q-65: a name over 200 bytes is refused with a clear message (create, rename, upload) – no 500", async () => {
  const create = await page.request.post(`/api/v1/vaults/${vault}/files`, {
    headers: CSRF,
    data: { path: `${LONG_UML}.md`, type: "file", content: "" },
  });
  expect(create.status()).toBe(400);
  expect((await create.json()).error?.message ?? JSON.stringify(await create.json())).toMatch(/Der Name ist zu lang/);
  const rename = await api.patch(`/vaults/${vault}/files`, { from: "Rechnung.md", to: `${LONG_UML}.md` });
  expect(rename.status()).toBe(400);
  const upload = await page.request.put(`/api/v1/vaults/${vault}/raw?path=${encodeURIComponent(`${LONG_UML}.png`)}`, {
    headers: { ...CSRF, "Content-Type": "application/octet-stream" },
    data: Buffer.from([1, 2, 3]),
  });
  expect(upload.status()).toBe(400);
  // In the tree: the rename field says so (toast), the note keeps its name.
  await page.goto(`/#/vault/${vault}`);
  await row(page, "Rechnung.md").dblclick();
  const field = page.locator(".tree-item input.inline-rename-input");
  await field.fill(LONG_UML);
  await page.keyboard.press("Enter");
  await expect(toast(page, "Der Name ist zu lang")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(toast(page, "Der Name ist zu lang")).toHaveCount(0);
  expect(await tree()).toContain("Rechnung.md");
});

test("Q-65: a file with a 250-character name from outside opens, saves, goes to the trash and back", async () => {
  const name = "L".repeat(247) + ".md";
  fs.writeFileSync(disk(`Lang/${name}`), "# Lang\n\nVon aussen.\n");
  await expect.poll(tree).toContain(`Lang/${name}`);
  await openNote(page, `Lang/${name}`);
  await cursor(page, -1);
  await page.keyboard.type("Bearbeitet.");
  await expect.poll(onDisk(`Lang/${name}`)).toContain("Bearbeitet.");
  const del = await api.del(`/vaults/${vault}/files?path=${encodeURIComponent(`Lang/${name}`)}`);
  expect(del.status()).toBe(200);
  const trashName = (await del.json()).trash as string;
  expect(trashName).toBeTruthy();
  const restored = await page.request.post(`/api/v1/vaults/${vault}/trash/restore`, { headers: CSRF, data: { name: trashName } });
  expect(restored.status()).toBe(200);
  await expect.poll(onDisk(`Lang/${name}`)).toContain("Bearbeitet.");
});

test("Q-65: storing into a read-only folder fails visibly (header, status bar, second window), keeps a backup version and stores once writable again", async ({ browser }) => {
  test.skip(process.getuid?.() === 0, "root writes into read-only folders");
  await openNote(page, "Schreib65/Notiz.md");
  const second = await login(browser);
  await openNote(second, "Schreib65/Notiz.md");
  fs.chmodSync(disk("Schreib65"), 0o555);
  try {
    await cursor(page, -1);
    await page.keyboard.type("Nicht speicherbar.");
    const msg = "Speichern fehlgeschlagen – die Änderungen sind noch nicht in der Datei";
    // 2.18.3 (Q-180): a short hint in header and status bar, the sentence as its tooltip (and the notice).
    await expect(page.locator(".statusbar .save-error-badge")).toHaveAttribute("title", msg);
    await expect(page.locator(".statusbar")).toContainText("Nicht gespeichert");
    await expect(page.locator(".view-header .save-error-badge")).toHaveAttribute("title", msg);
    await expect(page.locator(".view-header .save-error-badge")).toBeVisible();
    await expect(second.locator(".statusbar .save-error-badge")).toHaveAttribute("title", msg);
    expect(fs.readFileSync(disk("Schreib65/Notiz.md"), "utf8")).not.toContain("Nicht speicherbar.");
    await expect
      .poll(async () => (await versions("Schreib65/Notiz.md")).map((v) => v.author))
      .toContain("Sicherung: Speichern fehlgeschlagen");
  } finally {
    fs.chmodSync(disk("Schreib65"), 0o755);
  }
  // Writable again: the next edit stores everything, the message goes.
  await page.keyboard.type(" Jetzt schon.");
  await expect.poll(onDisk("Schreib65/Notiz.md")).toContain("Nicht speicherbar. Jetzt schon.");
  await expect(page.locator(".statusbar")).not.toContainText("Nicht gespeichert");
  await expect(second.locator(".statusbar")).not.toContainText("Nicht gespeichert");
  await second.context().close();
});

/* ---------------- Q-66 ---------------- */

/** Ends the session of `p` from another device of the same user (Einstellungen → Sitzungen → Abmelden). */
async function revokeFrom(browser: Browser, user: typeof tom, victim: Page) {
  const other = await login(browser, user);
  const mine = (await api.get("/auth/sessions", victim)).sessions as { id: string; current: boolean }[];
  const victimId = mine.find((s) => s.current)!.id;
  expect((await api.del(`/auth/sessions/${victimId}`, other)).status()).toBe(200);
  await other.context().close();
}

test("Q-66: offline edits after the session was revoked: a notice; the same user signs in again and they reach the server", async ({ browser }) => {
  const p = await login(browser, tom);
  const ctx = p.context();
  await openNote(p, "Offline66.md");
  await setNetwork(ctx, false);
  await expect(p.locator(".statusbar")).toContainText(/Offline|Getrennt|Verbinde/);
  await cursor(p, -1);
  await p.keyboard.type("Toms Offline-Text.");
  await revokeFrom(browser, tom, p);
  await setNetwork(ctx, true);
  await expect(toast(p, "Sitzung beendet – eine Notiz hat noch nicht übertragene Änderungen")).toBeVisible({ timeout: 30_000 });
  await expect(p.getByLabel("Benutzername")).toBeVisible();
  expect(await read("Offline66.md")).not.toContain("Toms Offline-Text.");
  await signIn(p, tom);
  await expect.poll(() => read("Offline66.md"), { timeout: 30_000 }).toContain("Toms Offline-Text.");
  await ctx.close();
});

test("Q-66: offline edits of a revoked session never reach the server under the next user's name", async ({ browser }) => {
  const p = await login(browser, tom);
  const ctx = p.context();
  await openNote(p, "Offline66.md");
  await setNetwork(ctx, false);
  await cursor(p, -1);
  await p.keyboard.type("Nicht fuer Lena.");
  await revokeFrom(browser, tom, p);
  await setNetwork(ctx, true);
  await expect(toast(p, "Sitzung beendet")).toBeVisible({ timeout: 30_000 });
  // Lena in the same browser opens the same note: Tom's offline text stays out.
  await signIn(p, lena);
  await openNote(p, "Offline66.md");
  await p.waitForTimeout(2000);
  expect(await doc(p)).not.toContain("Nicht fuer Lena.");
  expect(await read("Offline66.md")).not.toContain("Nicht fuer Lena.");
  expect((await versions("Offline66.md")).map((v) => v.author)).not.toContain("Lena");
  // No IndexedDB copy of Tom's is left in this browser.
  const dbs = await p.evaluate(async () => (await indexedDB.databases()).map((d) => d.name ?? ""));
  const tomId = ((await api.get("/admin/users")).users as { id: string; username: string }[]).find((u) => u.username === "tom")!.id;
  expect(dbs.filter((n) => n.includes(`|${tomId}|`))).toEqual([]);
  // Tom again: nothing comes up any more.
  await p.goto("/#/");
  await p.getByRole("button", { name: "Konto" }).first().click();
  await p.getByRole("menuitem", { name: "Konto & Profil" }).click();
  await p.locator(".modal").getByRole("button", { name: "Abmelden" }).first().click();
  await expect(p.getByLabel("Benutzername")).toBeVisible();
  await signIn(p, tom);
  await p.waitForTimeout(3000);
  expect(await read("Offline66.md")).not.toContain("Nicht fuer Lena.");
  await ctx.close();
});

test("Q-66: another account signed in in a second tab signs the first tab out with a notice; so does logging out there", async ({ browser }) => {
  const a = await login(browser, tom);
  await openNote(a, "Offline66.md");
  const b = await a.context().newPage();
  await b.goto("/");
  await expect(b.getByRole("heading", { name: "Meine Vaults" }).or(b.getByRole("tree", { name: "Dateien" }))).toBeVisible();
  // Tab B signs in as Lena (the cookie is hers now; Tom's session stays valid on the server).
  await b.evaluate(
    async ({ u, pw }) =>
      void (await fetch("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Requested-With": "vault" },
        body: JSON.stringify({ username: u, password: pw }),
      })),
    { u: lena.username, pw: lena.password },
  );
  // Tab B starts as Lena (it announces her once). Tab A: the notice and the login – Tom's edits stay out of Lena's.
  await b.reload();
  await expect(toast(a, "In einem anderen Fenster wurde das Konto gewechselt – hier bist du abgemeldet.")).toBeVisible({ timeout: 15_000 });
  await expect(a.getByLabel("Benutzername")).toBeVisible();
  await expect(b.getByRole("heading", { name: "Meine Vaults" }).or(b.getByRole("tree", { name: "Dateien" }))).toBeVisible();
  await a.context().close();

  // Logging out in tab B: tab A says so.
  const c = await login(browser, tom);
  await openNote(c, "Offline66.md");
  const d = await c.context().newPage();
  await d.goto("/#/");
  await d.getByRole("button", { name: "Konto" }).first().click();
  await d.getByRole("menuitem", { name: "Konto & Profil" }).click();
  await d.locator(".modal").getByRole("button", { name: "Abmelden" }).first().click();
  await expect(d.getByLabel("Benutzername")).toBeVisible();
  await expect(toast(c, "In einem anderen Fenster wurdest du abgemeldet.")).toBeVisible({ timeout: 15_000 });
  await expect(c.getByLabel("Benutzername")).toBeVisible();
  await c.context().close();
});

/* ---------------- Q-68 ---------------- */

test("Q-68: deleted and renamed while offline: after the reconnect the tree and the tab follow without reloading", async ({ browser }) => {
  const p = await login(browser, tom);
  const ctx = p.context();
  await openNote(p, "Geist/Alt.md");
  await expand(p, "Geist");
  await expect(row(p, "Geist/Weg.md")).toBeVisible();
  await setNetwork(ctx, false);
  await expect(p.locator(".statusbar")).not.toContainText("Verbunden", { timeout: 15_000 });
  expect((await api.del(`/vaults/${vault}/files?path=${encodeURIComponent("Geist/Weg.md")}`)).status()).toBe(200);
  expect((await api.patch(`/vaults/${vault}/files`, { from: "Geist/Alt.md", to: "Geist/Neu.md" })).status()).toBe(200);
  await p.waitForTimeout(1000);
  await setNetwork(ctx, true);
  await expect(row(p, "Geist/Weg.md")).toHaveCount(0, { timeout: 30_000 });
  await expect(row(p, "Geist/Alt.md")).toHaveCount(0);
  await expect(row(p, "Geist/Neu.md")).toBeVisible();
  await expect.poll(() => p.evaluate(() => decodeURIComponent(location.hash))).toContain("Geist/Neu.md");
  await ctx.close();
});

/* ---------------- Q-69 ---------------- */

test("Q-69: renaming to „Ziel#1“ or „Rechnung #3 (2026)“ warns and rewrites links as working Markdown links", async () => {
  await page.goto(`/#/vault/${vault}`);
  await row(page, "Ziel69.md").dblclick();
  const field = page.locator(".tree-item input.inline-rename-input");
  await field.fill("Ziel#1");
  await page.keyboard.press("Enter");
  await expect(toast(page, "Links funktionieren nicht mit Namen, die eines dieser Zeichen enthalten")).toBeVisible();
  await expect(row(page, "Ziel#1.md")).toBeVisible();
  await row(page, "Rechnung.md").dblclick();
  await field.fill("Rechnung #3 (2026)");
  await page.keyboard.press("Enter");
  await expect(row(page, "Rechnung #3 (2026).md")).toBeVisible();
  await expect.poll(() => read("Quelle69.md")).toContain("](Ziel%231.md)");
  const text = await read("Quelle69.md");
  expect(text).not.toContain("[[Ziel#1]]");
  expect(text).toMatch(/\]\(Rechnung%20%233%20%282026%29\.md\)/);
  // Both links resolve (backlinks) and open the note in the reading view.
  const links = await api.get(`/vaults/${vault}/links?path=${encodeURIComponent("Ziel#1.md")}`);
  expect(JSON.stringify(links)).toContain("Quelle69.md");
  await openNote(page, "Quelle69.md");
  await readingView(page);
  await page.locator(".markdown-body a", { hasText: "Rechnung #3 (2026)" }).click();
  await expect(page.locator(".view-title, .inline-title, .tab.active").first()).toContainText("Rechnung #3 (2026)");
  await openNote(page, "Quelle69.md");
  await readingView(page);
  await page.locator(".markdown-body a", { hasText: "Ziel#1" }).click();
  await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash))).toContain("Ziel#1.md");
});

/* ---------------- Q-70 ---------------- */

test("Q-70: a note named in NFD on disk (Finder, SMB) resolves `[[Käse]]` and counts as its backlink", async () => {
  fs.writeFileSync(disk("Käse.md".normalize("NFD")), "# Käse\n");
  await expect.poll(async () => (await tree()).some((p) => p.normalize("NFC") === "Käse.md")).toBe(true);
  const nfdPath = (await tree()).find((p) => p.normalize("NFC") === "Käse.md")!;
  await expect
    .poll(async () => JSON.stringify(await api.get(`/vaults/${vault}/links?path=${encodeURIComponent(nfdPath)}`)))
    .toContain("Quelle70.md");
  await openNote(page, "Quelle70.md");
  await readingView(page);
  const link = page.locator(".markdown-body a", { hasText: "Käse" });
  await expect(link).not.toHaveClass(/unresolved|is-unresolved/);
  await link.click();
  await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash).normalize("NFC"))).toContain("Käse.md");
  // No second file was made by the click.
  expect((await tree()).filter((p) => p.normalize("NFC") === "Käse.md")).toHaveLength(1);
});

/* ---------------- Q-71 ---------------- */

test("Q-71: parallel renames, deletes and PUT during a rename: no 500, no duplicate at the old path", async () => {
  const results = await Promise.all([
    api.patch(`/vaults/${vault}/files`, { from: "Race71.md", to: "Race71 a.md" }),
    api.patch(`/vaults/${vault}/files`, { from: "Race71.md", to: "Race71 b.md" }),
    api.del(`/vaults/${vault}/files?path=${encodeURIComponent("Race71.md")}`),
  ]);
  for (const r of results) expect(r.status()).toBeLessThan(500);
  const left = (await tree()).filter((p) => p.startsWith("Race71"));
  expect(left.length).toBeLessThanOrEqual(1);
  await api.post(`/vaults/${vault}/files`, { path: "Race71c.md", type: "file", content: "# c\n" });
  const [mv, pt] = await Promise.all([
    api.patch(`/vaults/${vault}/files`, { from: "Race71c.md", to: "Race71d.md" }),
    put("Race71c.md", "# c\n\nNeu.\n"),
  ]);
  expect(mv.status()).toBeLessThan(500);
  expect(pt.status()).toBeLessThan(500);
  const after = (await tree()).filter((p) => p.startsWith("Race71c") || p.startsWith("Race71d"));
  expect(after).toHaveLength(1);
});

test("Q-71: a note deleted elsewhere while open: a notice with „Wiederherstellen“ that brings it back", async ({ browser }) => {
  const p = await login(browser, tom);
  await openNote(p, "Weg71.md");
  expect((await api.del(`/vaults/${vault}/files?path=${encodeURIComponent("Weg71.md")}`)).status()).toBe(200);
  const notice = toast(p, "„Weg71“ wurde gelöscht");
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Wiederherstellen" }).click();
  await expect.poll(() => tree()).toContain("Weg71.md");
  await p.context().close();
});

test("Q-71: no server: the message reads „Server nicht erreichbar“, not „Failed to fetch“", async ({ browser }) => {
  const p = await login(browser, tom);
  await p.goto(`/#/vault/${vault}`);
  await expect(row(p, "Papier1.md")).toBeVisible();
  await p.route("**/api/v1/**", (r) => r.abort("connectionrefused"));
  await row(p, "Papier1.md").click({ button: "right" });
  await p.locator(".context-menu button", { hasText: /^Duplizieren|^Kopie erstellen/ }).first().click();
  await expect(toast(p, "Server nicht erreichbar")).toBeVisible();
  await expect(toast(p, "Failed to fetch")).toHaveCount(0);
  await p.context().close();
});

test("Q-71: a note never loaded in this browser, opened offline: a notice and read-only; online it loads and is editable", async ({ browser }) => {
  const p = await login(browser, tom);
  await p.goto(`/#/vault/${vault}`);
  await expect(row(p, "Neu71d.md")).toBeVisible();
  await setNetwork(p.context(), false);
  await expect(p.locator(".statusbar")).not.toContainText("Verbunden", { timeout: 15_000 });
  await row(p, "Neu71d.md").click();
  await expect(p.locator(".error-text", { hasText: "Noch nicht geladen – offline nicht verfügbar" })).toBeVisible();
  await expect(p.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
  await setNetwork(p.context(), true);
  await expect(p.locator(".error-text", { hasText: "Noch nicht geladen" })).toHaveCount(0, { timeout: 20_000 });
  await expect.poll(() => doc(p)).toContain("Vom Server.");
  await expect(p.locator(".cm-content")).toHaveAttribute("contenteditable", "true");
  await p.context().close();
});

/* ---------------- Q-87 ---------------- */

test("Q-87: „Gelöschte Dateien“ chooses the newest row, shows „Wiederherstellen“ at once, keeps its size; 375 px without a second scrollbar", async ({ browser }) => {
  for (const f of ["Papier1.md", "Papier2.md"])
    expect((await api.del(`/vaults/${vault}/files?path=${encodeURIComponent(f)}`)).status()).toBe(200);
  const check = async (p: Page) => {
    await p.goto(`/#/vault/${vault}`);
    await p.locator(".tree-item").first().waitFor({ state: "attached" });
    await palette(p, "Gelöschte Dateien");
    await p.getByRole("option", { name: /Gelöschte Dateien/ }).click();
    const dlg = p.locator(".modal", { hasText: "Gelöschte Dateien" });
    const rows = dlg.locator(".version-item");
    await expect(rows.first()).toHaveAttribute("aria-selected", "true");
    await expect(rows.first()).toContainText("Papier2");
    await expect(dlg.getByRole("button", { name: /Wiederherstellen/ })).toBeVisible();
    // After the opening animation (the dialog scales in for ~150 ms).
    await p.waitForTimeout(600);
    const box1 = await dlg.boundingBox();
    await rows.filter({ hasText: "Papier1" }).click();
    await expect(rows.filter({ hasText: "Papier1" })).toHaveAttribute("aria-selected", "true");
    await p.waitForTimeout(500);
    const box2 = await dlg.boundingBox();
    expect(Math.abs(box1!.height - box2!.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(box1!.y - box2!.y)).toBeLessThanOrEqual(1);
    return dlg;
  };
  await check(page);
  await page.keyboard.press("Escape");
  const phone = await login(browser, admin, { width: 375, height: 740 });
  const dlg = await check(phone);
  // The dialog itself does not scroll: only the list and the preview do.
  const scrollers = await dlg.evaluate((el) => {
    const out: string[] = [];
    for (const n of [el, ...el.querySelectorAll("*")]) {
      const s = getComputedStyle(n);
      if (/(auto|scroll)/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 1) out.push(n.className || n.tagName);
    }
    return out;
  });
  expect(scrollers.some((c) => /modal-body|modal\b|deleted-files-modal/.test(c) && !/split-list|split-detail|preview/.test(c))).toBe(false);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await phone.context().close();
});

/* ---------------- Q-93 ---------------- */

test("Q-93: vault settings use segmented controls for link format and history interval; no wrapping", async () => {
  await page.goto(`/#/vault/${vault}`);
  await page.getByRole("button", { name: "Vault-Einstellungen" }).first().click();
  const dialog = page.getByRole("dialog", { name: /Vault-Einstellungen/ });
  await dialog.locator(".settings-nav").getByRole("button", { name: "Dateien & Links" }).click();
  const fmt = dialog.getByRole("radiogroup", { name: "Format neuer Links" });
  await expect(fmt.getByRole("radio")).toHaveText(["Kürzester Pfad", "Relativ", "Absolut"]);
  await fmt.getByRole("radio", { name: "Relativ" }).click();
  await expect.poll(async () => (await api.get(`/vaults/${vault}/settings`)).settings.files.linkFormat).toBe("relative");
  await fmt.getByRole("radio", { name: "Kürzester Pfad" }).click();
  await expect.poll(async () => (await api.get(`/vaults/${vault}/settings`)).settings.files.linkFormat).toBe("shortest");
  await dialog.locator(".settings-nav").getByRole("button", { name: /^(Versionen|Versionsverlauf)$/ }).click();
  const iv = dialog.getByRole("radiogroup", { name: "Sicherung höchstens alle" });
  await expect(iv.getByRole("radio")).toHaveCount(4);
  // No wrapping: the four options sit in one row.
  const tops = await iv.getByRole("radio").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
  await page.getByRole("button", { name: "Fertig", exact: true }).click();
});
