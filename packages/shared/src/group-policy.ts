import { z } from 'zod';
import { CAPABILITIES, type Capability } from './permissions.js';
import { capabilitySchema } from './api.js';

/**
 * Groups with rights (2.25): every user group can carry capabilities, a file quota, a daily image limit and an
 * allow-list of tool families. A user's rights are the union of their own and those of all their groups; the most
 * generous value of the groups counts, a personal quota goes first.
 */

/** Capabilities only a full admin hands out, per person – never through a group (they lead to every vault). */
export const ADMIN_ONLY_CAPABILITIES: readonly Capability[] = ['user.manage', 'group.manage'];

/** Capabilities a group may carry. */
export const GROUP_CAPABILITIES: Capability[] = CAPABILITIES.filter((c) => !ADMIN_ONLY_CAPABILITIES.includes(c));

/** Families of AI tools a group may allow (the admin's global switches stay the upper bound). */
export const AI_TOOL_FAMILIES = ['code', 'vault', 'vaultWrite', 'web', 'images', 'files', 'mcp', 'skills', 'ui', 'apps', 'subagent'] as const;
export type AiToolFamily = (typeof AI_TOOL_FAMILIES)[number];

export const AI_TOOL_FAMILY_LABELS: Record<AiToolFamily, { name: string; desc: string }> = {
  code: { name: 'Code', desc: 'Python in der Sandbox' },
  vault: { name: 'Notizen lesen', desc: 'in den Vaults suchen und lesen' },
  vaultWrite: { name: 'Notizen schreiben', desc: 'Notizen anlegen und ändern, mit Freigabe' },
  web: { name: 'Websuche', desc: 'aktuelle Infos aus dem Netz' },
  images: { name: 'Bilder', desc: 'mit dem Bildmodell erzeugen' },
  files: { name: 'Dateien', desc: 'Bibliothek „Dateien“ durchsuchen und lesen' },
  mcp: { name: 'MCP', desc: 'MCP-Server des Admins und eigene' },
  skills: { name: 'Skills', desc: 'Skills laden und ausführen' },
  ui: { name: 'Interaktive Ansichten', desc: 'Rechner, Diagramme, Formulare, Rückfragen' },
  apps: { name: 'Mini-Apps', desc: 'HTML und JavaScript in der Sandbox' },
  subagent: { name: 'Helfer', desc: 'Aufgaben an andere Modelle abgeben' },
};

/** Vault tools that change something (family `vaultWrite`); the other vault tools only read. */
export const VAULT_WRITE_TOOLS: readonly string[] = ['vault_create', 'vault_rename', 'note_write', 'note_move', 'note_copy', 'note_delete', 'course_create', 'course_path', 'course_areas'];

/**
 * The family of a tool by its source and name (ToolEntry.source/tool on the server). Null: no family – always offered
 * (goal progress, scheduled tasks; those have their own switches).
 */
export function toolFamilyOf(source: string, tool: string): AiToolFamily | null {
  if (source === 'vault') return VAULT_WRITE_TOOLS.includes(tool) ? 'vaultWrite' : 'vault';
  if (source.startsWith('mcp:') || source === 'mcp') return 'mcp';
  if (source === 'helpers') return 'subagent';
  if (source === 'code' || source === 'web' || source === 'images' || source === 'files' || source === 'skills' || source === 'ui' || source === 'apps') return source;
  return null;
}

/** What a group carries besides members and vaults. NULL fields: not set (server value, or "all allowed" for tools). */
export interface GroupPolicyDTO {
  groupId: string;
  capabilities: Capability[];
  /** Space of the library "Dateien" per member in MB; null = server value, 0 = no limit. */
  aiQuotaMb: number | null;
  /** Allowed tool families; null = all that the admin allows. */
  aiTools: AiToolFamily[] | null;
  /** Pictures per day; null = server value, 0 = no limit. */
  imageDailyLimit: number | null;
}

/** A model in the group's tab "KI": open to all, or restricted and then granted to this group or not. */
export interface GroupModelAccessDTO {
  id: string;
  name: string;
  provider: string;
  kind: 'chat' | 'image' | string;
  access: 'all' | 'restricted';
  granted: boolean;
  /** 2.25.1: the model's connection is restricted and not granted to this group – members cannot use it anyway. */
  connectionBlocked?: boolean;
}

/** A connection ("Endpunkt") in the group's tab "KI" (2.25.1): open to all, or restricted and granted to this group or not. */
export interface GroupConnectionAccessDTO {
  id: string;
  name: string;
  type: string;
  access: 'all' | 'restricted';
  granted: boolean;
  /** Enabled models of the connection. */
  models: number;
}

/** A grant change in the group's tab: `restrict` first switches a model/connection open to all to "only chosen" (2.25.1). */
const grantChange = z.object({ id: z.string().min(1).max(64), granted: z.boolean(), restrict: z.boolean().optional() });

export const groupPolicyPatchSchema = z.object({
  capabilities: z
    .array(capabilitySchema)
    .max(CAPABILITIES.length)
    .refine((list) => !list.some((c) => ADMIN_ONLY_CAPABILITIES.includes(c)), 'Benutzer und Gruppen verwalten vergibt nur ein Administrator, je Person')
    .optional(),
  aiQuotaMb: z.number().int().min(0).max(10_000_000).nullable().optional(),
  aiTools: z.array(z.enum(AI_TOOL_FAMILIES)).max(AI_TOOL_FAMILIES.length).nullable().optional(),
  imageDailyLimit: z.number().int().min(0).max(100_000).nullable().optional(),
  /** Restricted models granted to this group (the same grant as "Zugriff" at the model). */
  models: z.array(grantChange).max(500).optional(),
  /** Restricted connections granted to this group (the same grant as "Zugriff" at the connection; 2.25.1). */
  connections: z.array(grantChange).max(200).optional(),
});
export type GroupPolicyPatch = z.infer<typeof groupPolicyPatchSchema>;

export const userQuotaSchema = z.object({ aiQuotaMb: z.number().int().min(0).max(10_000_000).nullable() });

/** Where a user's rights come from (admin user dialog, own account dialog). */
export interface EffectiveAccessDTO {
  userId: string;
  isAdmin: boolean;
  groups: { id: string; name: string; isDefault: boolean }[];
  capabilities: { cap: Capability; personal: boolean; groups: string[]; effective: boolean }[];
  quota: {
    /** The limit in MB that applies (0 = none). */
    mb: number;
    source: 'personal' | 'group' | 'server';
    /** Groups whose value counts (source `group`). */
    groups: string[];
    /** The personal value (null = not set). */
    personalMb: number | null;
    /** What the groups would give without the personal value. */
    groupMb: number;
    usedBytes: number;
  };
  tools: { allowed: AiToolFamily[] | null; groups: string[] };
  models: { usable: number; total: number; missing: string[]; groups: string[]; list?: EffectiveModelDTO[] };
}

/**
 * One enabled model in a user's effective rights (2.25.1): usable or not, and where it comes from – `all` (model and
 * connection open to all), else personally and/or through groups; `blocked` names the list that keeps the user out.
 */
export interface EffectiveModelDTO {
  id: string;
  name: string;
  provider: string;
  kind: string;
  usable: boolean;
  source: 'all' | 'personal' | 'group' | 'personal+group' | 'none';
  groups: string[];
  blocked?: 'model' | 'connection' | 'both';
}
