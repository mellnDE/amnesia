import { expect, test, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * Bugfix after 2.25 (package E): undo/redo of table edits. Changes made in a table cell are undone with Mod+Z once the
 * table was left (click into the text beside it), one cell edit per step, and redone with Mod+Shift+Z / Ctrl+Y.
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
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
const put = (path: string, content: string) =>
  api.put(`/vaults/${vault}/content?path=${encodeURIComponent(path)}`, { content });

const doc = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    return ((el?.cmTile ?? el?.cmView)?.view?.state.doc.toString() ?? "") as string;
  });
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
const cell = (r: number, c: number) => widget().locator("tr").nth(r).locator("th, td").nth(c);
const active = () => widget().locator(".is-active .cm-table-cell[contenteditable]");
/** Clicks into the text line below the table (leaves the table like a user would). */
const clickBeside = () => page.locator(".cm-line", { hasText: "Nachher" }).click();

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
  vault = (await api.post("/vaults", { name: "Fix 2251 Tabellen-Undo" })).vault.id;
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
});

const START = ["| A | B |", "| --- | --- |", "| 1 | 2 |"];

test("a cell edit is undone after leaving the table (click beside it) and redone", async () => {
  await put("Undo.md", "Vorher\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nNachher\n");
  await openNote(page, "Undo.md");
  await cell(1, 0).click();
  await expect(active()).toHaveText("1");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Eins");
  await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | --- |", "| Eins | 2 |"]);
  await clickBeside();
  await expect(active()).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => tableLines(page)).toEqual(START);
  await expect(cell(1, 0)).toHaveText("1");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | --- |", "| Eins | 2 |"]);
  await expect(cell(1, 0)).toHaveText("Eins");
});

test("Prüfbericht 3-H1: with the focus outside the editor (tab bar, file tree) Ctrl+Z still undoes the cell edit", async () => {
  await put("UndoAussen.md", "Vorher\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nNachher\n");
  await openNote(page, "UndoAussen.md");
  for (const leave of [() => page.locator(".tabbar").click({ position: { x: 600, y: 10 } }), () => page.getByRole("tree", { name: "Dateien" }).click({ position: { x: 20, y: 400 } })]) {
    await cell(1, 0).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Eins");
    await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | --- |", "| Eins | 2 |"]);
    await leave();
    await expect(active()).toHaveCount(0);
    // Nothing has the focus: the key goes to the open note's editor.
    expect(await page.evaluate(() => !document.activeElement || document.activeElement === document.body || !document.activeElement.closest(".cm-editor"))).toBe(true);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => tableLines(page)).toEqual(START);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | --- |", "| Eins | 2 |"]);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => tableLines(page)).toEqual(START);
  }
});

test("one step per cell edit; typing beside the table is a step of its own; Ctrl+Y redoes", async () => {
  await put("Undo2.md", "Vorher\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nNachher\n");
  await openNote(page, "Undo2.md");
  await cell(1, 0).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("x");
  // A pause while typing in the cell (longer than the undo manager's 500 ms) does not split the cell's step.
  await page.waitForTimeout(800);
  await page.keyboard.type("X");
  // Straight on (within the undo manager's capture time) into the next cell: still a step of its own.
  await page.keyboard.press("Tab");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("y");
  await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | --- |", "| xX | y |"]);
  await clickBeside();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await expect.poll(() => doc(page)).toContain("Nachher!");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => doc(page)).toContain("Nachher\n");
  await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | --- |", "| xX | y |"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | --- |", "| xX | 2 |"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => tableLines(page)).toEqual(START);
  await expect(active()).toHaveCount(0);
  // Redo with Ctrl+Y (Windows/Linux binding; on macOS Cmd+Shift+Z).
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+z" : "Control+y");
  await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | --- |", "| xX | 2 |"]);
});

test("undo inside the cell while editing: the cell shows the undone text, typing goes on from there", async () => {
  await put("Undo3.md", "Vorher\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nNachher\n");
  await openNote(page, "Undo3.md");
  await cell(1, 1).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("neu");
  await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | --- |", "| 1 | neu |"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => tableLines(page)).toEqual(START);
  await expect(active()).toHaveText("2");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | --- |", "| 1 | neu |"]);
  await expect(active()).toHaveText("neu");
});

test("undo after leaving the table goes back to the table – no jump to where the cursor was before it", async () => {
  const filler = Array.from({ length: 60 }, (_, i) => `Zeile ${i}`).join("\n\n");
  await put("Lang.md", `Vorher\n\n${filler}\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nNachher\n`);
  await openNote(page, "Lang.md");
  // The editor's cursor far above the table.
  await page.locator(".cm-line", { hasText: "Zeile 1" }).first().click();
  await page.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    (el.cmTile ?? el.cmView).view.scrollDOM.scrollTop = 1e6;
  });
  await cell(1, 0).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Eins");
  await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | --- |", "| Eins | 2 |"]);
  await clickBeside();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => tableLines(page)).toEqual(START);
  await page.waitForTimeout(300);
  await expect(widget()).toBeInViewport();
  await expect(cell(1, 0)).toHaveText("1");
});

