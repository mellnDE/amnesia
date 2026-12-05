import zlib from "node:zlib";
import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.18.2, wave 2 (tester A: protection, links, file tree). Q-10: tabs, open folders and offline copies stay with the
 * user who logged out; Q-11: read-protected content only moves inside its protection; Q-12: write protection holds in
 * the client (checkbox, templates, editor commands); Q-13: embedded notes per vault, locked again, live; Q-14: links,
 * pictures and tags in table widgets; Q-15: Markdown links inside the vault; Q-24/Q-55: deleting with "Rückgängig" and
 * the vault trash; Q-25: tree and tabs by keyboard; Q-31: links in properties and tables when renaming; Q-35:
 * templates with frontmatter; Q-38/Q-40: numbered lists, `- [/]` tasks and Mod+F in the reading view; Q-39: English UI.
 */

const admin = seed.admin;
const reader = seed.users.find((u) => u.username === "tom")!;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const mod = process.platform === "darwin" ? "Meta" : "Control";
const PW = "schutz-w2a";
let page: Page;
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) =>
    (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: (url: string, data: unknown) =>
    page.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown) =>
    page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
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
    const row = Buffer.alloc(1 + w * 3);
    for (let x = 0; x < w; x++) row.set(rgb, 1 + x * 3);
    rows.push(row);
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

async function login(
  browser: Browser,
  user = admin,
  opts: { width?: number; height?: number } = {},
) {
  const ctx = await browser.newContext({
    viewport: { width: opts.width ?? 1400, height: opts.height ?? 1000 },
    locale: "de-DE",
  });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => {
    throw e;
  });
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
let vault2 = "";
let readerId = "";
const prot: Record<string, string> = {};

const read = async (path: string, v = vault) =>
  (await api.get(`/vaults/${v}/content?path=${encodeURIComponent(path)}`))
    .content as string;
const tree = async () =>
  ((await api.get(`/vaults/${vault}/tree`)).entries as { path: string }[]).map(
    (e) => e.path,
  );
const put = (path: string, content: string, v = vault) =>
  api.put(`/vaults/${v}/content?path=${encodeURIComponent(path)}`, { content });
const unlock = (name: string) =>
  api.post(`/vaults/${vault}/protections/${prot[name]}/unlock`, {
    password: PW,
  });

/** Opens a note in Live Preview (a tab remembers the reading view: switched back). */
async function openNote(p: Page, path: string, v = vault) {
  await p.goto(`/#/vault/${v}/${encodeURIComponent(path)}`);
  await expect(
    p.locator(".cm-content").or(p.locator(".markdown-body:not(.cm-note-embed)")),
  ).toBeVisible();
  if (await p.locator(".markdown-body:not(.cm-note-embed)").isVisible())
    await p.getByRole("button", { name: "Bearbeiten" }).click();
  await expect(p.locator(".cm-content")).toBeVisible();
  await expect.poll(() => doc(p)).not.toBe("");
}
/** Switches the open note to the reading view (unless it shows it already). */
async function readingView(p: Page) {
  await expect(
    p.locator(".cm-content").or(p.locator(".markdown-body:not(.cm-note-embed)")),
  ).toBeVisible();
  if (await p.locator(".cm-content").isVisible())
    await p.getByRole("button", { name: "Leseansicht" }).click();
  await expect(p.locator(".markdown-body:not(.cm-note-embed)")).toBeVisible();
}
const doc = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    return ((el?.cmTile ?? el?.cmView)?.view?.state.doc.toString() ??
      "") as string;
  });
/** Puts the cursor at `pos` (-1: the end) and focuses the editor. */
const cursor = (p: Page, pos: number) =>
  p.evaluate((pos) => {
    const el = document.querySelector(".cm-content") as any;
    const v = (el.cmTile ?? el.cmView).view;
    v.dispatch({ selection: { anchor: pos < 0 ? v.state.doc.length : pos } });
    v.focus();
  }, pos);
/** Line of the cursor. */
const cursorLine = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    const v = (el.cmTile ?? el.cmView).view;
    return v.state.doc.lineAt(v.state.selection.main.head).text as string;
  });
const hash = (p: Page) => p.evaluate(() => decodeURIComponent(location.hash));

const row = (p: Page, path: string) =>
  p.locator(`.tree-item[data-path="${path}"]`);
async function expand(p: Page, folder: string) {
  await expect(row(p, folder)).toBeVisible();
  if ((await row(p, folder).getAttribute("aria-expanded")) !== "true")
    await row(p, folder).click();
  await expect(row(p, folder)).toHaveAttribute("aria-expanded", "true");
}
const menuItem = (p: Page, label: RegExp) =>
  p.locator(".context-menu button", { hasText: label });
