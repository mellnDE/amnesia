import { AI_TOOL_FAMILIES, ADMIN_ONLY_CAPABILITIES, isCapability, type AiToolFamily, type Capability, type GroupPolicyDTO } from '@vault/shared';
import { now, type Database } from '../db.js';

/** What the groups of one user give (2.25), computed once and cached. */
export interface UserGroupPolicy {
  groups: { id: string; name: string }[];
  /** Capability → names of the groups that grant it (never admin-only ones). */
  caps: Map<Capability, string[]>;
  /** Allowed tool families; null = all (no group, or a group without a rule). */
  tools: Set<AiToolFamily> | null;
  /** Groups whose rule lets the families through (all groups when one has no rule). */
  toolGroups: string[];
  /** Per group: quota in MB (null = server value) and pictures per day (null = server value). */
  limits: { name: string; quotaMb: number | null; imageLimit: number | null }[];
  /** Personal quota in MB (null = not set). */
  personalQuotaMb: number | null;
}

const TTL_MS = 60_000;
const MAX_ENTRIES = 20_000;

const parseList = (raw: string | null | undefined): unknown[] | null => {
  if (raw === null || raw === undefined) return null;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

/** Largest of the values, where 0 means "no limit" (beats every number). */
function generous(values: number[]): number {
  if (!values.length) return 0;
  if (values.some((v) => v <= 0)) return 0;
  return Math.max(...values);
}

/**
 * Policies of groups (2.25): rights, quota, tool families and image limit per group, joined per user. One instance per
 * database (`GroupPolicies.for`), so the users, groups, AI file store and image service share the cache. Every change
 * of a group, its members or a policy calls `invalidate`; a short lifetime bounds anything missed.
 */
export class GroupPolicies {
  private static instances = new WeakMap<Database, GroupPolicies>();

  static for(db: Database): GroupPolicies {
    let p = GroupPolicies.instances.get(db);
    if (!p) GroupPolicies.instances.set(db, (p = new GroupPolicies(db)));
    return p;
  }

  private cache = new Map<string, { at: number; policy: UserGroupPolicy }>();

  private constructor(private db: Database) {}

  /** Forget everything (a group, its members or a policy changed). */
  invalidate() {
    this.cache.clear();
  }

  of(userId: string): UserGroupPolicy {
    const hit = this.cache.get(userId);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.policy;
    const policy = this.compute(userId);
    if (this.cache.size >= MAX_ENTRIES) this.cache.clear();
    this.cache.set(userId, { at: Date.now(), policy });
    return policy;
  }

  private compute(userId: string): UserGroupPolicy {
    const rows = this.db.all<{ id: string; name: string; caps: string | null; quota: number | null; tools: string | null; images: number | null; has: number | null }>(
      `SELECT g.id, g.name, p.capabilities_json AS caps, p.ai_quota_mb AS quota, p.ai_tools_json AS tools, p.image_daily_limit AS images, p.group_id IS NOT NULL AS has
       FROM group_members gm JOIN groups g ON g.id = gm.group_id LEFT JOIN group_policies p ON p.group_id = g.id
       WHERE gm.user_id = ? ORDER BY g.name COLLATE NOCASE`,
      userId,
    );
    const caps = new Map<Capability, string[]>();
    let tools: Set<AiToolFamily> | null = rows.length ? new Set() : null;
    const toolGroups: string[] = [];
    const ruled: string[] = [];
    for (const r of rows) {
      for (const c of (parseList(r.caps) ?? []).filter(isCapability)) {
        // A group never grants the admin-only rights, whatever is stored (hand-edited database, older bug).
        if (ADMIN_ONLY_CAPABILITIES.includes(c)) continue;
        const list = caps.get(c) ?? caps.set(c, []).get(c)!;
        list.push(r.name);
      }
      const list = r.has ? parseList(r.tools) : null;
      if (list === null) {
        // A group without a rule limits nothing: everything the admin allows.
        tools = null;
        toolGroups.push(r.name);
      } else {
        ruled.push(r.name);
        if (tools) for (const f of list) if ((AI_TOOL_FAMILIES as readonly unknown[]).includes(f)) tools.add(f as AiToolFamily);
      }
    }
    if (tools) toolGroups.push(...ruled);
    const personal = this.db.get<{ ai_quota_mb: number | null }>('SELECT ai_quota_mb FROM user_overrides WHERE user_id = ?', userId)?.ai_quota_mb ?? null;
    return {
      groups: rows.map((r) => ({ id: r.id, name: r.name })),
      caps,
      tools,
      toolGroups,
      limits: rows.map((r) => ({ name: r.name, quotaMb: r.quota ?? null, imageLimit: r.images ?? null })),
      personalQuotaMb: personal === null || personal === undefined ? null : Number(personal),
    };
  }

  /** The user's own rights joined with those of their groups. */
  effectiveCapabilities(userId: string, personal: readonly Capability[]): Capability[] {
    const out = new Set<Capability>(personal);
    for (const c of this.of(userId).caps.keys()) out.add(c);
    return [...out];
  }

  /** Whether the user's groups allow a tool family (null family: always). */
  allows(userId: string, family: AiToolFamily | null): boolean {
    if (!family) return true;
    const tools = this.of(userId).tools;
    return !tools || tools.has(family);
  }

  /** Families the user's groups do not allow (empty: all). */
  blocked(userId: string): AiToolFamily[] {
    const tools = this.of(userId).tools;
    return tools ? AI_TOOL_FAMILIES.filter((f) => !tools.has(f)) : [];
  }

  /**
   * The space of the library in MB (0 = none): the personal value first (also when it is smaller), else the largest
   * of the groups (a group without a value has the server's), else the server's.
   */
  quota(userId: string, serverMb: number): { mb: number; source: 'personal' | 'group' | 'server'; groups: string[]; groupMb: number; personalMb: number | null } {
    const p = this.of(userId);
    const values = p.limits.map((l) => ({ name: l.name, mb: l.quotaMb ?? serverMb, own: l.quotaMb !== null }));
    const groupMb = values.length ? generous(values.map((v) => v.mb)) : serverMb;
    const winners = values.filter((v) => (groupMb === 0 ? v.mb <= 0 : v.mb === groupMb) && v.own).map((v) => v.name);
    if (p.personalQuotaMb !== null) return { mb: p.personalQuotaMb, source: 'personal', groups: [], groupMb, personalMb: p.personalQuotaMb };
    return { mb: groupMb, source: winners.length ? 'group' : 'server', groups: winners, groupMb, personalMb: null };
  }

  /** Pictures per day (0 = no limit): the largest of the groups (no value: the server's), else the server's. */
  imageLimit(userId: string, serverLimit: number): number {
    const limits = this.of(userId).limits;
    return limits.length ? generous(limits.map((l) => l.imageLimit ?? serverLimit)) : serverLimit;
  }

  /* ---------------- stored policies ---------------- */

  get(groupId: string): GroupPolicyDTO {
    const r = this.db.get<{ capabilities_json: string; ai_quota_mb: number | null; ai_tools_json: string | null; image_daily_limit: number | null }>(
      'SELECT capabilities_json, ai_quota_mb, ai_tools_json, image_daily_limit FROM group_policies WHERE group_id = ?',
      groupId,
    );
    const tools = r ? parseList(r.ai_tools_json) : null;
    return {
      groupId,
      capabilities: (parseList(r?.capabilities_json) ?? []).filter(isCapability).filter((c) => !ADMIN_ONLY_CAPABILITIES.includes(c)),
      aiQuotaMb: r?.ai_quota_mb ?? null,
      aiTools: tools ? (tools.filter((f) => (AI_TOOL_FAMILIES as readonly unknown[]).includes(f)) as AiToolFamily[]) : null,
      imageDailyLimit: r?.image_daily_limit ?? null,
    };
  }

  set(groupId: string, patch: Partial<Omit<GroupPolicyDTO, 'groupId'>>): GroupPolicyDTO {
    const cur = this.get(groupId);
    const next = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as GroupPolicyDTO;
    const caps = [...new Set(next.capabilities.filter((c) => isCapability(c) && !ADMIN_ONLY_CAPABILITIES.includes(c)))];
    const tools = next.aiTools === null ? null : JSON.stringify([...new Set(next.aiTools)].filter((f) => (AI_TOOL_FAMILIES as readonly string[]).includes(f)));
    this.db.run(
      `INSERT INTO group_policies (group_id, capabilities_json, ai_quota_mb, ai_tools_json, image_daily_limit, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(group_id) DO UPDATE SET capabilities_json = excluded.capabilities_json, ai_quota_mb = excluded.ai_quota_mb, ai_tools_json = excluded.ai_tools_json,
         image_daily_limit = excluded.image_daily_limit, updated_at = excluded.updated_at`,
      groupId,
      JSON.stringify(caps),
      next.aiQuotaMb,
      tools,
      next.imageDailyLimit,
      now(),
    );
    this.invalidate();
    return this.get(groupId);
  }

  /** Personal quota of a user (null removes it). */
  setPersonalQuota(userId: string, mb: number | null) {
    if (mb === null) this.db.run('DELETE FROM user_overrides WHERE user_id = ?', userId);
    else this.db.run('INSERT INTO user_overrides (user_id, ai_quota_mb) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET ai_quota_mb = excluded.ai_quota_mb', userId, mb);
    this.invalidate();
  }
}
