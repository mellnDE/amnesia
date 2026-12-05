import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { expect, test, type Browser, type Page } from "./pw";
import YAML from "yaml";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.18.3, tester B (links and server). Q-171: a rename keeps the frontmatter of linking notes valid (`'`, `[1]`,
 * multi-line values), properties and tags stay; Q-172: Markdown links keep `& , + ; = @ $` readable; Q-173: a rename
 * to a name used elsewhere gives foreign short links the path; Q-174: case-only folder renames leave no ghost; Q-175:
 * links in `%%…%%`; Q-176: a Markdown link as a whole property value; Q-177: `Teil 1.2` is not `Teil 12`, slug links
 * still work; Q-178: a Markdown table of contents with `#` and `)`; Q-179: `![300](x.png)`; links with `./` and `/`;
 * Q-192: search operators in the vault and the global search; Q-193: a folder through the trash keeps its history;
 * Q-196/Q-197: changes from outside with an open note, S-63; Q-199: a large note typed in from two windows while it
 * changes on disk; Q-201: a rename right after the first opening of a vault imported from outside.
 */

const admin = seed.admin;
const lena = seed.users.find((u) => u.username === "lena")!;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const mod = process.platform === "darwin" ? "Meta" : "Control";
let page: Page;
const api = {
  get: async (url: string, p = page) => (await p.request.get(`/api/v1${url}`)).json(),
  post: (url: string, data: unknown = {}, p = page) => p.request.post(`/api/v1${url}`, { headers: CSRF, data }),
  patch: (url: string, data: unknown, p = page) => p.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown, p = page) => p.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string, p = page) => p.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser, user = admin, width = 1280) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, locale: "de-DE" });
  const p = await ctx.newPage();
  await p.goto("/");
  await p.getByLabel("Benutzername").fill(user.username);
  await p.getByLabel("Passwort").fill(user.password);
  await p.getByRole("button", { name: "Anmelden" }).click();
  await expect(p.getByRole("heading", { name: "Meine Vaults" }).or(p.getByRole("tree", { name: "Dateien" }))).toBeVisible();
  return p;
}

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

function chunk(type: string, data: Buffer) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const td = Buffer.concat([Buffer.from(type), data]);
  let c = 0xffffffff;
  for (const x of td) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE((c ^ 0xffffffff) >>> 0);
  return Buffer.concat([len, td, crc]);
}
function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) row.set(rgb, 1 + x * 3);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** A vault of its own per topic, so that the tests do not see each other's files. */
async function newVault(name: string, files: Record<string, string | Buffer> = {}, settings?: unknown) {
  const id = (await (await api.post("/vaults", { name })).json()).vault.id as string;
  if (settings) expect((await api.put(`/vaults/${id}/settings`, settings)).status()).toBe(200);
  for (const [p, content] of Object.entries(files)) {
    if (typeof content === "string") expect((await api.post(`/vaults/${id}/files`, { path: p, type: "file", content })).status()).toBe(200);
    else
      expect(
        (await page.request.put(`/api/v1/vaults/${id}/raw?path=${encodeURIComponent(p)}`, { headers: { ...CSRF, "Content-Type": "application/octet-stream" }, data: content })).status(),
      ).toBe(200);
  }
  return id;
}
const read = async (v: string, p: string) => (await api.get(`/vaults/${v}/content?path=${encodeURIComponent(p)}`)).content as string;
const move = (v: string, from: string, to: string) => api.patch(`/vaults/${v}/files`, { from, to });
const tree = async (v: string) => ((await api.get(`/vaults/${v}/tree`)).entries as { path: string }[]).map((e) => e.path);
const backlinks = async (v: string, p: string) =>
  ((await api.get(`/vaults/${v}/links?path=${encodeURIComponent(p)}`)).backlinks as { path: string; count: number }[]).map((b) => b.path).sort();
const frontmatter = (text: string) => /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? null;
const yamlErrors = (text: string) => YAML.parseDocument(frontmatter(text) ?? "").errors.map((e) => e.message);