/** Drags a tree row onto another row (HTML5 drag and drop as the tree handles it). */
const dragRow = (p: Page, from: string, to: string) =>
  p.evaluate(
    ([from, to]) => {
      const q = (path: string) =>
        document.querySelector(`.tree-item[data-path="${path}"]`)!;
      const dt = new DataTransfer();
      q(from).dispatchEvent(
        new DragEvent("dragstart", {
          bubbles: true,
          cancelable: true,
          dataTransfer: dt,
        }),
      );
      const r = q(to).getBoundingClientRect();
      const o = {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
        clientX: r.left + 20,
        clientY: r.top + r.height / 2,
      };
      for (const type of ["dragenter", "dragover", "drop"])
        q(to).dispatchEvent(new DragEvent(type, o));
      q(from)?.dispatchEvent(
        new DragEvent("dragend", { bubbles: true, dataTransfer: dt }),
      );
    },
    [from, to] as const,
  );
async function palette(p: Page, command: string) {
  await p.getByRole("button", { name: "Befehlspalette" }).first().click();
  await p.getByLabel("Befehl suchen").fill(command);
}
const toast = (p: Page, text: string | RegExp) =>
  p.locator(".toast", { hasText: text });

const LOREM = Array.from(
  { length: 60 },
  (_, i) => `Zeile ${i + 1} mit Fülltext.`,
).join("\n\n");

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired)
    await request.post("/api/v1/setup", {
      headers: CSRF,
      data: { username: admin.username, password: admin.password },
    });
  page = await login(browser);
  vault = (await api.post("/vaults", { name: "Paket 2182 W2A" })).vault.id;
  vault2 = (await api.post("/vaults", { name: "Paket 2182 W2A Zwei" })).vault
    .id;
  for (const f of [
    "Tresor",
    "Tresor/Innen",
    "Offen",
    "Schreib",
    "Vorlagen",
    "Anhänge",
    "Loesch",
    "Loesch/Unter",
    "WegSchutz",
    "Z",
  ])
    await api.post(`/vaults/${vault}/files`, { path: f, type: "folder" });
  await page.request.put(
    `/api/v1/vaults/${vault}/raw?path=${encodeURIComponent("Anhänge/bild.png")}`,
    {
      headers: { ...CSRF, "Content-Type": "application/octet-stream" },
      data: png(200, 120, [40, 110, 220]),
    },
  );
  await page.request.put(
    `/api/v1/vaults/${vault}/raw?path=${encodeURIComponent("Anhänge/weg.png")}`,
    {
      headers: { ...CSRF, "Content-Type": "application/octet-stream" },
      data: png(40, 40, [200, 50, 50]),
    },
  );
  const notes: Record<string, string> = {
    "Tresor/Geheim.md": "# Geheim\n\nGeheimer Inhalt.\n",
    "Tresor/Innen/Tief.md": "# Tief\n",
    "Offen/Frei.md": "# Frei\n",
    "Schreib/Aufgaben.md": "# Aufgaben\n\n- [ ] Erste\n- [x] Zweite\n",
    "Ziel.md": `# Ziel\n\n${LOREM}\n\n## Abschnitt\n\nText im Abschnitt.\n\n## Teil\n\nBlockzeile ^block1\n\n${LOREM}\n`,
    "Ziel neu.md": `# Ziel neu\n\n${LOREM}\n\n## Teil\n\nTeil von Ziel neu.\n`,
    "Tabelle.md":
      "# Tabelle\n\n| Link | Bild | Tag |\n| --- | --- | --- |\n| [[Ziel]] | ![[bild.png\\|60]] | #tag |\n| [[Ziel neu\\|Alias]] | [Neu](Ziel%20neu.md) | x |\n\nEnde\n",
    "MdLinks.md": `# MdLinks\n\n[Neu](Ziel%20neu.md) und [x](<Ziel neu.md#Teil>) und [oben](#Abschnitt).\n\n${LOREM}\n\n## Abschnitt\n\nHier.\n`,
    "Einbettung.md": "# Einbettung\n\n![[Ziel]]\n\n![[Geheim]]\n\n![[Frei]]\n",
    "Umben.md": "# Umben\n",
    "Props.md":
      '---\nverwandt: "[[Umben]]"\n---\n# Props\n\n| Spalte | Link |\n| --- | --- |\n| a | [[Umben\\|Alias]] |\n',
    "Vorlagen/Mit FM.md":
      "---\ntags: [vorlage]\nstatus: neu\n---\nVorlagentext {{title}}\n",
    "MitFM.md": "---\ntitel: alt\n---\n# MitFM\n\nInhalt\n",
    "MitFM2.md": "---\ntitel: zwei\n---\n# MitFM2\n\nEnde ohne Umbruch",
    "Liste.md": "# Liste\n\n1. Eins\n2. Zwei\n3. Drei\n4. Vier\n",
    "Aufgaben.md":
      "# Aufgaben\n\n- [/] Halb\n- [-] Abgebrochen\n- [ ] Offen\n\nSuchwort hier, Suchwort da, noch ein Suchwort.\n",
    "Loesch/n1.md": "# n1\n",
    "Loesch/Unter/n2.md": "# n2\n",
    "WegSchutz/s.md": "# s\n",
    "Wandern.md": "# Wandern\n",
    "Z/Ziel2.md": "# Ziel2\n",
  };
  for (const [path, content] of Object.entries(notes))
    await api.post(`/vaults/${vault}/files`, { path, type: "file", content });
  for (const [path, content] of Object.entries({
    "Ziel.md": "# Ziel aus Vault 2\n\nNur in Vault 2.\n",
    "Einbettung.md": "# Einbettung 2\n\n![[Ziel]]\n",
  }))
    await api.post(`/vaults/${vault2}/files`, { path, type: "file", content });
  for (const [name, path, lockRead] of [
    ["tresor", "Tresor", true],
    ["schreib", "Schreib/Aufgaben.md", false],
    ["weg", "WegSchutz", true],
  ] as const)
    prot[name] = (
      await api.post(`/vaults/${vault}/protections`, {
        path,
        password: PW,
        lockRead,
      })
    ).protection.id;
  // The reader (viewer of both vaults); may exist from another spec.
  await page.request.post("/api/v1/admin/users", {
    headers: CSRF,
    data: {
      username: reader.username,
      password: reader.password,
      displayName: reader.displayName,
    },
  });
  readerId = (
    (await api.get("/admin/users")).users as { id: string; username: string }[]
  ).find((u) => u.username === reader.username)!.id;
  for (const v of [vault, vault2])
    await api.put(`/vaults/${v}/members/${readerId}`, { role: "viewer" });
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
  await api.del(`/vaults/${vault2}`);
});

