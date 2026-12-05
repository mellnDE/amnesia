import { expect, test, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.24: link cards. A web link alone on a line becomes a card in the editor, the reading view and AI answers; the
 * server fetches title, picture and description (AI_MOCK: the fake sites of ai-mock-links.ts, *.linkmock.test) and
 * proxies the pictures – the browser never contacts a linked site. Tools: edit, plain link, reload; YouTube plays
 * inline only with "Videos direkt abspielen"; switches per note, per user and for the whole server.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
let page: Page;
let vault = "";
let connection = "";
let modelId = "";
const foreign: string[] = [];
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  patch: (url: string, data: unknown) => page.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
const put = (path: string, content: string) => api.put(`/vaults/${vault}/content?path=${encodeURIComponent(path)}`, { content });
const doc = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    return ((el?.cmTile ?? el?.cmView)?.view?.state.doc.toString() ?? "") as string;
  });
const cursorLine = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector(".cm-content") as any;
    const v = (el.cmTile ?? el.cmView).view;
    return v.state.doc.lineAt(v.state.selection.main.head).text as string;
  });

async function openNote(p: Page, path: string) {
  await p.goto(`/#/vault/${vault}/${encodeURIComponent(path)}`);
  await expect(p.locator(".cm-content").or(p.locator(".markdown-body:not(.cm-note-embed)"))).toBeVisible();
  // goto to another address of the same page returns at once: the reading view seen may still be the note before,
  // whose "Bearbeiten" goes away with it (2.25.1, serial full run). Tried again until the editor shows.
  await expect(async () => {
    if (await p.locator(".reading-view").isVisible()) await p.getByRole("button", { name: "Bearbeiten" }).click({ timeout: 1000 });
    await expect(p.locator(".cm-content")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(p.locator(".cm-content")).toBeVisible();
  await expect.poll(() => doc(p)).not.toBe("");
}

const NOTE = [
  "## Pflanzen",
  "Video zum Aufbinden:",
  "https://www.youtube.com/watch?v=Jf4rN7aQx2E",
  "Härtegrade erklärt:",
  "[Härte](https://seite.linkmock.test/haerte)",
  "https://boese.linkmock.test/x",
  "https://img.linkmock.test/anubias.png",
  "Mehr bei https://seite.linkmock.test/weich im Satz.",
  "Forum (antwortet nicht):",
  "https://kaputt.linkmock.test/thread",
  "",
].join("\n");

const cards = () => page.locator(".cm-link-widget .link-card:not(.is-loading)");

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired) await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, locale: "de-DE" });
  page = await ctx.newPage();
  page.on("pageerror", (e) => {
    throw e;
  });
  // The browser never asks a linked site; the player (only after a click) is answered locally.
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.hostname.endsWith("linkmock.test") || /youtube\.com$|ytimg\.com$/.test(u.hostname)) foreign.push(r.url());
  });
  await ctx.route("https://www.youtube-nocookie.com/**", (r) => r.fulfill({ contentType: "text/html", body: "<html><body>Player</body></html>" }));
  await page.goto("/");
  await page.getByLabel("Benutzername").fill(admin.username);
  await page.getByLabel("Passwort").fill(admin.password);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByRole("heading", { name: "Meine Vaults" })).toBeVisible();
  await api.put("/admin/settings", { linkPreviews: true });
  await api.patch("/auth/me/settings", { editor: { linkPreviews: true, playVideos: false, mode: "live" } });
  vault = (await api.post("/vaults", { name: "Paket 2240 Links" })).vault.id;
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
  if (connection) await api.del(`/admin/ai/connections/${connection}`);
  await api.put("/admin/settings", { linkPreviews: true });
  await api.patch("/auth/me/settings", { editor: { linkPreviews: true, playVideos: false } });
});

