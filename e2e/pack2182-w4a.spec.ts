import zlib from "node:zlib";
import { expect, test, type Browser, type BrowserContext, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.18.2, wave 4 (tester A: protection, trash, file tree). Q-110 (S-66): a note locked again never shows its text when
 * loading, its offline copy goes, other tabs follow; Q-111: a locked note opened by link or reload shows its content
 * after unlocking; Q-112: write protection survives the trash; Q-113: a folder with a read-protected note comes back
 * without it; Q-114/Q-134: name conflicts in another case and pictures pasted in the same second; Q-115: locked rows
 * say why nothing happens; Q-116: restoring below a file; Q-118: no copy, trash or share for readers; Q-119: the
 * reading view counts words; Q-120: dragging into locked folders; Q-121: F2 renames.
 */

const admin = seed.admin;
const reader = seed.users.find((u) => u.username === "tom")!;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const mod = process.platform === "darwin" ? "Meta" : "Control";
const PW = "schutz-w4a";
const SECRET = "TRESORINHALT";
let page: Page;
const api = {
  get: async (url: string, p = page) => (await p.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}, p = page) =>
    (await p.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: (url: string, data: unknown, p = page) => p.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown, p = page) => p.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string, p = page) => p.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}
function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y++) {
    const r = Buffer.alloc(1 + w * 3);
    for (let x = 0; x < w; x++) r.set(rgb, 1 + x * 3);
    rows.push(r);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const PNG_B64 = png(40, 30, [60, 140, 220]).toString("base64");

async function newContext(browser: Browser, opts: { width?: number; height?: number } = {}) {
  return browser.newContext({ viewport: { width: opts.width ?? 1400, height: opts.height ?? 1000 }, locale: "de-DE" });
}
async function login(browser: Browser, user = admin, opts: { width?: number; height?: number } = {}) {
  const ctx = await newContext(browser, opts);
  const p = await ctx.newPage();
  await signIn(p, user);
  return p;
}
async function signIn(p: Page, user: { username: string; password: string }) {
  await p.goto("/");
  await p.getByLabel("Benutzername").fill(user.username);
  await p.getByLabel("Passwort").fill(user.password);
  await p.getByRole("button", { name: "Anmelden" }).click();
  await expect(p.getByRole("heading", { name: "Meine Vaults" })).toBeVisible();
}

let vault = "";
const prot: Record<string, string> = {};

const read = async (path: string) =>
  (await api.get(`/vaults/${vault}/content?path=${encodeURIComponent(path)}`)).content as string;
const tree = async () => ((await api.get(`/vaults/${vault}/tree`)).entries as { path: string }[]).map((e) => e.path);
const put = (path: string, content: string, p = page) =>
  api.put(`/vaults/${vault}/content?path=${encodeURIComponent(path)}`, { content }, p);
const protections = async (p = page) =>
  (await api.get(`/vaults/${vault}/protections`, p)).protections as { id: string; path: string; lockRead: boolean }[];
/** Unlocks a protection for the session of `p` (its browser context). */
const unlock = (name: string, p = page) =>
  p.request.post(`/api/v1/vaults/${vault}/protections/${prot[name]}/unlock`, { headers: CSRF, data: { password: PW } });
const lockAll = (p: Page | BrowserContext = page) =>
  p.request.post(`/api/v1/vaults/${vault}/protections/lock`, { headers: CSRF, data: {} });

const row = (p: Page, path: string) => p.locator(`.tree-item[data-path="${path}"]`);
async function expand(p: Page, folder: string) {
  await expect(row(p, folder)).toBeVisible();
  if ((await row(p, folder).getAttribute("aria-expanded")) !== "true") await row(p, folder).click();
  await expect(row(p, folder)).toHaveAttribute("aria-expanded", "true");
}
const menuItem = (p: Page, label: RegExp) => p.locator(".context-menu button", { hasText: label });
const toast = (p: Page, text: string | RegExp) => p.locator(".toast", { hasText: text });
const view = (p: Page) => p.locator(".view-content");
const doc = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    return ((el?.cmTile ?? el?.cmView)?.view?.state.doc.toString() ?? "") as string;
  });
