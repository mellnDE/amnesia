import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ghostConsented, resolveUserSettings, setLanguage } from '@vault/shared';
import { ghostModelHint, ghostOption } from '../src/screens/AdminAiEmbeddings';
import { ghostDescription, ghostHint, saveGhostConsent } from '../src/screens/GhostTextSettings';
import { useSettings } from '../src/lib/settings';
import { ghostConfig } from '../src/workspace/ghost-text';
import { ringNotice } from '../src/screens/ai/feedback-compare';

// `updateSettings` also applies the settings to the page; there is none here.
const anything: any = new Proxy(() => anything, { get: (_t, k) => (k === Symbol.toPrimitive ? () => '' : anything), set: () => true, apply: () => anything });
vi.stubGlobal('document', anything);
// flushSettings saves through saveUserSettings ({ settings, ownTheme }, R5-R30); the tests drive updateUserSettings.
const { updateUserSettings, saveUserSettings, aiConfig } = vi.hoisted(() => {
  const updateUserSettings = vi.fn();
  return { updateUserSettings, saveUserSettings: (p: unknown, o: unknown) => Promise.resolve(updateUserSettings(p, o)).then((settings: unknown) => ({ settings })), aiConfig: vi.fn() };
});
vi.mock('../src/lib/connection', async (real) => ({ ...(await real<object>()), api: { updateUserSettings, saveUserSettings, aiConfig } }));

const src = (p: string) => fs.readFileSync(path.join(__dirname, '../src', p), 'utf8');

describe('writing suggestions: the pages say where the text goes (B-19)', () => {
  beforeEach(() => setLanguage('de'));

  it('while the configuration loads, it does not say "not available" (B-17)', () => {
    expect(ghostHint(null)).not.toContain('nicht verfügbar');
    expect(ghostHint(null)).toContain('Grauer Vorschlag');
    expect(ghostHint({ ghostText: null } as never)).toContain('nicht verfügbar');
    expect(ghostHint({ ghostText: { model: 'Gemma', local: true } } as never)).toContain('lokale Modell');
    expect(src('screens/GhostTextSettings.tsx')).toContain('desc={ghostHint(config)}');
  });

  it('no English text points to the old place of the switch', () => {
    const en = fs.readFileSync(path.join(__dirname, '../../../packages/shared/src/i18n-en.ts'), 'utf8');
    expect(en).not.toMatch(/Settings → Editor/);
  });

  it('the personal switch names a cloud model and keeps the local wording', () => {
    expect(ghostDescription({ model: 'Haiku', local: false })).toMatch(/Notiztitel gehen bei jeder Tipp-Pause an den Dienst von Haiku.*Kosten oder Abo-Kontingent/);
    expect(ghostDescription({ model: 'Gemma', local: true })).toContain('lokale Modell');
    expect(ghostDescription(null)).toContain('nicht verfügbar');
  });

  it('the admin picker marks models that are not local and whose use is limited', () => {
    expect(ghostOption('Gemma', { id: 'a', local: true, reach: 'all', plan: false })).toBe('Gemma');
    expect(ghostOption('Haiku', { id: 'b', local: false, reach: 'owner', plan: false })).toBe('Haiku – nicht lokal, nur für den Besitzer des Abos');
    expect(ghostModelHint({ id: 'b', local: false, reach: 'owner', plan: false })).toMatch(/jeder Tipp-Pause.*Claude-Abo gehört einem Benutzer/);
    expect(ghostModelHint({ id: 'a', local: true, reach: 'all', plan: false })).not.toContain('Tipp-Pause');
    expect(ghostModelHint({ id: 'b', local: false, reach: 'all', plan: false })).toMatch(/Notiztitel.*Kosten oder Abo-Kontingent; höchstens 10 Vorschläge/);
    expect(ghostOption('Haiku', { id: 'b', local: false, reach: 'nobody', plan: false })).toBe('Haiku – nicht lokal, für niemanden nutzbar');
  });
});

