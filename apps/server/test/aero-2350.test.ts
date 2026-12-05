import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { USER_SETTINGS_DEFAULTS, buildProfileExport, parseProfileJson, prepareProfileImport, resolveUserSettings } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.35 P4: the Aero theme as server default and own choice, its glass setting, and the profile round trip. */

let server: TestServer;
let admin: Client;
let alice: Client;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
}, 60_000);
afterAll(() => server.close());

describe('Frutiger Aero on the server', () => {
  it('the admin can make aero the default; /info and accounts without an own choice follow', async () => {
    expect((await admin.put('/admin/settings', { defaultAppTheme: 'aero' })).status).toBe(200);
    expect(((await alice.get('/info')).body as { defaultAppTheme?: string }).defaultAppTheme).toBe('aero');
    expect((await alice.get('/auth/me/settings')).body.settings.appearance.appTheme).toBe('aero');
    // A bogus value is refused, the default stays.
    expect((await admin.put('/admin/settings', { defaultAppTheme: 'glass' })).status).toBe(400);
    expect(((await alice.get('/info')).body as { defaultAppTheme?: string }).defaultAppTheme).toBe('aero');
  });

  it('Kanäle works as server default and own choice too', async () => {
    expect((await admin.put('/admin/settings', { defaultAppTheme: 'channels' })).status).toBe(200);
    expect(((await alice.get('/info')).body as { defaultAppTheme?: string }).defaultAppTheme).toBe('channels');
    expect((await admin.put('/admin/settings', { defaultAppTheme: 'aero' })).status).toBe(200);
  });

  it('an own aero choice with strong glass is stored; an odd glass value is refused', async () => {
    const r = await alice.patch('/auth/me/settings', { appearance: { appTheme: 'aero', aeroGlass: 'strong' } });
    expect(r.status).toBe(200);
    expect(r.body.settings.appearance.aeroGlass).toBe('strong');
    expect(r.body.ownTheme).toEqual({ appTheme: true });
    expect((await alice.patch('/auth/me/settings', { appearance: { aeroGlass: 'max' } })).status).toBe(400);
    // A space may use aero as its own theme.
    const spaces = (await alice.get('/auth/me/settings')).body.settings.home.spaces;
    const s = await alice.patch('/auth/me/settings', { home: { spaces: [{ ...spaces[0], theme: 'aero' }] } });
    expect(s.status).toBe(200);
    expect(s.body.settings.home.spaces[0].theme).toBe('aero');
  });
});

describe('profile export / import with aero', () => {
  it('keeps theme and glass through export and import', () => {
    const settings = resolveUserSettings({ appearance: { appTheme: 'aero', aeroGlass: 'strong' } });
    const profile = parseProfileJson(JSON.parse(JSON.stringify(buildProfileExport(settings, { ownTheme: { appTheme: true } }))));
    const res = prepareProfileImport(resolveUserSettings({}), profile, { mode: 'merge', modules: ['design'] });
    expect(res.patch.appearance?.appTheme).toBe('aero');
    expect(res.patch.appearance?.aeroGlass).toBe('strong');
    expect(USER_SETTINGS_DEFAULTS.appearance.aeroGlass).toBe('soft');
  });
});