async function palette(p: Page, command: string) {
  await p.locator("body").press(`${mod}+p`);
  await p.getByLabel("Befehl suchen").fill(command);
}
/** Unlocks the note shown in the lock view with the password prompt. */
async function unlockInView(p: Page) {
  await view(p).getByRole("button", { name: "Entsperren" }).click();
  await p.locator("input[type=password]").first().fill(PW);
  await p.keyboard.press("Enter");
}
/** Offline copies (IndexedDB) of this browser that hold `secret`. */
const copiesWith = (p: Page, secret: string) =>
  p.evaluate(async (secret) => {
    const out: string[] = [];
    for (const d of await indexedDB.databases()) {
      if (!d.name?.startsWith("vault:")) continue;
      const db = await new Promise<IDBDatabase>((res, rej) => {
        const r = indexedDB.open(d.name!);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      if ([...db.objectStoreNames].includes("updates")) {
        const all = await new Promise<Uint8Array[]>((res) => {
          const rq = db.transaction("updates").objectStore("updates").getAll();
          rq.onsuccess = () => res(rq.result);
        });
        if (all.map((u) => new TextDecoder().decode(u)).join("").includes(secret)) out.push(d.name);
      }
      db.close();
    }
    return out;
  }, secret);
/**
 * Records from the first paint on: every text node with `secret` and each state of the view (S-66). Installed per
 * context before a reload; plain JavaScript (a transpiled function would carry helpers the page does not have).
 */
const recorder = (secret: string) => `(() => {
  const secret = ${JSON.stringify(secret)};
  window.__seen = [];
  window.__views = [];
  const check = () => {
    const body = document.body;
    if (!body) return;
    const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walk.nextNode())) if (n.data.includes(secret)) window.__seen.push(n.parentElement?.className || '?');
    const v = document.querySelector('.view-content');
    const s = !v
      ? document.querySelector('.welcome')?.textContent || '-'
      : v.querySelector('.locked-view') ? 'LOCKED'
      : v.querySelector('.welcome') ? v.querySelector('.welcome').textContent
      : v.querySelector('.cm-content') ? 'EDITOR' : 'OTHER';
    if (window.__views[window.__views.length - 1] !== s) window.__views.push(s);
  };
  // The document itself: at this point it has no <html> yet.
  new MutationObserver(check).observe(document, { subtree: true, childList: true, characterData: true });
})();`;
/** The session's protection list answers 1.5 s late (the tree with its markers is there before). */
const slowProtections = (ctx: BrowserContext) =>
  ctx.route("**/api/v1/vaults/*/protections", async (r) => {
    await new Promise((res) => setTimeout(res, 1500));
    await r.continue().catch(() => {});
  });

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired)
    await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  vault = (await api.post("/vaults", { name: "Paket 2182 W4A" })).vault.id;
  for (const f of ["Geheim", "Offen", "Ziel", "SchutzOrdner", "Projekt", "Quelle"])
    await api.post(`/vaults/${vault}/files`, { path: f, type: "folder" });
  const notes: Record<string, string> = {
    "Tresor.md": `${SECRET} BETA77\nzweite Zeile\n`,
    "Geheim/Plan.md": "# Plan\nGeheimtext ALPHA42 hier.\n",
    "Schreibschutz.md": "Nur lesen DELTA5\n",
    "Vorlage.md": "Freigegebener Vertragstext v1\n",
    "Offen/Notiz.md": "# Notiz\nEins zwei drei vier fuenf.\n",
    "Offen/Zweite.md": "Zweite Notiz mit Wort ZWEITWORT\n",
    "Offen/Umbenennen.md": "# Umbenennen\n\nText.\n",
    "Ziel/notiz.md": "klein\n",
    "SchutzOrdner/drin.md": "drin\n",
    "Projekt/Offen.md": "offen\n",
    "Projekt/Privat.md": "PRIVATGEHEIM\n",
    "Quelle/Notiz.md": "x\n",
    "Bilder.md": "# Bilder\n\n",
  };
  for (const [path, content] of Object.entries(notes))
    await api.post(`/vaults/${vault}/files`, { path, type: "file", content });
  await page.request.put(`/api/v1/vaults/${vault}/raw?path=gross.png`, {
    headers: { ...CSRF, "Content-Type": "application/octet-stream" },
    data: png(20, 20, [200, 50, 50]),
  });
  for (const [name, path, lockRead] of [
    ["tresor", "Tresor.md", true],
    ["geheim", "Geheim", true],
    ["schreib", "Schreibschutz.md", false],
    ["vorlage", "Vorlage.md", false],
    ["ordner", "SchutzOrdner", false],
    ["privat", "Projekt/Privat.md", true],
  ] as const)
    prot[name] = (await api.post(`/vaults/${vault}/protections`, { path, password: PW, lockRead })).protection.id;
  // The reader (viewer); may exist from another spec.
  await page.request.post("/api/v1/admin/users", {
    headers: CSRF,
    data: { username: reader.username, password: reader.password, displayName: reader.displayName },
  });
  const readerId = ((await api.get("/admin/users")).users as { id: string; username: string }[]).find(
    (u) => u.username === reader.username,
  )!.id;
  await api.put(`/vaults/${vault}/members/${readerId}`, { role: "viewer" });
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
});