test("undo in a cell far down a long table keeps that cell in view; the browser's own undo (Edit menu) goes to the editor too", async () => {
  const rows = Array.from({ length: 80 }, (_, i) => `| r${i} | ${i} |`).join("\n");
  await put("Groß.md", `Vorher\n\n| A | B |\n| --- | --- |\n${rows}\n\nNachher\n`);
  await openNote(page, "Groß.md");
  const target = cell(71, 1);
  await target.scrollIntoViewIfNeeded();
  await target.click();
  await expect(active()).toHaveText("70");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("neu");
  await expect.poll(async () => (await tableLines(page))[72]).toBe("| r70 | neu |");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await tableLines(page))[72]).toBe("| r70 | 70 |");
  await expect(active()).toHaveText("70");
  await page.waitForTimeout(300);
  await expect(active()).toBeInViewport();
  // Redo by the browser's own command (an Edit menu, a native app's menu): beforeinput historyRedo in the cell.
  await active().evaluate((el) => el.dispatchEvent(new InputEvent("beforeinput", { inputType: "historyRedo", bubbles: true, cancelable: true })));
  await expect.poll(async () => (await tableLines(page))[72]).toBe("| r70 | neu |");
  await active().evaluate((el) => el.dispatchEvent(new InputEvent("beforeinput", { inputType: "historyUndo", bubbles: true, cancelable: true })));
  await expect.poll(async () => (await tableLines(page))[72]).toBe("| r70 | 70 |");
});

test("Bases table: undo/redo of a cell edit after leaving the cell, also right after toggling a checkbox; Ctrl+Y redoes", async () => {
  const read = async (path: string) => (await api.get(`/vaults/${vault}/content?path=${encodeURIComponent(path)}`)).content as string;
  await put("Orte/Bonn.md", "---\nland: Deutschland\nerledigt: false\n---\n");
  await put("Orte/Paris.md", "---\nland: Frankreich\nerledigt: true\n---\n");
  await put("Orte.base", 'filters:\n  and:\n    - file.inFolder("Orte")\nviews:\n  - type: table\n    name: Tabelle\n    order:\n      - file.name\n      - land\n      - erledigt\n');
  await page.goto(`/#/vault/${vault}/${encodeURIComponent("Orte.base")}`);
  const base = page.locator(".base-file-view .base-view");
  const row = base.locator('tbody tr[data-path="Orte/Bonn.md"]');
  await row.locator('td[data-property="note.land"]').click();
  await expect(row.locator(".base-cell-input")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("NRW");
  // The text field keeps its own undo while editing.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(row.locator(".base-cell-input")).toHaveValue("Deutschland");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("NRW");
  await page.keyboard.press("Enter");
  await expect.poll(() => read("Orte/Bonn.md")).toContain("land: NRW");
  // Left by a click elsewhere in the base (the toolbar's empty part).
  const bar = await base.locator(".base-toolbar").boundingBox();
  await page.mouse.click(bar!.x + bar!.width / 2, bar!.y + bar!.height / 2);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => read("Orte/Bonn.md")).toContain("land: Deutschland");
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+z" : "Control+y");
  await expect.poll(() => read("Orte/Bonn.md")).toContain("land: NRW");
  // A checkbox just toggled has the focus: undo still reaches the base.
  await row.locator(".base-checkbox").click();
  await expect.poll(() => read("Orte/Bonn.md")).toContain("erledigt: true");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => read("Orte/Bonn.md")).toContain("erledigt: false");
});

test("Prüfbericht 3-A1: a base embedded in a note undoes its own cell edit (the note's editor around it no longer swallows it)", async () => {
  const read = async (path: string) => (await api.get(`/vaults/${vault}/content?path=${encodeURIComponent(path)}`)).content as string;
  await put("Eingebettet/Bonn.md", "---\nland: Deutschland\n---\n");
  await put("Eingebettet.base", 'filters:\n  and:\n    - file.inFolder("Eingebettet")\nviews:\n  - type: table\n    name: Tabelle\n    order:\n      - file.name\n      - land\n');
  await put("MitBase.md", "Text oben\n\n![[Eingebettet.base]]\n\nText unten\n");
  await openNote(page, "MitBase.md");
  const base = page.locator(".cm-content .base-view").first();
  const row = base.locator('tbody tr[data-path="Eingebettet/Bonn.md"]');
  await row.locator('td[data-property="note.land"]').click();
  await expect(row.locator(".base-cell-input")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("NRW");
  await page.keyboard.press("Enter");
  await expect.poll(() => read("Eingebettet/Bonn.md")).toContain("land: NRW");
  const bar = await base.locator(".base-toolbar").boundingBox();
  await page.mouse.click(bar!.x + bar!.width / 2, bar!.y + bar!.height / 2);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => read("Eingebettet/Bonn.md")).toContain("land: Deutschland");
  // The note itself stayed as it was.
  expect(await read("MitBase.md")).toBe("Text oben\n\n![[Eingebettet.base]]\n\nText unten\n");
});

