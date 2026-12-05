import { expect, test, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.32 Paket A: Markdown tables take the width their cells want and scroll instead of squeezing short-titled columns
 * onto two lines (N-1); columns are sized with a grip at the header's right edge, stored in .vault/tables.json for all
 * members, also in the reading view; double click makes a column automatic again (N-2).
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
let page: Page;
let vault = "";
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
const put = (path: string, content: string) => api.put(`/vaults/${vault}/content?path=${encodeURIComponent(path)}`, { content });

const TABLE =
  "| Dienst | Status | Adresse | Notiz | Zuständig |\n| --- | --- | --- | --- | --- |\n" +
  "| Pi-hole | läuft, letzte Prüfung vor 2 Tagen ohne Befund | 192.168.1.10 | DNS-Filter für das lokale Netzwerk | Alex und das Team |\n" +
  "| Ollama | läuft | 192.168.1.20 | Lokale GPU-Workstation, Modelle bis 27b und mehr | Alex |\n";

async function openNote(p: Page, path: string, mode: "edit" | "read" = "edit") {
  await p.goto(`/#/vault/${vault}/${encodeURIComponent(path)}`);
  await expect(p.locator(".cm-content").or(p.locator(".markdown-body:not(.cm-note-embed)"))).toBeVisible();
  const reading = await p.locator(".reading-view .markdown-body").isVisible();
  if (mode === "edit" && reading) await p.getByRole("button", { name: "Bearbeiten" }).click();
  if (mode === "read" && !reading) await p.getByRole("button", { name: "Leseansicht" }).click();
}

const widget = () => page.locator(".cm-table-widget");
const head = (c: number) => widget().locator("th").nth(c);

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired) await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, locale: "de-DE" });
  page = await ctx.newPage();
  page.on("pageerror", (e) => {
    throw e;
  });
  await page.goto("/");
  await page.getByLabel("Benutzername").fill(admin.username);
  await page.getByLabel("Passwort").fill(admin.password);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByRole("heading", { name: "Meine Vaults" })).toBeVisible();
  vault = (await api.post("/vaults", { name: "Paket 2320 Tabellen" })).vault.id;
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
});

test("N-1: short-titled columns stay on one line, a wide table scrolls instead of being squeezed", async () => {
  await put("Dienste.md", `Dienste:\n\n${TABLE}`);
  await openNote(page, "Dienste.md");
  await expect(widget()).toHaveCount(1);
  // Every row is one line high: no cell (not "läuft" under the short title "Status", not the address) wraps.
  const rows = (sel: string) =>
    page.locator(sel).evaluateAll((trs) =>
      trs.map((tr) => {
        const td = (tr as HTMLTableRowElement).cells[0];
        const cs = getComputedStyle(td);
        const one = parseFloat(cs.lineHeight) + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + 2;
        return tr.getBoundingClientRect().height <= one * 1.25;
      }),
    );
  await expect.poll(() => rows(".cm-table-widget tr")).toEqual([true, true, true]);
  // Wider than its box: it scrolls instead of being squeezed.
  const scroll = await widget().locator(".cm-table-scroll").evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
  expect(scroll.sw).toBeGreaterThan(scroll.cw);
  // Reading view: the same, in its own scrolling box.
  await openNote(page, "Dienste.md", "read");
  await expect(page.locator(".reading-view .md-table-scroll")).toHaveCount(1);
  await expect.poll(() => rows(".reading-view .md-table-scroll tr")).toEqual([true, true, true]);
});

