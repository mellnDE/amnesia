import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.20 image and learning components of views: pictures (inline, from a vault, never from foreign addresses and never
 * from read-protected areas), quiz, flashcards, timer, editable lists, carousel; their state after a reload and what
 * "send" reports. Admin and personal settings it changes are set back at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const CONNECTION = "Mock Lernen";
const VAULT = "Lernen-2-20";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAACgAAAAYCAIAAAAH5iiXAAAAOElEQVR42mP4sMUGK4rqeYYVUUs9w6jFoxaPWkw1i2ltAS71oxaPWjxqMfUsHi0yRy0etXjIWwwApQvlW2oWQosAAAAASUVORK5CYII=", "base64");
let page: Page;
let before: { settings: Record<string, any>; ai: Record<string, unknown>; chats: Set<string> } | null = null;
let vault = "";
const foreign: string[] = [];
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: async (url: string, data: unknown) => (await page.request.put(`/api/v1${url}`, { headers: CSRF, data })).json(),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "de-DE" });
  const p = await ctx.newPage();
  await p.goto("/");
  await p.getByLabel(/^(Benutzername|Username)$/).fill(admin.username);
  await p.getByLabel(/^(Passwort|Password)$/).fill(admin.password);
  await p.getByRole("button", { name: /^(Anmelden|Sign in)$/ }).click();
  await expect(p.getByRole("heading", { name: /^(Meine Vaults|My vaults)$/ }).or(p.getByRole("tree"))).toBeVisible();
  return p;
}

async function askNew(text: string) {
  await page.goto("/#/ai");
  const input = page.getByRole("textbox", { name: "Nachricht an die KI" });
  await input.fill(text);
  await input.press("Enter");
  await expect(page.locator(".iu-card[data-block]")).toBeVisible();
  return page.locator(".iu-card[data-block]");
}

const chatId = () => page.url().split("/").pop();
const kept = async () => JSON.stringify((await api.get(`/ai/chats/${chatId()}`)).chat.messages.map((m: any) => m.extra.uiState ?? null));

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired) await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  page.on("request", (r) => {
    if (/example\.com/.test(r.url())) foreign.push(r.url());
  });
  const s = (await api.get("/auth/me/settings")).settings;
  before = { settings: (await api.get("/admin/ai")).settings, ai: s.ai, chats: new Set(((await api.get("/ai/chats")).chats ?? []).map((c: { id: string }) => c.id)) };
  const base = new URL("/api/v1/_test", page.url()).href;
  const conn = (await api.post("/admin/ai/connections", { name: CONNECTION, type: "openai", baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === "mock-model" ? { isDefault: true } : {}) });
  await api.put("/admin/ai/settings", { enabled: true, rateLimitPerMinute: 600, followUps: false, tools: { uiEnabled: true, appsEnabled: true } });
  await api.patch("/auth/me/settings", { ai: { think: false, webSearch: false, vaultKnowledge: false, toolsUi: true, toolsApps: true } });
  vault = (await api.post("/vaults", { name: VAULT })).vault.id;
  for (const path of ["Bilder/offen.png", "Privat/geheim.png"]) {
    const r = await page.request.put(`/api/v1/vaults/${vault}/raw?path=${encodeURIComponent(path)}`, { headers: { ...CSRF, "Content-Type": "application/octet-stream" }, data: PNG });
    expect(r.ok()).toBe(true);
  }
  expect((await page.request.post(`/api/v1/vaults/${vault}/protections`, { headers: CSRF, data: { path: "Privat", password: "lern-geheim-2020", lockRead: true } })).ok()).toBe(true);
  await page.reload();
});