/* ---------------- Q-110 (S-66) ---------------- */

test("Q-110: a note locked again never shows its text on reload; its offline copy goes; „Datei wird geladen …“ until the list is there", async ({
  browser,
}) => {
  const p = await login(browser);
  const ctx = p.context();
  await p.goto(`/#/vault/${vault}/Tresor.md`);
  await expect(view(p).locator(".locked-view")).toBeVisible();
  await unlockInView(p);
  await expect(view(p).locator(".cm-content")).toContainText(SECRET);
  await expect.poll(() => copiesWith(p, SECRET)).toHaveLength(1);

  // A valid unlock with a slow list: "Datei wird geladen …", then the editor – no lock view flashing up.
  await slowProtections(ctx);
  await ctx.addInitScript(recorder(SECRET));
  await p.reload();
  await expect(view(p).locator(".cm-content")).toContainText(SECRET);
  const unlockedViews = (await p.evaluate(() => (window as any).__views)) as string[];
  expect(unlockedViews).toContain("Datei wird geladen …");
  expect(unlockedViews).not.toContain("LOCKED");

  // Locked from the header: the lock view, and the offline copy is gone.
  await p.getByRole("button", { name: /^Entsperrt/ }).click();
  await expect(view(p).locator(".locked-view")).toBeVisible();
  await expect.poll(() => copiesWith(p, SECRET)).toEqual([]);
  await p.reload();
  await expect(view(p).locator(".locked-view")).toBeVisible();
  expect(await p.evaluate(() => (window as any).__seen)).toEqual([]);
  const lockedViews = (await p.evaluate(() => (window as any).__views)) as string[];
  expect(lockedViews).toContain("Datei wird geladen …");
  expect(lockedViews).not.toContain("EDITOR");

  // Locked while the app was closed (expired, other window): the copy left over never shows and goes on loading.
  await unlock("tresor", p);
  await p.reload();
  await expect(view(p).locator(".cm-content")).toContainText(SECRET);
  await expect.poll(() => copiesWith(p, SECRET)).toHaveLength(1);
  await p.close();
  expect((await lockAll(ctx)).status()).toBe(200);
  const p2 = await ctx.newPage();
  await p2.goto(`/#/vault/${vault}/Tresor.md`);
  await expect(view(p2).locator(".locked-view")).toBeVisible();
  expect(await p2.evaluate(() => (window as any).__seen)).toEqual([]);
  expect((await p2.evaluate(() => (window as any).__views)) as string[]).not.toContain("EDITOR");
  await expect.poll(() => copiesWith(p2, SECRET)).toEqual([]);
  await ctx.close();
});

