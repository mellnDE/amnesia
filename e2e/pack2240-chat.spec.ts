import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.24: "Wissen für diesen Chat" (the "+" menu, the dialog with "Ganzer Vault …" and "Ordner oder Notiz …", the quiet
 * chips over the input, the knowledge going with the question), the switch "Dateien durchsuchen" in the tools and
 * "Chat löschen fragt" (keep or delete the chat's own files of the library).
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;
let before = new Set<string>();
let vaultId = '';
let chatId = '';

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string, data?: unknown) => page.request.delete(`/api/v1${url}`, { headers: CSRF, ...(data ? { data } : {}) }),
};

async function login(browser: Browser) {
  const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' })).newPage();
  p.on('pageerror', (e) => {
    throw e;
  });
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  await api.patch('/auth/me/settings', { ai: { think: false, webSearch: false } });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock 2240', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
  vaultId = (await api.post('/vaults', { name: 'Aquarium 2240' })).vault.id;
  await api.post(`/vaults/${vaultId}/files`, { path: 'Becken/Wasserwerte.md', type: 'file', content: '# Wasserwerte\nKH 6, GH 9 im Becken 120 l.' });
  await api.post(`/vaults/${vaultId}/files`, { path: 'Becken/Pflanzen.md', type: 'file', content: '# Pflanzen\nJavafarn und Anubias vertragen hartes Wasser.' });
  chatId = (await api.post('/ai/chats', { title: 'Wissen-Chat 2240' })).chat.id;
  await page.request.post(`/api/v1/ai/chats/${chatId}/messages`, { headers: CSRF, data: { parentId: null, content: 'Hallo' } });
});

test.afterAll(async () => {
  for (const c of (await api.get('/ai/chats')).chats) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 2240')) await api.del(`/admin/ai/connections/${c.id}`);
  if (vaultId) await api.del(`/vaults/${vaultId}`);
});

