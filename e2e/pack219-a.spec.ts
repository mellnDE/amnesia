import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.19, tester T6-A: the Obsidian features of 2.19 in their core flows. Page preview (reading view, editor with
 * Ctrl/Cmd, setting off), embeds in live preview (note/heading/block, in list items, cycles, locked, live update),
 * PDF/audio/video, folding callouts, %%comments%%, reference links, footnotes; KaTeX/Mermaid and the HTML export;
 * link suggestions (`[[Ziel#`, `[[Ziel^` gives a `^id`, `[[#`, aliases) and links in properties; right panel (local
 * graph, similar notes, unlinked mentions); task overview; bookmarks; multiple selection, sort order, random note,
 * tabs (drag, pin) and the long press on phones; the notice on invalid file names and `-c#`.
 * Uses the shared admin: the personal settings it changes are set back at the end, its vault is deleted.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const mod = process.platform === "darwin" ? "Meta" : "Control";
/** Test password of the protection made here (local E2E server only). */
const SECRET = "t6a-lock-test-pass";
let page: Page;
let vault = "";
let vaultDir = "";

const api = {
  get: async (url: string, p = page) => (await p.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}, p = page) => (await p.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: (url: string, data: unknown, p = page) => p.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown, p = page) => p.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string, p = page) => p.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
const mkFile = (p: string, content = "") => api.post(`/vaults/${vault}/files`, { path: p, type: "file", content });
const read = async (p: string) => (await api.get(`/vaults/${vault}/content?path=${encodeURIComponent(p)}`)).content as string;
const tree = async () => ((await api.get(`/vaults/${vault}/tree`)).entries as { path: string }[]).map((e) => e.path);
const bookmarks = async () => (await api.get(`/vaults/${vault}/bookmarks`)).items as { type: string; path?: string; subpath?: string; title?: string; items?: { path: string }[] }[];
const editor = (data: Record<string, unknown>, p = page) => api.patch("/auth/me/settings", { editor: data }, p);

function findVaultDir(id: string): string {
  const tmp = os.tmpdir();
  const found = fs
    .readdirSync(tmp)
    .filter((d) => d.startsWith("vault-e2e-"))
    .map((d) => path.join(tmp, d, "vaults", id))
    .filter((d) => fs.existsSync(d));
  if (!found.length) throw new Error(`vault folder of ${id} not found in ${tmp}`);
  return found[0];
}

type Opts = { width?: number; height?: number; touch?: boolean };
async function login(browser: Browser, o: Opts = {}) {
  const ctx = await browser.newContext({
    viewport: { width: o.width ?? 1280, height: o.height ?? 800 },
    locale: "de-DE",
    hasTouch: !!o.touch,
    isMobile: !!o.touch,
    acceptDownloads: true,
  });
  const p = await ctx.newPage();
  await p.goto("/");
  await p.getByLabel(/^(Benutzername|Username)$/).fill(admin.username);
  await p.getByLabel(/^(Passwort|Password)$/).fill(admin.password);
  await p.getByRole("button", { name: /^(Anmelden|Sign in)$/ }).click();
  await expect(p.getByRole("heading", { name: /^(Meine Vaults|My vaults)$/ }).or(p.getByRole("tree"))).toBeVisible();
  return p;
}

const view = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    return (el?.cmTile ?? el?.cmView)?.view;
  });
const doc = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    return ((el?.cmTile ?? el?.cmView)?.view?.state.doc.toString() ?? "") as string;
  });
/** Puts the cursor at `offset` (negative: from the end) and focuses the editor. */
const cursorAt = (p: Page, offset: number) =>
  p.evaluate((offset) => {
    const el = document.querySelector(".cm-content") as any;
    const v = (el.cmTile ?? el.cmView).view;
    const at = offset < 0 ? v.state.doc.length + offset + 1 : offset;
    v.dispatch({ selection: { anchor: at } });
    v.focus();
  }, offset);
/** Scrolls the editor so that `text` is in the middle (CodeMirror only draws lines near the viewport). */
const scrollToText = (p: Page, text: string) =>
  p.evaluate((text) => {
    const el = document.querySelector(".cm-content") as any;
    const v = (el.cmTile ?? el.cmView).view;
    const at = v.state.doc.toString().indexOf(text);
    v.dispatch({ effects: v.constructor.scrollIntoView(at, { y: "center" }) });
  }, text);
const cursorLine = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    const v = (el.cmTile ?? el.cmView).view;
    return v.state.doc.lineAt(v.state.selection.main.head).text as string;
  });

