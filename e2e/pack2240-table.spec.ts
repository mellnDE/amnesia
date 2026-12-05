import { expect, test, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.24: tables in the live preview stay rendered and their cells are edited in place (like Obsidian): typing writes
 * the Markdown source, Tab/Enter/arrows move between cells, "+" strips and the context menu add and remove rows and
 * columns, align columns and switch a table to its Markdown. The source is checked in the editor state and on the
 * server (the file as saved).
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
let page: Page;
let vault = "";
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) =>
    (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) =>
    page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
const read = async (path: string) =>
  (await api.get(`/vaults/${vault}/content?path=${encodeURIComponent(path)}`))
    .content as string;
const put = (path: string, content: string) =>
  api.put(`/vaults/${vault}/content?path=${encodeURIComponent(path)}`, { content });

const doc = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    return ((el?.cmTile ?? el?.cmView)?.view?.state.doc.toString() ?? "") as string;
  });
/** Line of the editor's cursor. */
const cursorLine = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    const v = (el.cmTile ?? el.cmView).view;
    return v.state.doc.lineAt(v.state.selection.main.head).text as string;
  });
/** The table's lines in the editor's document. */
const tableLines = async (p: Page) => (await doc(p)).split("\n").filter((l) => l.startsWith("|"));

async function openNote(p: Page, path: string) {
  await p.goto(`/#/vault/${vault}/${encodeURIComponent(path)}`);
  await expect(p.locator(".cm-content").or(p.locator(".markdown-body:not(.cm-note-embed)"))).toBeVisible();
  if (await p.locator(".markdown-body:not(.cm-note-embed)").isVisible())
    await p.getByRole("button", { name: "Bearbeiten" }).click();
  await expect(p.locator(".cm-content")).toBeVisible();
  await expect.poll(() => doc(p)).not.toBe("");
}

const widget = () => page.locator(".cm-table-widget");
const cell = (r: number, c: number) =>
  widget().locator("tr").nth(r).locator("th, td").nth(c);