describe('consent to a recipient (M1) and plans', () => {
  it('old settings have none and heal field by field; only the exact key counts; local needs none', () => {
    const old = resolveUserSettings({ editor: { ghostText: true } }).editor;
    expect(old).toMatchObject({ ghostText: true, ghostCloudConsent: '' });
    const cloud = { model: 'Haiku', local: false, consentKey: 'k1' };
    expect(ghostConsented(cloud, old.ghostCloudConsent)).toBe(false);
    expect(ghostConsented(cloud, 'k2')).toBe(false);
    expect(ghostConsented(cloud, 'k1')).toBe(true);
    expect(ghostConsented({ model: 'Haiku', local: false }, '')).toBe(false);
    expect(ghostConsented({ model: 'Gemma', local: true }, '')).toBe(true);
    expect(resolveUserSettings({ editor: { ghostText: true, ghostCloudConsent: 5 } }).editor).toMatchObject({ ghostText: true, ghostCloudConsent: '' });
  });

  it('the admin and the user are told about a plan, without excluding it', () => {
    setLanguage('de');
    const hint = ghostModelHint({ id: 'p', local: false, reach: 'owner', plan: true });
    expect(hint).toMatch(/automatisch einen Aufruf.*5-Stunden-Kontingent.*Nutzungsbedingungen.*Betreiber/);
    expect(ghostOption('Haiku', { id: 'p', local: false, reach: 'owner', plan: true })).toContain('Abo');
    expect(ghostDescription({ model: 'Haiku', local: false, plan: true })).toContain('verbraucht automatisch dessen Kontingent');
  });
});

describe('saving the consent (R6 K5, K6)', () => {
  const key = 'k1';
  beforeEach(() => {
    updateUserSettings.mockReset();
    useSettings.setState((s) => ({ settings: { ...s.settings, editor: { ...s.settings.editor, ghostCloudConsent: key } } }));
  });
  it('a failed save goes back to what the server has, and can be tried again', async () => {
    updateUserSettings.mockRejectedValueOnce(new Error('offline'));
    expect(await saveGhostConsent('')).toBe(false);
    expect(useSettings.getState().settings.editor.ghostCloudConsent).toBe(key);
    updateUserSettings.mockResolvedValueOnce({});
    expect(await saveGhostConsent('')).toBe(true);
    expect(useSettings.getState().settings.editor.ghostCloudConsent).toBe('');
    expect(updateUserSettings).toHaveBeenCalledTimes(2);
  });
  it('the cached configuration is dropped, so the next suggestion asks the server again', async () => {
    aiConfig.mockReset();
    aiConfig.mockResolvedValue({ ghostText: { model: 'A', local: true } });
    await ghostConfig();
    await ghostConfig();
    expect(aiConfig).toHaveBeenCalledTimes(1);
    updateUserSettings.mockResolvedValueOnce({});
    await saveGhostConsent('');
    await ghostConfig();
    expect(aiConfig).toHaveBeenCalledTimes(2);
  });
});

describe('the ring over its window (K5)', () => {
  const base = { limit: 100, used: 0, trimmed: 0, parts: { system: 0, attached: 0, history: 0, input: 0 }, messages: 0, needed: 0 };
  it('says more than the window only when not cut and past 100 %', () => {
    setLanguage('de');
    expect(ringNotice({ ...base, share: 1.5, level: 'full', notCut: true })).toContain('Mehr als das Fenster');
    expect(ringNotice({ ...base, share: 0.97, level: 'full', notCut: true })).toContain('bald voll. Der Verlauf wird hier nicht gekürzt');
    expect(ringNotice({ ...base, share: 0.97, level: 'full' })).toContain('ältere Nachrichten');
    expect(ringNotice({ ...base, share: 0.5, level: 'ok', notCut: true })).toBe('');
  });
});

describe('writing suggestions moved to a page of Ask AI (B-17)', () => {
  it('the page exists; the editor section no longer has them', () => {
    const dialog = src('screens/SettingsDialog.tsx');
    expect(src('screens/ai/AiSettingsSlot.tsx')).toContain("id: 'ai-suggestions', page: 'suggestions'");
    expect(dialog).not.toContain('GhostTextSettings');
    expect(src('screens/ai/AiSettings.tsx')).toContain('<GhostTextSettings config={config} />');
    expect(src('screens/GhostTextSettings.tsx')).toContain('updateSettings({ editor: patch })');
  });
});
