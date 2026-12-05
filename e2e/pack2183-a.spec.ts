import fs from "node:fs";
import zlib from "node:zlib";
import os from "node:os";
import path from "node:path";
import { expect, test, type Browser, type BrowserContext, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.18.3, tester T5-A: the user's decisions and the design findings. Q-167: segmented locations and status bar with
 * short labels; Q-168: German `MMM`/`ddd` with moment's dot, daily notes of the old spelling found; Q-169: "Eingefügtes
 * HTML in Markdown umwandeln"; Q-170: app shortcuts #/today and #/new; Q-180/Q-189: "Nicht gespeichert"; Q-181/Q-204:
 * "Alle einklappen" over the vault name, long press on touch; Q-182/Q-183/Q-190: English texts; Q-184: invalid inline
 * title; Q-185/Q-187: version history and "Gelöschte Dateien" as listboxes; Q-186: contrast of chosen palette rows;
 * Q-188: touch targets and notices; Q-191: word count after resizing an image; Q-203: chips grow; Q-206: right sidebar.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const mod = process.platform === "darwin" ? "Meta" : "Control";
let page: Page;
const api = {
  get: async (url: string, p = page) => (await p.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}, p = page) =>
    (await p.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: (url: string, data: unknown, p = page) => p.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown, p = page) => p.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string, p = page) => p.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

/** Test users of this spec only (made in beforeAll; test values for the local E2E server). */
const reader = { username: "t5a-leser", password: "t5a-leser-test-pass", displayName: "T5A Leser" };
const fresh = { username: "t5a-neu", password: "t5a-neu-test-pass", displayName: "T5A Neu" };

type Opts = { width?: number; height?: number; dark?: boolean; en?: boolean; touch?: boolean };
async function newContext(browser: Browser, o: Opts = {}) {
  return browser.newContext({
    viewport: { width: o.width ?? 1280, height: o.height ?? 800 },
    locale: o.en ? "en-US" : "de-DE",
    colorScheme: o.dark ? "dark" : "light",
    hasTouch: !!o.touch,
    isMobile: !!o.touch && (o.width ?? 1280) < 768,
  });
}
async function signIn(p: Page, user: { username: string; password: string }) {
  await p.getByLabel(/^(Benutzername|Username)$/).fill(user.username);
  await p.getByLabel(/^(Passwort|Password)$/).fill(user.password);
  await p.getByRole("button", { name: /^(Anmelden|Sign in)$/ }).click();
}
async function login(browser: Browser, user: { username: string; password: string } = admin, o: Opts = {}) {
  const ctx = await newContext(browser, o);
  const p = await ctx.newPage();
  await p.goto("/");
  await signIn(p, user);
  await expect(p.getByRole("heading", { name: /^(Meine Vaults|My vaults)$/ }).or(p.getByRole("tree"))).toBeVisible();
  return p;
}

let vault = "";
let vaultDir = "";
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
const onDisk = (p: string) => () => {
  try {
    return fs.readFileSync(disk(p), "utf8");
  } catch {
    return "";
  }
};
const tree = async (pg = page) => ((await api.get(`/vaults/${vault}/tree`, pg)).entries as { path: string }[]).map((e) => e.path);
const mkFile = (p: string, content = "") => api.post(`/vaults/${vault}/files`, { path: p, type: "file", content });
const hashPath = (p: Page) => p.evaluate(() => decodeURIComponent(location.hash));
const doc = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    return ((el?.cmTile ?? el?.cmView)?.view?.state.doc.toString() ?? "") as string;
  });
const setDoc = (p: Page, text: string) =>
  p.evaluate((text) => {
    const el = document.querySelector(".cm-content") as any;
    const v = (el.cmTile ?? el.cmView).view;
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
    v.focus();
  }, text);
async function openNote(p: Page, file: string) {
  await p.goto(`/#/vault/${vault}/${encodeURIComponent(file)}`);
  await expect(p.locator(".cm-content").or(p.locator(".markdown-body"))).toBeVisible();
  if (await p.locator(".markdown-body").isVisible()) await p.getByRole("button", { name: /^(Bearbeiten|Edit)$/ }).click();
  await expect(p.locator(".cm-content")).toBeVisible();
}
async function command(p: Page, name: string) {
  // Right after a navigation the workspace may not listen yet: press again until the palette is there.
  const input = p.getByLabel(/^(Befehl suchen|Search commands)$/);
  await expect(async () => {
    if (!(await input.isVisible())) await p.locator("body").press(`${mod}+p`);
    await expect(input).toBeVisible({ timeout: 1000 });
  }).toPass();
  await input.fill(name);
  await expect(p.locator(".palette-item").first()).toBeVisible();
  await p.keyboard.press("Enter");
}
const toast = (p: Page, text: string | RegExp) => p.locator(".toast", { hasText: text });
async function closeToasts(p: Page) {
  await expect(async () => {
    for (const b of await p.locator(".toast").getByRole("button", { name: /^(Hinweis schließen|Close notice)$/ }).all()) await b.click().catch(() => {});
    await expect(p.locator(".toast")).toHaveCount(0, { timeout: 500 });
  }).toPass();
}
/** A section of a settings dialog; on phones the dialog first shows a section and "Alle Bereiche" leads to the list. */
async function openSection(dialog: ReturnType<Page["getByRole"]>, section: string | RegExp) {
  const nav = dialog.locator(".settings-nav").getByRole("button", { name: section });
  const back = dialog.getByRole("button", { name: "Alle Bereiche" });
  await expect(nav.or(back).first()).toBeVisible();
  if (await back.isVisible()) await back.click();
  await nav.click();
}
/** Opens the vault settings at a section (on phones through "Alle Bereiche"). */
async function vaultSettings(p: Page, section: string | RegExp) {
  await command(p, "Vault-Einstellungen");
  const dialog = p.getByRole("dialog", { name: /Vault-Einstellungen/ });
  await openSection(dialog, section);
  return dialog;
}
async function settings(p: Page, section: string) {
  await p.locator("body").press(`${mod}+,`);
  const dialog = p.getByRole("dialog", { name: "Einstellungen" });
  await openSection(dialog, section);
  return dialog;
}
/** Phones: opens the file drawer unless it is already in view. */
async function showTree(p: Page) {
  const header = p.locator(".sidebar-header").first();
  // A closed drawer on a phone is hidden (2.21: out of the tab order), so wait for its button or the open tree.
  await expect(p.getByRole("button", { name: "Dateien", exact: true }).or(header.filter({ visible: true })).first()).toBeVisible();
  await p.waitForTimeout(300);
  if (!(await header.isVisible()) || ((await header.boundingBox())?.x ?? -1) < 0) await p.getByRole("button", { name: "Dateien", exact: true }).tap();
  await expect(header).toBeInViewport();
}
const mySettings = async () => (await api.get("/auth/me/settings")).settings;