const active = () => widget().locator(".is-active .cm-table-cell[contenteditable]");
/** A menu entry by its label (a submenu's entry ends in "›"). */
const menuItem = (name: string) =>
  page.getByRole("menuitem", { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( ›)?$`) });

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired)
    await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, locale: "de-DE" });
  page = await ctx.newPage();
  page.on("pageerror", (e) => {
    throw e;
  });
  await page.goto("/");
  await page.getByLabel("Benutzername").fill(admin.username);
  await page.getByLabel("Passwort").fill(admin.password);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByRole("heading", { name: "Meine Vaults" })).toBeVisible();
  vault = (await api.post("/vaults", { name: "Paket 2240 Tabellen" })).vault.id;
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
});

test("cells are edited in place: typing, pipes, Tab across, Tab in the last cell adds a row, Enter goes down", async () => {
  await put("Tabelle.md", "Vorher\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nNachher\n");
  await openNote(page, "Tabelle.md");
  await expect(widget()).toHaveCount(1);
  await cell(1, 0).click();
  await expect(active()).toHaveText("1");
  // The table stays rendered (no flip to the source).
  await expect(page.locator(".cm-line", { hasText: "| 1 | 2 |" })).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Eins | x");
  await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | --- |", "| Eins \\| x | 2 |"]);
  await page.keyboard.press("Tab");
  await expect(active()).toHaveText("2");
  await page.keyboard.type("0");
  await page.keyboard.press("Tab");
  // Tab in the last cell: a new row, its first cell.
  await expect(widget().locator("tbody tr")).toHaveCount(2);
  await page.keyboard.type("neu");
  await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | --- |", "| Eins \\| x | 20 |", "| neu |  |"]);
  // Shift+Tab back, Enter down (adds a row at the end), inline Markdown rendered when the cell is left.
  await page.keyboard.press("Shift+Tab");
  await expect(active()).toHaveText("20");
  await page.keyboard.press("Enter");
  await expect(active()).toHaveText("");
  await page.keyboard.press("Enter");
  await expect(widget().locator("tbody tr")).toHaveCount(3);
  await page.keyboard.type("**fett** [[Ziel]]");
  await page.keyboard.press("ArrowUp");
  await expect(cell(3, 1).locator("strong")).toHaveText("fett");
  await expect(cell(3, 1).locator("a")).toHaveText("Ziel");
  // Saved like that.
  await expect.poll(() => read("Tabelle.md")).toBe("Vorher\n\n| A | B |\n| --- | --- |\n| Eins \\| x | 20 |\n| neu |  |\n|  | **fett** [[Ziel]] |\n\nNachher\n");
});

test("arrow keys and Escape leave the table, arrows from the lines around go into it; undo works in a cell", async () => {
  await openNote(page, "Tabelle.md");
  await cell(1, 1).click();
  await page.keyboard.press("Escape");
  await expect(active()).toHaveCount(0);
  await expect.poll(() => cursorLine(page)).toBe("");
  // From the blank line below: into the last row.
  await page.keyboard.press("ArrowUp");
  await expect(active()).toHaveCount(1);
  await expect(cell(3, 0)).toHaveClass(/is-active/);
  // Up through the rows to the header, then out above the table.
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowUp");
  await expect(cell(0, 0)).toHaveClass(/is-active/);
  await page.keyboard.press("ArrowUp");
  await expect(active()).toHaveCount(0);
  await expect.poll(() => cursorLine(page)).toBe("");
  await page.keyboard.press("ArrowDown");
  await expect(cell(0, 0)).toHaveClass(/is-active/);
  // Right at the end of the last cell of a row moves on to the next cell.
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowRight");
  await expect(cell(0, 1)).toHaveClass(/is-active/);
  // Undo through the editor's history.
  await page.keyboard.press("End");
  await page.waitForTimeout(700);
  await page.keyboard.type("Z");
  await expect.poll(() => tableLines(page)).toContain("| A | BZ |");
  await page.waitForTimeout(700);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => tableLines(page)).toContain("| A | B |");
  await expect(active()).toHaveText("B");
});

test("R2-F02: cells copied from a spreadsheet fill the table from the edited cell, adding rows and columns; one undo", async () => {
  await put("Excel.md", "| A | B |\n| --- | :-: |\n| 1 | 2 |\n");
  await openNote(page, "Excel.md");
  await cell(1, 1).click();
  await expect(active()).toHaveText("2");
  // What Excel puts on the clipboard: tab-separated rows plus an HTML table.
  await active().evaluate((el) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "a1\tb1\tc1\r\na2\tb2\tc2\r\n");
    dt.setData("text/html", "<table><tr><td>a1</td><td>b1</td><td>c1</td></tr><tr><td>a2</td><td>b2</td><td>c2</td></tr></table>");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect.poll(() => tableLines(page)).toEqual(["| A | B |  |  |", "| --- | :---: | --- | --- |", "| 1 | a1 | b1 | c1 |", "|  | a2 | b2 | c2 |"]);
  // The caret ends in the last pasted cell; one undo takes the whole paste back.
  await expect(active()).toHaveText("c2");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | :-: |", "| 1 | 2 |"]);
  await expect.poll(() => read("Excel.md")).toBe("| A | B |\n| --- | :-: |\n| 1 | 2 |\n");
});

test('"+" strips add a row and a column; the context menu inserts, deletes and aligns', async () => {
  await put("Menü.md", "| A | B |\n| --- | --- |\n| 1 | 2 |\n\nEnde\n");
  await openNote(page, "Menü.md");
  await widget().locator(".cm-table-wrap").hover();
  await widget().locator(".cm-table-add-row").click();
  await expect(widget().locator("tbody tr")).toHaveCount(2);
  await expect(active()).toHaveCount(1);
  await page.keyboard.type("unten");
  await widget().locator(".cm-table-add-col").click();
  await expect(widget().locator("thead th")).toHaveCount(3);
  // The new column's cell in the active row.
  await page.keyboard.type("C");
  const L = ["| A | B |  |", "| --- | --- | --- |", "| 1 | 2 |  |", "| unten |  | C |"];
  await expect.poll(() => tableLines(page)).toEqual(L);
  // Context menu on a cell.
  await cell(1, 1).click({ button: "right" });
  await menuItem("Spalte links einfügen").click();
  await expect(widget().locator("thead th")).toHaveCount(4);
  await expect.poll(() => tableLines(page)).toEqual(["| A |  | B |  |", "| --- | --- | --- | --- |", "| 1 |  | 2 |  |", "| unten |  |  | C |"]);
  await cell(1, 1).click({ button: "right" });
  await menuItem("Spalte löschen").click();
  await expect(widget().locator("thead th")).toHaveCount(3);
  await expect.poll(() => tableLines(page)).toEqual(L);
  await cell(1, 0).click({ button: "right" });
  await menuItem("Zeile oberhalb einfügen").click();
  await expect(widget().locator("tbody tr")).toHaveCount(3);
  await cell(1, 0).click({ button: "right" });
  await menuItem("Zeile löschen").click();
  await expect(widget().locator("tbody tr")).toHaveCount(2);
  await cell(1, 2).click({ button: "right" });
  await menuItem("Ausrichten").click();
  await page.getByRole("menuitemradio", { name: "Rechts" }).click();
  await expect.poll(() => tableLines(page)).toEqual(["| A | B |  |", "| --- | --- | ---: |", "| 1 | 2 |  |", "| unten |  | C |"]);
  await expect(cell(1, 2)).toHaveCSS("text-align", "right");
  // The header row cannot be deleted.
  await cell(0, 0).click({ button: "right" });
  await expect(menuItem("Zeile löschen")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect.poll(() => read("Menü.md")).toBe("| A | B |  |\n| --- | --- | ---: |\n| 1 | 2 |  |\n| unten |  | C |\n\nEnde\n");
});

test('"Tabelle als Markdown bearbeiten" shows the source until the cursor leaves; Enter there continues the rows', async () => {
  await openNote(page, "Menü.md");
  await cell(1, 0).click({ button: "right" });
  await menuItem("Tabelle als Markdown bearbeiten").click();
  await expect(widget()).toHaveCount(0);
  await expect(page.locator(".cm-line", { hasText: "| A | B |" })).toBeVisible();
  // At the end of the last row: Enter adds an empty row (cursor in its first cell).
  await page.locator(".cm-line", { hasText: "| unten |" }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("x");
  await expect.poll(() => tableLines(page)).toContain("| x |  |  |");
  await expect(widget()).toHaveCount(0);
  // Cursor out: rendered again.
  await page.locator(".cm-line", { hasText: "Ende" }).click();
  await expect(widget()).toHaveCount(1);
  await expect(widget().locator("tbody tr")).toHaveCount(3);
});

test("inserting a table keeps its first pipe and puts the cursor into the first header cell", async () => {
  await put("Neu.md", "Text\n");
  await openNote(page, "Neu.md");
  await page.locator(".cm-line", { hasText: "Text" }).click();
  await page.keyboard.press("End");
  await page.locator(".cm-line", { hasText: "Text" }).click({ button: "right" });
  await menuItem("Einfügen …").click();
  await menuItem("Tabelle").click();
  await expect(widget()).toHaveCount(1);
  await expect(active()).toHaveText("Spalte 1");
  await page.keyboard.type("Name");
  await page.keyboard.press("Tab");
  await expect(active()).toHaveText("Spalte 2");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Wert");
  await expect.poll(() => read("Neu.md")).toBe("Text\n\n| Name | Wert |\n| --- | --- |\n|  |  |\n\n");
});

test("a big table (200 × 10) stays smooth: typing in a cell is fast and patches only that cell", async () => {
  const rows = ["| " + Array.from({ length: 10 }, (_, i) => `H${i}`).join(" | ") + " |", "|" + " --- |".repeat(10)];
  for (let r = 0; r < 200; r++) rows.push("| " + Array.from({ length: 10 }, (_, i) => `${r}.${i}`).join(" | ") + " |");
  await put("Groß.md", `${rows.join("\n")}\n\nEnde\n`);
  await openNote(page, "Groß.md");
  await expect(widget().locator("tbody tr")).toHaveCount(200);
  await cell(5, 3).click();
  await expect(active()).toHaveText("4.3");
  await page.keyboard.press("ControlOrMeta+a");
  // Cells other than the edited one keep their elements (no rebuild per key).
  await page.evaluate(() => ((window as any).__probe = document.querySelectorAll(".cm-table-widget tbody tr")[150].querySelector(".cm-table-cell")));
  const t0 = Date.now();
  await page.keyboard.type("4.3abcdefghijklmnopqrst");
  const ms = Date.now() - t0;
  await expect.poll(async () => (await doc(page)).includes("| 4.3abcdefghijklmnopqrst |")).toBe(true);
  expect(ms).toBeLessThan(4000);
  expect(await page.evaluate(() => (window as any).__probe.isConnected)).toBe(true);
  // Tab moves on without a rebuild either.
  await page.keyboard.press("Tab");
  await expect(cell(5, 4)).toHaveClass(/is-active/);
});

test("typing fast on a slow device: every key works on the current table, no pieces stay in the cell (2.25.1)", async () => {
  const rows = ["| " + Array.from({ length: 10 }, (_, i) => `H${i}`).join(" | ") + " |", "|" + " --- |".repeat(10)];
  for (let r = 0; r < 200; r++) rows.push("| " + Array.from({ length: 10 }, (_, i) => `${r}.${i}`).join(" | ") + " |");
  await put("Langsam.md", `${rows.join("\n")}\n\nEnde\n`);
  // Slowed down like the full run (from the opening on): the keys come faster than the long note is parsed again.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  try {
    await openNote(page, "Langsam.md");
    await expect(widget().locator("tbody tr")).toHaveCount(200);
    await cell(5, 3).click();
    await expect(active()).toHaveText("4.3");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("4.3abcdefghijklmnopqrst");
    await expect.poll(async () => (await doc(page)).split("\n").find((l) => l.startsWith("| 4.0")), { timeout: 20_000 }).toBe("| 4.0 | 4.1 | 4.2 | 4.3abcdefghijklmnopqrst | 4.4 | 4.5 | 4.6 | 4.7 | 4.8 | 4.9 |");
  } finally {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await cdp.detach();
  }
  await expect.poll(() => read("Langsam.md")).toContain("| 4.0 | 4.1 | 4.2 | 4.3abcdefghijklmnopqrst | 4.4 |");
});

test("R2-U08: a hint line under the table being edited only (keys on a desktop)", async () => {
  await put("Hinweis.md", "| A | B |\n| --- | --- |\n| 1 | 2 |\n\nMitte\n\n| C | D |\n| --- | --- |\n| 3 | 4 |\n");
  await openNote(page, "Hinweis.md");
  await expect(widget()).toHaveCount(2);
  const hints = page.locator(".cm-table-hint");
  await expect(hints.first()).toBeHidden();
  await expect(hints.nth(1)).toBeHidden();
  await widget().nth(1).locator("tbody td").first().click();
  await expect(hints.nth(1)).toBeVisible();
  await expect(hints.first()).toBeHidden();
  await expect(hints.nth(1).locator(".cm-table-hint-desk")).toHaveText("Tab nächste Zelle · Shift+Tab vorige · Enter Zelle darunter, am Ende neue Zeile · Rechtsklick: Zeilen und Spalten");
  await expect(hints.nth(1).locator(".cm-table-hint-touch")).toBeHidden();
  await expect(hints.nth(1).locator("kbd")).toHaveText(["Tab", "Shift", "Tab", "Enter"]);
  // A click on the hint keeps the cell; leaving the table hides it again.
  await hints.nth(1).click();
  await expect(widget().nth(1).locator(".is-active .cm-table-cell[contenteditable]")).toHaveText("3");
  await page.keyboard.press("Escape");
  await expect(hints.nth(1)).toBeHidden();
  await widget().first().locator("tbody td").first().click();
  await expect(hints.first()).toBeVisible();
  await expect(hints.nth(1)).toBeHidden();
  await page.keyboard.press("Escape");
});

test("read-only (write-protected note): the table renders, no editing and no handles", async () => {
  await put("Lesen.md", "| A | B |\n| --- | --- |\n| 1 | 2 |\n\nEnde\n");
  await api.post(`/vaults/${vault}/protections`, { path: "Lesen.md", password: "schutz-2240", lockRead: false });
  await api.post(`/vaults/${vault}/protections/lock`);
  await openNote(page, "Lesen.md");
  await page.reload();
  await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
  await expect(widget().locator("tbody tr")).toHaveCount(1);
  await cell(1, 0).click();
  await expect(widget().locator(".cm-table-cell[contenteditable]")).toHaveCount(0);
  await expect(widget().locator(".cm-table-add-row")).toBeHidden();
  await expect(widget().locator(".cm-table-row-handle").first()).toBeHidden();
  await cell(1, 0).click({ button: "right" });
  await expect(menuItem("Zeile löschen")).toHaveCount(0);
  await page.keyboard.press("Escape");
  expect(await read("Lesen.md")).toBe("| A | B |\n| --- | --- |\n| 1 | 2 |\n\nEnde\n");
});

test("phone width with touch: a tap edits a cell, the + strips are visible", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 760 }, isMobile: true, hasTouch: true, locale: "de-DE" });
  const p = await ctx.newPage();
  await p.goto("/");
  await p.getByLabel("Benutzername").fill(admin.username);
  await p.getByLabel("Passwort").fill(admin.password);
  await p.getByRole("button", { name: "Anmelden" }).click();
  await expect(p.getByRole("heading", { name: "Meine Vaults" })).toBeVisible();
  await openNote(p, "Menü.md");
  const w = p.locator(".cm-table-widget");
  // No hover on touch: the "+" strips are there before any tap.
  await expect(w.locator(".cm-table-add-row")).toHaveCSS("opacity", "1");
  await w.locator("thead th").first().tap();
  await expect(w.locator(".is-active .cm-table-cell[contenteditable]")).toHaveText("A");
  // Handles only for the active row and column (a tap near a hidden one would go to it).
  await expect(w.locator("thead th").first().locator(".cm-table-col-handle")).toHaveCSS("opacity", "1");
  await expect(w.locator("thead th").nth(1).locator(".cm-table-col-handle")).toBeHidden();
  // R2-U08: on touch the hint names the long press, not the keys.
  await expect(w.locator(".cm-table-hint")).toBeVisible();
  await expect(w.locator(".cm-table-hint-touch")).toHaveText("Lang drücken: Zeilen und Spalten");
  await expect(w.locator(".cm-table-hint-desk")).toBeHidden();
  await p.keyboard.type("!");
  await expect.poll(() => read("Menü.md")).toContain("| A! | B |");
  // The column handle opens the column menu.
  await w.locator("thead th").first().locator(".cm-table-col-handle").tap();
  await expect(p.getByRole("menuitem", { name: "Spalte rechts einfügen" })).toBeVisible();
  await expect(p.getByRole("menuitem", { name: "Zeile oberhalb einfügen" })).toHaveCount(0);
  await ctx.close();
});
