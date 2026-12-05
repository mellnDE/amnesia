/**
 * Central permission model, shared by server (enforcement) and clients (UI hints).
 *
 * Two layers:
 *  - Global capabilities: granted per user by the server admin.
 *  - Vault roles: owner / editor / viewer, managed by the vault owner.
 */

export const CAPABILITIES = ['vault.create', 'vault.delete', 'vault.share', 'user.manage', 'group.manage', 'ai.use', 'ai.mcp', 'ai.connections'] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const CAPABILITY_LABELS: Record<Capability, string> = {
  'vault.create': 'Vaults erstellen',
  'vault.delete': 'Eigene Vaults löschen',
  'vault.share': 'Eigene Vaults teilen',
  'user.manage': 'Benutzer verwalten',
  'group.manage': 'Gruppen erstellen / verwalten / löschen',
  'ai.use': 'Ask AI verwenden',
  'ai.mcp': 'Eigene MCP-Server verbinden',
  'ai.connections': 'Eigene KI-Verbindungen & Abos verwalten',
};

/** Capabilities a freshly created user gets unless the admin configured something else. */
export const DEFAULT_CAPABILITIES: Capability[] = ['vault.create', 'vault.delete', 'vault.share'];

export const VAULT_ROLES = ['owner', 'editor', 'viewer'] as const;
export type VaultRole = (typeof VAULT_ROLES)[number];
/** Roles that can be granted to other members (ownership is not shareable). */
export type MemberRole = Exclude<VaultRole, 'owner'>;
export const MEMBER_ROLES: MemberRole[] = ['editor', 'viewer'];

export const VAULT_ROLE_LABELS: Record<VaultRole, string> = {
  owner: 'Besitzer',
  editor: 'Bearbeiten',
  viewer: 'Nur lesen',
};

export type GlobalAction = 'vault.create' | 'user.manage' | 'group.manage' | 'admin.settings' | 'ai.use' | 'ai.connections';

export type VaultAction =
  | 'vault.read'
  | 'vault.write'
  | 'vault.export'
  | 'vault.rename'
  | 'vault.settings'
  | 'vault.share'
  | 'vault.delete'
  | 'vault.protect';

export type Action = GlobalAction | VaultAction;

export interface PermissionSubject {
  isAdmin: boolean;
  capabilities: readonly Capability[];
  disabled?: boolean;
}

export interface VaultContext {
  /** Role of the subject in this vault, or null if not a member. */
  role: VaultRole | null;
}

function hasCap(user: PermissionSubject, cap: Capability): boolean {
  return user.isAdmin || user.capabilities.includes(cap);
}

/**
 * Single source of truth for authorization decisions.
 * Vault actions require a VaultContext; global actions ignore it.
 */
export function can(user: PermissionSubject | null | undefined, action: Action, vault?: VaultContext): boolean {
  if (!user || user.disabled) return false;

  switch (action) {
    case 'vault.create':
      return hasCap(user, 'vault.create');
    case 'user.manage':
      return hasCap(user, 'user.manage');
    case 'group.manage':
      return hasCap(user, 'group.manage');
    case 'admin.settings':
      return user.isAdmin;
    case 'ai.use':
      return hasCap(user, 'ai.use');
    case 'ai.connections':
      return hasCap(user, 'ai.connections');
  }

  const role = vault?.role ?? null;
  // Privacy: admins cannot read vaults they are not a member of. They may only delete them
  // (cleanup of orphaned vaults, listed in the administration).
  if (!role) return action === 'vault.delete' && user.isAdmin;
  const effective: VaultRole = role;

  switch (action) {
    case 'vault.read':
    case 'vault.export':
      return true;
    case 'vault.write':
      return effective === 'owner' || effective === 'editor';
    case 'vault.rename':
    case 'vault.settings':
    case 'vault.protect':
      return effective === 'owner';
    case 'vault.share':
      return effective === 'owner' && hasCap(user, 'vault.share');
    case 'vault.delete':
      return effective === 'owner' && hasCap(user, 'vault.delete');
  }
  return false;
}

export function isCapability(v: unknown): v is Capability {
  return typeof v === 'string' && (CAPABILITIES as readonly string[]).includes(v);
}