test.afterAll(async () => {
  if (!page || !before) return;
  for (const c of ((await api.get("/ai/chats")).chats ?? []) as { id: string }[]) if (!before.chats.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  const st = before.settings;
  await api.put("/admin/ai/settings", { enabled: st.enabled, rateLimitPerMinute: st.rateLimitPerMinute, followUps: st.followUps, tools: { uiEnabled: st.tools.uiEnabled ?? true, appsEnabled: st.tools.appsEnabled ?? true } });
  for (const c of ((await api.get("/admin/ai")).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(`/admin/ai/connections/${c.id}`);
  await api.patch("/auth/me/settings", { ai: before.ai });
  if (vault) await api.del(`/vaults/${vault}`);
});

test("pictures: inline and from the vault, never from foreign addresses", async () => {
  const card = await askNew(`zeig-lernen bild:vault:${VAULT}/Bilder/offen.png`);
  const inline = card.getByRole("img", { name: "Schachbrettmuster" });
  await expect(inline).toBeVisible();
  expect(await inline.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(40);
  await expect(card.locator("figcaption").first()).toHaveText("Ein eingebettetes Bild");
  // From the vault, with the viewer's session (a blob of the raw route).
  const fromVault = card.getByRole("img", { name: "Bild aus der Frage" });
  await expect(fromVault).toHaveAttribute("src", /^blob:/);
  await expect.poll(() => fromVault.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(40);
  // A foreign address: a hint, nothing loaded.
  const remote = card.locator(".iu-image-ph", { hasText: "Zelle von außen" });
  await expect(remote).toContainText("Bild von fremder Adresse nicht erlaubt");
  expect(foreign).toEqual([]);
});

test("pictures from a read-protected area stay hidden, also when unlocked", async () => {
  const prot = (await api.get(`/vaults/${vault}/protections`)).protections as { id: string }[];
  await api.post(`/vaults/${vault}/protections/${prot[0].id}/unlock`, { password: "lern-geheim-2020" });
  const card = await askNew(`zeig-lernen bild:vault:${VAULT}/Privat/geheim.png`);
  const ph = card.locator(".iu-image-ph", { hasText: "Bild aus der Frage" });
  await expect(ph).toContainText("Geschützte Bilder werden nicht angezeigt");
  await expect(card.getByRole("img", { name: "Bild aus der Frage" })).not.toHaveAttribute("src", /.+/);
  await api.post(`/vaults/${vault}/protections/lock`, {});
});

test("quiz, flashcards, list and carousel keep their state and report it", async () => {
  const card = await askNew("zeig-lernen");
  // Quiz: nothing to check before an answer; then scored in the browser, readable in formulas.
  const quiz = card.locator(".iu-quiz");
  await expect(quiz.getByRole("button", { name: "Auswerten" })).toBeDisabled();
  await quiz.getByRole("radio", { name: "Vakuole" }).check();
  await quiz.getByRole("radio", { name: "Zellkern" }).check();
  await quiz.getByRole("checkbox", { name: "Mitochondrium" }).check();
  await quiz.getByRole("checkbox", { name: "Ribosom" }).check();
  await expect(quiz).toContainText("2 von 2 beantwortet");
  await quiz.getByRole("button", { name: "Auswerten" }).click();
  await expect(quiz.getByRole("status")).toHaveText("2 von 2 Punkten");
  await expect(quiz).toContainText("Im Zellkern.");
  await expect(quiz.getByRole("radio", { name: "Zellkern" })).toBeDisabled();
  await expect(card.locator(".iu-metric b")).toHaveText("2");

  // Flashcards: flip, mark, through the deck, practise the open one.
  const cards = card.locator(".iu-cards");
  await expect(cards).toContainText("Karte 1 von 2");
  await cards.getByRole("button", { name: /Vorderseite/ }).click();
  await expect(cards.locator(".iu-card-face")).toContainText("Kraftwerk der Zelle");
  await cards.getByRole("button", { name: "Gewusst", exact: true }).click();
  await expect(cards).toContainText("Karte 2 von 2");
  await cards.getByRole("button", { name: "Umdrehen", exact: true }).click();
  await cards.getByRole("button", { name: "Noch nicht" }).click();
  await expect(cards.getByRole("status")).toContainText("1 von 2 gewusst");
  await cards.getByRole("button", { name: "Nur offene üben" }).click();
  await expect(cards).toContainText("Karte 1 von 1");
  await expect(cards.locator(".iu-card-face")).toContainText("Ribosom");

  // Plain list: add with Enter, move, remove.
  const pack = card.getByRole("group", { name: "Packliste" });
  await pack.getByRole("textbox", { name: "Neuer Eintrag" }).fill("Kocher");
  await pack.getByRole("textbox", { name: "Neuer Eintrag" }).press("Enter");
  await expect(pack.getByRole("textbox", { name: /^Eintrag \d$/ })).toHaveCount(3);
  await pack.getByRole("button", { name: "Kocher nach oben" }).click();
  await expect(pack.getByRole("textbox", { name: "Eintrag 2" })).toHaveValue("Kocher");
  await pack.getByRole("button", { name: "Zelt entfernen" }).click();
  await expect(pack.getByRole("textbox", { name: /^Eintrag \d$/ })).toHaveCount(2);
  await expect(pack.getByRole("textbox", { name: "Eintrag 1" })).toHaveValue("Kocher");

  // Table list: typed cells.
  const wahl = card.getByRole("group", { name: "Entscheidung" });
  await wahl.getByRole("spinbutton", { name: "Preis 1" }).fill("12.5");
  await wahl.getByRole("checkbox", { name: "Ok 1" }).uncheck();
  await wahl.getByRole("radiogroup", { name: "Note 1" }).getByRole("radio", { name: "2" }).click();
  await wahl.getByRole("button", { name: "Hinzufügen" }).click();
  await expect(wahl.getByRole("textbox", { name: "Option 2" })).toBeVisible();

  // Carousel: buttons, dots, arrow keys; pages out of view are inert.
  const car = card.locator(".iu-carousel");
  const page2 = car.getByRole("group", { name: "2 von 3" });
  await car.getByRole("button", { name: "Nächste Seite" }).click();
  await expect(car.getByRole("button", { name: "Seite 2" })).toHaveAttribute("aria-current", "true");
  await expect(page2).not.toHaveAttribute("inert");
  await car.getByRole("button", { name: "Seite 2" }).press("ArrowRight");
  await expect(car.getByRole("button", { name: "Seite 3" })).toHaveAttribute("aria-current", "true");

  // Kept on the server and back after a reload.
  await expect.poll(kept).toContain('"checked":true');
  await expect.poll(kept).toContain('"preis":12.5');
  await page.reload();
  const again = page.locator(".iu-card[data-block]");
  await expect(again.locator(".iu-quiz").getByRole("status")).toHaveText("2 von 2 Punkten");
  await expect(again.locator(".iu-cards")).toContainText("Karte 1 von 1");
  await expect(again.getByRole("group", { name: "Packliste" }).getByRole("textbox", { name: "Eintrag 1" })).toHaveValue("Kocher");
  await expect(again.getByRole("group", { name: "Entscheidung" }).getByRole("spinbutton", { name: "Preis 1" })).toHaveValue("12.5");

  // "Send" reports the results: in the chip and as values for the model.
  await again.getByRole("button", { name: "Ergebnis senden ↗" }).click();
  const chip = page.locator(".ai-bubble.iu-sent");
  await expect(chip).toContainText("Quiz: 2 von 2 richtig");
  await expect(chip).toContainText("Karten: 1 von 2 gewusst");
  const last = (await api.get("/_test/llm/last")).last as { messages: { role: string; content: unknown }[] };
  expect(JSON.stringify(last.messages.at(-1)?.content)).toContain('\\"score\\":2');
});

test("the timer counts down and announces the end", async () => {
  const card = await askNew("zeig-lernen");
  const timer = card.getByRole("group", { name: "Lernzeit" });
  await expect(timer.locator(".iu-timer-clock")).toHaveText("0:02");
  await timer.getByRole("button", { name: "Start" }).click();
  await expect(timer.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(timer.locator('[role="status"]')).toHaveText("Die Zeit ist um.", { timeout: 6000 });
  await expect(timer.locator(".iu-timer-clock")).toHaveText("0:00");
  await expect(timer.getByRole("button", { name: "Start" })).toBeVisible();
  await timer.getByRole("button", { name: "Zurücksetzen" }).click();
  await expect(timer.locator(".iu-timer-clock")).toHaveText("0:02");
});

test("mobile: the learning card fits 375 px without sideways scrolling", async () => {
  await page.setViewportSize({ width: 375, height: 800 });
  await askNew("zeig-lernen");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const card = page.locator(".iu-card[data-block]");
  expect((await card.boundingBox())!.width).toBeLessThanOrEqual(375);
  await page.setViewportSize({ width: 1280, height: 900 });
});