/** Opens a note in the editor (live preview). */
async function openNote(p: Page, file: string) {
  await p.goto(`/#/vault/${vault}/${encodeURIComponent(file)}`);
  await expect(p.locator(".cm-content").or(p.locator(".reading-view"))).toBeVisible();
  if (await p.locator(".reading-view").isVisible()) await p.getByRole("button", { name: /^(Bearbeiten|Edit)/ }).first().click();
  await expect(p.locator(".cm-content")).toBeVisible();
}
async function openReading(p: Page, file: string) {
  await p.goto(`/#/vault/${vault}/${encodeURIComponent(file)}`);
  await expect(p.locator(".cm-content").or(p.locator(".reading-view"))).toBeVisible();
  if (!(await p.locator(".reading-view").isVisible())) await p.getByRole("button", { name: /^Leseansicht/ }).first().click();
  await expect(p.locator(".reading-view")).toBeVisible();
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
/** Rests the mouse on an element until the preview window shows `text`. */
async function hoverUntil(p: Page, target: () => ReturnType<Page["locator"]>, text: string, hold?: string) {
  await expect(async () => {
    await p.mouse.move(5, 790);
    await p.waitForTimeout(350);
    const box = (await target().boundingBox())!;
    if (hold) await p.keyboard.down(hold);
    for (let i = 0; i < 4; i++) await p.mouse.move(box.x + 3 + i, box.y + box.height / 2);
    try {
      await expect(p.locator(".page-preview")).toContainText(text, { timeout: 2500 });
    } finally {
      if (hold) await p.keyboard.up(hold);
    }
  }).toPass({ timeout: 20_000 });
}
async function away(p: Page) {
  await p.keyboard.press("Escape");
  await p.mouse.move(5, 790);
  await expect(p.locator(".page-preview")).toHaveCount(0);
}
const suggestions = (p: Page) => p.locator(".cm-tooltip-autocomplete li");
const ti = (p: Page, name: string) => p.getByRole("treeitem", { name, exact: true });
/** Opens a folder of the tree unless it is open already. */
async function expand(p: Page, name: string) {
  const row = ti(p, name);
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
}
const tabs = (p: Page) => p.locator(".tabbar").getByRole("tab");
/** A long press by touch (CDP), as a finger would. */
async function longPress(p: Page, x: number, y: number) {
  const cdp = await p.context().newCDPSession(p);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await p.waitForTimeout(800);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

/** A one-page PDF ("PDF Testseite"). */
function pdf(): Buffer {
  const stream = "BT /F1 24 Tf 40 100 Td (PDF Testseite) Tj ET";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("")}`;
  out += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
/** A short silent WAV (8 kHz, 0.2 s). */
function wav(): Buffer {
  const n = 1600;
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(16000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * 2, 40);
  return b;
}
const upload = (p: string, data: Buffer) =>
  page.request.put(`/api/v1/vaults/${vault}/raw?path=${encodeURIComponent(p)}&overwrite=true`, {
    headers: { ...CSRF, "Content-Type": "application/octet-stream" },
    data,
  });

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired) await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  vault = (await api.post("/vaults", { name: "T6A Obsidian 2.19" })).vault.id;
  vaultDir = findVaultDir(vault);
  await editor({ pagePreview: true, mode: "live", defaultView: "edit" });
  const filler = "Füller.\n\n".repeat(40);
  const notes: Record<string, string> = {
    "Start.md":
      "# Start\n\nSiehe [[Ziel]] und [[Ziel#Abschnitt Zwei]] und [[Ziel#^blk1]].\n\n![[Ziel]]\n\n- Punkt mit Einbettung\n  - ![[Ziel#Abschnitt Zwei]]\n\n![[Ziel#^blk1]]\n\n" +
      "%%GEHEIMER-KOMMENTAR%%\n\nText mit Kommentar %%INLINE-WEG%% sichtbar.\n\n> [!note]- Einklappbar\n> CALLOUT-INHALT\n\nReferenz [Beispiel][ref1] hier.\n\n[ref1]: https://example.com\n\nFußnote hier[^1].\n\n" +
      filler +
      "[^1]: FUSSNOTE-UNTEN\n",
    "Ziel.md":
      "---\naliases: [Alias Name]\nverwandt: \"[[Start]]\"\n---\n# Ziel\n\nEinleitung vom Ziel.\n\n## Abschnitt Eins\n\nInhalt eins.\n\n## Abschnitt Zwei\n\nInhalt zwei.\n\nEin Block mit ID. ^blk1\n\nNoch ein Absatz ohne ID.\n",
    "Zyklus A.md": "# A\n\n![[Zyklus B]]\n",
    "Zyklus B.md": "# B\n\n![[Zyklus A]]\n",
    "Geheim.md": "GEHEIM-INHALT darf nie erscheinen\n",
    "Einbetter.md": "# Einbetter\n\n![[Geheim]]\n",
    "Medien.md": "# Medien\n\n![[test.pdf]]\n\n![[ton.wav]]\n",
    "Mathe.md":
      "# Mathe\n\nInline $a^2+b^2=c^2$ und Geld: kostet $5 und $10 heute.\n\n$$\n\\int_0^1 x\\,dx = \\frac12\n$$\n\n> [!info] Titel mit $\\alpha$\n> Inhalt\n\n==markiert $x_1$==\n\n| A | B |\n|---|---|\n| $\\beta$ | 2 |\n\n```mermaid\ngraph TD\n  A-->B\n```\n",
    "Links.md": "# Links\n\n## Eigene Überschrift\n\nText.\n",
    "Weiter.md": "Zwei Schritte weg: [[Start]].\n",
    "Erwähnung.md": "# Erwähnung\n\nHier steht Ziel als Wort und nochmal Ziel.\n",
    "Zweite.md": "Noch ein ziel klein, und `Ziel` im Code.\n",
    "Aufgaben.md": "# Aufgaben\n\n- [ ] Offene Aufgabe eins 📅 2030-11-01\n- [x] Erledigte Aufgabe\n- [ ] Zweite offene Aufgabe 📅 2030-10-30\n- [ ] Ohne Datum\n",
    "Multi/M1.md": "# M1\n",
    "Multi/M2.md": "# M2\n",
    "Multi/M3.md": "# M3\n",
    "Garten CS.md": "Garten mit c# Code.\n",
    "Garten Plain.md": "Garten ohne Sprache.\n",
  };
  for (const [p, content] of Object.entries(notes)) await mkFile(p, content);
  await api.post(`/vaults/${vault}/files`, { path: "Ablage", type: "folder" });
  expect((await upload("Anhang/test.pdf", pdf())).ok()).toBe(true);
  expect((await upload("Anhang/ton.wav", wav())).ok()).toBe(true);
  const r = await page.request.post(`/api/v1/vaults/${vault}/protections`, { headers: CSRF, data: { path: "Geheim.md", password: SECRET, lockRead: true } });
  expect(r.ok()).toBe(true);
});

test.afterAll(async () => {
  if (!page || !vault) return;
  await editor({ pagePreview: true, mode: "live", defaultView: "edit" });
  await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.includes("treeSort")) localStorage.removeItem(k);
  });
  await api.del(`/vaults/${vault}`);
});

test("page preview: reading view on hover (section, block), editor only with Ctrl/Cmd, off in the settings", async () => {
  await openReading(page, "Start.md");
  const link = (text: string) => () => page.locator(".reading-view a.internal-link", { hasText: text }).first();
  await hoverUntil(page, link("Abschnitt Zwei"), "Inhalt zwei.");
  await expect(page.locator(".page-preview")).toContainText("Ziel › Abschnitt Zwei");
  await expect(page.locator(".page-preview")).not.toContainText("Einleitung vom Ziel.");
  await away(page);
  await hoverUntil(page, link("^blk1"), "Ein Block mit ID.");
  await expect(page.locator(".page-preview")).not.toContainText("Inhalt zwei.");
  await away(page);

  // Editor: a plain hover shows nothing, with Ctrl/Cmd the window comes.
  await openNote(page, "Start.md");
  const edLink = () => page.locator(".cm-line", { hasText: "Siehe" }).locator("span", { hasText: /^Ziel$/ }).first();
  const box = (await edLink().boundingBox())!;
  for (let i = 0; i < 4; i++) await page.mouse.move(box.x + 3 + i, box.y + box.height / 2);
  await page.waitForTimeout(800);
  await expect(page.locator(".page-preview")).toHaveCount(0);
  await hoverUntil(page, edLink, "Einleitung vom Ziel.", mod);
  await away(page);

  // Off: no window in the reading view.
  await editor({ pagePreview: false });
  await page.reload();
  await openReading(page, "Start.md");
  const b2 = (await link("Abschnitt Zwei")().boundingBox())!;
  for (let i = 0; i < 4; i++) await page.mouse.move(b2.x + 3 + i, b2.y + b2.height / 2);
  await page.waitForTimeout(1000);
  await expect(page.locator(".page-preview")).toHaveCount(0);
  await editor({ pagePreview: true });
  await page.reload();
});

test("live preview: note, heading and block embeds (also in a list item), cycle, locked note, live update", async ({ browser }) => {
  await openNote(page, "Start.md");
  const embeds = page.locator(".cm-note-embed");
  await expect(embeds).toHaveCount(3);
  await expect(embeds.nth(0)).toContainText("Einleitung vom Ziel.");
  await expect(embeds.nth(1)).toContainText("Inhalt zwei.");
  await expect(embeds.nth(1)).not.toContainText("Einleitung vom Ziel.");
  await expect(embeds.nth(2)).toHaveText(/Ein Block mit ID\./);
  await expect(embeds.nth(2)).not.toContainText("^blk1");
  // The embed in the list item stands inside the list (indented: its left border lies further right).
  const left = async (i: number) => (await embeds.nth(i).locator(".embed-note").boundingBox())!.x;
  expect(await left(1)).toBeGreaterThan((await left(0)) + 10);

  // A change of the embedded note shows without reloading (another session edits it).
  const other = await login(browser);
  await openNote(other, "Ziel.md");
  await other.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    const v = (el.cmTile ?? el.cmView).view;
    const i = v.state.doc.toString().indexOf("Inhalt eins.");
    v.dispatch({ changes: { from: i, to: i + "Inhalt eins.".length, insert: "Inhalt eins GEÄNDERT." } });
  });
  await expect(embeds.nth(0)).toContainText("Inhalt eins GEÄNDERT.", { timeout: 15_000 });
  await other.context().close();

  // Cycle: A embeds B embeds A – the inner one is a link only.
  await openNote(page, "Zyklus A.md");
  await expect(page.locator(".cm-note-embed")).toHaveCount(1);
  await expect(page.locator(".cm-note-embed")).toContainText("B");
  await expect(page.locator(".cm-note-embed .cm-note-embed")).toHaveCount(0);

  // Read-locked: only the notice, the text never reaches the page.
  await openNote(page, "Einbetter.md");
  await expect(page.locator(".cm-note-embed")).toContainText("kennwortgeschützt");
  expect(await page.content()).not.toContain("GEHEIM-INHALT");
});

test("live preview: PDF and audio embedded, callout folds, comments hidden, reference link, footnote jumps", async () => {
  await openNote(page, "Medien.md");
  const frame = page.locator(".cm-content iframe").first();
  await expect(frame).toBeVisible();
  expect(await frame.getAttribute("src")).toContain("raw?path=Anhang%2Ftest.pdf");
  expect(await frame.getAttribute("sandbox")).toBeNull();
  expect((await frame.boundingBox())!.height).toBeGreaterThan(200);
  const audio = page.locator(".cm-content audio").first();
  await expect(audio).toBeAttached();
  await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => a.readyState)).toBeGreaterThan(0);

  await openNote(page, "Start.md");
  // %%comments%%: hidden until the cursor is inside.
  await scrollToText(page, "Text mit Kommentar");
  const commentLine = page.locator(".cm-line", { hasText: "Text mit Kommentar" });
  await expect(commentLine).toBeVisible();
  await expect(commentLine).not.toContainText("INLINE-WEG");
  await expect(page.locator(".cm-content")).not.toContainText("GEHEIMER-KOMMENTAR");
  await expect(page.locator(".cm-line", { hasText: "Fußnote hier" })).toBeVisible();
  const text = await doc(page);
  await cursorAt(page, text.indexOf("INLINE-WEG") + 2);
  await expect(commentLine).toContainText("%%INLINE-WEG%%");
  // Callout "-": folded, the chevron opens and closes it without touching the text.
  const fold = page.locator(".cm-callout-fold").first();
  await fold.scrollIntoViewIfNeeded();
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".cm-line", { hasText: "CALLOUT-INHALT" })).toHaveCount(0);
  await fold.click();
  await expect(page.locator(".cm-line", { hasText: "CALLOUT-INHALT" })).toBeVisible();
  await fold.click();
  await expect(page.locator(".cm-line", { hasText: "CALLOUT-INHALT" })).toHaveCount(0);
  expect(await doc(page)).toContain("> [!note]- Einklappbar");
  // Reference link: rendered as a link with its target.
  await expect(page.locator(".cm-md-link", { hasText: "Beispiel" })).toHaveAttribute("data-url", "https://example.com");

  // Reading view: comments gone, the footnote link scrolls to the footnote.
  await openReading(page, "Start.md");
  await expect(page.locator(".reading-view")).not.toContainText("INLINE-WEG");
  await expect(page.locator(".reading-view")).not.toContainText("GEHEIMER-KOMMENTAR");
  const note = page.locator(".reading-view li", { hasText: "FUSSNOTE-UNTEN" });
  await expect(note).not.toBeInViewport();
  await page.locator(".reading-view sup a").first().click();
  await expect(note).toBeInViewport();
});

test("math and Mermaid: live preview and reading view, money stays text, HTML export with formulas", async () => {
  await openNote(page, "Mathe.md");
  const cm = page.locator(".cm-content");
  await expect(cm.locator(".katex-display")).toHaveCount(1);
  await expect(cm.locator(".cm-callout .katex")).toHaveCount(1);
  await expect(cm.locator(".katex")).toHaveCount(5);
  await expect(cm.locator("svg[id*=mermaid], .cm-mermaid svg, .mermaid svg").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".cm-line", { hasText: "Geld" })).toContainText("kostet $5 und $10 heute.");

  await openReading(page, "Mathe.md");
  const rv = page.locator(".reading-view");
  await expect(rv.locator(".katex")).toHaveCount(5);
  await expect(rv.locator("table .katex")).toHaveCount(1);
  await expect(rv.locator("mark .katex")).toHaveCount(1);
  await expect(rv.locator("svg").first()).toBeVisible({ timeout: 15_000 });
  await expect(rv).toContainText("kostet $5 und $10 heute.");

  await page.getByRole("button", { name: "Weitere Aktionen" }).click();
  await page.getByRole("menuitem", { name: /^Exportieren/ }).click();
  const dialog = page.getByRole("dialog", { name: /Exportieren/ });
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Herunterladen" }).nth(1).click();
  const file = await (await download).path();
  const html = fs.readFileSync(file!, "utf8");
  expect(html.match(/class="katex"/g)?.length).toBe(5);
  expect(html).toContain("woff2");
  expect(html).toContain("graph TD");
  expect(html).toContain("kostet $5 und $10 heute.");
  await page.keyboard.press("Escape");
});

test("link suggestions: [[Ziel#, [[Ziel^ gives a ^id, [[#, aliases; links in properties open", async () => {
  await openNote(page, "Links.md");
  await cursorAt(page, -1);
  await page.keyboard.press("Enter");
  await page.keyboard.type("[[Ziel#");
  await expect(suggestions(page).filter({ hasText: "Abschnitt Eins" })).toBeVisible();
  await page.keyboard.type("Zwei");
  await expect(suggestions(page)).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect.poll(() => doc(page)).toContain("[[Ziel#Abschnitt Zwei]]");

  await cursorAt(page, -1);
  await page.keyboard.press("Enter");
  await page.keyboard.type("[[Ziel^");
  await expect(suggestions(page).filter({ hasText: "^blk1" })).toBeVisible();
  await page.keyboard.type("ohne");
  await expect(suggestions(page)).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect.poll(() => doc(page)).toMatch(/\[\[Ziel#\^[a-z0-9]{6}\]\]/);
  const id = (await doc(page)).match(/\[\[Ziel#\^([a-z0-9]{6})\]\]/)![1];
  await expect.poll(() => read("Ziel.md")).toContain(`Noch ein Absatz ohne ID. ^${id}`);

  await cursorAt(page, -1);
  await page.keyboard.press("Enter");
  await page.keyboard.type("[[#");
  await expect(suggestions(page).filter({ hasText: "Eigene Überschrift" })).toBeVisible();
  await page.keyboard.press("Escape");
  await cursorAt(page, -1);
  await page.keyboard.press("Enter");
  await page.keyboard.type("[[Alias");
  // B-10: Enter as soon as the alias shows takes it (no settling) – also the first time after loading the page. After
  // Enter nothing is typed: a held-back Enter in a link target settles before the next key (see DEVELOPMENT).
  const aliasLinks = async () => (await doc(page)).split("[[Ziel|Alias Name]]").length - 1;
  for (let i = 1; i <= 3; i++) {
    if (i > 1) {
      await page.reload();
      await openNote(page, "Links.md");
      await cursorAt(page, -1);
      await page.keyboard.press("Enter");
      await page.keyboard.type("[[Alias");
    }
    await expect(suggestions(page).filter({ hasText: "Alias Name" })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect.poll(aliasLinks).toBe(i);
    expect(await cursorLine(page)).toBe("[[Ziel|Alias Name]]");
    await expect.poll(async () => (await read("Links.md")).split("[[Ziel|Alias Name]]").length - 1).toBe(i);
  }

  await openNote(page, "Ziel.md");
  await page.locator(".properties").getByText("Start", { exact: true }).click();
  await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash))).toContain("/Start.md");
});

test("local graph (2.20: graph view tab) with depth and live updates, similar notes notice, unlinked mentions with link, undo and link all", async () => {
  // No waiting for the index: Links.md got its link in the test before, the graph follows changes elsewhere (B-5).
  await openNote(page, "Ziel.md");
  // 2.20: no local graph in the right panel; the graph view in the mode "Lokal" follows the note opened last.
  await expect(page.getByRole("tab", { name: "Lokaler Graph" })).toHaveCount(0);
  await page.locator(".ribbon").getByRole("button", { name: "Graph-Ansicht" }).click();
  const stage = page.locator(".gv-stage");
  await expect(stage.locator("canvas")).toBeVisible();
  await stage.getByRole("radio", { name: "Lokal" }).click();
  const count = stage.locator(".gv-count");
  await expect(count).toHaveText(/^\d+ Notizen · \d+ Verbindungen$/);
  // Depth 1: Ziel, Start, Links (linked in the test before); depth 2 adds Weiter (links Start).
  await expect(count).toHaveText(/^3 Notizen/);
  await stage.getByRole("radio", { name: "2" }).click();
  await expect(stage.getByRole("radio", { name: "2" })).toHaveAttribute("aria-checked", "true");
  await expect(count).toHaveText(/^4 Notizen/);
  await stage.getByRole("radio", { name: "1" }).click();
  await expect(count).toHaveText(/^3 Notizen/);
  // B-5: another note gains (and loses) a link to the note – the graph follows.
  await mkFile("Live.md", "Neu verlinkt: [[Ziel]]\n");
  await expect(count).toHaveText(/^4 Notizen/);
  expect((await api.put(`/vaults/${vault}/content?path=Live.md`, { content: "Kein Link mehr.\n" })).ok()).toBe(true);
  await expect(count).toHaveText(/^3 Notizen/);
  await stage.getByRole("radio", { name: "Global" }).click();
  // The backlinks in "Details" too, without switching notes.
  await openNote(page, "Ziel.md");
  const panel = page.locator("#right-tabpanel");
  const hash = () => page.evaluate(() => location.hash);
  const at = await hash();
  await page.getByRole("tab", { name: "Details" }).click();
  const backlink = (title: string) => panel.locator(".backlink .panel-link", { hasText: new RegExp(`^${title}\\d*$`) });
  await expect(backlink("Start")).toBeVisible();
  await expect(backlink("Live")).toHaveCount(0);
  expect((await api.put(`/vaults/${vault}/content?path=Live.md`, { content: "Wieder [[Ziel]].\n" })).ok()).toBe(true);
  await expect(backlink("Live")).toBeVisible();
  expect((await api.del(`/vaults/${vault}/files?path=Live.md`)).ok()).toBe(true);
  await expect(backlink("Live")).toHaveCount(0);
  expect(await hash()).toBe(at);
  await page.getByRole("tab", { name: "Ähnliche Notizen" }).click();
  await expect(panel).toContainText("nicht eingeschaltet");

  await page.getByRole("tab", { name: "Details" }).click();
  await page.getByRole("button", { name: "Unverlinkte Erwähnungen" }).click();
  const one = page.getByRole("button", { name: "„Ziel“ in „Erwähnung“ verlinken" }).first();
  await expect(one).toBeVisible();
  // B-2: the header stays one line, left-aligned and uncut at 1280 px; "Alle verlinken" stands in a row of its own.
  const head = page.locator(".unlinked-mentions h4");
  const label = head.locator(".sec-label");
  await expect(label).toHaveText("Unverlinkte Erwähnungen (2)");
  await expect(head.getByRole("button", { name: "Alle verlinken" })).toHaveCount(0);
  await expect(page.locator(".unlinked-mentions .mentions-actions").getByRole("button", { name: "Alle verlinken" })).toBeVisible();
  const geo = await label.evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    const lines = new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size;
    const h4 = el.closest("h4")!.getBoundingClientRect();
    return { lines, cut: el.scrollWidth > el.clientWidth, left: el.getBoundingClientRect().left - h4.left, h4: h4.height, line: el.getBoundingClientRect().height };
  });
  expect(geo).toMatchObject({ lines: 1, cut: false });
  expect(geo.left).toBeLessThan(40);
  expect(geo.h4).toBeLessThan(geo.line * 2);
  // In "Zweite" only the lower-case word counts, not `Ziel` in code.
  await expect(page.getByRole("button", { name: /in „Zweite“ verlinken$/ })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "„ziel“ in „Zweite“ verlinken", exact: true })).toHaveCount(1);
  await one.click();
  await expect.poll(() => read("Erwähnung.md")).toContain("Hier steht [[Ziel]] als Wort und nochmal Ziel.");
  await page.locator(".toast").getByRole("button", { name: "Rückgängig" }).click();
  await expect.poll(() => read("Erwähnung.md")).toContain("Hier steht Ziel als Wort und nochmal Ziel.");

  await page.getByRole("button", { name: "Alle verlinken" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Alle verlinken" }).click();
  await expect.poll(() => read("Erwähnung.md")).toContain("Hier steht [[Ziel]] als Wort und nochmal [[Ziel]].");
  await expect.poll(() => read("Zweite.md")).toBe("Noch ein [[Ziel|ziel]] klein, und `Ziel` im Code.\n");
  await page.locator(".toast").getByRole("button", { name: "Rückgängig" }).click();
  await expect.poll(() => read("Zweite.md")).toBe("Noch ein ziel klein, und `Ziel` im Code.\n");
});

test("task overview: tab, filters, by date, check and uncheck, jump to the line; 375 px", async ({ browser }) => {
  await openNote(page, "Start.md");
  await command(page, "Aufgaben anzeigen");
  await expect(page.locator(".tabbar").getByRole("tab", { selected: true })).toContainText("Aufgaben");
  const tv = page.locator(".tasks-view");
  await expect(tv.getByRole("radio", { name: /^Offen 3/ })).toHaveAttribute("aria-checked", "true");
  await expect(tv.getByRole("radio", { name: /^Erledigt 1/ })).toBeVisible();
  await expect(tv).toContainText("1 gesperrter Bereich");
  await expect(tv.locator(".task-row")).toHaveCount(3);

  await tv.getByRole("radio", { name: "nach Datum" }).click();
  await expect(tv.getByRole("radio", { name: "nach Datum" })).toHaveAttribute("aria-checked", "true");
  await expect(tv.locator(".task-row .task-text")).toHaveText(["Zweite offene Aufgabe", "Offene Aufgabe eins", "Ohne Datum"]);
  await tv.getByRole("radio", { name: "nach Notiz" }).click();
  await expect(tv.locator(".task-row .task-text")).toHaveText(["Offene Aufgabe eins", "Zweite offene Aufgabe", "Ohne Datum"]);

  await tv.locator(".task-row", { hasText: "Zweite offene" }).getByRole("checkbox").click();
  await expect.poll(() => read("Aufgaben.md")).toContain("- [x] Zweite offene Aufgabe");
  await expect(tv.getByRole("radio", { name: /^Erledigt 2/ })).toBeVisible();
  await tv.getByRole("radio", { name: /^Erledigt/ }).click();
  // At once, not only when the index follows (B-3).
  await expect(tv.locator(".task-row", { hasText: "Zweite offene" })).toBeVisible({ timeout: 2000 });
  await expect(tv.getByRole("radio", { name: /^Erledigt 2/ })).toBeVisible();
  await tv.locator(".task-row", { hasText: "Zweite offene" }).getByRole("checkbox").click();
  await expect.poll(() => read("Aufgaben.md")).toContain("- [ ] Zweite offene Aufgabe");
  await tv.getByRole("radio", { name: /^Offen/ }).click();

  await tv.locator(".task-row", { hasText: "Ohne Datum" }).locator(".task-text").click();
  await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash))).toContain("/Aufgaben.md");
  await expect.poll(() => cursorLine(page)).toBe("- [ ] Ohne Datum");

  const phone = await login(browser, { width: 375, height: 760, touch: true });
  await phone.goto(`/#/vault/${vault}/:tasks`);
  await expect(phone.locator(".tasks-view .task-row")).toHaveCount(3);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await phone.context().close();
});

