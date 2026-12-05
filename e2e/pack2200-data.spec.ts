import { expect, test, type Browser, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.20 extra "Daten aus dem Vault": a view card with rows of a base view (three notes, one more under read protection),
 * loaded in the browser with the viewer's rights: source chip "nur lesend", the protected note left out (also after
 * unlocking), refresh after a change; a user without access to the vault sees an error in the card, never rows.
 * The mock answers "zeig-daten vault:<name>" with such a card. Settings it changes are set back at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });

const CSRF = { "X-Requested-With": "vault" };
const CONNECTION = "Mock Vault-Daten";
const VAULT = "Daten-2-20";
const BASE = `filters:
  and:
    - file.inFolder("Projekte")
views:
  - type: table
    name: Offen
    filters:
      and:
        - status == "offen"
    order:
      - file.name
      - status
      - budget
`;
let page: Page;
let before: { settings: Record<string, any>; ai: Record<string, unknown>; chats: Set<string> } | null = null;
let vault = "";
let guestId = "";
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: async (url: string, data: unknown) => (await page.request.put(`/api/v1${url}`, { headers: CSRF, data })).json(),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser, username: string, password: string) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "de-DE" });
  const p = await ctx.newPage();
  await p.goto("/");
  await p.getByLabel(/^(Benutzername|Username)$/).fill(username);
  await p.getByLabel(/^(Passwort|Password)$/).fill(password);
  await p.getByRole("button", { name: /^(Anmelden|Sign in)$/ }).click();
  await expect(p.getByRole("heading", { name: /^(Meine Vaults|My vaults)$/ }).or(p.getByRole("tree"))).toBeVisible();
  return p;
}

async function askNew(p: Page, text: string) {
  await p.goto("/#/ai");
  const input = p.getByRole("textbox", { name: "Nachricht an die KI" });
  await input.fill(text);
  await input.press("Enter");
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired) await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser, admin.username, admin.password);
  const s = (await api.get("/auth/me/settings")).settings;
  before = { settings: (await api.get("/admin/ai")).settings, ai: s.ai, chats: new Set(((await api.get("/ai/chats")).chats ?? []).map((c: { id: string }) => c.id)) };
  const base = new URL("/api/v1/_test", page.url()).href;
  const conn = (await api.post("/admin/ai/connections", { name: CONNECTION, type: "openai", baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === "mock-model" ? { isDefault: true } : {}) });
  await api.put("/admin/ai/settings", { enabled: true, rateLimitPerMinute: 600, followUps: false, tools: { uiEnabled: true, appsEnabled: true } });
  await api.patch("/auth/me/settings", { ai: { think: false, webSearch: false, vaultKnowledge: false, toolsUi: true, toolsApps: true } });
  vault = (await api.post("/vaults", { name: VAULT })).vault.id;
  for (const [path, content] of [
    ["Projekte/Alpha.md", "---\nstatus: offen\nbudget: 100\n---\nAlpha"],
    ["Projekte/Beta.md", "---\nstatus: offen\nbudget: 250\n---\nBeta"],
    ["Projekte/Gamma.md", "---\nstatus: erledigt\nbudget: 50\n---\nGamma"],
    ["Projekte/Geheim.md", "---\nstatus: offen\nbudget: 9999\n---\nGeheim"],
    ["Projekte.base", BASE],
  ])
    await api.post(`/vaults/${vault}/files`, { path, type: "file", content });
  await api.post(`/vaults/${vault}/protections`, { path: "Projekte/Geheim.md", password: "pw-e2e-1234", lockRead: true });
  // A user with Ask AI but without the vault.
  const guest = await api.post("/admin/users", { username: "daten-gast", password: "daten-gast-password", capabilities: ["ai.use"] });
  guestId = guest.user?.id ?? "";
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
  if (guestId) await api.del(`/admin/users/${guestId}`);
});

test("a view shows the rows of a base view, read only, without the protected note", async () => {
  await askNew(page, `zeig-daten vault:${VAULT}`);
  const card = page.locator(".iu-card[data-block]");
  await expect(card.locator(".iu-title")).toHaveText("Offene Projekte");
  await expect(card.locator(".iu-data-chip")).toContainText("Quelle: Projekte.base · Offen · nur lesend");
  await expect(card.locator(".iu-metric b")).toHaveText("2");
  await expect(card.locator(".iu-table tbody tr")).toHaveCount(2);
  await expect(card.locator(".iu-table")).toContainText("Alpha");
  await expect(card.locator(".iu-table")).toContainText("Beta");
  await expect(card).not.toContainText("Geheim");
  await expect(card).not.toContainText("9999");
  await expect(card.locator(".iu-data-note")).toContainText("Geschützte Notizen werden nie gelesen");
});

test("refresh loads changed notes; unlocking does not bring the protected note into the view", async () => {
  const card = page.locator(".iu-card[data-block]");
  await api.post(`/vaults/${vault}/files`, { path: "Projekte/Delta.md", type: "file", content: "---\nstatus: offen\nbudget: 75\n---\nDelta" });
  const prot = ((await api.get(`/vaults/${vault}/protections`)).protections as { id: string }[])[0];
  await api.post(`/vaults/${vault}/protections/${prot.id}/unlock`, { password: "pw-e2e-1234" });
  // The index follows the stored file a moment later.
  await expect(async () => {
    await card.getByRole("button", { name: "Daten neu laden" }).click();
    await expect(card.locator(".iu-table tbody tr")).toHaveCount(3, { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(card.locator(".iu-metric b")).toHaveText("3");
  await expect(card).not.toContainText("Geheim");
});

test("a user without access to the vault sees an error in the card, never rows", async ({ browser }) => {
  const guest = await login(browser, "daten-gast", "daten-gast-password");
  await guest.request.patch("/api/v1/auth/me/settings", { headers: CSRF, data: { ai: { think: false, webSearch: false, vaultKnowledge: false, toolsUi: true, toolsApps: true } } });
  await askNew(guest, `zeig-daten vault:${VAULT}`);
  const card = guest.locator(".iu-card[data-block]");
  await expect(card.locator(".iu-title")).toHaveText("Offene Projekte");
  await expect(card.locator(".iu-error").first()).toContainText(`Vault „${VAULT}“ nicht gefunden`);
  await expect(card.locator(".iu-metric b")).toHaveText("0");
  await expect(card.locator(".iu-table tbody tr")).toHaveCount(0);
  await expect(card).not.toContainText("Alpha");
  await guest.context().close();
});