/** WCAG contrast of an element's text against what is behind it (alpha layers and opacity blended). */
const CONTRAST_JS = `
window.__cx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
window.__rgba = (c) => { const m = c.match(/^rgba?\\(([^)]+)\\)$/); if (m) { const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; } __cx.clearRect(0, 0, 1, 1); __cx.fillStyle = '#000'; __cx.fillStyle = c; __cx.fillRect(0, 0, 1, 1); const d = __cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
window.__bg = (el) => { const layers = []; for (let e = el; e; e = e.parentElement) { const p = __rgba(getComputedStyle(e).backgroundColor); if (p[3] > 0) { layers.push(p); if (p[3] >= 1) break; } } let base = [255, 255, 255]; if (layers.length && layers[layers.length - 1][3] >= 1) base = layers.pop().slice(0, 3); for (let i = layers.length - 1; i >= 0; i--) { const [r, g, b, a] = layers[i]; base = [r * a + base[0] * (1 - a), g * a + base[1] * (1 - a), b * a + base[2] * (1 - a)]; } return base; };
window.__cr = (el) => { let op = 1; for (let e = el; e; e = e.parentElement) op *= parseFloat(getComputedStyle(e).opacity); const fg = __rgba(getComputedStyle(el).color); const bg = __bg(el); const a = fg[3] * op; const f = [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a)); const L = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }; const l1 = L(f), l2 = L(bg); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
`;

const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==";

/** A plain PNG of the given size (pictures big enough to click and resize). */
function png(width: number, height: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => rgb).flat())]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired)
    await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  vault = (await api.post("/vaults", { name: "Paket2183" })).vault.id;
  vaultDir = findVaultDir(vault);
  for (const u of [reader, fresh]) {
    await page.request.post("/api/v1/admin/users", { headers: CSRF, data: u });
  }
  const users = (await api.get("/admin/users")).users as { id: string; username: string }[];
  await api.put(`/vaults/${vault}/members/${users.find((x) => x.username === reader.username)!.id}`, { role: "viewer" });
  for (const f of ["Tagebuch", "Vorlagen", "Projekte", "Anhänge", "Weg"]) await api.post(`/vaults/${vault}/files`, { path: f, type: "folder" });
  for (const [n, data] of [["wide.png", png(600, 200, [70, 130, 180])], ["tall.png", png(160, 300, [200, 120, 60])]] as const)
    await page.request.put(`/api/v1/vaults/${vault}/raw?path=${encodeURIComponent(`Anhänge/${n}`)}`, {
      headers: { ...CSRF, "Content-Type": "application/octet-stream" },
      data,
    });
  const notes: Record<string, string> = {
    "Start.md": "# Start\n\nApfel und Birne.\n",
    "Vorlagen/Tag.md": "Erstellt {{date:ddd D. MMM}}\n",
    "Projekte/Plan.md": "# Plan\n\nApfel steht hier.\n",
    "Projekte/Apfel Notiz.md": "Apfel.\n",
    "Paste.md": "x\n",
    "Bilder.md": "# Bilder\n\nEins ![[wide.png|Alias]] und zwei ![[tall.png]] hier.\n",
    "Chips.md": "---\nthemen:\n  - kurz\n  - Ein außerordentlich langer Listenwert der in einem Chip sicher umbrechen muss weil er so lang ist\n---\n# Chips\n\nText.\n",
    "Verlauf.md": "# Verlauf\n\nAnfang.\n",
    "Weg/Ein sehr langer Notizname der nicht in eine Zeile passt.md": "weg\n",
    "Weg2.md": "weg\n",
  };
  for (const [p, content] of Object.entries(notes)) await mkFile(p, content);
  await api.del(`/vaults/${vault}/files?path=${encodeURIComponent("Weg/Ein sehr langer Notizname der nicht in eine Zeile passt.md")}`);
  await api.del(`/vaults/${vault}/files?path=Weg2.md`);
});

test.afterAll(async () => {
  try {
    fs.chmodSync(disk("Projekte"), 0o755);
  } catch {
    /* gone */
  }
});

/* ---------------- Q-167 ---------------- */