test("editor: cards for links alone on a line, picture, plain link on failure, text stays text", async () => {
  await put("Links.md", NOTE);
  await openNote(page, "Links.md");
  await page.locator(".cm-content").evaluate((el: any) => (el.cmTile ?? el.cmView).view.dispatch({ selection: { anchor: 0 } }));
  await expect(cards()).toHaveCount(3);
  const yt = cards().filter({ hasText: "Javafarn" });
  await expect(yt.locator(".link-card-site")).toContainText("YouTube · Grünes Becken");
  await expect(yt.locator(".link-card-play")).toBeVisible();
  const site = cards().filter({ hasText: "Gesamthärte" });
  await expect(site.locator(".link-card-title")).toHaveText("Gesamthärte und Karbonathärte einfach erklärt");
  await expect(site.locator(".link-card-desc")).toContainText("Was GH und KH bedeuten");
  await expect(site.locator(".link-card-site")).toHaveText(/wasserwerte-ratgeber\.de/);
  // Pictures through the server only, re-encoded.
  const src = await site.locator(".link-card-media img").getAttribute("src");
  expect(src).toMatch(/\/api\/v1\/link-preview\/image\?u=[0-9a-f]{64}$/);
  await expect.poll(() => site.locator(".link-card-media img").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  const res = await page.request.get(src!);
  expect(res.headers()["content-type"]).toBe("image/webp");
  // HTML in a foreign title is text, nothing runs.
  const bad = cards().filter({ hasText: "Böse Seite" });
  await expect(bad.locator(".link-card-title")).toHaveText('<img src=x onerror="window.__xss=1">Böse Seite');
  await expect(bad.locator(".link-card-desc")).toHaveText("<script>window.__xss=2</script>Beschreibung");
  expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
  // A picture address shows the picture with its source.
  await expect(page.locator(".cm-link-widget .link-image .link-image-src")).toContainText("img.linkmock.test · anubias.png");
  // The site that fails: the plain link; a link in a sentence stays a link.
  await expect(page.locator(".cm-link-widget .link-card-fallback")).toHaveText("https://kaputt.linkmock.test/thread");
  await expect(page.locator(".cm-line", { hasText: "Mehr bei https://seite.linkmock.test/weich im Satz." })).toBeVisible();
  expect(foreign).toEqual([]);
});

test("editor tools: edit shows the address, leaving the line brings the card back; plain link writes <url>", async () => {
  const site = cards().filter({ hasText: "Gesamthärte" });
  await site.hover();
  await site.getByRole("button", { name: "Link bearbeiten" }).click();
  await expect.poll(() => cursorLine(page)).toBe("[Härte](https://seite.linkmock.test/haerte)");
  await expect(cards()).toHaveCount(2);
  // One line up (the text above): the card comes back. 2.26: a second ArrowUp would stop in the video's line.
  await page.keyboard.press("ArrowUp");
  await expect(cards()).toHaveCount(3);
  const bad = cards().filter({ hasText: "Böse Seite" });
  await bad.hover();
  await bad.getByRole("button", { name: "Als normalen Link anzeigen" }).click();
  await expect.poll(() => doc(page)).toContain("\n<https://boese.linkmock.test/x>\n");
  await expect(cards()).toHaveCount(2);
  // "Neu laden" keeps the card (the server keeps a result younger than 30 s).
  await site.hover();
  await site.getByRole("button", { name: "Vorschau neu laden" }).click();
  await expect(site.locator(".link-card-title")).toHaveText("Gesamthärte und Karbonathärte einfach erklärt");
});

test("videos: a click opens YouTube; with “Videos direkt abspielen” the nocookie player plays in the note", async () => {
  await page.evaluate(() => {
    (window as any).__opened = [];
    window.open = ((u: string) => void (window as any).__opened.push(u)) as any;
  });
  await cards().filter({ hasText: "Javafarn" }).locator(".link-card-media").click();
  expect(await page.evaluate(() => (window as any).__opened)).toEqual(["https://www.youtube.com/watch?v=Jf4rN7aQx2E"]);
  await api.patch("/auth/me/settings", { editor: { playVideos: true } });
  await page.reload();
  await expect(page.locator(".cm-content")).toBeVisible();
  await page.locator(".cm-content").evaluate((el: any) => (el.cmTile ?? el.cmView).view.dispatch({ selection: { anchor: 0 } }));
  // 2.26: in the editor the video's picture plays it (a click elsewhere on the card edits the line).
  await cards().filter({ hasText: "Javafarn" }).locator(".link-card-media").click();
  const frame = page.locator(".link-player iframe");
  await expect(frame).toHaveAttribute("src", "https://www.youtube-nocookie.com/embed/Jf4rN7aQx2E?autoplay=1&rel=0");
  await expect(frame).toHaveAttribute("sandbox", /allow-scripts/);
  await expect(page.locator(".link-player-title")).toHaveText("Javafarn richtig aufbinden – auf Stein und Wurzel in 5 Minuten");
  await page.getByRole("button", { name: "Video schließen" }).click();
  await expect(page.locator(".link-player")).toHaveCount(0);
  await expect(cards().filter({ hasText: "Javafarn" })).toBeVisible();
  await api.patch("/auth/me/settings", { editor: { playVideos: false } });
});

test("reading view: the same cards; `linkvorschau: false` and the user's switch turn them off", async () => {
  await page.getByRole("button", { name: "Leseansicht" }).click();
  const reading = page.locator(".reading-view .markdown-body");
  await expect(reading.locator(".link-preview .link-card:not(.is-loading)")).toHaveCount(2);
  await expect(reading.locator("p", { hasText: "Härtegrade erklärt:" })).toBeVisible();
  await expect(reading.locator(".link-preview .link-image")).toHaveCount(1);
  await expect(reading.locator(".link-preview .link-card-fallback")).toHaveText("https://kaputt.linkmock.test/thread");
  // The one written as <url> stays a link.
  await expect(reading.locator("a", { hasText: "https://boese.linkmock.test/x" })).toBeVisible();
  await page.getByRole("button", { name: "Bearbeiten" }).click();

  await put("Aus.md", `---\nlinkvorschau: false\n---\nhttps://seite.linkmock.test/aus\n`);
  await openNote(page, "Aus.md");
  await expect(page.locator(".cm-link-widget")).toHaveCount(0);
  await expect(page.locator(".cm-line", { hasText: "https://seite.linkmock.test/aus" })).toBeVisible();

  await api.patch("/auth/me/settings", { editor: { linkPreviews: false } });
  await openNote(page, "Links.md");
  await page.reload();
  await expect(page.locator(".cm-content")).toBeVisible();
  await expect(page.locator(".cm-line", { hasText: "https://www.youtube.com/watch?v=Jf4rN7aQx2E" })).toBeVisible();
  await expect(page.locator(".cm-link-widget")).toHaveCount(0);
  await api.patch("/auth/me/settings", { editor: { linkPreviews: true } });
});

test("admin switch off: no cards anywhere, the server fetches nothing", async () => {
  expect((await api.put("/admin/settings", { linkPreviews: false })).ok()).toBe(true);
  const r = await page.request.get(`/api/v1/link-preview?url=${encodeURIComponent("https://seite.linkmock.test/neu")}`);
  expect(r.status()).toBe(403);
  await page.reload();
  await expect(page.locator(".cm-content")).toBeVisible();
  await expect(page.locator(".cm-line", { hasText: "https://www.youtube.com/watch?v=Jf4rN7aQx2E" })).toBeVisible();
  await expect(page.locator(".link-card")).toHaveCount(0);
  // The settings say why.
  await api.put("/admin/settings", { linkPreviews: true });
});

test("AI answers: a link alone in a paragraph is a card, only from the cache (or YouTube); lists stay links", async () => {
  await api.put("/admin/ai/settings", { enabled: true, rateLimitPerMinute: 600 });
  const base = new URL("/api/v1/_test", page.url()).href;
  const conn = (await api.post("/admin/ai/connections", { name: "Links-Mock", type: "openai", baseUrl: `${base}/llm` })).connection;
  connection = conn.id;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  const model = models.find((m) => m.modelId === "mock-model")!;
  await api.patch(`/admin/ai/models/${model.id}`, { enabled: true });
  modelId = model.id;
  const chat = (await api.post("/ai/chats", { title: "Links", modelId })).chat;
  await page.goto(`/#/ai/${chat.id}`);
  await page.reload();
  await page.getByLabel("Nachricht an die KI").fill("zeig-links bitte");
  await page.getByRole("button", { name: "Senden" }).click();
  const answer = page.locator(".ai-msg-assistant .ai-markdown").last();
  await expect(answer.locator(".link-card:not(.is-loading)")).toHaveCount(1);
  await expect(answer.locator(".link-card .link-card-title")).toHaveText("Javafarn richtig aufbinden – auf Stein und Wurzel in 5 Minuten");
  // Not cached: the model's address stays a plain link, the server did not fetch it (S-133).
  await expect(answer.locator(".link-card-fallback")).toHaveText("https://seite.linkmock.test/neu-aus-chat");
  expect((await api.get(`/link-preview?url=${encodeURIComponent("https://seite.linkmock.test/neu-aus-chat")}&cached=1`)).preview).toBeNull();
  await expect(answer.locator("li a", { hasText: "https://seite.linkmock.test/quelle" })).toBeVisible();
  await api.del(`/ai/chats/${chat.id}`);
});

test("375 px: compact card without description, smaller picture, no hover tools", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 800 }, locale: "de-DE", hasTouch: true, isMobile: true, storageState: await page.context().storageState() });
  await put("Mobil.md", "Härte:\n[Härte](https://seite.linkmock.test/haerte)\n");
  const p = await ctx.newPage();
  await p.goto(`/#/vault/${vault}/${encodeURIComponent("Mobil.md")}`);
  await expect(p.locator(".cm-content").or(p.locator(".reading-view"))).toBeVisible();
  const card = p.locator(".link-card:not(.is-loading)").filter({ hasText: "Gesamthärte" });
  await expect(card).toBeVisible();
  await expect(card.locator(".link-card-desc")).toBeHidden();
  expect(await card.locator(".link-card-media").evaluate((e) => e.getBoundingClientRect().width)).toBeLessThanOrEqual(97);
  await expect(card.locator(".link-card-tools")).toBeHidden();
  await ctx.close();
});
