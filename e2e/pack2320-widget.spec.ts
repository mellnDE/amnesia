import { expect, test, type Page } from "./pw";
import seed from "../dev/seed.example.json" with { type: "json" };

/**
 * 2.32 Paket B: start page widget "Kurs" – the fixed path (ring, step n of m, "Weiter" opens the course) and one course;
 * a placeholder of the final size while loading (nothing below moves); offered in the add menu only with courses.
 */

const admin = seed.admin;
test.describe.configure({ mode: "serial" });
const CSRF = { "X-Requested-With": "vault" };
let page: Page;
const made: string[] = [];
let savedWidgets: unknown = null;
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  patch: (url: string, data: unknown) => page.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function course(name: string, path: Record<string, unknown>, lessons = 1) {
  const id = (await api.post("/vaults", { name })).vault.id as string;
  made.push(id);
  for (let i = 1; i <= lessons; i++) await api.post(`/vaults/${id}/files`, { path: `0${i} Teil.md`, type: "file", content: `# Teil ${i}\n\nText.\n` });
  expect((await api.put(`/vaults/${id}/settings`, { course: { enabled: true, path: { topic: name, ...path } } })).status()).toBe(200);
  return id;
}

const widget = (i = 0) => page.locator('[data-testid="course-widget"]').nth(i);
const setWidgets = (widgets: unknown[]) => api.patch("/auth/me/settings", { home: { enabled: true, widgets } });

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get("/api/v1/info")).json();
  if (info.setupRequired) await request.post("/api/v1/setup", { headers: CSRF, data: { username: admin.username, password: admin.password } });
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
  savedWidgets = (await api.get("/auth/me/settings")).settings.home.widgets;
  const net = await course("Netz 2320", {});
  const docker = await course("Docker 2320", { prerequisites: [{ title: "Netz 2320" }] }, 3);
  await course("Kubernetes 2320", { prerequisites: [{ title: "Docker 2320" }] });
  await api.put(`/vaults/${net}/course/progress`, { path: "01 Teil.md", done: true });
  await api.put(`/vaults/${docker}/course/progress`, { path: "01 Teil.md", done: true });
  await api.put("/courses/target", { title: "Kubernetes 2320" });
});

test.afterAll(async () => {
  await api.del("/courses/target");
  for (const id of made) await api.del(`/vaults/${id}`);
  if (savedWidgets) await setWidgets(savedWidgets as unknown[]);
});

test("path: ring, step n of m, the next course; „Weiter“ opens it", async () => {
  await setWidgets([
    { id: "kurs", type: "course", enabled: true, size: "medium", config: { mode: "path", courseId: "" } },
    { id: "kurs2", type: "course", enabled: true, size: "large", config: { mode: "path", courseId: "" } },
  ]);
  await page.goto("/");
  await expect(widget()).toBeVisible();
  await expect(widget()).toContainText("Dein Pfad zu Kubernetes 2320");
  await expect(widget()).toContainText("Jetzt: Docker 2320");
  await expect(widget()).toContainText(/Schritt 2 von 3/);
  await expect(widget()).toContainText("Lektion 2 von 3");
  await expect(widget().locator(".cw-ring")).toHaveAttribute("aria-label", /33 %|33 % erledigt|33/);
  // Large: the list of steps, the first done, the second current.
  await expect(widget(1).locator(".cw-list li")).toHaveCount(3);
  await expect(widget(1).locator(".cw-list li.is-done")).toHaveCount(1);
  await expect(widget(1).locator(".cw-list li.is-now")).toContainText("Docker 2320");
  await widget().getByRole("button", { name: "Weiter" }).click();
  await expect(page).toHaveURL(/#\/kurs\//);
});

test("one course and the empty state without a goal; the placeholder keeps the height", async () => {
  await setWidgets([
    { id: "eins", type: "course", enabled: true, size: "medium", config: { mode: "course", courseId: made[1] } },
    { id: "pfad", type: "course", enabled: true, size: "medium", config: { mode: "path", courseId: "" } },
  ]);
  // Slow answers: measure the widget while loading and after.
  await page.route(/\/api\/v1\/(courses(\/target)?|vaults)(\?.*)?$/, async (r) => {
    await new Promise((res) => setTimeout(res, 700));
    await r.continue();
  });
  await page.goto("/");
  const box = page.locator(".widget-course").first();
  await expect(box).toBeVisible();
  const loading = (await box.boundingBox())!.height;
  await expect(widget()).toContainText("Docker 2320");
  const loaded = (await box.boundingBox())!.height;
  expect(Math.abs(loaded - loading)).toBeLessThanOrEqual(2);
  await page.unroute(/\/api\/v1\/(courses(\/target)?|vaults)(\?.*)?$/);
  await expect(widget()).toContainText("1 von 3 Lektionen");
  await expect(widget()).toContainText("Lektion 2");
  // Without a goal: the empty state with „Ziel festlegen“.
  await api.del("/courses/target");
  await page.goto("/");
  await expect(page.locator(".widget-course").nth(1)).toContainText("Noch kein Ziel festgelegt");
  await page.locator(".widget-course").nth(1).getByRole("button", { name: "Ziel festlegen" }).click();
  await expect(page).toHaveURL(/#\/learn\/map/);
  await api.put("/courses/target", { title: "Kubernetes 2320" });
});

test("the add menu offers „Kurs“ (there are courses) and the settings choose the mode and the course", async () => {
  await setWidgets([{ id: "uhr", type: "clock", enabled: true, size: "medium", config: {} }]);
  await page.goto("/");
  await page.locator('[data-reorder-id="uhr"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Widgets bearbeiten" }).click();
  await expect(page.locator(".home-widgets.customizing")).toBeVisible();
  await page.locator(".home-widgets-bar").getByRole("button", { name: "Widget", exact: true }).click();
  await page.getByRole("menuitem", { name: "Kurs", exact: true }).click();
  await expect(page.locator('[data-testid="course-widget"]')).toBeVisible();
  // Saved when editing ends (like every widget change).
  await page.getByRole("button", { name: "Fertig" }).click();
  await expect.poll(async () => (await api.get("/auth/me/settings")).settings.home.widgets.map((w: { type: string }) => w.type)).toEqual(["clock", "course"]);
});
