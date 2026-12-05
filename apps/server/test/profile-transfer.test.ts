import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, startServer, type TestServer } from './helpers.js';

describe('Paket A2 — Profile Export/Import Security, IDOR, Rate-Limit & Universe ETag', () => {
  let srv: TestServer;
  let admin: Client;
  let lena: Client;
  let adminVaultId: string;

  beforeAll(async () => {
    srv = await startServer();
    admin = new Client(srv.url);
    const setup = await admin.req('POST', '/setup', { username: 'admin', password: 'secretpass123', displayName: 'Admin' });
    expect(setup.status).toBe(200);
    admin.token = setup.body.token;

    const vRes = await admin.req('POST', '/vaults', { name: 'AdminSecretVault' });
    expect(vRes.status).toBe(200);
    adminVaultId = vRes.body.vault.id;

    const uCreate = await admin.req('POST', '/admin/users', { username: 'lena', password: 'userpass123', displayName: 'Lena' });
    expect(uCreate.status).toBe(200);
    lena = new Client(srv.url);
    const login = await lena.req('POST', '/auth/login', { username: 'lena', password: 'userpass123' });
    expect(login.status).toBe(200);
    lena.token = login.body.token;
  });

  afterAll(async () => {
    if (srv) await srv.close();
  });

  it('exports allowlisted profile with Cache-Control: no-store and without secrets/PII', async () => {
    const patchRes = await admin.req('PATCH', '/auth/me/settings', {
      appearance: { appTheme: 'leaf', cornerRadius: 12 },
      ai: { systemPrompt: 'TOP_SECRET_PROMPT' },
      editor: { ghostCloudConsent: 'cloud-consent-secret' },
    });
    expect(patchRes.status).toBe(200);

    const res = await admin.req('GET', '/auth/me/settings/export');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-disposition')).toContain('vault-profile.v1.json');
    expect(res.body.profile.format).toBe('vault-profile');
    expect(res.body.profile.version).toBe(1);
    expect(res.body.profile.modules.design.appearance.appTheme).toBe('leaf');
    expect(JSON.stringify(res.body)).not.toContain('TOP_SECRET_PROMPT');
    expect(JSON.stringify(res.body)).not.toContain('cloud-consent-secret');
  });

  it('strips foreign vault IDs (IDOR), blocks custom code widgets by default and sanitizes imported CSS', async () => {
    const res = await lena.req('POST', '/auth/me/settings/import', {
      mode: 'merge',
      allowCssSkins: true,
      profile: {
        format: 'vault-profile',
        version: 1,
        exportedAt: '2026-11-28T12:00:00Z',
        modules: {
          design: {
            appearance: { appTheme: 'classic', cornerRadius: 6 },
            css: {
              skins: [{ id: 'bad1', name: 'Bad', enabled: true, css: '@import "https://evil.example/x.css"; .a { background: url("https://evil.example/y"); }' }],
            },
          },
          spaces: {
            home: {
              spaces: [
                {
                  id: 'work',
                  name: 'Arbeit',
                  icon: 'briefcase',
                  accent: '',
                  theme: 'inherit',
                  layout: {},
                  rotation: { all: false, interval: 12 },
                  // 2.34: a foreign AI folder of the space is dropped like the widgets' foreign ids.
                  aiFolderId: 'fremderOrdner123',
                  searchScope: 'all',
                  widgets: [
                    { id: 'v1', type: 'vaults', enabled: true, size: 'large', config: { scope: 'pinned', vaultIds: [adminVaultId] } },
                    { id: 'c1', type: 'custom', enabled: true, size: 'medium', config: { html: '<p>x</p>', css: '', js: 'fetch("https://evil.example")' } },
                  ],
                },
              ],
            },
          },
        },
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.skippedRefs).toBe(2);
    expect(res.body.strippedCustomWidgets).toBe(1);
    expect(res.body.sanitizedSkins).toBe(1);
    expect(res.body.ownTheme).toEqual({ appTheme: true });
    expect(res.body.settings.appearance.appTheme).toBe('classic');
    expect(res.body.settings.css.skins[0].css).not.toContain('evil.example');
    const work = res.body.settings.home.spaces.find((s: any) => s.id === 'work');
    expect(work.widgets).toHaveLength(1);
    expect(work.widgets[0].config.vaultIds).toEqual([]);
    expect(work.aiFolderId).toBe('');
    expect(work.searchScope).toBe('all');
  });

  it('rejects prototype pollution keys on PATCH /auth/me/settings', async () => {
    const res = await fetch(`${srv.url}/api/v1/auth/me/settings`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${lena.token}`, 'Content-Type': 'application/json' },
      body: '{"hotkeys":{"__proto__":"Mod+K"}}',
    });
    expect(res.status).toBe(400);
    expect(({} as any).polluted).toBeUndefined();
  });

  it('returns ETag and 304 Not Modified on unchanged GET /vaults/universe', async () => {
    const first = await admin.req('GET', '/vaults/universe');
    expect(first.status).toBe(200);
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();

    const second = await fetch(`${srv.url}/api/v1/vaults/universe`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${admin.token}`, 'If-None-Match': etag! },
    });
    expect(second.status).toBe(304);
    expect(await second.text()).toBe('');
  });

  it('omits unchosen server-default theme on export and falls back cleanly on custom without palette', async () => {
    // lena had 'classic' imported earlier; reset her to server default first.
    await lena.req('PATCH', '/auth/me/settings', { appearance: { appTheme: 'server' } });
    const exp = await lena.req('GET', '/auth/me/settings/export');
    expect(exp.status).toBe(200);
    expect(exp.body.profile.modules.design.appearance.appTheme).toBeUndefined();
    expect(exp.body.profile.modules.design.galaxy).not.toHaveProperty('natureShape');

    // Importing a custom appTheme without customTheme falls back to 'space'.
    const imp = await lena.req('POST', '/auth/me/settings/import', {
      mode: 'merge',
      profile: {
        format: 'vault-profile',
        version: 1,
        exportedAt: '2026-11-28T12:00:00Z',
        modules: { design: { appearance: { appTheme: 'custom', customTheme: null } } },
      },
    });
    expect(imp.status).toBe(200);
    expect(imp.body.settings.appearance.appTheme).toBe('space');
    expect(imp.body.ownTheme).toEqual({ appTheme: true });
  });
});