async function openNote(p: Page, v: string, file: string) {
  await p.goto(`/#/vault/${v}/${encodeURIComponent(file)}`);
  await expect(p.locator(".cm-content").or(p.locator(".markdown-body:not(.cm-note-embed)"))).toBeVisible();
  // goto to another address of the same page returns at once: the reading view seen may still be the note before,
  // whose "Bearbeiten" goes away with it (2.25.1, serial full run). Tried again until the editor shows.
  await expect(async () => {
    if (await p.locator(".markdown-body:not(.cm-note-embed)").isVisible()) await p.getByRole("button", { name: "Bearbeiten" }).click({ timeout: 1000 });
    await expect(p.locator(".cm-content")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(p.locator(".cm-content")).toBeVisible();
  await expect.poll(() => doc(p)).not.toBe("");
}
async function readingView(p: Page) {
  if (await p.locator(".cm-content").isVisible()) await p.getByRole("button", { name: "Leseansicht" }).click();
  await expect(p.locator(".markdown-body:not(.cm-note-embed)")).toBeVisible();
}
const doc = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    return ((el?.cmTile ?? el?.cmView)?.view?.state.doc.toString() ?? "") as string;
  });
const view = (p: Page, fn: string, arg?: unknown) =>
  p.evaluate(
    ([fn, arg]) => {
      const el = document.querySelector(".cm-content") as any;
      const v = (el.cmTile ?? el.cmView).view;
      return new Function("v", "arg", fn)(v, arg);
    },
    [fn, arg] as const,
  );
const cursorLine = (p: Page) => view(p, "return v.state.doc.lineAt(v.state.selection.main.head).text") as Promise<string>;
const toTop = (p: Page) => view(p, "v.dispatch({ selection: { anchor: v.state.doc.length } }); v.scrollDOM.scrollTo(0, 0);");
const hashPath = (p: Page) => p.evaluate(() => decodeURIComponent(location.hash));
const row = (p: Page, file: string) => p.locator(`.tree-item[data-path="${file}"]`);

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired) await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  // lena reads (S-63, Q-192); she may exist from another spec of the same run.
  await api.post("/admin/users", { username: lena.username, password: lena.password, displayName: lena.displayName });
});

/* ---------------- Q-171 ---------------- */

test("Q-171: renames keep the frontmatter of linking notes valid – properties and tags stay", async () => {
  const q = [
    "---",
    "single: '[[Ziel]]'",
    'double: "[[Ziel]]"',
    "liste:",
    "  - '[[Ziel|Alias]]'",
    '  - "[[Ziel#Teil A]]"',
    "mehrzeilig: 'Siehe [[Ziel]]",
    "",
    "  zweite Zeile'",
    "gefaltet: >-",
    "  Siehe [[Ziel]]",
    "  weiter",
    "block: |",
    "  [[Ziel]]",
    "zahl: 7",
    "tags: [alpha, beta]",
    "---",
    "Text [[Ziel]] #gamma",
    "",
  ].join("\n");
  const v = await newVault("Paket 2183 B 171", { "Ziel.md": "# Ziel\n\n## Teil A\n", "Quellen/Q.md": q });
  for (const to of ["Rock'n'Roll.md", "FZ [1].md"]) {
    const from = to === "FZ [1].md" ? "Rock'n'Roll.md" : "Ziel.md";
    expect((await move(v, from, to)).status()).toBe(200);
    await expect.poll(async () => (await read(v, "Quellen/Q.md")).includes(`[[${from.slice(0, -3)}`)).toBe(false);
    const text = await read(v, "Quellen/Q.md");
    expect(yamlErrors(text), text).toEqual([]);
    const data = YAML.parse(frontmatter(text)!);
    expect(data.tags).toEqual(["alpha", "beta"]);
    expect(data.zahl).toBe(7);
    expect(await backlinks(v, to)).toEqual(["Quellen/Q.md"]);
  }
  expect(await read(v, "Quellen/Q.md")).toContain("single: '[FZ \\[1\\]](../FZ%20%5B1%5D.md)'");
  expect((await api.get(`/vaults/${v}/tags`)).tags).toEqual(
    expect.arrayContaining([{ tag: "alpha", count: 1 }, { tag: "beta", count: 1 }, { tag: "gamma", count: 1 }]),
  );
  // In the browser: the properties view and the tags of the note are there.
  await openNote(page, v, "Quellen/Q.md");
  const props = page.getByRole("group", { name: "Eigenschaften" });
  await expect(props.locator(".property-key", { hasText: "zahl" })).toBeVisible();
  await expect(props.getByLabel("zahl")).toHaveValue("7");
  await expect(props.locator(".chip-tag", { hasText: "alpha" })).toBeVisible();
  await expect(props.locator(".chip-tag", { hasText: "beta" })).toBeVisible();
  await expect(page.locator(".right-tags, .tag-cloud").first()).toContainText("#gamma");
});

/* ---------------- Q-172, Q-175, Q-176 ---------------- */

