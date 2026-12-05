import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.25 (package B, web): shared AI folders and chats (preview 4–6, variant A) with three people in their own browser
 * contexts – the admin (owner), Lena (a user) and Jonas (in a group). Folder shared through the dialog (Lena
 * "Ansehen", the group "Bearbeiten"), Lena starts a chat in the folder and asks (mock LLM), the owner reads it with the
 * hint and the greyed input, Jonas changes the instructions through the group, a chat shared read only, Lena reads the
 * owner's next answer live (no reload), forks and asks on in the fork, the share ends → "Nicht mehr geteilt", the folder
 * taken back → her chat goes to her own list. `SHOTS=1` writes the screenshots of the visual check (light, dark, 375 px)
 * to docs/plans/2026-11-07-pruefung/screens/b-*.png.
 */

test.describe.configure({ mode: 'serial' });
const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
const SHOTS = !!process.env.SHOTS;
const SHOT_DIR = path.join(process.cwd(), 'docs/plans/2026-11-07-pruefung/screens');
/** Test users of this spec only (test values for the local E2E server). */
const LENA = { username: 'b2250-lena', password: 'b2250-lena-test-pass', displayName: 'Lena Berg' };
const JONAS = { username: 'b2250-jonas', password: 'b2250-jonas-test-pass', displayName: 'Jonas Keller' };
const GROUP = 'Team Praxis 2250';
const FOLDER = 'Praxis-Wissen 2250';
const CHAT = 'Urlaubsplanung 2250';
const VAULT = 'Lenas Termine 2250';

let ownerCtx: BrowserContext;
let lenaCtx: BrowserContext;
let jonasCtx: BrowserContext;
let a: Page;
let l: Page;
let j: Page;
let lenaId = '';
let jonasId = '';
let groupId = '';
let folderId = '';
let lenaChat = '';
let ownerChat = '';
let fork = '';
let connection = '';
let ownerName = '';

const apiOf = (p: Page) => ({
  get: async (url: string) => (await p.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await p.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: (url: string, data: unknown) => p.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown) => p.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => p.request.delete(`/api/v1${url}`, { headers: CSRF }),
});