test("bookmarks: shortcut, heading and block, group, drag into it, renaming the file follows", async () => {
  await openNote(page, "Ziel.md");
  await page.locator(".cm-content").click();
  await page.keyboard.press(`${mod}+Shift+d`);
  await expect.poll(async () => (await bookmarks()).map((b) => b.path)).toEqual(["Ziel.md"]);
  await page.locator(".cm-line", { hasText: "Abschnitt Zwei" }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Überschrift als Lesezeichen" }).click();
  await page.locator(".cm-line", { hasText: "Ein Block mit ID" }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Block als Lesezeichen" }).click();
  await expect.poll(async () => (await bookmarks()).map((b) => b.subpath ?? "")).toEqual(["", "#Abschnitt Zwei", "#^blk1"]);
  await ti(page, "Mathe").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Lesezeichen setzen" }).click();
  await expect.poll(async () => (await bookmarks()).length).toBe(4);

  await page.getByRole("tab", { name: "Lesezeichen" }).click();
  const items = page.locator(".bm-item");
  await expect(items).toHaveCount(4);
  await expect(items.nth(1)).toContainText("Ziel › Abschnitt Zwei");
  await page.getByRole("button", { name: "Neue Gruppe" }).click();
  await page.getByRole("dialog").getByLabel("Name").fill("Gruppe Eins");
  await page.getByRole("dialog").getByRole("button", { name: "Erstellen" }).click();
  await expect(page.locator(".bm-item", { hasText: "Gruppe Eins" })).toBeVisible();
  await page.locator(".bm-item", { hasText: /^Mathe$/ }).dragTo(page.locator(".bm-item", { hasText: "Gruppe Eins" }), { targetPosition: { x: 40, y: 12 } });
  await expect.poll(async () => (await bookmarks()).find((b) => b.type === "group")?.items?.map((i) => i.path)).toEqual(["Mathe.md"]);

  // Opening the heading bookmark puts the cursor on the heading.
  await openNote(page, "Start.md");
  await page.locator(".bm-item", { hasText: "Ziel › Abschnitt Zwei" }).click();
  await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash))).toContain("/Ziel.md");
  await expect.poll(() => cursorLine(page)).toBe("## Abschnitt Zwei");

  expect((await api.patch(`/vaults/${vault}/files`, { from: "Mathe.md", to: "Mathematik.md" })).ok()).toBe(true);
  await expect.poll(async () => (await bookmarks()).find((b) => b.type === "group")?.items?.map((i) => i.path)).toEqual(["Mathematik.md"]);
  await expect(page.locator(".bm-item", { hasText: "Mathematik" })).toBeVisible();
  await page.getByRole("tab", { name: "Dateien" }).click();
});