test("Q-172/Q-175/Q-176: Markdown links stay readable, comment links and whole property links follow", async () => {
  const v = await newVault(
    "Paket 2183 B 172",
    {
      "Ziel.md": "# Ziel\n",
      "Bild.png": png(4, 4, [200, 40, 40]),
      "Ordner/Q.md": "[a](../Ziel.md) ![b](../Bild.png)\n",
      "Q2.md": "[a](Ziel.md) ![b](Bild.png)\n",
      "K.md": "Text %%[[Ziel]]%% und %%\n[[Ziel#x]]\n%%\n",
      "P.md": '---\nquelle: "[Ziel](Ziel.md)"\nblock: |\n  [Ziel](Ziel.md)\n---\nkein Link im Text\n',
    },
    { files: { linkFormat: "shortest", useWikilinks: false, updateLinks: true } },
  );
  await expect.poll(() => backlinks(v, "Ziel.md")).toEqual(["K.md", "Ordner/Q.md", "P.md", "Q2.md"]);
  expect((await move(v, "Ziel.md", "Smith, John & Co.md")).status()).toBe(200);
  await expect.poll(() => read(v, "Q2.md")).toBe("[a](Smith,%20John%20&%20Co.md) ![b](Bild.png)\n");
  expect(await read(v, "Ordner/Q.md")).toBe("[a](../Smith,%20John%20&%20Co.md) ![b](../Bild.png)\n");
  expect((await move(v, "Smith, John & Co.md", "a+b;c=d@e$f.md")).status()).toBe(200);
  await expect.poll(() => read(v, "Q2.md")).toBe("[a](a+b;c=d@e$f.md) ![b](Bild.png)\n");
  expect((await move(v, "Bild.png", "Bild & Co, 1+1=2.png")).status()).toBe(200);
  await expect.poll(() => read(v, "Ordner/Q.md")).toBe("[a](../a+b;c=d@e$f.md) ![b](../Bild%20&%20Co,%201+1=2.png)\n");
  expect(await read(v, "K.md")).toBe("Text %%[[a+b;c=d@e$f]]%% und %%\n[[a+b;c=d@e$f#x]]\n%%\n");
  const p = await read(v, "P.md");
  expect(p).toBe('---\nquelle: "[Ziel](a+b;c=d@e$f.md)"\nblock: |\n  [Ziel](a+b;c=d@e$f.md)\n---\nkein Link im Text\n');
  expect(yamlErrors(p)).toEqual([]);
  expect(await backlinks(v, "a+b;c=d@e$f.md")).toEqual(["K.md", "Ordner/Q.md", "P.md", "Q2.md"]);
  // The written links open the right files.
  await openNote(page, v, "Q2.md");
  await page.locator(".cm-md-link", { hasText: /^a$/ }).click({ modifiers: [mod] });
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${v}/a+b;c=d@e$f.md`);
  await openNote(page, v, "Ordner/Q.md");
  await expect(page.locator(".cm-content img[src]")).toHaveCount(1);
  await expect.poll(() => page.locator(".cm-content img[src]").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(4);
});

/* ---------------- Q-173 ---------------- */

test("Q-173: a rename to a name used elsewhere gives foreign short links the path (notes and pictures)", async () => {
  const v = await newVault("Paket 2183 B 173", {
    "A/Projekt.md": "a\n",
    "X/Eins.md": "1\n",
    "X/Q.md": "[[Projekt]] [[Eins]]\n",
    "Root.md": "[[Projekt]] ![[logo.png]]\n",
    "Bilder/logo.png": png(4, 4, [40, 40, 200]),
    "X/alt.png": png(4, 4, [40, 200, 40]),
  });
  await expect.poll(() => backlinks(v, "A/Projekt.md")).toEqual(["Root.md", "X/Q.md"]);
  expect((await move(v, "X/Eins.md", "X/Projekt.md")).status()).toBe(200);
  expect((await move(v, "X/alt.png", "X/logo.png")).status()).toBe(200);
  await expect.poll(() => read(v, "Root.md")).toBe("[[A/Projekt]] ![[Bilder/logo.png]]\n");
  expect(await read(v, "X/Q.md")).toBe("[[A/Projekt]] [[X/Projekt]]\n");
  expect(await backlinks(v, "A/Projekt.md")).toEqual(["Root.md", "X/Q.md"]);
  expect(await backlinks(v, "X/Projekt.md")).toEqual(["X/Q.md"]);
});

/* ---------------- Q-174, Q-196, Q-197 ---------------- */

test("Q-174/Q-197: case-only folder renames leave no ghost, in the tree and after a reload; also from outside", async () => {
  const v = await newVault(
    "Paket 2183 B 174",
    { "bilder/Notiz.md": "# Notiz\n", "bilder/Foto.png": png(8, 4, [10, 10, 10]), "Q.md": "![[bilder/Foto.png|200]] [[bilder/Notiz]] [m](bilder/Notiz.md)\n" },
    { files: { linkFormat: "absolute" } },
  );
  const dir = findVaultDir(v);
  await openNote(page, v, "Q.md");
  await row(page, "bilder").dblclick();
  await page.locator(".tree-item input.inline-rename-input").fill("Bilder");
  await page.keyboard.press("Enter");
  await expect(row(page, "Bilder")).toHaveCount(1);
  await expect(row(page, "bilder")).toHaveCount(0);
  await expect.poll(() => read(v, "Q.md")).toBe("![[Bilder/Foto.png|200]] [[Bilder/Notiz]] [m](Bilder/Notiz.md)\n");
  expect((await tree(v)).filter((p) => /bilder/i.test(p))).toEqual(["Bilder", "Bilder/Foto.png", "Bilder/Notiz.md"]);
  await page.reload();
  await expect(row(page, "Bilder")).toHaveCount(1);
  await expect(row(page, "bilder")).toHaveCount(0);
  if ((await row(page, "Bilder").getAttribute("aria-expanded")) !== "true") await row(page, "Bilder").click();
  await expect(page.locator('.tree-item[data-path$="otiz.md"]')).toHaveCount(1);

  // From outside, only the spelling, while a note in it is open: the tree follows, the note is not written back.
  await openNote(page, v, "Bilder/Notiz.md");
  const before = fs.readFileSync(path.join(dir, "Bilder", "Notiz.md"), "utf8");
  fs.renameSync(path.join(dir, "Bilder"), path.join(dir, "tmp-x"));
  fs.renameSync(path.join(dir, "tmp-x"), path.join(dir, "BILDER"));
  await expect.poll(async () => (await tree(v)).filter((p) => /bilder/i.test(p)), { timeout: 15_000 }).toEqual(["BILDER", "BILDER/Foto.png", "BILDER/Notiz.md"]);
  await expect(row(page, "BILDER")).toHaveCount(1, { timeout: 15_000 });
  await expect(row(page, "Bilder")).toHaveCount(0);
  await page.waitForTimeout(2000);
  expect(fs.readdirSync(dir).filter((n) => /bilder/i.test(n))).toEqual(["BILDER"]);
  expect(fs.readFileSync(path.join(dir, "BILDER", "Notiz.md"), "utf8")).toBe(before);
});

test("Q-196/Q-197: files and folders changed from outside – the tree follows, an open note is not written back", async () => {
  const v = await newVault("Paket 2183 B 196", { "A/n.md": "# n\n\nInhalt A.\n", "B/n.md": "# n\n\nInhalt B.\n", "Offen.md": "# Offen\n\nErste Zeile.\n" });
  const dir = findVaultDir(v);
  await openNote(page, v, "Offen.md");
  fs.writeFileSync(path.join(dir, "Extern neu.md"), "# Extern neu\n");
  await expect(row(page, "Extern neu.md")).toBeVisible({ timeout: 15_000 });
  fs.writeFileSync(path.join(dir, "Offen.md"), "# Offen\n\nErste Zeile.\n\nVon außen ergänzt.\n");
  await expect.poll(() => doc(page), { timeout: 15_000 }).toContain("Von außen ergänzt.");
  fs.unlinkSync(path.join(dir, "Extern neu.md"));
  await expect(row(page, "Extern neu.md")).toHaveCount(0, { timeout: 15_000 });
  await page.waitForTimeout(1500);
  expect(fs.readFileSync(path.join(dir, "Offen.md"), "utf8")).toBe("# Offen\n\nErste Zeile.\n\nVon außen ergänzt.\n");

  // A folder replaced from outside (mv A x && mv B A) with A/n.md open.
  await openNote(page, v, "A/n.md");
  fs.renameSync(path.join(dir, "A"), path.join(dir, "x"));
  fs.renameSync(path.join(dir, "B"), path.join(dir, "A"));
  await expect.poll(async () => (await tree(v)).filter((p) => /^(A|B|x)(\/|$)/.test(p)), { timeout: 15_000 }).toEqual(["A", "A/n.md", "x", "x/n.md"]);
  await page.waitForTimeout(2500);
  expect(fs.readFileSync(path.join(dir, "A", "n.md"), "utf8")).toBe("# n\n\nInhalt B.\n");
  expect(fs.readFileSync(path.join(dir, "x", "n.md"), "utf8")).toBe("# n\n\nInhalt A.\n");
  await expect.poll(() => doc(page)).toBe("# n\n\nInhalt B.\n");
});

test("S-63: a read-protected folder „Straße“ is not readable as „Strasse“ or in another spelling", async () => {
  const v = await newVault("Paket 2183 B S63", { "Straße/geheim.md": "# geheim\n\nGeheimwort Zwetschge.\n", "Offen/frei.md": "# frei\n\nZwetschge offen.\n" });
  const lenaId = ((await api.get("/admin/users")).users as { id: string; username: string }[]).find((u) => u.username === "lena")!.id;
  expect((await api.put(`/vaults/${v}/members/${lenaId}`, { role: "viewer" })).status()).toBe(200);
  expect((await api.post(`/vaults/${v}/protections`, { path: "Straße", password: "abcd1234", lockRead: true })).status()).toBe(200);
  const ctx = await page.context().browser()!.newContext();
  const r = ctx.request;
  expect((await r.post("/api/v1/auth/login", { headers: CSRF, data: { username: lena.username, password: lena.password } })).status()).toBe(200);
  for (const p of ["Strasse/geheim.md", "STRASSE/geheim.md"]) {
    const res = await r.get(`/api/v1/vaults/${v}/content?path=${encodeURIComponent(p)}`);
    expect(res.status(), p).toBe(404);
    expect(await res.text()).not.toContain("Zwetschge");
  }
  for (const p of ["Straße/geheim.md", "straße/geheim.md", "Straße/GEHEIM.md"]) expect((await r.get(`/api/v1/vaults/${v}/content?path=${encodeURIComponent(p)}`)).status(), p).toBe(423);
  // Q-192: locked notes do not show up in any search, with or without operators.
  for (const q of ["Zwetschge", "Zwetschge path:Stra", "file:geheim", "Zwetschge -offen"]) {
    const own = await (await r.get(`/api/v1/vaults/${v}/search?q=${encodeURIComponent(q)}`)).text();
    const all = await (await r.get(`/api/v1/vaults/search?q=${encodeURIComponent(q)}`)).text();
    expect(own + all, q).not.toContain("geheim");
  }
  await ctx.close();
});

/* ---------------- Q-177, Q-178, ./ and / ---------------- */

test("Q-177/Q-178: heading links find „Teil 1.2“ (not „Teil 12“), slug links still work, the Markdown TOC jumps; ./ and / links open", async () => {
  const fill = (n: number, w: string) => Array.from({ length: n }, (_, i) => `${w} Zeile ${i + 1}.`).join("\n\n");
  const v = await newVault(
    "Paket 2183 B 177",
    {
      "Wurzel.md": "# Wurzel\n",
      "Ordner/Ziel.md": "# Ziel\n",
      "Prog.md": `# Prog\n\n## Teil 12\n\nFalscher Abschnitt zwölf.\n\n${fill(40, "Zwölf")}\n\n## Teil 1.2\n\nRichtiger Abschnitt eins-punkt-zwei.\n\n${fill(40, "Eins")}\n`,
      "Notiz.md": `# Notiz\n\n${fill(40, "Vor")}\n\n## Erste Schritte\n\nHier geht es los.\n\n${fill(40, "Nach")}\n`,
      "Ordner/Quelle.md": "# Quelle\n\n[dot](./Ziel.md) [abs](/Wurzel.md) [up](../Wurzel.md) [absdeep](/Ordner/Ziel.md)\n\n[[Prog#Teil 1.2]]\n\n[[Notiz#erste-schritte]]\n\n![[Prog#Teil 1.2]]\n",
      "Toc.md": `# Toc\n\n\n\n## C# Grundlagen\n\n${fill(30, "A")}\n\n## Teil (a) )\n\n${fill(30, "B")}\n\n## Ende) #wichtig\n\nSchluss.\n`,
    },
    { toc: { linkStyle: "markdown" } },
  );
  for (const [text, want] of [["dot", "Ordner/Ziel.md"], ["abs", "Wurzel.md"], ["up", "Wurzel.md"], ["absdeep", "Ordner/Ziel.md"]]) {
    await openNote(page, v, "Ordner/Quelle.md");
    await page.locator(".cm-md-link", { hasText: new RegExp(`^${text}$`) }).click({ modifiers: [mod] });
    await expect.poll(() => hashPath(page)).toBe(`#/vault/${v}/${want}`);
    await openNote(page, v, "Ordner/Quelle.md");
    await readingView(page);
    await page.locator(".markdown-body a", { hasText: new RegExp(`^${text}$`) }).click();
    await expect.poll(() => hashPath(page)).toBe(`#/vault/${v}/${want}`);
  }
  expect(await backlinks(v, "Ordner/Ziel.md")).toEqual(["Ordner/Quelle.md"]);
  expect(await backlinks(v, "Wurzel.md")).toEqual(["Ordner/Quelle.md"]);
  const graph = await api.get(`/vaults/${v}/graph`);
  const edges = (graph.links ?? graph.edges).map((e: any) => (Array.isArray(e) ? e : [e.source, e.target]).join("→"));
  expect(edges).toEqual(expect.arrayContaining(["Ordner/Quelle.md→Ordner/Ziel.md", "Ordner/Quelle.md→Wurzel.md", "Ordner/Quelle.md→Prog.md", "Ordner/Quelle.md→Notiz.md"]));

  // Q-177 in Live Preview: the jump lands on "Teil 1.2"; a slug link still finds its heading.
  await openNote(page, v, "Ordner/Quelle.md");
  await page.locator(".cm-wikilink, .cm-wikilink-rendered", { hasText: /Teil 1\.2/ }).first().click({ modifiers: [mod] });
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${v}/Prog.md`);
  await expect.poll(() => cursorLine(page)).toBe("## Teil 1.2");
  await openNote(page, v, "Ordner/Quelle.md");
  await page.locator(".cm-wikilink, .cm-wikilink-rendered", { hasText: /erste-schritte/ }).first().click({ modifiers: [mod] });
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${v}/Notiz.md`);
  await expect.poll(() => cursorLine(page)).toBe("## Erste Schritte");
  // Reading view: the embed is "Teil 1.2", the heading ids differ, the link jumps.
  await openNote(page, v, "Ordner/Quelle.md");
  await readingView(page);
  await expect(page.locator(".markdown-body")).toContainText("Richtiger Abschnitt");
  await expect(page.locator(".markdown-body")).not.toContainText("Falscher Abschnitt");
  await page.locator(".markdown-body a.internal-link", { hasText: /Teil 1\.2/ }).first().click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${v}/Prog.md`);
  const heading = page.locator(".markdown-body h2, .cm-line", { hasText: /^(## )?Teil 1\.2$/ }).first();
  await expect(heading).toBeInViewport();
  await openNote(page, v, "Prog.md");
  await readingView(page);
  const ids = await page.locator(".markdown-body h2").evaluateAll((hs) => hs.map((h) => h.id));
  expect(new Set(ids).size).toBe(2);

  // Q-178: the table of contents in Markdown style jumps to headings with "#" and ")".
  await openNote(page, v, "Toc.md");
  await view(page, "v.dispatch({ selection: { anchor: v.state.doc.line(3).from } }); v.focus();");
  await page.locator("body").press(`${mod}+p`);
  await page.getByLabel("Befehl suchen").fill("Inhaltsverzeichnis einfügen");
  await page.keyboard.press("Enter");
  await expect.poll(() => doc(page)).toContain("- [C# Grundlagen](#C%20Grundlagen)");
  expect(await doc(page)).toContain("- [Teil (a) )](#Teil%20%28a%29%20%29)");
  for (const [label, line] of [["C# Grundlagen", "## C# Grundlagen"], ["Teil (a) )", "## Teil (a) )"], ["Ende) #wichtig", "## Ende) #wichtig"]]) {
    // The jump before scrolls in CodeMirror's next frame: up again until the link is in view.
    await expect(async () => {
      await toTop(page);
      await expect(page.locator(".cm-md-link", { hasText: label }).first()).toBeInViewport({ timeout: 500 });
    }).toPass({ timeout: 10_000 });
    await page.locator(".cm-md-link", { hasText: label }).first().click({ modifiers: [mod] });
    await expect.poll(() => cursorLine(page)).toBe(line);
  }
  await readingView(page);
  await page.locator(".markdown-body li a", { hasText: "Teil (a) )" }).click();
  await expect(page.locator(".markdown-body h2", { hasText: "Teil (a) )" })).toBeInViewport();
});

/* ---------------- Q-179 ---------------- */

test("Q-179: ![300](x.png) is 300 px wide with the file name as alt text; dragging writes ![|…](…)", async () => {
  const v = await newVault("Paket 2183 B 179", {
    "Anh/x.png": png(600, 300, [220, 60, 50]),
    "Anh/breit bild.png": png(800, 400, [40, 110, 220]),
    "B.md": "# B\n\n![300](Anh/x.png)\n\n![300x100](Anh/breit%20bild.png)\n\n![Zahl 300](Anh/x.png)\n",
  });
  await openNote(page, v, "B.md");
  await view(page, "v.dispatch({ selection: { anchor: 0 } });");
  const imgs = page.locator(".cm-content img[src]");
  await expect(imgs).toHaveCount(3);
  await expect.poll(() => imgs.nth(0).evaluate((i) => Math.round(i.getBoundingClientRect().width))).toBe(300);
  await expect(imgs.nth(0)).toHaveAttribute("alt", "x");
  await expect.poll(() => imgs.nth(1).evaluate((i) => [Math.round(i.getBoundingClientRect().width), Math.round(i.getBoundingClientRect().height)].join("x"))).toBe("300x100");
  await expect(imgs.nth(1)).toHaveAttribute("alt", "breit bild");
  await expect(imgs.nth(2)).toHaveAttribute("alt", "Zahl 300");
  expect(await imgs.nth(2).evaluate((i) => Math.round(i.getBoundingClientRect().width))).not.toBe(300);
  await readingView(page);
  const rv = page.locator(".markdown-body img");
  await expect.poll(() => rv.nth(0).evaluate((i) => Math.round(i.getBoundingClientRect().width))).toBe(300);
  await expect(rv.nth(0)).toHaveAttribute("alt", "x");
  await page.getByRole("button", { name: "Bearbeiten" }).click();
  await view(page, "v.dispatch({ selection: { anchor: 0 } });");
  const wrap = page.locator(".cm-image-embed").first();
  await wrap.hover();
  const box = (await wrap.locator(".cm-image-resize").boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 40, y, { steps: 3 });
  await page.mouse.move(x - 80, y, { steps: 3 });
  await page.mouse.up();
  await expect.poll(async () => (await doc(page)).split("\n")[2]).toMatch(/^!\[\|2\d\d\]\(Anh\/x\.png\)$/);
});

/* ---------------- Q-192 ---------------- */

test("Q-192: search operators give the same notes in the vault search and the global search, quickly", async () => {
  const words = ["Garten", "Haus", "Reise", "Buch"];
  const files: Record<string, string> = {};
  for (const top of ["Projekte", "Bereiche"])
    for (let i = 0; i < 40; i++) files[`${top}/Sub ${i % 4}/Notiz ${top[0]}${i}.md`] = `# N\n\n${words[i % 4]} Kirsche ${i % 3 ? "Apfel" : ""}\n`;
  const v = await newVault("Paket 2183 B 192", files);
  const paths = async (q: string) => ((await api.get(`/vaults/${v}/search?q=${encodeURIComponent(q)}`)).hits as { path: string }[]).map((h) => h.path);
  const global = async (q: string) =>
    (((await api.get(`/vaults/search?q=${encodeURIComponent(q)}`)).results as { vault: { id: string }; hits: { path: string }[] }[]).find((r) => r.vault.id === v)?.hits ?? []).map((h) => h.path);
  const cases: [string, (p: string) => boolean][] = [
    ["Kirsche path:Projekte", (p) => p.startsWith("Projekte/")],
    ["Kirsche -path:Projekte", (p) => !p.startsWith("Projekte/")],
    ['Kirsche path:"Sub 1"', (p) => p.includes("/Sub 1/")],
    ["Kirsche file:B1", (p) => /^Notiz B1/.test(p.split("/").pop()!)],
    ["Kirsche -Apfel", () => true],
    ["Garten -file:P", (p) => !/^Notiz P/.test(p.split("/").pop()!)],
  ];
  for (const [q, ok] of cases) {
    const t = Date.now();
    const own = await paths(q);
    const ms = Date.now() - t;
    expect(own.length, q).toBeGreaterThan(0);
    expect(own.every(ok), `${q}: ${own}`).toBe(true);
    expect(ms, q).toBeLessThan(2000);
    expect(await global(q), q).toEqual(own.slice(0, 3));
  }
  expect((await paths("Kirsche -Apfel")).length).toBe(28);
  // The search of the start page shows the same top hits.
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Meine Vaults" })).toBeVisible();
  await page.getByRole("button", { name: "Suche öffnen" }).click();
  await page.locator(".overview-search input").fill("Kirsche path:Projekte");
  const want = (await paths("Kirsche path:Projekte")).slice(0, 3);
  const results = page.locator(".overview-search-results");
  // 2.24 (N-02): the hits are options of a listbox (combobox pattern), no longer buttons.
  for (const p of want) await expect(results.getByRole("option", { name: new RegExp(`^${p.split("/").pop()!.slice(0, -3)} `) }).first()).toBeVisible();
  await expect(results).not.toContainText("Notiz B");
  await page.keyboard.press("Escape");
});