test("Q-110: locking in one tab locks the note in the other tab of the browser; a protection set elsewhere locks the open note", async ({
  browser,
}) => {
  const a = await login(browser);
  const ctx = a.context();
  await a.goto(`/#/vault/${vault}/Tresor.md`);
  await expect(view(a).locator(".locked-view")).toBeVisible();
  const b = await ctx.newPage();
  await b.goto(`/#/vault/${vault}/Tresor.md`);
  await expect(view(b).locator(".locked-view")).toBeVisible();
  await unlockInView(a);
  await expect(view(a).locator(".cm-content")).toContainText(SECRET);
  await expect(view(b).locator(".cm-content")).toContainText(SECRET);
  await a.getByRole("button", { name: /^Entsperrt/ }).click();
  await expect(view(b).locator(".locked-view")).toBeVisible({ timeout: 3000 });
  await expect(b.locator(".view-content")).not.toContainText(SECRET);
  await expect.poll(() => copiesWith(a, SECRET)).toEqual([]);

  // Another session protects the open, free note: it locks at once (the tree's marker), its copy goes.
  await a.goto(`/#/vault/${vault}/Offen/Zweite.md`);
  await expect(view(a).locator(".cm-content")).toContainText("ZWEITWORT");
  await expect.poll(() => copiesWith(a, "ZWEITWORT")).toHaveLength(1);
  const id = (await api.post(`/vaults/${vault}/protections`, { path: "Offen/Zweite.md", password: PW, lockRead: true }))
    .protection.id;
  await expect(view(a).locator(".locked-view")).toBeVisible({ timeout: 5000 });
  await expect.poll(() => copiesWith(a, "ZWEITWORT")).toEqual([]);
  await page.request.delete(`/api/v1/vaults/${vault}/protections/${id}`, { headers: CSRF, data: { password: PW } });
  await ctx.close();
});

/* ---------------- Q-111 ---------------- */

test("Q-111: a locked note opened by link or reload shows its content after unlocking – no „permission-denied“", async ({
  browser,
}) => {
  const p = await login(browser);
  for (const [path, text] of [
    ["Geheim/Plan.md", "Geheimtext ALPHA42"],
    ["Tresor.md", SECRET],
  ]) {
    await p.goto(`/#/vault/${vault}/${encodeURIComponent(path)}`);
    await p.reload();
    await expect(view(p).locator(".locked-view")).toBeVisible();
    await unlockInView(p);
    await expect(view(p).locator(".cm-content")).toContainText(text);
    await expect(p.locator("body")).not.toContainText(/permission-denied/);
    await p.reload();
    await expect(view(p).locator(".cm-content")).toContainText(text);
  }
  // Locked behind the app's back while open (same session, no notice): the lock view; unlocking shows it again.
  expect((await lockAll(p)).status()).toBe(200);
  await expect(view(p).locator(".locked-view")).toBeVisible({ timeout: 15_000 });
  await unlockInView(p);
  await expect(view(p).locator(".cm-content")).toContainText(SECRET);
  await expect(p.locator("body")).not.toContainText(/permission-denied|Keine Berechtigung/);
  await p.context().close();
});

/* ---------------- Q-119 ---------------- */

test("Q-119: the reading view counts the words (owner and reader), also after a reload and a change from elsewhere", async ({
  browser,
}) => {
  const words = (p: Page) => p.locator(".statusbar .word-stats");
  await page.goto(`/#/vault/${vault}/Offen/Notiz.md`);
  await expect(page.locator(".cm-content")).toBeVisible();
  await page.getByRole("button", { name: "Leseansicht" }).click();
  await expect(page.locator(".markdown-body")).toBeVisible();
  await expect(words(page)).toHaveText("6 Wörter");
  await page.reload();
  await expect(page.locator(".markdown-body")).toBeVisible();
  await expect(words(page)).toHaveText("6 Wörter");
  await page.getByRole("button", { name: "Bearbeiten" }).click();

  const r = await login(browser, reader);
  await r.goto(`/#/vault/${vault}/Offen/Zweite.md`);
  await expect(r.locator(".markdown-body")).toContainText("ZWEITWORT");
  await expect(words(r)).toHaveText("5 Wörter");
  expect((await put("Offen/Zweite.md", "Zweite Notiz mit Wort ZWEITWORT und drei neuen\n")).status()).toBe(200);
  await expect(words(r)).toHaveText("8 Wörter");
  // (A change right after a reload is not checked here: the reader's copy is sometimes dropped then – reported, W4-A.)
  await r.reload();
  await expect(r.locator(".markdown-body")).toContainText("drei neuen");
  await expect(words(r)).toHaveText("8 Wörter");
  await put("Offen/Zweite.md", "Zweite Notiz mit Wort ZWEITWORT\n");
  await r.context().close();
});