test("file tree: Alt-click and Shift selection, move, delete with one undo, sort order, random note", async () => {
  await openNote(page, "Start.md");
  await expand(page, "Multi");
  await ti(page, "M1").click({ modifiers: ["Alt"] });
  await ti(page, "M2").click({ modifiers: ["Alt"] });
  // Alt-click selects without opening.
  expect(await page.evaluate(() => decodeURIComponent(location.hash))).toContain("/Start.md");
  await expect(page.locator("[role=treeitem][aria-selected=true]")).toHaveCount(2);
  await ti(page, "M3").click({ modifiers: ["Shift"] });
  await expect(page.locator("[role=treeitem][aria-selected=true]")).toHaveText(["M2", "M3"]);
  await expect(page.locator(".tree-selection-count")).toHaveText("2 ausgewählt");

  // Drag the selection onto a folder: both move.
  await ti(page, "M3").dragTo(ti(page, "Ablage"));
  await expect.poll(async () => (await tree()).filter((p) => /M\d/.test(p)).sort()).toEqual(["Ablage/M2.md", "Ablage/M3.md", "Multi/M1.md"]);

  // Delete two at once, one "Rückgängig" brings both back.
  await expand(page, "Ablage");
  await ti(page, "M2").click({ modifiers: ["Alt"] });
  await ti(page, "M3").click({ modifiers: ["Alt"] });
  await ti(page, "M3").click({ button: "right" });
  await page.getByRole("menuitem", { name: "2 Elemente löschen" }).click();
  await page.getByRole("dialog", { name: "2 Elemente löschen?" }).getByRole("button", { name: "Löschen" }).click();
  await expect.poll(async () => (await tree()).filter((p) => p.startsWith("Ablage/"))).toEqual([]);
  await page.locator(".toast", { hasText: "2 Elemente gelöscht" }).getByRole("button", { name: "Rückgängig" }).click();
  await expect.poll(async () => (await tree()).filter((p) => p.startsWith("Ablage/")).sort()).toEqual(["Ablage/M2.md", "Ablage/M3.md"]);

  // Personal sort order Z–A, then back.
  await page.locator(".sidebar-header").first().hover();
  await page.getByRole("button", { name: "Sortieren nach" }).click();
  await page.getByRole("menuitemradio", { name: "Dateiname (Z–A)" }).or(page.getByRole("menuitem", { name: "Dateiname (Z–A)" })).first().click();
  await expect(page.locator('[role=treeitem][aria-level="1"]').first()).toHaveText("Multi");
  await page.locator(".sidebar-header").first().hover();
  await page.getByRole("button", { name: "Sortieren nach" }).click();
  await page.getByRole("menuitemradio", { name: /^Wie im Vault/ }).or(page.getByRole("menuitem", { name: /^Wie im Vault/ })).first().click();
  await expect(page.locator('[role=treeitem][aria-level="1"]').first()).toHaveText("Ablage");

  await command(page, "Zufällige Notiz öffnen");
  await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash))).not.toContain("/Start.md");
  expect(await page.evaluate(() => decodeURIComponent(location.hash))).toMatch(/\.md$/);
});