/* ---------------- Q-193 ---------------- */

test("Q-193: a folder with many notes goes into the trash and comes back with its history", async () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 120; i++) files[`Gross/Sub ${i % 6}/N${i}.md`] = `# N${i}\n\nText ${i}.\n`;
  files["Verweis.md"] = "[[N7]] [[N8]]\n";
  const v = await newVault("Paket 2183 B 193", files);
  expect((await api.put(`/vaults/${v}/content?path=${encodeURIComponent("Gross/Sub 1/N7.md")}`, { content: "# N7\n\nGeändert vor dem Löschen.\n" })).status()).toBe(200);
  const res = await api.del(`/vaults/${v}/files?path=Gross`);
  expect(res.status()).toBe(200);
  const name = (await res.json()).trash as string;
  expect(name).toBe("Gross");
  expect((await tree(v)).filter((p) => p.startsWith("Gross"))).toEqual([]);
  const t = Date.now();
  const back = await api.post(`/vaults/${v}/trash/restore`, { name });
  expect(back.status()).toBe(200);
  expect(Date.now() - t).toBeLessThan(5000);
  await expect.poll(async () => (await tree(v)).filter((p) => p.startsWith("Gross/") && p.endsWith(".md")).length).toBe(120);
  const versions = (await api.get(`/vaults/${v}/history?path=${encodeURIComponent("Gross/Sub 1/N7.md")}`)).versions as { id: number }[];
  expect(versions.length).toBeGreaterThan(0);
  expect((await api.get(`/vaults/${v}/history/${versions[0].id}`)).content).toContain("Geändert vor dem Löschen.");
  expect(await backlinks(v, "Gross/Sub 1/N7.md")).toEqual(["Verweis.md"]);
  // The history dialog of the restored note lists the version.
  await openNote(page, v, "Gross/Sub 1/N7.md");
  await page.locator("body").press(`${mod}+p`);
  await page.getByLabel("Befehl suchen").fill("Versionsverlauf der Notiz");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog").getByRole("option").first()).toBeVisible();
  await page.keyboard.press("Escape");
});

