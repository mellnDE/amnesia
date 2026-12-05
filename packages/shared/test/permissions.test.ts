import { describe, expect, it } from 'vitest';
import { can, type PermissionSubject } from '../src/index.js';

const admin: PermissionSubject = { isAdmin: true, capabilities: [] };
const full: PermissionSubject = { isAdmin: false, capabilities: ['vault.create', 'vault.delete', 'vault.share'] };
const restricted: PermissionSubject = { isAdmin: false, capabilities: [] };

describe('can()', () => {
  it('denies everything for missing or disabled users', () => {
    expect(can(null, 'vault.create')).toBe(false);
    expect(can({ ...admin, disabled: true }, 'vault.read', { role: 'owner' })).toBe(false);
  });

  it('gates global actions by capability', () => {
    expect(can(full, 'vault.create')).toBe(true);
    expect(can(restricted, 'vault.create')).toBe(false);
    expect(can(admin, 'vault.create')).toBe(true);
    expect(can(full, 'user.manage')).toBe(false);
    expect(can(admin, 'admin.settings')).toBe(true);
    expect(can({ isAdmin: false, capabilities: ['user.manage'] }, 'admin.settings')).toBe(false);
  });

  it('maps vault roles to actions', () => {
    for (const a of ['vault.read', 'vault.export'] as const) {
      expect(can(restricted, a, { role: 'viewer' })).toBe(true);
    }
    expect(can(restricted, 'vault.write', { role: 'viewer' })).toBe(false);
    expect(can(restricted, 'vault.write', { role: 'editor' })).toBe(true);
    expect(can(restricted, 'vault.settings', { role: 'editor' })).toBe(false);
    expect(can(restricted, 'vault.settings', { role: 'owner' })).toBe(true);
    expect(can(restricted, 'vault.read', { role: null })).toBe(false);
  });

  it('requires capability AND ownership to share or delete', () => {
    expect(can(full, 'vault.share', { role: 'owner' })).toBe(true);
    expect(can(full, 'vault.delete', { role: 'owner' })).toBe(true);
    expect(can(restricted, 'vault.share', { role: 'owner' })).toBe(false);
    expect(can(restricted, 'vault.delete', { role: 'owner' })).toBe(false);
    expect(can(full, 'vault.share', { role: 'editor' })).toBe(false);
    expect(can(full, 'vault.delete', { role: 'editor' })).toBe(false);
  });

  it('lets admins delete but not read foreign vaults (privacy)', () => {
    expect(can(admin, 'vault.delete', { role: null })).toBe(true);
    expect(can(admin, 'vault.read', { role: null })).toBe(false);
    expect(can(admin, 'vault.export', { role: null })).toBe(false);
    expect(can(admin, 'vault.share', { role: null })).toBe(false);
    expect(can(admin, 'vault.write', { role: 'viewer' })).toBe(false);
    expect(can(full, 'vault.delete', { role: null })).toBe(false);
  });
});

describe('groups with rights (2.25)', () => {
  it('a group never carries the admin-only rights', async () => {
    const { ADMIN_ONLY_CAPABILITIES, GROUP_CAPABILITIES, groupPolicyPatchSchema } = await import('../src/group-policy.js');
    expect(ADMIN_ONLY_CAPABILITIES).toEqual(['user.manage', 'group.manage']);
    expect(GROUP_CAPABILITIES).not.toContain('user.manage');
    expect(GROUP_CAPABILITIES).not.toContain('group.manage');
    expect(GROUP_CAPABILITIES).toContain('ai.use');
    expect(groupPolicyPatchSchema.safeParse({ capabilities: ['group.manage'] }).success).toBe(false);
    expect(groupPolicyPatchSchema.safeParse({ capabilities: ['ai.use'], aiTools: null, aiQuotaMb: 0 }).success).toBe(true);
    expect(groupPolicyPatchSchema.safeParse({ aiTools: ['hack'] }).success).toBe(false);
  });

  it('can() uses the rights it is given – the server passes the joined (effective) ones', () => {
    expect(can({ isAdmin: false, capabilities: ['ai.use'] }, 'ai.use')).toBe(true);
    expect(can({ isAdmin: false, capabilities: [] }, 'ai.use')).toBe(false);
  });

  it('tool families by source and tool', async () => {
    const { toolFamilyOf, AI_TOOL_FAMILIES } = await import('../src/group-policy.js');
    expect(AI_TOOL_FAMILIES).toHaveLength(11);
    expect(toolFamilyOf('helpers', 'ask_helper')).toBe('subagent');
    expect(toolFamilyOf('vault', 'vault_search')).toBe('vault');
    expect(toolFamilyOf('vault', 'note_delete')).toBe('vaultWrite');
    expect(toolFamilyOf('web', 'web_search')).toBe('web');
    expect(toolFamilyOf('mcp:x1', 'anything')).toBe('mcp');
    expect(toolFamilyOf('ui', 'ask_user')).toBe('ui');
    expect(toolFamilyOf('goal', 'goal_progress')).toBeNull();
  });
});