async function signIn(browser: Browser, user: { username: string; password: string }): Promise<[BrowserContext, Page]> {
  const c = await browser.newContext({ viewport: { width: 1300, height: 900 }, locale: 'de-DE' });
  const p = await c.newPage();
  p.on('pageerror', (e) => {
    throw e;
  });
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(user.username);
  await p.getByLabel('Passwort').fill(user.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  // Quick answers of the mock: no thinking, no web search.
  await apiOf(p).patch('/auth/me/settings', { ai: { think: false, webSearch: false } });
  return [c, p];
}

const chatIdOf = (p: Page) => /#\/ai\/(?!folder\/)([^/?]+)/.exec(p.url())?.[1] ?? '';

/** Waits for the live channel of a page that is about to open the AI mode. */
const liveOf = (p: Page) => p.waitForResponse((r) => r.url().includes('/api/v1/ai/events') && r.status() === 200);

async function askHere(p: Page, text: string, answers: number) {
  const input = p.getByLabel('Nachricht an die KI');
  await input.fill(text);
  await input.press('Enter');
  await expect(p.locator('.ai-msg-user', { hasText: text })).toBeVisible();
  await expect(p.locator('.ai-msg-assistant')).toHaveCount(answers);
  await expect(p.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
}

const sharedSection = (p: Page) => p.getByRole('group', { name: 'Mit mir geteilt' });

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  [ownerCtx, a] = await signIn(browser, admin);
  const api = apiOf(a);
  ownerName = (await api.get('/auth/me')).user.displayName;
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  const base = new URL('/api/v1/_test', a.url()).href;
  connection = (await api.post('/admin/ai/connections', { name: 'Mock 2250 sharing', type: 'openai', baseUrl: `${base}/llm` })).connection.id;
  const models = (await api.post(`/admin/ai/connections/${connection}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  // Leftovers of an aborted run.
  for (const u of (await api.get('/admin/users')).users as { id: string; username: string }[]) if (u.username === LENA.username || u.username === JONAS.username) await api.del(`/admin/users/${u.id}`);
  for (const g of (await api.get('/admin/groups')).groups as { id: string; name: string }[]) if (g.name === GROUP) await api.del(`/admin/groups/${g.id}`);
  for (const f of (await api.get('/ai/chats')).folders as { id: string; name: string }[]) if (f.name === FOLDER) await api.del(`/ai/folders/${f.id}`);
  lenaId = (await api.post('/admin/users', { ...LENA, capabilities: ['ai.use'] })).user.id;
  jonasId = (await api.post('/admin/users', { ...JONAS, capabilities: ['ai.use'] })).user.id;
  groupId = (await api.post('/admin/groups', { name: GROUP })).group.id;
  expect((await api.put(`/admin/groups/${groupId}/members/${jonasId}`, {})).status()).toBe(200);
  folderId = (await api.post('/ai/folders', { name: FOLDER })).folder.id;
  [lenaCtx, l] = await signIn(browser, LENA);
  [jonasCtx, j] = await signIn(browser, JONAS);
});

test.afterAll(async () => {
  const api = apiOf(a);
  for (const id of [ownerChat]) if (id) await api.del(`/ai/chats/${id}`);
  if (folderId) await api.del(`/ai/folders/${folderId}`);
  if (lenaId) await api.del(`/admin/users/${lenaId}`);
  if (jonasId) await api.del(`/admin/users/${jonasId}`);
  if (groupId) await api.del(`/admin/groups/${groupId}`);
  if (connection) await api.del(`/admin/ai/connections/${connection}`);
  await lenaCtx?.close();
  await jonasCtx?.close();
  await ownerCtx?.close();
});

test('share a folder in the dialog: Lena "Ansehen", the group "Bearbeiten", avatar stack in the column', async () => {
  await a.goto(`/#/ai`);
  const head = a.locator(`.ai-folder[data-folder="${FOLDER}"] .ai-folder-head`);
  await head.click({ button: 'right' });
  await a.getByRole('menuitem', { name: 'Teilen …' }).click();
  const dialog = a.getByRole('dialog', { name: `„${FOLDER}“ teilen` });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.share-row', { hasText: '(du)' })).toContainText('Besitzer');
  await expect(dialog.locator('.share-explain')).toContainText('Bearbeiten: zusätzlich Wissen und Anweisungen des Ordners ändern.');
  await expect(dialog.locator('.share-explain')).toContainText('wer den Ordner sieht, sieht diese Zitate');
  const search = dialog.getByLabel('Benutzer oder Gruppe suchen');
  await search.fill('b2250-le');
  await dialog.locator('.share-suggest .share-row', { hasText: 'Lena Berg' }).click();
  await expect(dialog.getByLabel('Rolle von Lena Berg')).toHaveValue('viewer');
  // Groups by name, the keyboard picks the suggestion.
  await search.fill('Team Praxis 22');
  await expect(dialog.locator('.share-suggest .share-row')).toHaveCount(1);
  await search.press('Enter');
  await expect(dialog.locator('.share-row', { hasText: GROUP })).toContainText('Gruppe · 1 Mitglied');
  const saved = a.waitForResponse((r) => r.url().includes(`/ai/folders/${folderId}/shares`) && r.request().method() === 'PUT');
  await dialog.getByLabel(`Rolle von ${GROUP}`).selectOption('editor');
  await saved;
  await dialog.getByRole('button', { name: 'Fertig' }).click();
  const shares = (await apiOf(a).get(`/ai/folders/${folderId}/shares`)).shares as { kind: string; id: string; role: string }[];
  expect(shares.map((s) => [s.kind, s.id, s.role])).toEqual([
    ['user', lenaId, 'viewer'],
    ['group', groupId, 'editor'],
  ]);
  await expect(a.locator(`.ai-folder[data-folder="${FOLDER}"] .av-stack .avatar`)).toHaveCount(2);
});

test('Lena (Ansehen) sees the folder under "Mit mir geteilt", reads its page and starts a chat in it', async () => {
  const live = liveOf(l);
  await l.goto('/#/ai');
  await live;
  const section = sharedSection(l);
  const head = section.locator(`.ai-folder[data-folder="${FOLDER}"] .ai-folder-head`);
  await expect(head).toBeVisible();
  await expect(head.locator('.av-stack')).toHaveAttribute('aria-label', `Geteilt von ${ownerName} · Ansehen`);
  await head.click();
  await expect(l.locator('.ai-folder-page h1')).toHaveText(FOLDER);
  await expect(l.locator('.ai-folder-members')).toContainText(`Geteilt von ${ownerName} · Deine Rolle: Ansehen`);
  // Read only: no "Hinzufügen" for the knowledge, no pencil for the instructions, no folder settings.
  await expect(l.locator('.ai-project').getByRole('button', { name: 'Hinzufügen' })).toHaveCount(0);
  await expect(l.getByRole('button', { name: 'Anweisungen bearbeiten' })).toHaveCount(0);
  await expect(l.getByRole('button', { name: 'Ordner-Einstellungen' })).toHaveCount(0);
  const input = l.getByLabel('Nachricht an die KI');
  await expect(input).toHaveAttribute('placeholder', `Neuer Chat in „${FOLDER}“`);
  await input.fill('Wer übernimmt die Anmeldung am Montag?');
  await input.press('Enter');
  await expect.poll(() => chatIdOf(l)).not.toBe('');
  lenaChat = chatIdOf(l);
  await expect(l.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  // Her own chat: in the shared folder of her column, without an avatar, with the input.
  await expect(section.locator(`.ai-chat-item[data-chat="${lenaChat}"]`)).toBeVisible();
  await expect(section.locator(`.ai-chat-item[data-chat="${lenaChat}"] .ai-chat-owner`)).toHaveCount(0);
  await expect(l.locator('.ai-share-banner')).toHaveCount(0);
});

test('the owner reads Lena\'s chat in his folder: avatar, hint, input greyed, only fork/export/note', async () => {
  await a.goto('/#/ai');
  const item = a.locator(`.ai-folder[data-folder="${FOLDER}"] .ai-chat-item[data-chat="${lenaChat}"]`);
  await expect(item.locator('.ai-chat-owner')).toHaveAttribute('title', 'Chat von Lena Berg · nur Ansicht');
  await item.click();
  const banner = a.locator('.ai-share-banner');
  await expect(banner).toContainText(`Chat von Lena Berg im geteilten Ordner „${FOLDER}“ · nur Ansicht`);
  await expect(banner).toContainText('live');
  await expect(a.getByLabel('Nachricht an die KI')).toBeDisabled();
  await expect(a.locator('.ai-composer.is-readonly')).toContainText('Du liest mit. Neue Antworten erscheinen von selbst.');
  await expect(a.getByRole('button', { name: 'Antwort neu erzeugen' })).toHaveCount(0);
  await expect(a.getByRole('button', { name: 'Nachricht bearbeiten' })).toHaveCount(0);
  await expect(a.getByRole('button', { name: 'Chat-Einstellungen' })).toHaveCount(0);
  await expect(a.locator('.ai-model-picker')).toBeDisabled();
  await a.locator('.ai-header').getByRole('button', { name: 'Weitere Aktionen' }).click();
  await expect(a.getByRole('menuitem')).toHaveText(['Forken', 'Als Markdown exportieren', 'Als Notiz speichern …']);
  await a.keyboard.press('Escape');
});

test('Jonas (group, Bearbeiten) changes the folder\'s instructions', async () => {
  const live = liveOf(j);
  await j.goto(`/#/ai/folder/${folderId}`);
  await live;
  await expect(j.locator('.ai-folder-page h1')).toHaveText(FOLDER);
  await expect(j.locator('.ai-folder-members')).toContainText('Deine Rolle: Bearbeiten');
  await expect(j.locator('.ai-project').getByRole('button', { name: 'Hinzufügen' })).toBeVisible();
  // Lena's chat in the folder: with her avatar, read only for Jonas too.
  await expect(j.locator('.ai-folder-chat .ai-chat-owner')).toHaveCount(1);
  await expect(j.locator('.ai-folder-chat .ai-chat-owner')).toHaveAttribute('title', 'Chat von Lena Berg · nur Ansicht');
  await j.getByRole('button', { name: 'Anweisungen bearbeiten' }).click();
  await j.getByLabel('Anweisungen').fill('Antworte knapp, in Stichpunkten.');
  const saved = j.waitForResponse((r) => r.url().includes(`/ai/folders/${folderId}`) && r.request().method() === 'PATCH');
  await j.getByRole('button', { name: 'Speichern' }).click();
  expect((await saved).status()).toBe(200);
  await expect(j.locator('.ai-instr')).toHaveText('Antworte knapp, in Stichpunkten.');
  expect((await apiOf(a).get('/ai/chats')).folders.find((f: { id: string }) => f.id === folderId).settings.systemPrompt).toBe('Antworte knapp, in Stichpunkten.');
});

test('S-181: Lena asks in the folder with Jonas\'s instructions – marked, reading her notes asks once per chat', async ({ browser }) => {
  const api = apiOf(a);
  const vault = (await api.post('/vaults', { name: VAULT })).vault.id as string;
  try {
    await api.post(`/vaults/${vault}/files`, { path: 'Termine.md', type: 'file', content: '# Termine\nZahnarzt am Dienstag S181' });
    expect((await api.put(`/vaults/${vault}/members/${lenaId}`, { role: 'viewer' })).status()).toBe(200);
    // The folder page names the author of the instructions.
    await l.goto(`/#/ai/folder/${folderId}`);
    await expect(l.locator('.ai-instr-author')).toContainText('Anweisungen von Jonas Keller · geändert');
    // Her own chat in the folder: one quiet line under the head.
    await l.goto(`/#/ai/${lenaChat}`);
    await expect(l.locator('.ai-foreign-folder')).toHaveText(`Anweisungen des Ordners „${FOLDER}“ von Jonas Keller gelten`);
    const input = l.getByLabel('Nachricht an die KI');
    await input.fill('ruf vault_search {"query":"Zahnarzt"}');
    await input.press('Enter');
    const card = l.locator('.ai-approval');
    await expect(card).toContainText(`im geteilten Ordner „${FOLDER}“ mit Anweisungen oder Wissen von Jonas Keller`);
    await expect(card).toContainText('vault_search');
    if (SHOTS) {
      fs.mkdirSync(SHOT_DIR, { recursive: true });
      for (const [suffix, o] of [
        ['hell', { width: 1280, height: 820, dark: false }],
        ['dunkel', { width: 1280, height: 820, dark: true }],
        ['375', { width: 375, height: 812, dark: false }],
      ] as [string, { width: number; height: number; dark: boolean }][]) {
        const c = await (browser as Browser).newContext({ viewport: { width: o.width, height: o.height }, locale: 'de-DE', colorScheme: o.dark ? 'dark' : 'light', storageState: await lenaCtx.storageState() });
        const p = await c.newPage();
        // The waiting card comes back after a reload (extra.pendingApproval).
        await p.goto(`/#/ai/${lenaChat}`);
        await expect(p.locator('.ai-approval')).toBeVisible();
        await p.waitForTimeout(800);
        await p.screenshot({ path: path.join(SHOT_DIR, `s181-chat-${suffix}.png`) });
        await p.goto(`/#/ai/folder/${folderId}`);
        await expect(p.locator('.ai-instr-author')).toBeVisible();
        await p.waitForTimeout(800);
        await p.screenshot({ path: path.join(SHOT_DIR, `s181-ordner-${suffix}.png`) });
        await c.close();
      }
    }
    await card.getByRole('button', { name: 'Für diesen Chat erlauben' }).click();
    const answer = l.locator('.ai-msg-assistant').last();
    await expect(answer).toHaveAttribute('data-status', 'done');
    await expect(answer).toContainText('Zahnarzt am Dienstag S181');
    // Once per chat: the next read runs without a card.
    await input.fill('ruf vault_search {"query":"Dienstag"}');
    await input.press('Enter');
    await expect(l.locator('.ai-msg-assistant')).toHaveCount(3);
    await expect(l.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
    await expect(l.locator('.ai-msg-assistant').last()).toContainText('Zahnarzt am Dienstag S181');
    await expect(l.locator('.ai-approval')).toHaveCount(0);
  } finally {
    await api.del(`/vaults/${vault}`);
  }
});

test('share a chat read only; Lena gets it live and reads the owner\'s next answer without a reload', async () => {
  ownerChat = (await apiOf(a).post('/ai/chats', { title: CHAT })).chat.id;
  await a.goto(`/#/ai/${ownerChat}`);
  await askHere(a, 'Welche Unterkünfte passen für vier Personen?', 1);
  await apiOf(a).patch(`/ai/chats/${ownerChat}`, { title: CHAT });
  // Lena's column is open: the chat appears under "Mit mir geteilt" through the live channel.
  await l.goto('/#/ai');
  await expect(sharedSection(l)).toBeVisible();
  await a.locator(`.ai-chat-item[data-chat="${ownerChat}"]`).click({ button: 'right' });
  await a.getByRole('menuitem', { name: 'Teilen …' }).click();
  const dialog = a.getByRole('dialog', { name: 'Chat teilen' });
  await expect(dialog.locator('.share-chat-title')).toContainText(CHAT);
  await expect(dialog.locator('.share-explain')).toContainText('Antworten können Inhalte aus deinen Notizen zitieren – wer den Chat sieht, sieht diese Zitate.');
  await expect(dialog.locator('.share-explain')).toContainText('Kein öffentlicher Link.');
  // Read only: no role to choose.
  await dialog.getByLabel('Benutzer oder Gruppe suchen').fill('Lena');
  await dialog.locator('.share-suggest .share-row', { hasText: 'Lena Berg' }).click();
  await expect(dialog.getByRole('button', { name: 'Lena Berg entfernen' })).toBeVisible();
  await expect(dialog.locator('select')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Fertig' }).click();
  const item = sharedSection(l).locator(`.ai-chat-item[data-chat="${ownerChat}"]`);
  await expect(item).toBeVisible();
  await expect(item.locator('.ai-chat-owner')).toHaveAttribute('title', `Chat von ${ownerName} · nur Ansicht`);
  await item.click();
  await expect(l.locator('.ai-share-banner')).toContainText(`Geteilt von ${ownerName} · nur Ansicht`);
  await expect(l.getByLabel('Nachricht an die KI')).toBeDisabled();
  await expect(l.locator('.ai-msg-assistant')).toHaveCount(1);
  // The owner asks on; Lena's view follows without a reload.
  await askHere(a, 'Und mit Hund?', 2);
  await expect(l.locator('.ai-msg-user', { hasText: 'Und mit Hund?' })).toBeVisible();
  await expect(l.locator('.ai-msg-assistant')).toHaveCount(2);
  await expect(l.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
});

test('Lena forks the shared chat and asks on in her fork', async () => {
  await l.locator('.ai-share-banner').getByRole('button', { name: 'Forken' }).click();
  await expect(l.getByText('Fork erstellt')).toBeVisible();
  await expect.poll(() => chatIdOf(l)).not.toBe(ownerChat);
  fork = chatIdOf(l);
  await expect(l.locator('.ai-share-banner')).toHaveCount(0);
  await expect(l.locator('.ai-msg-assistant')).toHaveCount(2);
  await askHere(l, 'Was kostet der Hund pro Nacht?', 3);
  // Her own chat now, in her own list (no avatar).
  await expect(l.locator(`.ai-chat-item[data-chat="${fork}"] .ai-fork-badge`)).toBeVisible();
  await expect(l.locator(`.ai-chat-item[data-chat="${fork}"] .ai-chat-owner`)).toHaveCount(0);
});

test('a mini app in someone else\'s chat starts only on a click (R3-BV06)', async () => {
  await l.goto(`/#/ai/${ownerChat}`);
  await expect(l.locator('.ai-share-banner')).toBeVisible();
  await askHere(a, 'zeig-app', 3);
  const card = l.locator('.iu-card[data-block]');
  await expect(card).toBeVisible();
  await expect(card.locator('.iu-note-start')).toContainText('Mini-Apps aus Chats anderer starten nicht von selbst');
  await expect(card.locator('.iu-frame')).toHaveCount(0);
  await card.getByRole('button', { name: 'Mini-App starten' }).click();
  await expect(l.frameLocator('.iu-frame').locator('#n')).toHaveText('0');
  // Nothing to edit in someone else's view.
  await card.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await expect(l.getByRole('menuitem', { name: 'Bearbeiten lassen …' })).toHaveCount(0);
  await l.keyboard.press('Escape');
  // The owner's own card runs at once.
  await expect(a.frameLocator('.iu-frame').locator('#n')).toHaveText('0');
});

test('screenshots light, dark, 375 px (SHOTS=1)', async ({ browser }) => {
  test.skip(!SHOTS, 'only for the visual check');
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  for (const [suffix, o] of [
    ['hell', { width: 1280, height: 820, dark: false }],
    ['dunkel', { width: 1280, height: 820, dark: true }],
    ['375', { width: 375, height: 812, dark: false }],
  ] as [string, { width: number; height: number; dark: boolean }][]) {
    const mk = async (from: BrowserContext) => {
      const c = await (browser as Browser).newContext({ viewport: { width: o.width, height: o.height }, locale: 'de-DE', colorScheme: o.dark ? 'dark' : 'light', storageState: await from.storageState() });
      return [c, await c.newPage()] as const;
    };
    // After the fade-in of the page and the dialogs.
    const shot = async (p: Page, name: string) => {
      await p.waitForTimeout(800);
      await p.screenshot({ path: path.join(SHOT_DIR, `b-${name}-${suffix}.png`) });
    };
    // Lena: the column with "Mit mir geteilt" and the shared chat with the hint.
    const [lc, lp] = await mk(lenaCtx);
    await lp.goto(`/#/ai/${ownerChat}`);
    await expect(lp.locator('.ai-share-banner')).toBeVisible();
    if (o.width < 800) {
      await shot(lp, 'chat');
      await lp.getByRole('button', { name: 'Seitenleiste umschalten' }).first().click();
      await expect(sharedSection(lp)).toBeVisible();
      await shot(lp, 'seitenleiste');
    } else await shot(lp, 'chat');
    await lp.goto(`/#/ai/folder/${folderId}`);
    await expect(lp.locator('.ai-folder-members')).toBeVisible();
    await shot(lp, 'ordner-mitglied');
    await lc.close();
    // The owner: folder dialog, chat dialog, a member's chat in his folder.
    const [ac, ap] = await mk(ownerCtx);
    await ap.goto(`/#/ai/folder/${folderId}`);
    await ap.locator('.ai-folder-members').getByRole('button', { name: 'Teilen …' }).click();
    await expect(ap.getByRole('dialog').locator('.share-row', { hasText: 'Lena Berg' })).toBeVisible();
    await shot(ap, 'dialog-ordner');
    await ap.getByRole('dialog').getByLabel('Benutzer oder Gruppe suchen').fill('a');
    await expect(ap.locator('.share-suggest')).toBeVisible();
    await shot(ap, 'dialog-suche');
    await ap.keyboard.press('Escape');
    await ap.keyboard.press('Escape');
    await ap.goto(`/#/ai/${ownerChat}`);
    await ap.locator('.ai-header').getByRole('button', { name: 'Weitere Aktionen' }).click();
    await ap.getByRole('menuitem', { name: 'Teilen …' }).click();
    await expect(ap.getByRole('dialog', { name: 'Chat teilen' }).locator('.share-row', { hasText: 'Lena Berg' })).toBeVisible();
    await shot(ap, 'dialog-chat');
    await ap.keyboard.press('Escape');
    await ap.goto(`/#/ai/${lenaChat}`);
    await expect(ap.locator('.ai-share-banner')).toBeVisible();
    await shot(ap, 'chat-im-ordner');
    await ac.close();
  }
});

test('sharing ended while Lena reads: "Nicht mehr geteilt", back to a new chat, gone from "Mit mir geteilt"', async () => {
  await l.goto(`/#/ai/${ownerChat}`);
  await expect(l.locator('.ai-share-banner')).toBeVisible();
  await a.goto(`/#/ai/${ownerChat}`);
  await a.locator('.ai-header').getByRole('button', { name: 'Weitere Aktionen' }).click();
  await a.getByRole('menuitem', { name: 'Teilen …' }).click();
  const dialog = a.getByRole('dialog', { name: 'Chat teilen' });
  await expect(dialog.locator('.share-row', { hasText: 'Lena Berg' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Teilen beenden' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(l.getByText('Nicht mehr geteilt')).toBeVisible();
  await expect.poll(() => chatIdOf(l)).toBe('');
  await expect(l.locator(`.ai-chat-item[data-chat="${ownerChat}"]`)).toHaveCount(0);
  // Her fork stays hers.
  await expect(l.locator(`.ai-chat-item[data-chat="${fork}"]`)).toBeVisible();
});

test('the folder taken back from Lena: it leaves "Mit mir geteilt", her chat goes to her own list', async () => {
  await l.goto('/#/ai');
  await expect(sharedSection(l).locator(`.ai-folder[data-folder="${FOLDER}"]`)).toBeVisible();
  // Only the group stays (as in the dialog: the whole list without her).
  expect((await apiOf(a).put(`/ai/folders/${folderId}/shares`, { shares: [{ groupId, role: 'editor' }] })).status()).toBe(200);
  await expect(l.locator(`.ai-folder[data-folder="${FOLDER}"]`)).toHaveCount(0);
  await expect(sharedSection(l)).toHaveCount(0);
  const mine = l.locator(`.ai-loose .ai-chat-item[data-chat="${lenaChat}"]`);
  await expect(mine).toBeVisible();
  await expect(mine.locator('.ai-chat-owner')).toHaveCount(0);
  // Jonas (through the group) still has it.
  await j.goto('/#/ai');
  await expect(sharedSection(j).locator(`.ai-folder[data-folder="${FOLDER}"]`)).toBeVisible();
});