/* ---------------- Q-199 / Q-195 ---------------- */

test("Q-199/Q-195: two windows type into a large note while it changes on disk – nothing lost or doubled", async ({ browser }) => {
  test.setTimeout(240_000);
  const v = await newVault("Paket 2183 B 199");
  const dir = findVaultDir(v);
  const lines = ["# Gross", ""];
  for (let i = 1; i <= 20000; i++) lines.push(`Zeile ${String(i).padStart(6, "0")} lorem ipsum Text mit etwas Inhalt.`);
  lines[19990] += " Quittenbrot";
  fs.writeFileSync(path.join(dir, "Gross.md"), lines.join("\n") + "\n");
  await expect.poll(async () => (await tree(v)).includes("Gross.md"), { timeout: 15_000 }).toBe(true);
  const other = await login(browser, admin, 1000);
  await openNote(page, v, "Gross.md");
  await openNote(other, v, "Gross.md");
  // The server answers meanwhile.
  let stop = false;
  let maxGap = 0;
  const probe = (async () => {
    while (!stop) {
      const t = Date.now();
      await page.request.get("/api/v1/health");
      maxGap = Math.max(maxGap, Date.now() - t);
      await page.waitForTimeout(100);
    }
  })();
  await view(page, "const l = v.state.doc.line(12); v.dispatch({ selection: { anchor: l.to }, scrollIntoView: true }); v.focus();");
  await view(other, "const l = v.state.doc.line(15000); v.dispatch({ selection: { anchor: l.to }, scrollIntoView: true }); v.focus();");
  const type = async (p: Page, pre: string) => {
    for (let i = 1; i <= 12; i++) await p.keyboard.type(` ${pre}${i}`, { delay: 10 });
  };
  const typing = Promise.all([type(page, "qa"), type(other, "qb")]);
  await page.waitForTimeout(1500);
  const disk = fs.readFileSync(path.join(dir, "Gross.md"), "utf8").split("\n");
  for (let i = 16000; i < 19000; i++) disk[i] = disk[i].replace("Text mit", "TEXT MIT");
  disk.splice(5, 0, "Extern eingefügte Zeile oben.");
  fs.writeFileSync(path.join(dir, "Gross.md"), disk.join("\n"));
  await typing;
  const settled = async () => {
    const [a, b] = [await doc(page), await doc(other)];
    const d = fs.readFileSync(path.join(dir, "Gross.md"), "utf8");
    return a === b && a === d && a.includes(" qa12") && a.includes(" qb12") && a.includes("TEXT MIT");
  };
  await expect.poll(settled, { timeout: 60_000 }).toBe(true);
  stop = true;
  await probe;
  const text = await doc(page);
  for (const pre of ["qa", "qb"])
    for (let i = 1; i <= 12; i++) expect((text.match(new RegExp(` ${pre}${i}(?!\\d)`, "g")) ?? []).length, `${pre}${i}`).toBe(1);
  expect(text.split("TEXT MIT").length - 1).toBe(3000);
  expect(text.split("Extern eingefügte Zeile oben.").length - 1).toBe(1);
  expect(maxGap).toBeLessThan(5000);
  // Searching in it is quick and finds the place.
  const t = Date.now();
  const hits = (await api.get(`/vaults/${v}/search?q=Quittenbrot`)).hits as { path: string; total: number }[];
  expect(Date.now() - t).toBeLessThan(2000);
  expect(hits.map((h) => `${h.path}:${h.total}`)).toEqual(["Gross.md:1"]);
  await other.context().close();
});