/* ---------------- Q-112 ---------------- */

test("Q-112: a write-protected note stays protected after „Rückgängig“ and after restoring from the trash; parked protections are unreachable", async () => {
  await unlock("vorlage");
  await page.goto(`/#/vault/${vault}`);
  await page.reload();
  await row(page, "Vorlage.md").click({ button: "right" });
  await menuItem(page, /^Löschen/).click();
  const dlg = page.getByRole("dialog").or(page.getByRole("alertdialog"));
  await dlg.getByRole("button", { name: "Löschen" }).click();
  await toast(page, /„Vorlage(\.md)?“ gelöscht/).getByRole("button", { name: "Rückgängig" }).click();
  await expect(row(page, "Vorlage.md")).toBeVisible();
  expect((await protections()).map((p) => p.path)).toContain("Vorlage.md");
  // The marker is back in the tree; locked again, the server refuses changes.
  await expect(row(page, "Vorlage.md").locator(".tree-lock")).toBeVisible();
  expect((await lockAll()).status()).toBe(200);
  expect((await put("Vorlage.md", "manipuliert\n")).status()).toBe(423);
  expect(await read("Vorlage.md")).toBe("Freigegebener Vertragstext v1\n");

  // A protected folder deleted and restored from the trash list; in the trash its protection is out of reach.
  await unlock("ordner");
  const gone = await (await api.del(`/vaults/${vault}/files?path=SchutzOrdner`)).json();
  expect(gone.trash).toBeTruthy();
  expect((await protections()).map((p) => p.path)).not.toContain("SchutzOrdner");
  expect((await unlock("ordner")).status()).toBe(404);
  const parked = await page.request.post(`/api/v1/vaults/${vault}/protections`, {
    headers: CSRF,
    data: { path: `.trash/${gone.trash}`, password: PW, lockRead: false },
  });
  expect(parked.status()).toBe(400);
  const item = ((await api.get(`/vaults/${vault}/trash`)).items as { path: string; name: string }[]).find(
    (i) => i.path === "SchutzOrdner",
  )!;
  expect((await page.request.post(`/api/v1/vaults/${vault}/trash/restore`, { headers: CSRF, data: { name: item.name } })).status()).toBe(200);
  expect((await protections()).map((p) => p.path)).toContain("SchutzOrdner");
  await lockAll();
  expect((await put("SchutzOrdner/drin.md", "manipuliert\n")).status()).toBe(423);
});

/* ---------------- Q-113 ---------------- */

test("Q-113: a folder with a read-protected note: dialog and toasts say so; „Rückgängig“ brings back the rest only", async () => {
  await unlock("privat");
  await page.goto(`/#/vault/${vault}`);
  await page.reload();
  await row(page, "Projekt").click({ button: "right" });
  await menuItem(page, /^Löschen/).click();
  const dlg = page.getByRole("dialog").or(page.getByRole("alertdialog"));
  await expect(dlg).toContainText("Lesegeschützte Inhalte darin lassen sich danach nicht wiederherstellen, alles andere schon.");
  await dlg.getByRole("button", { name: "Löschen" }).click();
  const deleted = toast(page, "„Projekt“ gelöscht – der lesegeschützte Teil darin lässt sich nicht wiederherstellen.");
  await expect(deleted).toBeVisible();
  await deleted.getByRole("button", { name: "Rückgängig" }).click();
  await expect(toast(page, "„Projekt“ wiederhergestellt – ohne den lesegeschützten Teil.")).toBeVisible();
  await expect.poll(async () => (await tree()).filter((p) => p.startsWith("Projekt"))).toEqual(["Projekt", "Projekt/Offen.md"]);
  expect((await protections()).map((p) => p.path)).not.toContain("Projekt/Privat.md");
  expect(((await api.get(`/vaults/${vault}/trash`)).items as { path: string }[]).map((i) => i.path)).not.toContain(
    "Projekt/Privat.md",
  );
});

/* ---------------- Q-114 / Q-134 ---------------- */