/* ---------------- Q-11 ---------------- */

test('Q-11: read-protected content only moves inside its protection (drag, "Verschieben nach", API); the protected folder itself moves', async () => {
  await unlock("tresor");
  await page.goto(`/#/vault/${vault}`);
  await page.reload();
  await expand(page, "Tresor");
  await expand(page, "Offen");
  const hint = toast(
    page,
    "Lesegeschützte Inhalte lassen sich nur innerhalb ihres Schutzes verschieben",
  );
  // Dragged out: refused with a hint, nothing moved.
  await dragRow(page, "Tresor/Geheim.md", "Offen");
  await expect(hint).toBeVisible();
  // "Verschieben nach …" neither.
  await row(page, "Tresor/Innen").click({ button: "right" });
  await menuItem(page, /^Verschieben nach/).click();
  await page.keyboard.type("Offen");
  await page.getByRole("option", { name: /Offen/ }).first().click();
  await expect(hint.first()).toBeVisible();
  expect(await tree()).toEqual(
    expect.arrayContaining(["Tresor/Geheim.md", "Tresor/Innen/Tief.md"]),
  );
  expect((await tree()).filter((p) => p.startsWith("Offen/"))).toEqual([
    "Offen/Frei.md",
  ]);
  // The server refuses as well (also with another spelling).
  for (const from of ["Tresor/Geheim.md", "tresor/GEHEIM.md", "Tresor/Innen"])
    expect(
      (
        await api.patch(`/vaults/${vault}/files`, {
          from,
          to: `Offen/${from.split("/").pop()}`,
        })
      ).status(),
    ).toBe(409);
  // Inside the protection, into it and the protected folder itself: fine.
  await dragRow(page, "Tresor/Geheim.md", "Tresor/Innen");
  await expect.poll(tree).toContain("Tresor/Innen/Geheim.md");
  expect(
    (
      await api.patch(`/vaults/${vault}/files`, {
        from: "Tresor/Innen/Geheim.md",
        to: "Tresor/Geheim.md",
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await api.patch(`/vaults/${vault}/files`, {
        from: "Offen/Frei.md",
        to: "Tresor/Frei.md",
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await api.patch(`/vaults/${vault}/files`, {
        from: "Tresor/Frei.md",
        to: "Offen/Frei.md",
      })
    ).status(),
  ).toBe(409);
  expect(
    (
      await api.patch(`/vaults/${vault}/files`, {
        from: "Tresor",
        to: "Offen/Tresor",
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      (await api.get(`/vaults/${vault}/protections`)).protections as {
        path: string;
      }[]
    ).map((p) => p.path),
  ).toContain("Offen/Tresor");
  expect(
    (
      await api.patch(`/vaults/${vault}/files`, {
        from: "Offen/Tresor",
        to: "Tresor",
      })
    ).status(),
  ).toBe(200);
  await api.post(`/vaults/${vault}/protections/lock`);
});

/* ---------------- Q-12 ---------------- */

test("Q-12: a write-protected note stays unchanged in the client (checkbox, template, editor commands) and after unlocking", async () => {
  await api.post(`/vaults/${vault}/protections/lock`);
  await openNote(page, "Schreib/Aufgaben.md");
  await page.reload();
  await expect(page.locator(".cm-content")).toHaveAttribute(
    "contenteditable",
    "false",
  );
  await cursor(page, -1);
  const box = page.locator(".cm-task-checkbox").first();
  await expect(box).not.toBeChecked();
  await box.click();
  await page.waitForTimeout(500);
  expect(await doc(page)).toBe("# Aufgaben\n\n- [ ] Erste\n- [x] Zweite\n");
  // No "Editor: …" commands while locked; "Vorlage einfügen" says why.
  await palette(page, "Editor");
  await expect(page.getByRole("option")).toHaveCount(0);
  await page.getByLabel("Befehl suchen").fill("Vorlage einfügen");
  await page.getByRole("option", { name: /Vorlage einfügen/ }).click();
  await page.getByRole("option", { name: /Mit FM/ }).click();
  await expect(
    toast(page, "Die Notiz ist schreibgeschützt – Vorlage nicht eingefügt"),
  ).toBeVisible();
  // Unlocked: nothing that was refused reaches the server.
  await unlock("schreib");
  await page.reload();
  await expect(page.locator(".cm-content")).toHaveAttribute(
    "contenteditable",
    "true",
  );
  await page.waitForTimeout(1500);
  expect(await read("Schreib/Aufgaben.md")).toBe(
    "# Aufgaben\n\n- [ ] Erste\n- [x] Zweite\n",
  );
  expect(await doc(page)).toBe("# Aufgaben\n\n- [ ] Erste\n- [x] Zweite\n");
  await palette(page, "Editor");
  await expect(page.getByRole("option").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await api.post(`/vaults/${vault}/protections/lock`);
});

/* ---------------- Q-13 ---------------- */

test("Q-13: embedded notes come from their own vault, show only a link when locked again and follow changes", async () => {
  await unlock("tresor");
  await openNote(page, "Einbettung.md");
  await page.reload();
  await page.getByRole("button", { name: "Leseansicht" }).click();
  const body = page.locator(".markdown-body");
  await expect(body).toContainText("Text im Abschnitt.");
  await expect(body).toContainText("Geheimer Inhalt.");
  // The other vault shows its own "Ziel".
  await page.goto(`/#/vault/${vault2}/Einbettung.md`);
  await expect(row(page, "Tresor")).toHaveCount(0);
  await readingView(page);
  await expect(page.locator(".markdown-body")).toContainText("Nur in Vault 2.");
  await expect(page.locator(".markdown-body")).not.toContainText(
    "Text im Abschnitt.",
  );
  // Back: locked again from the tree → only the link.
  await page.goto(`/#/vault/${vault}/Einbettung.md`);
  await expect(row(page, "Tresor")).toBeVisible();
  await readingView(page);
  await expect(body).toContainText("Geheimer Inhalt.");
  await row(page, "Tresor").click({ button: "right" });
  await menuItem(page, /^Wieder sperren/).click();
  await expect(body).not.toContainText("Geheimer Inhalt.");
  await expect(body.locator("a", { hasText: "Geheim" })).toBeVisible();
  // A change of an embedded note shows up without reloading.
  await expect(body).toContainText("Frei");
  expect(
    (await put("Offen/Frei.md", "# Frei\n\nGeändert per API.\n")).status(),
  ).toBe(200);
  await expect(body).toContainText("Geändert per API.");
  await page.getByRole("button", { name: "Bearbeiten" }).click();
});

/* ---------------- Q-14 ---------------- */

test("Q-14: links, pictures and tags in a table widget resolve inside the vault", async () => {
  await openNote(page, "Tabelle.md");
  await cursor(page, -1);
  const table = page.locator(".cm-content table");
  await expect(table).toBeVisible();
  const img = table.locator("img");
  await expect(img).toBeVisible();
  await expect
    .poll(() =>
      img.evaluate((i) => Math.round(i.getBoundingClientRect().width)),
    )
    .toBe(60);
  await expect(
    table.locator("a.internal-link", { hasText: "Alias" }),
  ).toHaveAttribute("data-href", "Ziel neu.md");
  await table.locator("a.internal-link", { hasText: "Neu" }).click();
  await expect.poll(() => hash(page)).toBe(`#/vault/${vault}/Ziel neu.md`);
  await openNote(page, "Tabelle.md");
  await cursor(page, -1);
  await table.locator("a.internal-link", { hasText: /^Ziel$/ }).click();
  await expect.poll(() => hash(page)).toBe(`#/vault/${vault}/Ziel.md`);
  await openNote(page, "Tabelle.md");
  await cursor(page, -1);
  await table.locator("a.tag").click();
  expect(await hash(page)).toBe(`#/vault/${vault}/Tabelle.md`);
  await expect(page.getByPlaceholder(/Volltextsuche/)).toHaveValue("tag:tag");
  await page.keyboard.press("Escape");
  await expect(page.locator(".modal-backdrop")).toHaveCount(0);
});

/* ---------------- Q-15 ---------------- */

test("Q-15: Markdown links to notes, headings and anchors stay in the vault (reading view and Mod+click)", async ({
  context,
}) => {
  const pages = context.pages().length;
  await openNote(page, "MdLinks.md");
  await page.getByRole("button", { name: "Leseansicht" }).click();
  const link = (t: string) =>
    page.locator(".markdown-body a", { hasText: new RegExp(`^${t}$`) });
  await link("oben").click();
  await expect(
    page.locator(".markdown-body h2", { hasText: "Abschnitt" }),
  ).toBeInViewport();
  expect(await hash(page)).toBe(`#/vault/${vault}/MdLinks.md`);
  await link("x").click();
  await expect.poll(() => hash(page)).toBe(`#/vault/${vault}/Ziel neu.md`);
  await expect.poll(() => cursorLine(page).catch(() => "")).toBe("## Teil");
  await openNote(page, "MdLinks.md");
  await cursor(page, -1);
  // 2.26 (T2): the reopened note continues where it was – scrolled to the top again until that has settled.
  await expect(async () => {
    await page
      .locator(".cm-content")
      .evaluate((el) =>
        ((el as any).cmTile ?? (el as any).cmView).view.scrollDOM.scrollTo(0, 0),
      );
    await expect(page.locator(".cm-md-link", { hasText: /^oben$/ })).toBeInViewport({ timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await page
    .locator(".cm-md-link", { hasText: /^oben$/ })
    .click({ modifiers: [mod] });
  await expect.poll(() => cursorLine(page)).toBe("## Abschnitt");
  await page
    .locator(".cm-content")
    .evaluate((el) =>
      ((el as any).cmTile ?? (el as any).cmView).view.scrollDOM.scrollTo(0, 0),
    );
  await page
    .locator(".cm-md-link", { hasText: /^Neu$/ })
    .click({ modifiers: [mod] });
  await expect.poll(() => hash(page)).toBe(`#/vault/${vault}/Ziel neu.md`);
  expect(context.pages().length).toBe(pages);
});

/* ---------------- Q-24 / Q-55 ---------------- */

test('Q-24/Q-55: deleted pictures and folders come back by "Rückgängig" or "Gelöschte Dateien"; read-protected ones do not', async () => {
  await page.goto(`/#/vault/${vault}`);
  await page.reload();
  await expand(page, "Anhänge");
  const confirmDelete = async (text: RegExp) => {
    const dlg = page.getByRole("dialog").or(page.getByRole("alertdialog"));
    await expect(dlg).toContainText(text);
    await dlg.getByRole("button", { name: "Löschen" }).click();
  };
  // A picture: toast with "Rückgängig".
  await row(page, "Anhänge/weg.png").click({ button: "right" });
  await menuItem(page, /^Löschen/).click();
  await confirmDelete(/Anhänge\/weg\.png/);
  const undo = toast(page, "„weg.png“ gelöscht");
  await expect(undo).toBeVisible();
  await undo.getByRole("button", { name: "Rückgängig" }).click();
  await expect(toast(page, "„weg.png“ wiederhergestellt")).toBeVisible();
  await expect.poll(tree).toContain("Anhänge/weg.png");
  // A folder: the question counts the files; restored from "Gelöschte Dateien".
  await row(page, "Loesch").click({ button: "right" });
  await menuItem(page, /^Löschen/).click();
  await confirmDelete(/„Loesch“ und die 2 Dateien darin/);
  await expect(
    toast(page, "„Loesch“ gelöscht").getByRole("button", {
      name: "Rückgängig",
    }),
  ).toBeVisible();
  await expect
    .poll(async () => (await tree()).filter((p) => p.startsWith("Loesch")))
    .toEqual([]);
  await row(page, "Wandern.md").click({ button: "right" });
  await menuItem(page, /^Löschen/).click();
  await confirmDelete(/Wandern\.md/);
  await palette(page, "Gelöschte Dateien");
  await page.getByRole("option", { name: /Gelöschte Dateien/ }).click();
  const dlg = page
    .getByRole("dialog", { name: /Gelöschte Dateien/ })
    .or(page.locator(".modal", { hasText: "Gelöschte Dateien" }));
  await expect(dlg).toContainText("Wandern");
  // 2.18.3 (Q-187): rows are options of a listbox; the second line names the folder, not the path again.
  await expect(dlg.getByRole("option", { name: /^Loesch/ })).toContainText("2 Dateien · Papierkorb");
  await dlg.getByRole("option", { name: /^Loesch/ }).click();
  await dlg.getByRole("button", { name: /Wiederherstellen/ }).click();
  await expect(toast(page, "„Loesch“ wiederhergestellt")).toBeVisible();
  await expect
    .poll(tree)
    .toEqual(expect.arrayContaining(["Loesch/n1.md", "Loesch/Unter/n2.md"]));
  // A read-protected folder: no "Rückgängig", not in the vault trash.
  await unlock("weg");
  await page.reload();
  await row(page, "WegSchutz").click({ button: "right" });
  await menuItem(page, /^Löschen/).click();
  // Q-113 (wave 4): the question names what is lost – here the whole folder.
  await confirmDelete(
    /Der Ordner ist lesegeschützt und lässt sich danach nicht wiederherstellen/,
  );
  const gone = toast(page, "„WegSchutz“ gelöscht");
  await expect(gone).toBeVisible();
  await expect(gone.getByRole("button", { name: "Rückgängig" })).toHaveCount(0);
  const trash = (await api.get(`/vaults/${vault}/trash`)).items as {
    path: string;
  }[];
  expect(trash.map((i) => i.path)).toEqual(["Wandern.md"]);
});

/* ---------------- Q-25 ---------------- */

test("Q-25: the tree and the tabs work by keyboard (one tab stop, arrows, Home/End, Enter, Space, Delete with focus after)", async () => {
  await openNote(page, "Ziel.md");
  await openNote(page, "Liste.md");
  // Shown while the header is hovered or focused (2.18.3, Q-181).
  await page.locator(".sidebar-header").first().hover();
  await page.getByRole("button", { name: "Alle einklappen" }).click();
  // The last button of the header (2.18.3: "Alle einklappen" follows the vault name; 2.24: folder, base and
  // upload sit behind the "+" "Neu …", which is now the last button).
  await page.locator(".sidebar-header").first().getByRole("button", { name: "Neu …" }).focus();
  await page.keyboard.press("Tab");
  // 2.19.1 (B-15): this vault has no bookmarks, so no tab row of the left column sits in between.
  await expect(page.getByRole("tab", { name: "Dateien", exact: true })).toHaveCount(0);
  const focused = () =>
    page.evaluate(
      () =>
        (document.activeElement as HTMLElement).dataset.path ??
        document.activeElement!.getAttribute("role"),
    );
  await expect.poll(focused).toBe("Liste.md");
  await page.keyboard.press("Home");
  await expect.poll(focused).toBe("Anhänge");
  await page.keyboard.press("ArrowRight");
  await expect(row(page, "Anhänge")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowRight");
  await expect.poll(focused).toBe("Anhänge/bild.png");
  await page.keyboard.press("ArrowLeft");
  await expect.poll(focused).toBe("Anhänge");
  await page.keyboard.press("ArrowLeft");
  await expect(row(page, "Anhänge")).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press(" ");
  await expect(row(page, "Anhänge")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect.poll(focused).toBe("Anhänge/weg.png");
  await page.keyboard.press("Delete");
  await expect(
    page.getByRole("dialog").or(page.getByRole("alertdialog")),
  ).toContainText("Anhänge/weg.png");
  await page.keyboard.press("Enter");
  await expect(row(page, "Anhänge/weg.png")).toHaveCount(0);
  // The focus stays in the tree (the next row).
  await expect
    .poll(() =>
      page.evaluate(() =>
        (document.activeElement as HTMLElement).closest("[role=tree]")
          ? "tree"
          : document.activeElement!.outerHTML.slice(0, 120),
      ),
    )
    .toBe("tree");
  await page.keyboard.press("End");
  await expect.poll(focused).toBe("Ziel.md");
  await page.keyboard.press("Enter");
  await expect.poll(() => hash(page)).toBe(`#/vault/${vault}/Ziel.md`);
  // Tabs: one tab stop, ←/→, Enter, Delete (focus stays in the tab bar).
  // The tab bar of the notes (2.19: the side columns have tabs of their own).
  const tabs = page.locator(".tabbar").getByRole("tab");
  for (const f of ["Liste.md", "Tabelle.md", "Props.md"])
    await row(page, f).click({ modifiers: [mod] });
  await expect.poll(() => tabs.count()).toBeGreaterThanOrEqual(3);
  const before = await tabs.count();
  await page.locator('.tabbar [role=tab][aria-selected="true"]').focus();
  await page.keyboard.press("ArrowLeft");
  const name = await page.evaluate(() => document.activeElement!.textContent);
  await page.keyboard.press("Enter");
  await expect(page.locator('.tabbar [role=tab][aria-selected="true"]')).toHaveText(
    name!,
  );
  await page.locator('.tabbar [role=tab][aria-selected="true"]').focus();
  await page.keyboard.press("Delete");
  await expect(tabs).toHaveCount(before - 1);
  await expect
    .poll(() =>
      page.evaluate(() =>
        document.activeElement!.getAttribute("role") === "tab"
          ? "tab"
          : document.activeElement!.outerHTML.slice(0, 120),
      ),
    )
    .toBe("tab");
});

/* ---------------- Q-31 ---------------- */

test("Q-31: renaming updates links in properties and `[[x\\|Alias]]` in tables; both count as backlinks", async () => {
  const backlinks = async (path: string) =>
    (await api.get(`/vaults/${vault}/links?path=${encodeURIComponent(path)}`))
      .backlinks as { path: string; count: number }[];
  expect(await backlinks("Umben.md")).toEqual([
    expect.objectContaining({ path: "Props.md", count: 2 }),
  ]);
  await page.goto(`/#/vault/${vault}`);
  await page.reload();
  await row(page, "Umben.md").click({ button: "right" });
  await menuItem(page, /^Umbenennen/).click();
  const field = page.locator(".tree-item input");
  await field.fill("Umbenannt");
  await field.press("Enter");
  await expect
    .poll(() => read("Props.md"))
    .toBe(
      '---\nverwandt: "[[Umbenannt]]"\n---\n# Props\n\n| Spalte | Link |\n| --- | --- |\n| a | [[Umbenannt\\|Alias]] |\n',
    );
  await expect
    .poll(() => backlinks("Umbenannt.md"))
    .toEqual([expect.objectContaining({ path: "Props.md", count: 2 })]);
});

/* ---------------- Q-35 ---------------- */

test("Q-35: a template with frontmatter merges into the note’s frontmatter (Live Preview and reading view)", async () => {
  await openNote(page, "MitFM.md");
  await cursor(page, -1);
  await palette(page, "Vorlage einfügen");
  await page.getByRole("option", { name: /Vorlage einfügen/ }).click();
  await page.getByRole("option", { name: /Mit FM/ }).click();
  await expect
    .poll(() => doc(page))
    .toBe(
      "---\ntitel: alt\ntags:\n  - vorlage\nstatus: neu\n---\n# MitFM\n\nInhalt\nVorlagentext MitFM\n",
    );
  // Reading view, note without a final line break.
  await openNote(page, "MitFM2.md");
  await page.getByRole("button", { name: "Leseansicht" }).click();
  await palette(page, "Vorlage einfügen");
  await page.getByRole("option", { name: /Vorlage einfügen/ }).click();
  await page.getByRole("option", { name: /Mit FM/ }).click();
  await expect(toast(page, "Vorlage „Mit FM“ eingefügt").last()).toBeVisible();
  await expect
    .poll(() => read("MitFM2.md"))
    .toBe(
      "---\ntitel: zwei\ntags:\n  - vorlage\nstatus: neu\n---\n# MitFM2\n\nEnde ohne Umbruch\nVorlagentext MitFM2\n",
    );
  expect((await read("MitFM2.md")).match(/^---$/gm)).toHaveLength(2);
  await page.getByRole("button", { name: "Bearbeiten" }).click();
});

/* ---------------- Q-38 / Q-40 ---------------- */

test("Q-38/Q-40: Tab renumbers numbered lists; `- [/]` is a done task; Mod+F searches in the reading view", async () => {
  await openNote(page, "Liste.md");
  await cursor(page, (await doc(page)).indexOf("Drei") + 2);
  await page.keyboard.press("Tab");
  await expect
    .poll(() => doc(page))
    .toBe("# Liste\n\n1. Eins\n2. Zwei\n    1. Drei\n3. Vier\n");
  await page.keyboard.press("Shift+Tab");
  await expect
    .poll(() => doc(page))
    .toBe("# Liste\n\n1. Eins\n2. Zwei\n3. Drei\n4. Vier\n");
  await openNote(page, "Aufgaben.md");
  await cursor(page, -1);
  await expect(page.locator(".cm-task-checkbox")).toHaveCount(3);
  await page.getByRole("button", { name: "Leseansicht" }).click();
  const boxes = page.locator(".markdown-body input[type=checkbox]");
  await expect(boxes).toHaveCount(3);
  await expect(boxes.nth(0)).toBeChecked();
  await expect(boxes.nth(1)).toBeChecked();
  await expect(boxes.nth(2)).not.toBeChecked();
  await page.locator(".markdown-body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press(`${mod}+f`);
  const find = page.getByLabel("In Notiz suchen");
  await expect(find).toBeFocused();
  await find.fill("Suchwort");
  await expect(page.getByText("1 von 3")).toBeVisible();
  await find.press("Enter");
  await expect(page.getByText("2 von 3")).toBeVisible();
  await find.press("Escape");
  await page.getByRole("button", { name: "Bearbeiten" }).click();
});

/* ---------------- Q-39 ---------------- */

test("Q-39: the English interface has no German leftovers at tasks and tables", async () => {
  await api.patch("/auth/me/settings", {
    locale: { language: "en", timeZone: "auto" },
  });
  try {
    await openNote(page, "Aufgaben.md");
    await page.reload();
    await expect(page.locator(".cm-content")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Reading view" }),
    ).toBeVisible();
    await cursor(page, -1);
    await expect(page.locator(".cm-task-checkbox").first()).toHaveAttribute(
      "aria-label",
      "Task done",
    );
    await expect(page.locator(".cm-task-checkbox").last()).toHaveAttribute(
      "aria-label",
      "Task open",
    );
    await openNote(page, "Tabelle.md");
    await cursor(page, -1);
    await expect(page.locator(".cm-table-widget")).toHaveAttribute(
      "title",
      "Click to edit",
    );
  } finally {
    await api.patch("/auth/me/settings", {
      locale: { language: "auto", timeZone: "auto" },
    });
  }
});

/* ---------------- Q-61 ---------------- */

test("Q-61: anchors, link titles and reference definitions are no tags (index, Live Preview, reading view); an embedded heading has its id prefix once", async () => {
  const note = [
    "# Anker",
    "",
    "[oben](#Abschnitt) und [a](#sq 'Titel #t1') und [b](<#spitz> \"T #t3\")",
    "",
    "Text mit #echt im Satz.",
    "",
    "## Abschnitt",
    "",
    "[r]: #refa",
    '[s]: #refb "Titel #t2"',
    "",
  ].join("\n");
  await api.post(`/vaults/${vault}/files`, {
    path: "Anker.md",
    type: "file",
    content: note,
  });
  await api.post(`/vaults/${vault}/files`, {
    path: "Huelle.md",
    type: "file",
    content: "# Huelle\n\n![[Anker]]\n",
  });
  const tags = async () =>
    ((await api.get(`/vaults/${vault}/tags`)).tags as { tag: string }[]).map(
      (t) => t.tag.toLowerCase(),
    );
  await expect.poll(tags).toContain("echt");
  const all = await tags();
  for (const t of ["abschnitt", "sq", "t1", "t2", "t3", "spitz", "refa", "refb"])
    expect(all, t).not.toContain(t);
  // Live Preview: only #echt is a tag. (Reloaded: the English UI of Q-39 is still in memory.)
  await openNote(page, "Anker.md");
  await page.reload();
  await expect(page.getByRole("button", { name: "Leseansicht" })).toBeVisible();
  await cursor(page, 0);
  await expect(page.locator(".cm-content .cm-tag")).toHaveCount(1);
  await expect(page.locator(".cm-content .cm-tag")).toHaveAttribute(
    "data-tag",
    "echt",
  );
  // The reading view likewise.
  await readingView(page);
  await expect(page.locator(".markdown-body a.tag")).toHaveText(["#echt"]);
  await page.getByRole("button", { name: "Bearbeiten" }).click();
  // The heading of the embedded note: "user-content-" once.
  await openNote(page, "Huelle.md");
  await readingView(page);
  const body = page.locator(".markdown-body");
  await expect(body).toContainText("Text mit");
  await expect(body.locator("h2#user-content-abschnitt")).toHaveCount(1);
  await expect(body.locator('[id^="user-content-user-content-"]')).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Bearbeiten" }).click();
});

/* ---------------- Q-10 ---------------- */

test("Q-10: after logging out, the next user of the browser sees neither the tabs nor the open folders, and no offline copies remain", async ({
  browser,
}) => {
  const ctx = await browser.newContext({
    viewport: { width: 1400, height: 1000 },
    locale: "de-DE",
  });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => {
    throw e;
  });
  await signIn(p, admin);
  await p.request.post(
    `/api/v1/vaults/${vault}/protections/${prot.tresor}/unlock`,
    { headers: CSRF, data: { password: PW } },
  );
  await openNote(p, "Tresor/Geheim.md");
  await expand(p, "Tresor");
  await row(p, "Ziel.md").click({ modifiers: [mod] });
  await expect(p.getByRole("tab", { name: /Geheim/ })).toBeVisible();
  await expect(p.getByRole("tab", { name: /Ziel/ })).toBeVisible();
  await expect
    .poll(() =>
      p.evaluate(
        async () =>
          (await indexedDB.databases()).filter((d) =>
            d.name?.startsWith("vault:"),
          ).length,
      ),
    )
    .toBeGreaterThan(0);
  await p.waitForTimeout(1000);
  // Log out from the account dialog.
  await p.goto("/#/");
  await p.getByRole("button", { name: "Konto" }).first().click();
  await p.getByRole("menuitem", { name: "Konto & Profil" }).click();
  await p
    .locator(".modal")
    .getByRole("button", { name: "Abmelden" })
    .first()
    .click();
  await expect(p.getByLabel("Benutzername")).toBeVisible();
  await expect
    .poll(() =>
      p.evaluate(async () =>
        (await indexedDB.databases())
          .filter((d) => d.name?.startsWith("vault:"))
          .map((d) => d.name),
      ),
    )
    .toEqual([]);
  // The reader in the same browser.
  await p.getByLabel("Benutzername").fill(reader.username);
  await p.getByLabel("Passwort").fill(reader.password);
  await p.getByRole("button", { name: "Anmelden" }).click();
  await expect(p.getByRole("heading", { name: "Meine Vaults" })).toBeVisible();
  await p.goto(`/#/vault/${vault}`);
  await expect(row(p, "Tresor")).toBeVisible();
  await expect(p.locator(".tabbar").getByRole("tab")).toHaveCount(0);
  await expect(row(p, "Tresor")).toHaveAttribute("aria-expanded", "false");
  expect(
    await p.evaluate(() =>
      Object.entries(localStorage).some(
        ([k, v]) => !k.includes("@") && /Geheim/.test(v),
      ),
    ),
  ).toBe(false);
  // Back as admin: the own tabs return.
  await p.goto("/#/");
  await p.getByRole("button", { name: "Konto" }).first().click();
  await p.getByRole("menuitem", { name: "Konto & Profil" }).click();
  await p
    .locator(".modal")
    .getByRole("button", { name: "Abmelden" })
    .first()
    .click();
  await signIn(p, admin);
  await p.goto(`/#/vault/${vault}`);
  await expect(p.getByRole("tab", { name: /Ziel/ })).toBeVisible();
  await ctx.close();
});