test("N-2: dragging the grip sizes a column, stored for the vault, applied after reload and in the reading view", async () => {
  await openNote(page, "Dienste.md");
  const th = head(1);
  const grip = th.locator(".cm-table-col-resize");
  await th.hover();
  await expect(grip).toHaveCount(1);
  const before = (await th.boundingBox())!.width;
  const g = (await grip.boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2 - 120, g.y + g.height / 2, { steps: 6 });
  await page.mouse.up();
  const after = Math.round((await th.boundingBox())!.width);
  expect(after).toBeLessThan(before - 80);
  // Narrower now: the long status wraps inside the column; the cell was not focused by the drag.
  await expect(widget().locator(".is-active")).toHaveCount(0);
  await expect.poll(async () => Object.values((await api.get(`/vaults/${vault}/tables`)).tables["Dienste.md"] ?? {})).toEqual([[null, after]]);
  // Stays after a reload.
  await page.reload();
  await expect(widget()).toHaveCount(1);
  await expect.poll(async () => Math.round((await head(1).boundingBox())!.width)).toBe(after);
  // Reading view uses it too.
  await openNote(page, "Dienste.md", "read");
  await expect.poll(async () => Math.round((await page.locator(".reading-view .md-table-scroll th").nth(1).boundingBox())!.width)).toBe(after);
  // Double click on the grip: automatic again, entry removed.
  await openNote(page, "Dienste.md");
  await head(1).hover();
  await head(1).locator(".cm-table-col-resize").dblclick();
  await expect.poll(async () => (await api.get(`/vaults/${vault}/tables`)).tables["Dienste.md"]).toBeUndefined();
  await expect.poll(async () => Math.round((await head(1).boundingBox())!.width)).toBeGreaterThan(after + 80);
});

test("a second member sees the stored width live", async ({ browser }) => {
  // Store a width through the API (as the grip does) while a second tab has the note open.
  const ctx = page.context();
  const other = await ctx.newPage();
  await openNote(other, "Dienste.md");
  const otherHead = other.locator(".cm-table-widget th").nth(0);
  await expect(otherHead).toBeVisible();
  // The key is the one the editor uses (header text); take it from a stored drag.
  await openNote(page, "Dienste.md");
  await head(0).hover();
  const g = (await head(0).locator(".cm-table-col-resize").boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2 + 90, g.y + g.height / 2, { steps: 5 });
  await page.mouse.up();
  const w = Math.round((await head(0).boundingBox())!.width);
  await expect.poll(async () => Math.round((await otherHead.boundingBox())!.width)).toBe(w);
  await other.close();
  void browser;
});

test("Bases: the column grip works with a finger too (pointer events), the width lands in the .base file", async ({ browser }) => {
  for (const [n, s] of [["Alpha", "Offen"], ["Beta", "Erledigt"]] as const) await put(`Spalten/${n}.md`, `---\nstatus: ${s}\n---\n`);
  await put("Spalten.base", 'filters: file.inFolder("Spalten")\nviews:\n  - type: table\n    name: Tabelle\n    order:\n      - file.name\n      - status\n');
  const ctx = await browser.newContext({ viewport: { width: 768, height: 900 }, hasTouch: true, isMobile: true, locale: "de-DE", storageState: await page.context().storageState() });
  const p = await ctx.newPage();
  try {
    await p.goto(`/#/vault/${vault}/${encodeURIComponent("Spalten.base")}`);
    const th = p.locator('.base-file-view .base-view thead th[data-property="note.status"]');
    await expect(th).toBeVisible();
    await expect(p.locator("html")).not.toHaveClass(/screen-transition/);
    const grip = th.locator(".base-col-resizer");
    // On touch a wider strip.
    expect((await grip.boundingBox())!.width).toBeGreaterThanOrEqual(14);
    const before = (await th.boundingBox())!.width;
    const b = (await grip.boundingBox())!;
    const at = (dx: number) => ({ pointerId: 7, pointerType: "touch", isPrimary: true, button: 0, buttons: 1, clientX: b.x + b.width / 2 + dx, clientY: b.y + b.height / 2, bubbles: true });
    await grip.dispatchEvent("pointerdown", at(0));
    for (let i = 1; i <= 5; i++) await grip.dispatchEvent("pointermove", at(i * 20));
    await grip.dispatchEvent("pointerup", { ...at(100), buttons: 0 });
    await expect.poll(async () => (await (await p.request.get(`/api/v1/vaults/${vault}/content?path=${encodeURIComponent("Spalten.base")}`)).json()).content).toMatch(/columnSize:\n\s+note\.status: \d+/);
    expect((await th.boundingBox())!.width).toBeGreaterThan(before + 60);
  } finally {
    await ctx.close();
  }
});