test("Q-114/Q-134: pasting next to a name in another case gives „Notiz 1“; two pictures pasted in one second both arrive", async () => {
  await page.goto(`/#/vault/${vault}`);
  await page.reload();
  await expand(page, "Offen");
  await row(page, "Offen/Notiz.md").focus();
  await page.keyboard.press(`${mod}+c`);
  await expect(toast(page, "„Notiz.md“ kopiert")).toBeVisible();
  await row(page, "Ziel").focus();
  await page.keyboard.press(`${mod}+v`);
  await expect(toast(page, "„Notiz 1.md“ eingefügt")).toBeVisible();
  await expect.poll(async () => (await tree()).filter((p) => p.startsWith("Ziel/")).sort()).toEqual(["Ziel/Notiz 1.md", "Ziel/notiz.md"]);

  // Pictures from the clipboard: two in the same second, and "GROSS.png" next to "gross.png".
  await page.goto(`/#/vault/${vault}/Bilder.md`);
  await expect(page.locator(".cm-content")).toBeVisible();
  await page.locator(".cm-content").click();
  await page.keyboard.press(`${mod}+End`);
  const pasted = await page.evaluate(
    ({ b64, names }) =>
      names.map((name) => {
        const file = new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name, { type: "image/png" });
        const dt = new DataTransfer();
        dt.items.add(file);
        const ev = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt });
        document.querySelector(".cm-content")!.dispatchEvent(ev);
        return ev.defaultPrevented;
      }),
    { b64: PNG_B64, names: ["image.png", "image.png", "GROSS.png"] },
  );
  expect(pasted).toEqual([true, true, true]);
  await expect.poll(async () => ((await doc(page)).match(/!\[\[[^\]]+\.png\]\]/g) ?? []).length).toBe(3);
  const files = (await tree()).filter((p) => p.endsWith(".png"));
  expect(files.filter((p) => p.startsWith("Eingefügtes Bild"))).toHaveLength(2);
  expect(files).toEqual(expect.arrayContaining(["gross.png", "GROSS 1.png"]));
  for (const link of (await doc(page)).match(/!\[\[([^\]]+\.png)\]\]/g)!) expect(files).toContain(link.slice(3, -2));
  await expect(page.locator(".toast.error, .toast-error")).toHaveCount(0);
});

/* ---------------- Q-115 ---------------- */

test("Q-115: Mod+C, Mod+V, F2 and double click on locked entries say why; a refused copy is not pasted later", async () => {
  await page.goto(`/#/vault/${vault}`);
  await page.reload();
  await expand(page, "Offen");
  // Waiting notices come up once others are closed (2.18.3, Q-188): close until none is left.
  const closeToasts = async () => {
    await expect(async () => {
      for (const b of await page.locator(".toast button[aria-label]").all()) await b.click().catch(() => {});
      await expect(page.locator(".toast")).toHaveCount(0, { timeout: 500 });
    }).toPass();
  };
  const locked = "Gesperrt – bitte zuerst entsperren.";
  await row(page, "Offen/Zweite.md").focus();
  await page.keyboard.press(`${mod}+c`);
  await expect(toast(page, "„Zweite.md“ kopiert")).toBeVisible();
  await closeToasts();
  await row(page, "Tresor.md").focus();
  await page.keyboard.press(`${mod}+c`);
  await expect(toast(page, locked)).toBeVisible();
  await closeToasts();
  // The note copied before is forgotten: nothing lands in "Ziel".
  const before = (await tree()).length;
  await row(page, "Ziel").focus();
  await page.keyboard.press(`${mod}+v`);
  await page.waitForTimeout(800);
  expect((await tree()).length).toBe(before);
  // Into a locked folder.
  await row(page, "Offen/Zweite.md").focus();
  await page.keyboard.press(`${mod}+c`);
  await closeToasts();
  await row(page, "Geheim").focus();
  await page.keyboard.press(`${mod}+v`);
  await expect(toast(page, "Der Zielordner ist gesperrt – bitte zuerst entsperren.")).toBeVisible();
  await closeToasts();
  expect((await tree()).length).toBe(before);
  // F2 and double click.
  for (const path of ["Geheim", "Tresor.md", "Schreibschutz.md"]) {
    await row(page, path).focus();
    await page.keyboard.press("F2");
    await expect(toast(page, locked)).toBeVisible();
    await expect(page.locator(".tree-item input")).toHaveCount(0);
    await closeToasts();
    await row(page, path).dblclick();
    await expect(toast(page, locked)).toBeVisible();
    await expect(page.locator(".tree-item input")).toHaveCount(0);
    await closeToasts();
  }
  // The menu offers nothing that would fail.
  await row(page, "Tresor.md").click({ button: "right" });
  for (const label of [/^Kopieren/, /^Duplizieren/, /^Umbenennen/, /^Löschen/]) await expect(menuItem(page, label)).toBeDisabled();
  await page.keyboard.press("Escape");
});