test("Q-167: note/attachment locations and the status bar are segmented controls with short labels and long tooltips", async ({ browser }) => {
  await page.goto(`/#/vault/${vault}`);
  await expect(page.getByRole("tree")).toBeVisible();
  const dialog = await vaultSettings(page, "Dateien & Links");
  const notes = dialog.getByRole("radiogroup", { name: "Speicherort für neue Notizen" });
  await expect(notes.getByRole("radio")).toHaveText(["Hauptordner", "Neben Notiz", "Ordner …"]);
  expect(await notes.getByRole("radio").evaluateAll((r) => r.map((x) => x.getAttribute("title")))).toEqual(["Vault-Hauptordner", "Ordner der aktuellen Notiz", "In diesem Ordner …"]);
  const files = dialog.getByRole("radiogroup", { name: "Speicherort für neue Anhänge" });
  await expect(files.getByRole("radio")).toHaveText(["Neben Notiz", "Unterordner", "Ordner …"]);
  // The third choice opens the field below; it is stored at once.
  await expect(dialog.getByText("Ordner für neue Notizen")).toHaveCount(0);
  await notes.getByRole("radio", { name: "Ordner …" }).click();
  await expect(dialog.getByText("Ordner für neue Notizen")).toBeVisible();
  await expect.poll(async () => (await api.get(`/vaults/${vault}/settings`)).settings.files.newNoteLocation).toBe("folder");
  // Arrow keys move the choice (one tab stop).
  await notes.getByRole("radio", { name: "Ordner …" }).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(notes.getByRole("radio", { name: "Neben Notiz" })).toHaveAttribute("aria-checked", "true");
  await notes.getByRole("radio", { name: "Hauptordner" }).click();
  await expect.poll(async () => (await api.get(`/vaults/${vault}/settings`)).settings.files.newNoteLocation).toBe("root");
  // One row each, no wrapping.
  for (const g of [notes, files]) expect(new Set(await g.getByRole("radio").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))).size).toBe(1);
  await page.keyboard.press("Escape");

  // Personal: word statistics in the status bar.
  const before = (await mySettings()).wordStats.statusBar;
  try {
    await openNote(page, "Start.md");
    const s = await settings(page, "Wortstatistik");
    const bar = s.getByRole("radiogroup", { name: "Statusleiste" });
    await expect(bar.getByRole("radio")).toHaveText(["Lesezeit", "Wörter", "Zeichen", "Aus"]);
    expect(await bar.getByRole("radio").evaluateAll((r) => r.map((x) => x.getAttribute("title") || ""))).toEqual(["Lesezeit und Wörter", "", "Zeichen und Wörter", ""]);
    await bar.getByRole("radio", { name: "Zeichen" }).click();
    await expect(page.locator(".statusbar")).toContainText(/\d+ Zeichen · \d+ Wörter/);
    await bar.getByRole("radio", { name: "Lesezeit" }).click();
    await expect(page.locator(".statusbar")).toContainText(/Lesezeit · \d+ Wörter/);
    await bar.getByRole("radio", { name: "Aus" }).click();
    await expect(page.locator(".statusbar")).not.toContainText("Wörter");
  } finally {
    await api.patch("/auth/me/settings", { wordStats: { statusBar: before || "words" } });
    await page.reload();
  }
  await page.keyboard.press("Escape");

  // 375 px: no horizontal scrolling, touch-sized options.
  const phone = await login(browser, admin, { width: 375, height: 740, touch: true });
  await phone.goto(`/#/vault/${vault}`);
  const d2 = await vaultSettings(phone, "Dateien & Links");
  const g2 = d2.getByRole("radiogroup", { name: "Speicherort für neue Anhänge" });
  await expect(g2).toBeVisible();
  for (const h of await g2.getByRole("radio").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) expect(h).toBeGreaterThanOrEqual(32);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await d2.locator(".modal-body, .settings-content").first().evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  await phone.context().close();
});

/* ---------------- Q-168 ---------------- */

/** German names like moment.js (with the dot), the old ones like the browser without it, English as is. */
const DE_DAYS = ["So.", "Mo.", "Di.", "Mi.", "Do.", "Fr.", "Sa."];
const DE_MONTHS = ["Jan.", "Feb.", "März", "Apr.", "Mai", "Juni", "Juli", "Aug.", "Sep.", "Okt.", "Nov.", "Dez."];
const dayName = (d: Date) => `${DE_DAYS[d.getDay()]} ${d.getDate()}. ${DE_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
async function legacyName(p: Page, d: Date) {
  return p.evaluate((t) => {
    const x = new Date(t);
    const n = (o: Intl.DateTimeFormatOptions) => x.toLocaleDateString("de-DE", o).replace(/\.$/, "");
    return `${n({ weekday: "short" })} ${x.getDate()}. ${n({ month: "short" })} ${x.getFullYear()}`;
  }, d.getTime());
}
const daysAgo = (n: number) => {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - n);
  return d;
};

test("Q-168: daily notes in `ddd D. MMM YYYY` get moment's dots; a note of today in the old spelling is opened, not doubled", async ({ browser }) => {
  await api.put(`/vaults/${vault}/settings`, { dailyNotes: { folder: "Tagebuch", format: "ddd D. MMM YYYY", template: "Vorlagen/Tag.md" } });
  const today = daysAgo(0);
  const oldToday = await legacyName(page, today);
  const yesterdayOld = await legacyName(page, daysAgo(1));
  const beforeNew = dayName(daysAgo(2));
  test.skip(oldToday === dayName(today), "today's names are the same in both spellings");
  await mkFile(`Tagebuch/${oldToday}.md`, "heute alt\n");
  await mkFile(`Tagebuch/${yesterdayOld}.md`, "gestern alt\n");
  await mkFile(`Tagebuch/${beforeNew}.md`, "vorgestern neu\n");
  await page.goto(`/#/vault/${vault}`);
  await expect(page.getByRole("tree")).toBeVisible();
  await expect.poll(() => tree()).toContain(`Tagebuch/${oldToday}.md`);
  await command(page, "Heutige Notiz öffnen");
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Tagebuch/${oldToday}.md`);
  await expect.poll(() => doc(page)).toBe("heute alt\n");
  expect((await tree()).filter((p) => p.startsWith("Tagebuch/"))).toHaveLength(3);

  // Without the old one: a new note with the dots, the template's date likewise.
  await api.del(`/vaults/${vault}/files?path=${encodeURIComponent(`Tagebuch/${oldToday}.md`)}`);
  await expect.poll(() => tree()).not.toContain(`Tagebuch/${oldToday}.md`);
  await command(page, "Heutige Notiz öffnen");
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Tagebuch/${dayName(today)}.md`);
  await expect.poll(() => doc(page)).toBe(`Erstellt ${DE_DAYS[today.getDay()]} ${today.getDate()}. ${DE_MONTHS[today.getMonth()]}\n`);
  // Previous/next over both spellings.
  await command(page, "Vorherige Tagesnotiz öffnen");
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Tagebuch/${yesterdayOld}.md`);
  await command(page, "Vorherige Tagesnotiz öffnen");
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Tagebuch/${beforeNew}.md`);
  await command(page, "Nächste Tagesnotiz öffnen");
  await command(page, "Nächste Tagesnotiz öffnen");
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Tagebuch/${dayName(today)}.md`);
  // The settings preview.
  let dialog = await vaultSettings(page, "Notizen & Vorlagen");
  await expect(dialog.locator("strong", { hasText: dayName(today) })).toBeVisible();
  await page.keyboard.press("Escape");

  // Folders of the format keep the spelling without a dot (a folder name may not end with "."); the preview says so.
  await api.put(`/vaults/${vault}/settings`, { dailyNotes: { folder: "Tagebuch", format: "YYYY/MMM/YYYY-MM-DD", template: "" } });
  const monthOld = (await legacyName(page, today)).split(" ")[2];
  const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  await page.reload();
  await expect(page.getByRole("tree")).toBeVisible();
  await command(page, "Heutige Notiz öffnen");
  const folderNote = `Tagebuch/${today.getFullYear()}/${monthOld}/${iso}.md`;
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/${folderNote}`);
  await expect.poll(() => tree()).toContain(folderNote);
  dialog = await vaultSettings(page, "Notizen & Vorlagen");
  await expect(dialog.locator("strong", { hasText: `${today.getFullYear()}/${monthOld}/${iso}` })).toBeVisible();
  await page.keyboard.press("Escape");

  // English stays as it was ("Thu", "Oct": moment's English names).
  await api.put(`/vaults/${vault}/settings`, { dailyNotes: { folder: "Tagebuch", format: "ddd D. MMM YYYY", template: "Vorlagen/Tag.md" } });
  const en = await login(browser, admin, { en: true });
  await en.goto(`/#/vault/${vault}`);
  await command(en, "Vault settings");
  const d = en.getByRole("dialog", { name: /Vault settings/ });
  await d.locator(".settings-nav").getByRole("button", { name: /Notes & templates/i }).click();
  const enName = `${today.toLocaleDateString("en-US", { weekday: "short" })} ${today.getDate()}. ${today.toLocaleDateString("en-US", { month: "short" })} ${today.getFullYear()}`;
  await expect(d.locator("strong", { hasText: enName })).toBeVisible();
  await en.context().close();
});