/* ---------------- Q-201 ---------------- */

test("Q-201: a rename right after the first opening of a vault filled from outside updates every link", async () => {
  test.setTimeout(120_000);
  const v = await newVault("Paket 2183 B 201");
  const dir = findVaultDir(v);
  // Nothing has read the tree yet: the files come from outside, the first request starts indexing.
  fs.writeFileSync(path.join(dir, "Hub.md"), "# Hub\n");
  for (let s = 0; s < 10; s++) {
    fs.mkdirSync(path.join(dir, `Sub ${s}`));
    for (let i = 0; i < 150; i++) fs.writeFileSync(path.join(dir, `Sub ${s}`, `N${s}-${i}.md`), `# N\n\n${"lorem ipsum ".repeat(200)}\n\nSiehe [[Hub]].\n`);
  }
  const first = page.request.get(`/api/v1/vaults/${v}/tree`);
  await page.waitForTimeout(100);
  expect((await move(v, "Hub.md", "Zentrale Neu.md")).status()).toBe(200);
  await first;
  await expect
    .poll(
      () => {
        let old = 0;
        for (let s = 0; s < 10; s++) for (let i = 0; i < 150; i++) if (fs.readFileSync(path.join(dir, `Sub ${s}`, `N${s}-${i}.md`), "utf8").includes("[[Hub]]")) old++;
        return old;
      },
      { timeout: 30_000 },
    )
    .toBe(0);
  expect((await backlinks(v, "Zentrale Neu.md")).length).toBe(1500);
});