/* ---------------- Q-116 ---------------- */

test("Q-116: restoring into a folder that is a file now gives a clear 409 (API and „Gelöschte Dateien“)", async () => {
  const gone = await (await api.del(`/vaults/${vault}/files?path=${encodeURIComponent("Quelle/Notiz.md")}`)).json();
  await api.del(`/vaults/${vault}/files?path=Quelle`);
  await page.request.put(`/api/v1/vaults/${vault}/raw?path=Quelle`, {
    headers: { ...CSRF, "Content-Type": "application/octet-stream" },
    data: Buffer.from("binary"),
  });
  const res = await page.request.post(`/api/v1/vaults/${vault}/trash/restore`, { headers: CSRF, data: { name: gone.trash } });
  expect(res.status()).toBe(409);
  const msg = "Am alten Ort liegt jetzt eine Datei statt des Ordners";
  expect(JSON.stringify(await res.json())).toContain(msg);
  await page.goto(`/#/vault/${vault}`);
  await palette(page, "Gelöschte Dateien");
  await page.getByRole("option", { name: /Gelöschte Dateien/ }).click();
  const dlg = page.locator(".modal", { hasText: "Gelöschte Dateien" });
  // 2.18.3 (Q-187): rows are options; the name "Notiz", its folder "Quelle" in the second line.
  await dlg.getByRole("option").filter({ has: page.locator(".version-name", { hasText: /^Notiz$/ }) }).filter({ hasText: "Quelle · Papierkorb" }).click();
  await dlg.getByRole("button", { name: /Wiederherstellen/ }).click();
  await expect(toast(page, msg)).toBeVisible();
  await page.keyboard.press("Escape");
});

/* ---------------- Q-118 ---------------- */

test("Q-118: a reader gets no „Kopieren“ and neither trash nor sharing commands", async ({ browser }) => {
  const r = await login(browser, reader);
  await r.goto(`/#/vault/${vault}/Offen/Notiz.md`);
  await expect(r.locator(".markdown-body")).toBeVisible();
  await expand(r, "Offen");
  for (const path of ["Offen/Notiz.md", "Offen"]) {
    await row(r, path).click({ button: "right" });
    // The pointer may rest on "Link kopieren ›", whose submenu opens on hover: the first menu.
    await expect(r.locator(".context-menu").first()).toBeVisible();
    await expect(menuItem(r, /^Kopieren/)).toHaveCount(0);
    for (const label of [/^Umbenennen/, /^Löschen/, /^Duplizieren/, /^Verschieben/]) await expect(menuItem(r, label)).toHaveCount(0);
    await r.keyboard.press("Escape");
  }
  for (const cmd of ["Gelöschte Dateien", "Vault teilen", "Papierkorb"]) {
    await palette(r, cmd);
    await expect(r.getByRole("option", { name: new RegExp(cmd) })).toHaveCount(0);
    await r.keyboard.press("Escape");
  }
  await r.context().close();
});

/* ---------------- Q-120 ---------------- */