/* ---------------- Q-169 ---------------- */

const HTML = '<h2>Titel</h2><ul><li>eins</li></ul><p><a href="https://example.org/x">Link</a> und <b>fett</b></p>';
const PLAIN = "Titel\neins\nLink und fett";
const MARKDOWN = "## Titel\n\n- eins\n\n[Link](https://example.org/x) und **fett**";
/** A paste event with HTML and text and/or a picture (as the browser fires it). */
const paste = (p: Page, o: { html?: boolean; image?: boolean } = { html: true }) =>
  p.evaluate(
    ({ html, plain, b64, o }) => {
      const dt = new DataTransfer();
      if (o.html) {
        dt.setData("text/html", html);
        dt.setData("text/plain", plain);
      }
      if (o.image) dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "image.png", { type: "image/png" }));
      const ev = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt });
      document.querySelector(".cm-content")!.dispatchEvent(ev);
      return ev.defaultPrevented;
    },
    { html: HTML, plain: PLAIN, b64: PNG_B64, o },
  );

test("Q-169: „Eingefügtes HTML in Markdown umwandeln“ – on: Markdown, off: plain text (pictures still uploaded), Mod+Shift+V always plain, at once in the open editor", async () => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  try {
    await openNote(page, "Paste.md");
    await setDoc(page, "");
    expect(await paste(page)).toBe(true);
    await expect.poll(() => doc(page)).toBe(MARKDOWN);
    await setDoc(page, "");
    await page.keyboard.press(`${mod}+Shift+v`);
    await paste(page);
    await expect.poll(() => doc(page)).toBe(PLAIN);

    // Off in the settings while the note stays open.
    const s = await settings(page, "Editor");
    const sw = s.getByRole("switch", { name: "Eingefügtes HTML in Markdown umwandeln" });
    await expect(s.getByText(/fügt in beiden Fällen reinen Text ein/)).toBeVisible();
    await sw.uncheck();
    await expect.poll(async () => (await mySettings()).editor.pasteHtmlToMarkdown).toBe(false);
    await page.keyboard.press("Escape");
    await setDoc(page, "");
    await paste(page);
    await expect.poll(() => doc(page)).toBe(PLAIN);
    await setDoc(page, "");
    await paste(page, { image: true });
    await expect.poll(() => doc(page)).toMatch(/^!\[\[Eingefügtes Bild [^\]]+\.png\]\]$/);
    // The context menu "Einfügen" follows the setting too.
    await page.evaluate(
      async ({ html, plain }) =>
        navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([plain], { type: "text/plain" }) })]),
      { html: HTML, plain: PLAIN },
    );
    await setDoc(page, "");
    await page.locator(".cm-content").click({ button: "right" });
    await page.locator('[role="menuitem"]:not([aria-haspopup])', { hasText: /^Einfügen/ }).click();
    await expect.poll(() => doc(page)).toBe(PLAIN);
    // On again: the menu gives Markdown.
    const s2 = await settings(page, "Editor");
    await s2.getByRole("switch", { name: "Eingefügtes HTML in Markdown umwandeln" }).check();
    await page.keyboard.press("Escape");
    await setDoc(page, "");
    await page.locator(".cm-content").click({ button: "right" });
    await page.locator('[role="menuitem"]:not([aria-haspopup])', { hasText: /^Einfügen/ }).click();
    await expect.poll(() => doc(page)).toBe(MARKDOWN);
  } finally {
    await api.patch("/auth/me/settings", { editor: { pasteHtmlToMarkdown: true } });
    await page.context().clearPermissions();
  }
});

/* ---------------- Q-170 ---------------- */