test("EV-01: typing right after an undo goes to the blank line above the table – not split into the table's hidden source", async () => {
  for (const [name, before] of [["Leer", "Vorher\n\n"], ["Titel", "# Titel\n"]] as const) {
    await put(`Tippen-${name}.md`, `${before}| A | B |\n| --- | --- |\n| 1 | 2 |\n\nNachher\n`);
    await openNote(page, `Tippen-${name}.md`);
    await cell(1, 0).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Eins");
    await clickBeside();
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => tableLines(page)).toEqual(START);
    await page.keyboard.type("xy");
    if (name === "Leer")
      await expect.poll(() => doc(page)).toBe("Vorher\nxy\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nNachher\n");
    // No blank line above (the cursor stays at the table's start): the text goes into a new line above it (EV-07).
    else await expect.poll(() => doc(page)).toBe("# Titel\nxy\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nNachher\n");
    expect((await doc(page)).match(/x/g)?.length).toBe(1);
    expect(await doc(page)).toContain("xy");
  }
});

test("EV-02: typing on the blank line right under a table (the text joins it as a row) stays where it is typed", async () => {
  await put("Darunter.md", "Vorher\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nNachher\n");
  await openNote(page, "Darunter.md");
  await clickBeside();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("xy");
  await expect.poll(() => doc(page)).toBe("Vorher\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\nxy\nNachher\n");
  // The table shows its Markdown while the cursor is in it (like typing into its source).
  await expect(widget()).toHaveCount(0);
});

test("EV-07: no blank line above the table (heading, front matter, note start): typing at the table's start after an undo goes above it", async () => {
  for (const [name, before] of [["Titel", "# Titel\n"], ["Eigenschaften", "---\nort: Bonn\n---\n"], ["Anfang", ""]] as const) {
    const path = `Oben-${name}.md`;
    await put(path, `${before}| A | B |\n| --- | --- |\n| 1 | 2 |\n\nNachher\n`);
    await openNote(page, path);
    await cell(1, 0).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Eins");
    await clickBeside();
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => tableLines(page)).toEqual(START);
    // At the note's start the undo restores no cursor (it stood at 0 already): Mod+Home puts it at the table's start.
    if (!before) await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.type("xy");
    await expect.poll(() => doc(page)).toBe(`${before}xy\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nNachher\n`);
    // The table stays rendered; typing goes on in the new line.
    await expect(widget()).toHaveCount(1);
    await page.keyboard.type("z");
    await expect.poll(() => doc(page)).toBe(`${before}xyz\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nNachher\n`);
    // Typing in a cell of such a table is unaffected (the editor's cursor stands at the table's start meanwhile).
    await cell(1, 1).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("zwei");
    await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | --- |", "| 1 | zwei |"]);
  }
});

test("EV-06: the automatic table of contents during a pause in a cell does not split the cell's undo step", async () => {
  await page.request.put(`/api/v1/vaults/${vault}/settings`, { headers: CSRF, data: { toc: { autoUpdate: true } } });
  try {
    // A table of contents that is out of date: the first edit updates it (800 ms after the last change).
    await put("Inhalt.md", "# Titel\n\n<!-- toc -->\n<!-- /toc -->\n\n## Ziele\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nNachher\n");
    await openNote(page, "Inhalt.md");
    await page.reload();
    await expect(page.locator(".cm-content")).toBeVisible();
    await expect.poll(() => doc(page)).not.toBe("");
    await cell(1, 0).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("x");
    // The pause: the table of contents is updated meanwhile.
    await expect.poll(() => doc(page)).toMatch(/<!-- toc -->\n.*Ziele/);
    await page.waitForTimeout(300);
    await page.keyboard.type("y");
    await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | --- |", "| xy | 2 |"]);
    await clickBeside();
    await page.keyboard.press("ControlOrMeta+z");
    // One step: the whole cell (with the table of contents it brought along).
    await expect.poll(() => tableLines(page)).toEqual(START);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => tableLines(page)).toEqual(["| A | B |", "| --- | --- |", "| xy | 2 |"]);
  } finally {
    await page.request.put(`/api/v1/vaults/${vault}/settings`, { headers: CSRF, data: { toc: { autoUpdate: false } } });
  }
});
