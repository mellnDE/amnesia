import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.34 (Runde 4): the admin's default theme for accounts that never picked one; an own choice stays. */

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  bob = await createUser(admin, server, 'bob');
}, 60_000);
afterAll(() => server.close());

const theme = async (c: Client) => (await c.get('/auth/me/settings')).body.settings as { appearance: { appTheme: string }; galaxy: Record<string, unknown> };

describe('default theme of the server', () => {
  it('Space until the admin picks another; then everyone without an own choice follows', async () => {
    expect((await theme(alice)).appearance.appTheme).toBe('space');
    await bob.patch('/auth/me/settings', { appearance: { appTheme: 'classic' } });
    expect((await admin.put('/admin/settings', { defaultAppTheme: 'leaf' })).status).toBe(200);
    expect((await theme(alice)).appearance.appTheme).toBe('leaf');
    expect((await theme(bob)).appearance.appTheme).toBe('classic');
    // Another setting saved keeps following the default.
    await alice.patch('/auth/me/settings', { appearance: { textSize: 17 } });
    expect((await theme(alice)).appearance.appTheme).toBe('leaf');
    // /info exposes defaultAppTheme for pre-login and "Like the server" (without removed defaultNatureShape).
    const info = (await alice.get('/info')).body as { defaultAppTheme?: string; defaultNatureShape?: string };
    expect(info.defaultAppTheme).toBe('leaf');
    expect(info.defaultNatureShape).toBeUndefined();
    // Resetting back to 'server' clears the user's override so they follow admin updates again.
    const resetRes = await bob.patch('/auth/me/settings', { appearance: { appTheme: 'server' } });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.ownTheme).toEqual({ appTheme: false });
    expect((await theme(bob)).appearance.appTheme).toBe('leaf');
  });

  it('tolerates legacy nature and natureShape fields in admin and user patches without storing natureShape', async () => {
    expect((await admin.put('/admin/settings', { defaultAppTheme: 'nature', defaultNatureShape: 'tree' })).status).toBe(200);
    const info = (await alice.get('/info')).body as { defaultAppTheme?: string; defaultNatureShape?: string };
    expect(info.defaultAppTheme).toBe('honey');
    expect(info.defaultNatureShape).toBeUndefined();

    const legacyDark = await bob.patch('/auth/me/settings', { appearance: { theme: 'dark', appTheme: 'nature' }, galaxy: { natureShape: 'tree' } });
    expect(legacyDark.status).toBe(200);
    expect(legacyDark.body.settings.appearance.appTheme).toBe('leaf');
    expect(legacyDark.body.settings.galaxy).not.toHaveProperty('natureShape');

    const legacyLight = await bob.patch('/auth/me/settings', { appearance: { theme: 'light', appTheme: 'nature' }, galaxy: { natureShape: 'server' } });
    expect(legacyLight.status).toBe(200);
    expect(legacyLight.body.settings.appearance.appTheme).toBe('honey');
  });

  it('a stored legacy nature is fixed on the first save and does not flip with the colour scheme', async () => {
    const carol = await createUser(admin, server, 'carol');
    const { db } = server.services;
    const id = db.get<{ id: string }>("SELECT id FROM users WHERE username = 'carol'")!.id;
    db.run("INSERT INTO user_prefs (user_id, key, value) VALUES (?, 'settings', ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value", id, JSON.stringify({ appearance: { theme: 'dark', appTheme: 'nature' } }));
    (server.services.users as unknown as { settingsCache: Map<string, unknown> }).settingsCache.clear();
    expect((await theme(carol)).appearance.appTheme).toBe('leaf');
    const light = await carol.patch('/auth/me/settings', { appearance: { theme: 'light' } });
    expect(light.body.settings.appearance.appTheme).toBe('leaf');
    expect(JSON.parse(db.get<{ value: string }>("SELECT value FROM user_prefs WHERE user_id = ? AND key = 'settings'", id)!.value).appearance.appTheme).toBe('leaf');
  });

  it('never a custom theme as default', async () => {
    expect((await admin.put('/admin/settings', { defaultAppTheme: 'custom' })).status).toBe(400);
  });
});

describe('removed setting "always Galaxy AI animations" (R5-W06)', () => {
  it('an older client may still send it: accepted, never stored or returned', async () => {
    const res = await alice.patch('/auth/me/settings', { appearance: { alwaysGalaxyAnimations: true, cornerRadius: 6 } });
    expect(res.status).toBe(200);
    const appearance = (await alice.get('/auth/me/settings')).body.settings.appearance as Record<string, unknown>;
    expect(appearance).not.toHaveProperty('alwaysGalaxyAnimations');
    expect(appearance.cornerRadius).toBe(6);
  });

  it('an older profile export with it still imports', async () => {
    const res = await alice.req('POST', '/auth/me/settings/import', {
      mode: 'merge',
      profile: {
        format: 'vault-profile',
        version: 1,
        exportedAt: '2026-11-28T12:00:00Z',
        modules: { design: { appearance: { appTheme: 'classic', alwaysGalaxyAnimations: true } } },
      },
    });
    expect(res.status).toBe(200);
    const appearance = (await alice.get('/auth/me/settings')).body.settings.appearance as Record<string, unknown>;
    expect(appearance.appTheme).toBe('classic');
    expect(appearance).not.toHaveProperty('alwaysGalaxyAnimations');
  });
});