test("Q-170: #/today and #/new go to the last opened vault; without one the start page; readers get a hint; after login it goes on", async ({ browser, request }) => {
  const manifest = await (await request.get("/manifest.webmanifest")).json();
  expect(manifest.shortcuts.map((s: { name: string; url: string }) => [s.name, s.url])).toEqual([
    ["Heutige Notiz", "./#/today"],
    ["Neue Notiz", "./#/new"],
    ["Ask AI", "./#/ai"],
    ["Startseite", "./#/"],
  ]);
  await api.put(`/vaults/${vault}/settings`, { dailyNotes: { folder: "Kurz", format: "YYYY-MM-DD", template: "" } });

  // A user who never opened a vault: the start page, the shortcut leaves no entry of its own.
  const none = await login(browser, fresh);
  await none.goto("/#/today");
  await expect(none.getByRole("heading", { name: "Meine Vaults" })).toBeVisible();
  await expect.poll(() => hashPath(none)).toBe("#/");
  await none.context().close();

  // Admin opened this vault last.
  await page.goto(`/#/vault/${vault}`);
  await expect(page.getByRole("tree")).toBeVisible();
  await page.waitForTimeout(500);
  const today = daysAgo(0);
  const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const p1 = await (await newContext(browser)).newPage();
  await p1.goto("/");
  await signIn(p1, admin);
  await expect(p1.getByRole("heading", { name: "Meine Vaults" }).or(p1.getByRole("tree"))).toBeVisible();
  await p1.goto("/#/today");
  await expect.poll(() => hashPath(p1)).toBe(`#/vault/${vault}/Kurz/${iso}.md`);
  await expect(p1.locator(".cm-content")).toBeVisible();
  // Back does not return to #/today (which would redirect again).
  await p1.goBack();
  await expect.poll(() => hashPath(p1)).not.toMatch(/^#\/(today|new)$/);
  await p1.goto("/#/new");
  await expect.poll(() => hashPath(p1)).toMatch(new RegExp(`^#/vault/${vault}/Unbenannt( \\d+)?\\.md$`));
  await expect(p1.locator(".inline-title.inline-rename-input")).toBeFocused();
  await p1.context().close();
  expect(await tree()).toContain(`Kurz/${iso}.md`);

  // A reader: "Neue Notiz" says why; "Heutige Notiz" opens the existing one.
  const r = await login(browser, reader);
  await r.goto(`/#/vault/${vault}`);
  await expect(r.getByRole("tree")).toBeVisible();
  await r.waitForTimeout(500);
  await r.goto("/#/new");
  await expect(toast(r, "Keine neue Notiz möglich – in „Paket2183“ hast du nur Lesezugriff.")).toBeVisible();
  await expect.poll(() => hashPath(r)).toBe(`#/vault/${vault}`);
  await r.goto("/#/today");
  await expect.poll(() => hashPath(r)).toBe(`#/vault/${vault}/Kurz/${iso}.md`);
  await r.context().close();

  // Not signed in: the login page, then on to the note.
  const anon = await (await newContext(browser)).newPage();
  await anon.goto("/#/today");
  await signIn(anon, reader);
  await expect.poll(() => hashPath(anon)).toBe(`#/vault/${vault}/Kurz/${iso}.md`);
  await anon.context().close();
});

/* ---------------- Q-180 / Q-189 ---------------- */

test("Q-180/Q-189: a failed store shows „Nicht gespeichert“ (symbol on phones), the note name stays, one notice, the sentence on a click; phones say „Offline“", async ({ browser }) => {
  test.skip(process.getuid?.() === 0, "root writes into read-only folders");
  const msg = "Speichern fehlgeschlagen – die Änderungen sind noch nicht in der Datei";
  const phone = await login(browser, admin, { width: 375, height: 740, touch: true });
  await openNote(page, "Projekte/Plan.md");
  await openNote(phone, "Projekte/Plan.md");
  await closeToasts(page);
  fs.chmodSync(disk("Projekte"), 0o555);
  try {
    for (const p of [page, phone]) {
      await p.locator(".cm-content").click();
      await p.keyboard.press(`${mod}+End`);
      await p.keyboard.type(" x");
    }
    for (const p of [page, phone]) {
      await expect(p.locator(".view-header .save-error-badge")).toHaveAttribute("title", msg);
      await expect(p.locator(".statusbar .save-error-badge")).toContainText("Nicht gespeichert");
      await expect(p.locator(".view-header")).toContainText("Plan");
      await expect(toast(p, msg)).toHaveCount(1);
      await expect(p.locator(".view-header .error-text")).toHaveCount(0);
    }
    await expect(page.locator(".view-header .save-error-badge")).toHaveText("Nicht gespeichert");
    // Phones: the symbol only in the header, the name stays whole.
    await expect(phone.locator(".view-header .save-error-badge span")).toBeHidden();
    expect(await phone.locator(".view-header").evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
    // More typing: still one notice; the sentence again on a click.
    await page.keyboard.type(" y");
    await page.waitForTimeout(1500);
    await expect(toast(page, msg)).toHaveCount(1);
    await closeToasts(page);
    await page.locator(".view-header .save-error-badge").click();
    await expect(toast(page, msg)).toHaveCount(1);
  } finally {
    fs.chmodSync(disk("Projekte"), 0o755);
  }
  await page.locator(".cm-content").click();
  await page.keyboard.press(`${mod}+End`);
  await page.keyboard.type(" z");
  await expect.poll(onDisk("Projekte/Plan.md")).toContain(" z");
  await expect(page.locator(".save-error-badge")).toHaveCount(0);

  // Offline on a phone: the word next to the dot (sockets cut through routing).
  const sockets = new Set<{ close(): Promise<void> }>();
  let cut = false;
  const ctx = phone.context() as BrowserContext;
  await ctx.routeWebSocket(/.*/, (ws) => {
    if (cut) return void ws.close();
    const server = ws.connectToServer();
    const pair = { close: async () => void (await Promise.all([ws.close(), server.close()])) };
    sockets.add(pair);
  });
  await phone.reload();
  await expect(phone.locator(".cm-content")).toBeVisible();
  cut = true;
  await ctx.setOffline(true);
  for (const s of [...sockets]) await s.close().catch(() => {});
  await expect(phone.locator(".statusbar")).toContainText("Offline");
  await ctx.setOffline(false);
  await phone.context().close();
});

/* ---------------- Q-181 / Q-204 ---------------- */

test("Q-181/Q-204: „Alle einklappen“ shows on hover/focus over the name's end without a jump; touch: always shown, long press opens a menu that stays", async ({ browser }) => {
  await page.goto(`/#/vault/${vault}`);
  const header = page.locator(".sidebar-header").first();
  const btn = header.locator(".tree-collapse-all");
  const name = header.locator(".vault-name-text");
  await page.locator('.tree-item[data-path="Projekte"]').click();
  await expect(page.locator('.tree-item[data-path="Projekte"]')).toHaveAttribute("aria-expanded", "true");
  await page.mouse.move(700, 500);
  await expect(btn).toHaveCSS("opacity", "0");
  await expect(btn).toHaveCSS("pointer-events", "none");
  const nameBefore = await name.boundingBox();
  expect(await name.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  await header.hover();
  await expect(btn).toHaveCSS("opacity", "1");
  expect(await name.boundingBox()).toEqual(nameBefore);
  await btn.click();
  await expect(page.locator('.tree-item[aria-expanded="true"]')).toHaveCount(0);
  // Keyboard: after the vault name, visible while focused; the next Tab goes on to "Sortieren nach" (2.19, U-B),
  // then to "Neue Notiz".
  await page.mouse.move(700, 500);
  await header.locator(".vault-name").focus();
  await page.keyboard.press("Tab");
  await expect(btn).toBeFocused();
  await expect(btn).toHaveCSS("opacity", "1");
  await page.keyboard.press("Tab");
  await expect(header.getByRole("button", { name: "Sortieren nach" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(header.getByRole("button", { name: "Neue Notiz" })).toBeFocused();

  // Touch: the button always shows (2.24, variant A of the preview: its place is reserved); a long press on the
  // header opens a menu that stays after letting go.
  const phone = await login(browser, admin, { width: 375, height: 740, touch: true });
  await phone.goto(`/#/vault/${vault}`);
  await showTree(phone);
  const ph = phone.locator(".sidebar-header").first();
  await expect(ph.locator(".tree-collapse-all")).toBeVisible();
  await phone.locator('.tree-item[data-path="Projekte"]').tap();
  await expect(phone.locator('.tree-item[data-path="Projekte"]')).toHaveAttribute("aria-expanded", "true");
  const cdp = await phone.context().newCDPSession(phone);
  const press = async (selector: string) => {
    const box = (await phone.locator(selector).first().boundingBox())!;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 20, y: box.y + box.height / 2 }] });
    await phone.waitForTimeout(800);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await phone.waitForTimeout(400);
  };
  await press(".sidebar-header .vault-name-text");
  const menu = phone.getByRole("menu");
  // 2.19: "Sortieren nach" (submenu) between them; 2.24: "Alle aufklappen" too.
  await expect(menu.getByRole("menuitem")).toHaveText(["Alle einklappen", "Alle aufklappen", /^Sortieren nach/, "Vault-Einstellungen"]);
  await expect(phone.locator(".modal")).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "Alle einklappen" }).tap();
  await expect(phone.locator('.tree-item[aria-expanded="true"]')).toHaveCount(0);
  // A row of the tree likewise: the menu stays, the note is not opened.
  await press('.tree-item[data-path="Start.md"]');
  await expect(phone.getByRole("menu").getByRole("menuitem", { name: "Umbenennen" })).toBeVisible();
  expect(await hashPath(phone)).toBe(`#/vault/${vault}`);
  await phone.context().close();
});

