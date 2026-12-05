/// <reference types="node" />
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage, type VaultDTO } from '@vault/shared';

vi.mock('../src/lib/connection', () => ({ api: {}, IS_NATIVE: false, isRemoteMode: () => false }));
vi.mock('../src/lib/store', () => ({
  toast: vi.fn(),
  toastError: vi.fn(),
  useApp: Object.assign(() => null, { getState: () => ({ user: null, info: null }) }),
}));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn(), routeHref: () => '#/' }));

const { vaultMenu } = await import('../src/screens/overview/sections');

const SRC = path.resolve(new URL('.', import.meta.url).pathname, '../src');
const read = (rel: string) => fs.readFileSync(path.join(SRC, rel), 'utf8');

function makeVault(overrides: Partial<VaultDTO> = {}): VaultDTO {
  return {
    id: 'v1',
    name: 'Test Vault',
    description: '',
    owner: { id: 'u1', username: 'anna', displayName: 'Anna', avatarVersion: 0 },
    role: 'owner',
    memberCount: 1,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    readModeDefault: false,
    icon: null,
    hideFromSearch: false,
    ...overrides,
  };
}

beforeEach(() => setLanguage('de'));

describe('Package A Part 1: Mobile Safe-Area & Topbar Fix', () => {
  it('preserves --safe-top in desktop and mobile .app-shell-topbar rules', () => {
    const css = read('styles.css');
    const desktopBlock = css.slice(css.indexOf('.app-shell-topbar {'), css.indexOf('.shell-left {'));
    expect(desktopBlock).toContain('height: calc(var(--chrome-bar-h, 48px) + var(--safe-top, 0px));');
    expect(desktopBlock).toContain('min-height: calc(var(--chrome-bar-h, 48px) + var(--safe-top, 0px));');
    expect(desktopBlock).toContain('padding: var(--safe-top, 0px) 14px 0;');

    const mobileMedia = css.slice(css.indexOf('@media (max-width: 820px) {\n  .app-shell-topbar'), css.indexOf('/* Custom Spaces'));
    expect(mobileMedia).toContain('padding: var(--safe-top, 0px) 8px 0;');
  });

  it('prevents double --safe-top on non-fixed inner regions when AppTopbar is shown, while keeping fixed mobile drawers intact', () => {
    const css = read('styles.css');
    expect(css).toContain('.shell-page:not(.is-bare) > .workspace { padding-top: 0; }');
    expect(css).toContain('.shell-page:not(.is-bare) > .course { padding-top: 0; }');
    expect(css).toContain('.shell-page:not(.is-bare) .ai-header { padding-top: 8px; }');
    expect(css).toContain('.shell-page:not(.is-bare) .ai-sidebar { padding-top: 10px; }');
    expect(css).toContain('.shell-page:not(.is-bare) .ai-preview:not(.is-overlay) .ai-preview-head { padding-top: 8px; }');
    // Fixed mobile drawers & Kanäle topbar retain var(--safe-top).
    expect(css).toMatch(/\.sidebar\s*\{[^}]*padding-top:\s*var\(--safe-top\)/);
    expect(css).toMatch(/\.channel-home > \.app-shell-topbar\s*\{[^}]*padding:\s*var\(--safe-top, 0px\)/);
  });

  it('adds is-bare to .shell-page in ChatScreen and CourseView when AppTopbar is hidden', () => {
    expect(read('screens/ai/ChatScreen.tsx')).toContain("className={showShell ? 'shell-page' : 'shell-page is-bare'}");
    expect(read('screens/course/CourseView.tsx')).toContain("className={showShell ? 'shell-page' : 'shell-page is-bare'}");
  });
});

describe('Package A Part 2: Start Page Menu Vault Creation & Full Settings Edit', () => {
  it('shows "Vault bearbeiten …" in vaultMenu for owners (outside archive) and invokes actions.editSettings', () => {
    const editSettings = vi.fn();
    const actions = {
      open: vi.fn(),
      moveTo: vi.fn(),
      moveBy: vi.fn(),
      archive: vi.fn(),
      leave: vi.fn(),
      rename: vi.fn(),
      editDescription: vi.fn(),
      editSettings,
      drop: vi.fn(),
    };

    const ownerVault = makeVault({ role: 'owner' });
    const ownerMenu = vaultMenu(ownerVault, { index: 0, list: [ownerVault], manual: false, groups: [], actions });
    const editEntry = ownerMenu.find((e) => typeof e === 'object' && e && 'label' in e && e.label === 'Vault bearbeiten …');
    expect(editEntry).toBeTruthy();
    if (editEntry && typeof editEntry === 'object' && 'onClick' in editEntry) editEntry.onClick?.();
    expect(editSettings).toHaveBeenCalledWith(ownerVault);

    const editorVault = makeVault({ role: 'editor' });
    const editorMenu = vaultMenu(editorVault, { index: 0, list: [editorVault], manual: false, groups: [], actions });
    expect(editorMenu.some((e) => typeof e === 'object' && e && 'label' in e && e.label === 'Vault bearbeiten …')).toBe(false);

    const archivedMenu = vaultMenu(ownerVault, { index: 0, list: [ownerVault], manual: false, groups: [], actions, archiveMode: true });
    expect(archivedMenu.some((e) => typeof e === 'object' && e && 'label' in e && e.label === 'Vault bearbeiten …')).toBe(false);
  });

  it('prepends "Neuer Vault …" and separator in VaultSection optionsMenu when onCreate is set', () => {
    const sectionsSrc = read('screens/overview/sections.tsx');
    expect(sectionsSrc).toContain('onCreate?(): void;');
    expect(sectionsSrc).toContain("p.onCreate && { label: t('Neuer Vault …'), icon: <Plus size={15} />, onClick: p.onCreate }");
    expect(sectionsSrc).toContain("p.onCreate && 'separator'");
  });

  it('exports VaultSettings and handles standalone mode in DangerTab without navigating away', () => {
    const modalsSrc = read('workspace/Modals.tsx');
    expect(modalsSrc).toContain('export type SettingsTab =');
    expect(modalsSrc).toContain('export function VaultSettings(');
    expect(modalsSrc).toContain('export function DeletedFilesDialog(');
    expect(modalsSrc).toContain("if (!standalone) navigate({ name: 'home' })");
  });

  it('wires createTargetGroupId, onCreate, and StandaloneVaultSettings in VaultListScreen', () => {
    const screenSrc = read('screens/VaultListScreen.tsx');
    expect(screenSrc).toContain('const [createTargetGroupId, setCreateTargetGroupId] = useState<string | null>(null)');
    expect(screenSrc).toContain('const [settingsVaultId, setSettingsVaultId] = useState<string | null>(null)');
    expect(screenSrc).toContain('api.setVaultState(v.id, { groupId: targetGroupId, position: null })');
    expect(screenSrc).toContain('<StandaloneVaultSettings');
  });
});