test('"Wissen für diesen Chat": the "+" menu opens the dialog; vault and folder become chips; the question gets it', async () => {
  await page.goto(`/#/ai/${chatId}`);
  await page.reload();
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  await page.getByRole('button', { name: 'Anhängen' }).click();
  await page.getByRole('menuitem', { name: 'Wissen für diesen Chat …' }).click();
  const dialog = page.getByRole('dialog', { name: 'Wissen für diesen Chat' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Noch kein Wissen.', { exact: false })).toBeVisible();
  // A whole vault.
  await dialog.getByRole('button', { name: 'Ganzer Vault …' }).click();
  const vaults = page.getByRole('dialog', { name: 'Vault hinzufügen' });
  await vaults.getByRole('option', { name: /Aquarium 2240/ }).click();
  await expect(vaults).toHaveCount(0);
  await expect(dialog.locator('.ai-kn-item', { hasText: 'Aquarium 2240' })).toContainText('ganzer Vault');
  // A folder.
  await dialog.getByRole('button', { name: 'Ordner oder Notiz …' }).click();
  const picker = page.getByRole('dialog', { name: 'Notiz oder Ordner hinzufügen' });
  await picker.getByRole('textbox', { name: 'Suchen' }).fill('Becken');
  await picker.getByRole('option', { name: /Becken/ }).first().click();
  await expect(picker).toHaveCount(0);
  await expect(dialog.locator('.ai-kn-item')).toHaveCount(2);
  await dialog.getByRole('button', { name: 'Fertig' }).click();
  await expect(dialog).toHaveCount(0);
  // Quiet chips over the input; they stay after a reload.
  const chips = page.locator('.ai-composer .ai-kn-chips .ai-kn-chip');
  await expect(chips).toHaveCount(2);
  await expect(chips.first()).toContainText('Aquarium 2240');
  await expect(chips.first()).toContainText('ganzer Vault');
  await page.reload();
  await expect(chips).toHaveCount(2);
  // The question gets the chat's knowledge (the mock cites the first note of the block).
  await page.getByRole('textbox', { name: 'Nachricht an die KI' }).fill('Welche Pflanzen vertragen hartes Wasser?');
  await page.getByRole('textbox', { name: 'Nachricht an die KI' }).press('Enter');
  await expect(page.locator('.ai-msg-assistant')).toHaveCount(2);
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  const answers = async () => ((await api.get(`/ai/chats/${chatId}`)).chat.messages as { role: string; status: string; extra: { knowledge?: { from?: string } } }[]).filter((m) => m.role === 'assistant' && m.status === 'done');
  await expect.poll(async () => (await answers()).length).toBe(2);
  expect((await answers()).at(-1)!.extra.knowledge?.from).toBe('chat');
  // A click on a chip opens the dialog; "×" removes the entry.
  await chips.first().locator('.ai-kn-chip-main').click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Fertig' }).click();
  await page.getByRole('button', { name: '„Aquarium 2240“ aus dem Wissen entfernen' }).click();
  await expect(chips).toHaveCount(1);
  expect(((await api.get(`/ai/chats/${chatId}/knowledge`)).items as unknown[]).length).toBe(1);
});

test('R2-F07: a new, empty chat offers "Wissen für diesen Chat"; the first message creates the chat with it', async () => {
  await page.goto('/#/ai');
  await page.reload();
  await expect(page.locator('.ai-composer.is-centered')).toBeVisible();
  await page.getByRole('button', { name: 'Anhängen' }).click();
  await page.getByRole('menuitem', { name: 'Wissen für diesen Chat …' }).click();
  const dialog = page.getByRole('dialog', { name: 'Wissen für diesen Chat' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Der Chat entsteht mit der ersten Nachricht', { exact: false })).toBeVisible();
  await dialog.getByRole('button', { name: 'Ganzer Vault …' }).click();
  const vaults = page.getByRole('dialog', { name: 'Vault hinzufügen' });
  await vaults.getByRole('option', { name: /Aquarium 2240/ }).click();
  await expect(vaults).toHaveCount(0);
  await expect(dialog.locator('.ai-kn-item', { hasText: 'Aquarium 2240' })).toContainText('ganzer Vault');
  // Picked twice: still once (the picker greys it out).
  await dialog.getByRole('button', { name: 'Ganzer Vault …' }).click();
  await expect(vaults.getByRole('option', { name: /Aquarium 2240/ })).toBeDisabled();
  await vaults.getByRole('button', { name: /Schließen/ }).first().click();
  await dialog.getByRole('button', { name: 'Fertig' }).click();
  const chips = page.locator('.ai-composer .ai-kn-chips .ai-kn-chip');
  await expect(chips).toHaveCount(1);
  await expect(chips.first()).toContainText('Aquarium 2240');
  // No chat exists yet.
  const ids = async () => ((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id);
  const known = new Set(await ids());
  await page.getByRole('textbox', { name: 'Nachricht an die KI' }).fill('Welche Pflanzen vertragen hartes Wasser?');
  await page.getByRole('textbox', { name: 'Nachricht an die KI' }).press('Enter');
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  const fresh = (await ids()).filter((id) => !known.has(id));
  expect(fresh).toHaveLength(1);
  // The first answer already had the knowledge; the chat keeps it (chip over the input).
  const msgs = (await api.get(`/ai/chats/${fresh[0]}`)).chat.messages as { role: string; status: string; extra: { knowledge?: { from?: string } } }[];
  expect(msgs.find((m) => m.role === 'assistant')?.extra.knowledge?.from).toBe('chat');
  expect(((await api.get(`/ai/chats/${fresh[0]}/knowledge`)).items as { kind: string }[]).map((i) => i.kind)).toEqual(['vault']);
  await expect(chips).toHaveCount(1);
  // The next new chat starts without it.
  await page.goto('/#/ai');
  await expect(page.locator('.ai-composer.is-centered')).toBeVisible();
  await expect(chips).toHaveCount(0);
});

test('tools: "Dateien durchsuchen" is a switch of the input', async () => {
  await page.locator('.ai-tools-chip').click();
  const row = page.locator('.ai-mcp-row[data-tool="files"]');
  await expect(row).toContainText('Dateien durchsuchen');
  const sw = row.getByRole('switch', { name: 'Dateien durchsuchen' });
  await expect(sw).toBeChecked();
  await sw.click();
  await expect(sw).not.toBeChecked();
  await sw.click();
  await expect(sw).toBeChecked();
  await page.keyboard.press('Escape');
});

test('deleting a chat asks about its own files: "Dateien behalten" keeps them, "Dateien mit löschen" deletes them', async () => {
  const upload = async (name: string) => {
    const r = await page.request.post(`/api/v1/ai/files?name=${encodeURIComponent(name)}`, { headers: { ...CSRF, 'Content-Type': 'application/octet-stream' }, data: Buffer.from(`Inhalt ${name}`) });
    return (await r.json()).file as { id: string };
  };
  const inLibrary = async (id: string) => ((await api.get('/ai/library?q=2240')).files as { id: string }[]).some((f) => f.id === id);
  const deleteVia = async (id: string, choice: 'Dateien behalten' | 'Dateien mit löschen') => {
    await page.goto(`/#/ai/${id}`);
    await page.reload();
    await page.locator('.ai-header').getByRole('button', { name: 'Weitere Aktionen' }).click();
    await page.getByRole('menuitem', { name: 'Löschen' }).click();
    const d = page.getByRole('dialog', { name: 'Chat löschen?' });
    await expect(d).toContainText('1 Datei in „Dateien“ gehört nur zu diesem Chat');
    await expect(d.getByRole('button', { name: 'Dateien behalten' })).toBeFocused();
    await d.getByRole('button', { name: choice }).click();
    await expect(d).toHaveCount(0);
    await expect.poll(async () => ((await api.get('/ai/chats')).chats as { id: string }[]).some((c) => c.id === id)).toBe(false);
  };
  for (const [name, choice, kept] of [
    ['behalten-2240.txt', 'Dateien behalten', true],
    ['weg-2240.txt', 'Dateien mit löschen', false],
  ] as const) {
    const f = await upload(name);
    const c = (await api.post('/ai/chats', { title: `Löschen ${name}` })).chat.id as string;
    await page.request.post(`/api/v1/ai/chats/${c}/messages`, { headers: CSRF, data: { parentId: null, content: 'Lies', attachments: [f.id] } });
    await expect.poll(() => inLibrary(f.id)).toBe(true);
    await deleteVia(c, choice);
    expect(await inLibrary(f.id)).toBe(kept);
    if (kept) await api.del('/ai/library', { ids: [f.id] });
  }
  // A chat without own files asks as before.
  const plain = (await api.post('/ai/chats', { title: 'Ohne Dateien 2240' })).chat.id as string;
  await page.request.post(`/api/v1/ai/chats/${plain}/messages`, { headers: CSRF, data: { parentId: null, content: 'x' } });
  await page.goto(`/#/ai/${plain}`);
  await page.reload();
  await page.locator('.ai-header').getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('menuitem', { name: 'Löschen' }).click();
  const d = page.getByRole('dialog', { name: 'Chat löschen?' });
  await expect(d).toContainText('wird endgültig gelöscht.');
  await expect(d.getByRole('button', { name: 'Dateien behalten' })).toHaveCount(0);
  await d.getByRole('button', { name: 'Löschen' }).click();
  await expect(d).toHaveCount(0);
});