/* ---------------- Q-182 / Q-183 / Q-190 ---------------- */

test("Q-182/Q-183/Q-190: English search examples, version authors and picture navigation", async ({ browser }) => {
  fs.writeFileSync(disk("Verlauf.md"), "# Verlauf\n\nVon aussen.\n");
  await expect.poll(async () => ((await api.get(`/vaults/${vault}/history?path=Verlauf.md`)).versions as { author: string }[]).map((v) => v.author)).toContain("Externe Änderung");
  const en = await login(browser, admin, { en: true });
  await en.goto(`/#/vault/${vault}`);
  await command(en, "Search in vault");
  await expect(en.locator(".palette-hint")).toHaveText(/Narrow down:\s*path:folder\s*file:name\s*-word\s*"exact phrase"\s*tag:project/);
  await en.keyboard.press("Escape");
  await en.goto(`/#/vault/${vault}/Verlauf.md`);
  await expect(en.locator(".cm-content")).toBeVisible();
  await command(en, "Note version history");
  await expect(en.getByRole("listbox", { name: "Versions" }).getByRole("option").first()).toContainText("External change");
  await en.keyboard.press("Escape");
  await en.goto(`/#/vault/${vault}/Bilder.md`);
  await expect(en.locator(".cm-content").or(en.locator(".markdown-body"))).toBeVisible();
  if (await en.locator(".cm-content").isVisible()) await en.getByRole("button", { name: "Reading view" }).click();
  await en.locator(".markdown-body img").first().click();
  await expect(en.getByRole("button", { name: "Previous image" })).toBeVisible();
  await expect(en.getByRole("button", { name: "Next image" })).toBeVisible();
  await en.context().close();
});

/* ---------------- Q-184 ---------------- */

test("Q-184: an invalid name in the inline title gets the red line", async () => {
  await openNote(page, "Bilder.md");
  const title = page.locator(".inline-title").first();
  await title.click();
  await page.keyboard.press(`${mod}+a`);
  await page.keyboard.type("Start");
  await page.keyboard.press("Enter");
  const field = page.locator(".inline-title.inline-rename-input");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  expect(await field.evaluate((e) => getComputedStyle(e).boxShadow)).toMatch(/inset/);
  expect(await field.evaluate((e) => getComputedStyle(e).boxShadow)).not.toBe("none");
  await page.keyboard.press("Escape");
  expect(await tree()).toContain("Bilder.md");
});

/* ---------------- Q-185 / Q-187 ---------------- */