test("Q-120: dragging into a locked folder or a locked entry away says why (also in the organize mode)", async () => {
  const drag = (from: string, to: string, frac = 0.5) =>
    page.evaluate(
      ([from, to, frac]) => {
        const q = (path: string) => document.querySelector(`.tree-item[data-path="${path}"]`)!;
        const dt = new DataTransfer();
        q(from).dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
        const r = q(to).getBoundingClientRect();
        const o = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 20, clientY: r.top + r.height * (frac as number) };
        for (const type of ["dragenter", "dragover", "drop"]) q(to).dispatchEvent(new DragEvent(type, o));
        q(from)?.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: dt }));
      },
      [from, to, frac] as const,
    );
  await lockAll();
  for (const sort of ["alphabetical", "custom"]) {
    expect((await api.put(`/vaults/${vault}/settings`, { structure: { sort } })).status()).toBe(200);
    await page.goto(`/#/vault/${vault}`);
    await page.reload();
    await expand(page, "Offen");
    await expand(page, "SchutzOrdner");
    const before = JSON.stringify(await tree());
    const cases: [string, string, number, string][] = [
      ["Offen/Zweite.md", "Geheim", 0.5, "Der Zielordner ist gesperrt – bitte zuerst entsperren."],
      ["Offen/Zweite.md", "SchutzOrdner", 0.5, "Der Zielordner ist gesperrt – bitte zuerst entsperren."],
      ["Tresor.md", "Offen", 0.5, "Gesperrt – bitte zuerst entsperren."],
    ];
    if (sort === "custom") cases.push(["Offen/Zweite.md", "SchutzOrdner/drin.md", 0.1, "Der Zielordner ist gesperrt – bitte zuerst entsperren."]);
    for (const [from, to, frac, msg] of cases) {
      await drag(from, to, frac);
      await expect(toast(page, msg)).toBeVisible();
      for (const b of await page.locator(".toast button[aria-label]").all()) await b.click().catch(() => {});
    }
    expect(JSON.stringify(await tree())).toBe(before);
  }
  await api.put(`/vaults/${vault}/settings`, { structure: { sort: "alphabetical" } });
});

/* ---------------- Q-121 ---------------- */

test("Q-121: F2 renames the open note in the editor and the focused row in the tree, not in text fields or dialogs", async () => {
  const renameField = page.locator(".modal").getByLabel("Neuer Name");
  await page.goto(`/#/vault/${vault}/Offen/Umbenennen.md`);
  await expect(page.locator(".cm-content")).toBeVisible();
  await page.locator(".cm-content").click();
  await page.keyboard.press("F2");
  await expect(renameField).toBeVisible();
  await expect(renameField).toHaveValue("Umbenennen");
  await renameField.fill("Umbenannt");
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash))).toContain("Offen/Umbenannt.md");
  expect(await tree()).toContain("Offen/Umbenannt.md");
  // In the tree: the focused row, not the open note.
  await expand(page, "Offen");
  await row(page, "Offen/Zweite.md").focus();
  await page.keyboard.press("F2");
  await expect(page.locator('.tree-item[data-path="Offen/Zweite.md"] input.inline-rename-input')).toHaveValue("Zweite");
  await page.keyboard.press("Escape");
  await expect(page.locator(".tree-item input")).toHaveCount(0);
  // Not in the palette's field or in a dialog.
  await page.locator(".cm-content").click();
  await palette(page, "");
  await page.keyboard.press("F2");
  await page.waitForTimeout(300);
  await expect(renameField).toHaveCount(0);
  await expect(page.getByLabel("Befehl suchen")).toBeFocused();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Vault-Einstellungen" }).first().click();
  await expect(page.locator(".modal", { hasText: "Vault-Einstellungen" })).toBeVisible();
  await page.keyboard.press("F2");
  await page.waitForTimeout(300);
  await expect(renameField).toHaveCount(0);
  await page.keyboard.press("Escape");
  expect(await tree()).toContain("Offen/Umbenannt.md");
  // A locked open note (write or read lock): the tree's hint instead of the dialog (Q-153).
  await lockAll();
  for (const path of ["Schreibschutz.md", "Tresor.md"]) {
    await page.goto(`/#/vault/${vault}/${path}`);
    await expect(page.locator(".cm-content").or(page.locator(".locked-view"))).toBeVisible();
    await page.locator(".view-content").click({ position: { x: 60, y: 60 } });
    await page.keyboard.press("F2");
    await expect(toast(page, "Gesperrt – bitte zuerst entsperren.")).toBeVisible();
    await expect(renameField).toHaveCount(0);
    for (const b of await page.locator(".toast button[aria-label]").all()) await b.click().catch(() => {});
  }
});