test("tabs: drag to reorder, pinned tab keeps its note and has no close button", async () => {
  await openNote(page, "Ziel.md");
  if ((await tabs(page).count()) > 1) {
    await page.locator(".tabbar").getByRole("tab", { selected: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Andere Tabs schließen" }).click();
  }
  await expect(tabs(page)).toHaveCount(1);
  await ti(page, "Start").click({ modifiers: [mod] });
  await ti(page, "Links").click({ modifiers: [mod] });
  await expect(tabs(page)).toHaveText([/Ziel/, /Start/, /Links/]);
  await tabs(page).nth(2).dragTo(tabs(page).nth(0), { targetPosition: { x: 5, y: 10 } });
  await expect(tabs(page)).toHaveText([/Links/, /Ziel/, /Start/]);

  await tabs(page).filter({ hasText: "Ziel" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Anheften" }).click();
  await expect(tabs(page).first()).toHaveText(/Ziel/);
  await expect(tabs(page).first()).toHaveClass(/pinned/);
  await expect(tabs(page).first().getByRole("button", { name: "Tab schließen" })).toBeHidden();
  await expect(async () => {
    await tabs(page).first().click();
    await expect(page.locator(".tabbar").getByRole("tab", { selected: true })).toHaveText(/Ziel/, { timeout: 1000 });
  }).toPass();
  await ti(page, "Zyklus A").click();
  await expect(tabs(page)).toHaveCount(4);
  await expect(tabs(page).first()).toHaveText(/Ziel/);
  await expect(page.locator(".tabbar").getByRole("tab", { selected: true })).toHaveText(/Zyklus A/);
  await tabs(page).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /Lösen/ }).click();
  await expect(tabs(page).first()).not.toHaveClass(/pinned/);
});

test("phone: a long press on a tree row opens the menu with Auswählen, a tap then adds to the selection", async ({ browser }) => {
  const phone = await login(browser, { width: 375, height: 760, touch: true });
  await phone.goto(`/#/vault/${vault}/${encodeURIComponent("Start.md")}`);
  await expect(phone.locator(".cm-content")).toBeVisible();
  await phone.getByRole("button", { name: "Dateien", exact: true }).first().tap();
  const row = ti(phone, "Ziel");
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeInViewport();
  // The drawer slides in: press again until the menu is there.
  await expect(async () => {
    if (await phone.getByRole("menu").count()) await phone.keyboard.press("Escape");
    const box = (await row.boundingBox())!;
    await longPress(phone, box.x + 30, box.y + box.height / 2);
    await expect(phone.getByRole("menuitem", { name: "Auswählen" })).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 20_000 });
  await phone.getByRole("menuitem", { name: "Auswählen" }).tap();
  await expect(phone.locator("[role=treeitem][aria-selected=true]")).toHaveText(["Ziel"]);
  // A tap within ~0.5 s after the menu closed is ignored (guard against the emulated click): wait like a hand.
  await phone.waitForTimeout(800);
  await ti(phone, "Start").tap();
  await expect(phone.locator("[role=treeitem][aria-selected=true]")).toHaveText(["Start", "Ziel"]);
  await expect(phone.locator(".tree-selection-count")).toHaveText("2 ausgewählt");
  await phone.context().close();
});

test("invalid file names: notice in the vault settings; search -c# leaves out only the literal c#", async () => {
  fs.writeFileSync(path.join(vaultDir, "Frage?.md"), "x\n");
  await expect.poll(async () => (await api.get(`/vaults/${vault}/invalid-names`)).total).toBe(1);
  await openNote(page, "Start.md");
  await command(page, "Vault-Einstellungen");
  const dialog = page.getByRole("dialog", { name: /Vault-Einstellungen/ });
  await dialog.locator(".settings-nav").getByRole("button", { name: "Dateien & Links" }).click();
  await expect(dialog).toContainText("1 Datei mit einem Namen, der hier nicht geht");
  await expect(dialog).toContainText("Frage?.md");
  await page.keyboard.press("Escape");
  const hits = async (q: string) => ((await api.get(`/vaults/${vault}/search?q=${encodeURIComponent(q)}`)).hits as { path: string }[]).map((h) => h.path).sort();
  expect(await hits("Garten")).toEqual(["Garten CS.md", "Garten Plain.md"]);
  expect(await hits("Garten -c#")).toEqual(["Garten Plain.md"]);
});