test("Q-185/Q-187: version history and „Gelöschte Dateien“ are listboxes (arrows, Home/End, one tab stop); the bar stays; phones 1:1", async ({ browser }) => {
  // Eleven versions from outside.
  for (let i = 1; i <= 10; i++) {
    fs.writeFileSync(disk("Verlauf.md"), `# Verlauf\n\nVon aussen ${i}.\n`);
    await page.waitForTimeout(1300);
  }
  await expect.poll(async () => ((await api.get(`/vaults/${vault}/history?path=Verlauf.md`)).versions as unknown[]).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(10);
  await openNote(page, "Verlauf.md");
  await command(page, "Versionsverlauf der Notiz");
  const list = page.getByRole("listbox", { name: "Versionen" });
  const opts = list.getByRole("option");
  await expect(opts.first()).toHaveAttribute("aria-selected", "true");
  const n = await opts.count();
  expect(await opts.evaluateAll((o) => o.filter((x) => (x as HTMLElement).tabIndex === 0).length)).toBe(1);
  await opts.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(opts.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(opts.nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(opts.nth(n - 1)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(opts.first()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("radio", { name: "Vorschau" })).toBeFocused();
  // Q-185: the bar stays where it is when switching to "Änderungen".
  const bar = page.locator(".modal .split-toolbar").first();
  await page.waitForTimeout(500); // the dialog's opening animation
  const box = async () => Object.values((await bar.boundingBox())!).map(Math.round);
  const before = await box();
  await page.getByRole("radio", { name: "Änderungen" }).click();
  await expect(page.getByRole("radiogroup", { name: "Vergleichen mit" })).toBeVisible();
  expect(await box()).toEqual(before);
  await page.keyboard.press("Escape");

  // Phone: list and detail share the height, the dialog does not scroll, the bar and "Wiederherstellen" are in view.
  const phone = await login(browser, admin, { width: 375, height: 740, touch: true });
  await phone.goto(`/#/vault/${vault}/Verlauf.md`);
  await expect(phone.locator(".cm-content").or(phone.locator(".markdown-body"))).toBeVisible();
  await command(phone, "Versionsverlauf der Notiz");
  await expect(phone.getByRole("listbox", { name: "Versionen" }).getByRole("option").first()).toBeVisible();
  for (const view of ["Vorschau", "Änderungen"]) {
    await phone.getByRole("radio", { name: view }).click();
    const m = await phone.evaluate(() => {
      const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const body = document.querySelector(".modal .modal-body")!;
      const inView = (s: string) => r(s).top >= body.getBoundingClientRect().top - 1 && r(s).bottom <= body.getBoundingClientRect().bottom + 1;
      return { list: r(".modal .split-list").height, detail: r(".modal .split-detail").height, bodyScrolls: body.scrollHeight > body.clientHeight + 1, bar: inView(".modal .split-toolbar"), restore: inView(".modal .split-toolbar .btn.primary") };
    });
    expect(Math.abs(m.list - m.detail)).toBeLessThanOrEqual(2);
    expect(m.bodyScrolls).toBe(false);
    expect(m.bar && m.restore).toBe(true);
  }
  await phone.keyboard.press("Escape");
  // "Gelöschte Dateien": listbox, the second line names the folder only (the name once).
  await command(phone, "Gelöschte Dateien wiederherstellen");
  const trash = phone.getByRole("listbox", { name: "Gelöschte Dateien" });
  const long = trash.getByRole("option", { name: /Ein sehr langer Notizname/ });
  await expect(long).toBeVisible();
  expect(((await long.innerText()).match(/Ein sehr langer Notizname/g) ?? []).length).toBe(1);
  await expect(long).toContainText("Weg · Papierkorb");
  const tm = await phone.evaluate(() => [".split-list", ".split-detail"].map((s) => document.querySelector(`.modal ${s}`)!.getBoundingClientRect().height));
  expect(Math.abs(tm[0] - tm[1])).toBeLessThanOrEqual(2);
  await trash.getByRole("option").first().focus();
  await phone.keyboard.press("ArrowDown");
  await expect(trash.getByRole("option").nth(1)).toHaveAttribute("aria-selected", "true");
  expect(await trash.getByRole("option").evaluateAll((o) => o.filter((x) => (x as HTMLElement).tabIndex === 0).length)).toBe(1);
  await phone.context().close();
});

/* ---------------- Q-186 ---------------- */

test("Q-186: the faint text of chosen palette rows has at least 4.5:1 (light and dark)", async ({ browser }) => {
  for (const dark of [false, true]) {
    const p = await login(browser, admin, { dark });
    await p.goto(`/#/vault/${vault}`);
    await expect(p.getByRole("tree")).toBeVisible();
    await p.evaluate(CONTRAST_JS);
    for (const [cmd, q] of [["Im Vault suchen", "Apfel"], ["Schnellwechsel: Datei öffnen", "Apfel Notiz"]]) {
      await command(p, cmd);
      const input = p.locator(".modal input").first();
      await expect(input).toBeFocused();
      await expect(input).toHaveValue("");
      await input.fill(q);
      await expect(p.locator(".palette-item.selected")).toBeVisible();
      await expect(p.locator(".palette-item.selected")).toContainText("Projekte");
      await p.waitForTimeout(500); // the dialog's fade-in
      const ratios = await p.evaluate(() =>
        [...document.querySelectorAll(".palette-item.selected *")]
          .filter((e) => e.childElementCount === 0 && e.textContent!.trim())
          .map((e) => [e.textContent!.slice(0, 30), Math.round((window as any).__cr(e) * 100) / 100] as [string, number]),
      );
      expect(ratios.length).toBeGreaterThan(1);
      for (const [text, ratio] of ratios) expect(ratio, `${cmd} ${dark ? "dark" : "light"}: ${text}`).toBeGreaterThanOrEqual(4.5);
      await p.keyboard.press("Escape");
    }
    await p.context().close();
  }
});

/* ---------------- Q-188 ---------------- */

test("Q-188: at most 3 notices (2 on phones), notices with „Rückgängig“ wait and are all seen; touch targets of 32 px and more", async ({ browser }) => {
  for (const [w, max] of [[1280, 3], [375, 2]] as const) {
    for (let i = 1; i <= 5; i++) await mkFile(`Toast/T${i}.md`, `t${i}\n`);
    const p = await login(browser, admin, { width: w, height: w < 768 ? 740 : 800, touch: w < 768 });
    await p.goto(`/#/vault/${vault}`);
    await p.evaluate(() => {
      const seen = new Set<string>();
      (window as any).__seen = seen;
      new MutationObserver(() => document.querySelectorAll(".toast").forEach((t) => seen.add((t as HTMLElement).innerText.split("\n")[0]))).observe(document.body, { subtree: true, childList: true });
    });
    if (w < 768) await showTree(p);
    await p.locator('.tree-item[data-path="Toast"]').click();
    for (let i = 1; i <= 5; i++) {
      await p.locator(`.tree-item[data-path="Toast/T${i}.md"]`).focus();
      await p.keyboard.press("Delete");
      const ok = p.locator(".modal").getByRole("button", { name: /^(Löschen|In den Papierkorb)/ });
      if (await ok.isVisible().catch(() => false)) await ok.click();
      await expect(toast(p, `„T${i}“ gelöscht`).or(p.locator(".toast")).first()).toBeVisible();
    }
    await p.mouse.move(5, 300);
    await expect.poll(() => p.locator(".toast").count()).toBe(max);
    if (w < 768) {
      for (const h of await p.locator(".toast button").evaluateAll((b) => b.map((x) => x.getBoundingClientRect().height))) expect(h).toBeGreaterThanOrEqual(32);
    } else {
      // A notice under the pointer stays.
      const first = p.locator(".toast").first();
      const text = await first.innerText();
      await first.hover();
      await p.waitForTimeout(9000);
      await expect(p.locator(".toast", { hasText: text.split("\n")[0] })).toHaveCount(1);
      await p.mouse.move(5, 300);
    }
    // All five were on screen before running out.
    await expect.poll(() => p.evaluate(() => [...(window as any).__seen].length), { timeout: 60_000 }).toBe(5);
    await p.context().close();
    await api.del(`/vaults/${vault}/files?path=Toast`);
  }
  // Picture view and the search bar of the reading view on a touch screen.
  const phone = await login(browser, admin, { width: 375, height: 740, touch: true });
  await phone.goto(`/#/vault/${vault}/Bilder.md`);
  await expect(phone.locator(".cm-content").or(phone.locator(".markdown-body"))).toBeVisible();
  if (await phone.locator(".cm-content").isVisible()) await phone.getByRole("button", { name: "Leseansicht" }).click();
  await phone.locator(".markdown-body img").first().tap();
  await expect(phone.getByRole("button", { name: "Nächstes Bild" })).toBeVisible();
  for (const h of await phone.locator("[class*=lightbox] button").evaluateAll((b) => b.filter((x) => x.getBoundingClientRect().width > 0).map((x) => x.getBoundingClientRect().height)))
    expect(h).toBeGreaterThanOrEqual(32);
  await phone.context().close();
});

/* ---------------- Q-191 ---------------- */

test("Q-191: resizing a picture (also with an alias) keeps the word count", async () => {
  await api.patch("/auth/me/settings", { wordStats: { statusBar: "words" } });
  await page.reload();
  await openNote(page, "Bilder.md");
  const words = async () => Number((await page.locator(".statusbar").innerText()).match(/(\d+) Wörter/)?.[1]);
  await expect.poll(words).toBeGreaterThan(0);
  const base = "# Bilder\n\nEins ![[wide.png|Alias]] und zwei ![[tall.png]] hier.\n";
  await setDoc(page, base);
  await page.waitForTimeout(600);
  const n = await words();
  for (const t of [base.replace("|Alias]]", "|Alias|223]]"), base.replace("![[tall.png]]", "![[tall.png|100x80]]")]) {
    await setDoc(page, t);
    await page.waitForTimeout(600);
    expect(await words()).toBe(n);
  }
  // A real drag on the handle.
  await setDoc(page, base);
  await page.locator(".inline-title").first().click();
  await page.locator(".cm-content img:not(.cm-widgetBuffer)").first().hover();
  const handle = page.locator(".cm-content .cm-image-resize").filter({ visible: true }).first();
  await expect(handle).toBeVisible();
  const box = (await handle.boundingBox())!;
  {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 30, box.y + 4, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => doc(page)).toMatch(/!\[\[wide\.png\|Alias\|\d+\]\]/);
    await page.waitForTimeout(600);
    expect(await words()).toBe(n);
  }
});

/* ---------------- Q-203 / Q-206 ---------------- */

test("Q-203/Q-206: a chip with a long value grows with its text; the right sidebar follows typing", async ({ browser }) => {
  for (const o of [{}, { width: 375, height: 740, touch: true }] as Opts[]) {
    const p = await login(browser, admin, o);
    await p.goto(`/#/vault/${vault}/Chips.md`);
    const chip = p.locator(".chip", { hasText: "Ein außerordentlich langer" });
    await expect(chip).toBeVisible();
    const m = await chip.evaluate((e) => ({ h: e.getBoundingClientRect().height, sh: e.scrollHeight, ch: e.clientHeight, label: e.querySelector(".chip-label")!.getBoundingClientRect().height }));
    expect(m.h).toBeGreaterThan(30);
    expect(m.sh).toBeLessThanOrEqual(m.ch + 1);
    expect(m.label).toBeLessThanOrEqual(m.h + 1);
    await p.context().close();
  }
  await openNote(page, "Chips.md");
  const side = page.locator("aside.sidebar.right");
  if (!(await side.isVisible())) await page.getByRole("button", { name: "Seitenleiste rechts" }).click();
  await expect(side).toContainText("Tags dieser Notiz");
  await page.locator(".cm-content").click();
  await page.keyboard.press(`${mod}+End`);
  await page.keyboard.type("\n## Neuer Abschnitt\n\nmit #neutag drin\n");
  await expect(side).toContainText("Neuer Abschnitt");
  await expect(side).toContainText("#neutag");
});
