import { z } from 'zod';
import { baseThemeSchema, type BaseTheme } from './theme-sanitize.js';
import { CAPABILITIES, MEMBER_ROLES, type Capability, type MemberRole, type VaultRole } from './permissions.js';

export const API_VERSION = 1;
export const DEFAULT_PORT = 5141;

/* ------------------------------------------------------------------ */
/* Request schemas (validated on the server, reused by clients)        */
/* ------------------------------------------------------------------ */

export const usernameSchema = z
  .string()
  .trim()
  .min(2, 'Benutzername muss mindestens 2 Zeichen haben')
  .max(64)
  .regex(/^[a-zA-Z0-9._-]+$/, 'Nur Buchstaben, Ziffern, ".", "_" und "-" erlaubt');

export const passwordSchema = z.string().min(8, 'Passwort muss mindestens 8 Zeichen haben').max(256);

export const capabilitySchema = z.enum(CAPABILITIES);
export const memberRoleSchema = z.enum(MEMBER_ROLES as [MemberRole, ...MemberRole[]]);

/** Display names: no control or bidi-override characters (prevents spoofing like "‮nimda"). */
export const displayNameSchema = z
  .string()
  .trim()
  .max(64)
  .refine((s) => !/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(s), 'Unzulässige Zeichen im Namen');

export const PRESENCE_STATES = ['online', 'invisible'] as const;
export type PresenceState = (typeof PRESENCE_STATES)[number];

export const setupSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  displayName: displayNameSchema.optional(),
});

export const loginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256),
  /** Free-form device label, shown in the session list (e.g. "iPhone"). */
  device: z.string().max(128).optional(),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: passwordSchema,
});

export const createUserSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  displayName: displayNameSchema.optional(),
  isAdmin: z.boolean().optional(),
  capabilities: z.array(capabilitySchema).optional(),
});

export const updateUserSchema = z.object({
  displayName: displayNameSchema.optional(),
  isAdmin: z.boolean().optional(),
  disabled: z.boolean().optional(),
  capabilities: z.array(capabilitySchema).optional(),
  password: passwordSchema.optional(),
});

/** Tesseract language codes joined by "+" (2.30, D): at most five, letters and "_" only (passed to the program). */
export const OCR_LANGUAGES_RE = /^[a-z][a-z_]{1,15}(?:\+[a-z][a-z_]{1,15}){0,4}$/;
export type OcrEngine = 'off' | 'tesseract' | 'vision';

/** `GET /admin/ocr` (2.30, D): what the picture text recognition does. */
export interface OcrStatusDTO {
  engine: OcrEngine;
  /** The engine can run (Tesseract installed with the languages, the vision model usable); else `reason`. */
  available: boolean;
  reason?: string;
  /** Tesseract languages installed on the server (empty without Tesseract). */
  languages: string[];
  /** Pictures in the vaults, and those with text read by the current engine. */
  total: number;
  done: number;
  /** Pictures that failed (unreadable, too large, timeout). */
  failed: number;
  running: boolean;
  lastRunAt: string | null;
  /** The engine failed (e.g. the vision model's server unreachable): paused until then, pictures not marked failed. */
  paused?: { reason: string; until: string };
}

export const serverSettingsSchema = z.object({
  serverName: z.string().trim().min(1, 'Servername darf nicht leer sein').max(64).optional(),
  showNameOnLogin: z.boolean().optional(),
  showNameInHeader: z.boolean().optional(),
  /** Before 2.25; kept for older clients (new users get the rights of the default group). */
  defaultCapabilities: z.array(capabilitySchema).optional(),
  /** Group new users join (2.25); null = none. */
  defaultGroupId: z.string().min(1).max(64).nullable().optional(),
  /** Registration through invite links. */
  invitesEnabled: z.boolean().optional(),
  /** Server colour (#RRGGBB, '' = none): accent of new accounts and of the login page for new visitors. */
  defaultAccent: z.union([z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Farbe als #RRGGBB'), z.literal('')]).optional(),
  /** Galaxy behind the login card: the whole galaxy or a zoomed-in section with names. */
  galaxyView: z.enum(['full', 'zoom']).optional(),
  /** Form of the galaxies (login page and vault graph). */
  galaxyShape: z.enum(['spiral', 'barred', 'irregular', 'elliptical', 'ring']).optional(),
  /** Low performance mode: fewer stars, no glow, no rotation. */
  galaxyLowPerf: z.boolean().optional(),
  /** 2.34: theme of accounts that never picked one (Space, Honey, Leaf or Classic – never a custom one). */
  defaultAppTheme: baseThemeSchema.optional(),
  /** Removed in 2.34 (R7-W01); tolerated as legacy field on older clients and discarded server-side. */
  defaultNatureShape: z.enum(['honeycomb', 'tree']).optional(),
  /** Link previews (2.24): the server may fetch titles and pictures of linked pages; off = no cards anywhere. */
  linkPreviews: z.boolean().optional(),
  /** X posts through the fxtwitter API (2.26): numbers and pictures; the post's address goes to that third party. */
  linkPreviewsX: z.boolean().optional(),
  /** Days the audit log keeps its entries (2.25, E7); 0 = unlimited. AUDIT_RETENTION_DAYS caps it. */
  auditRetentionDays: z.number().int().min(0).max(36_500).optional(),
  /** 2.30 (D): text in pictures for the search – off, Tesseract on the server, or a vision model of Ask AI. */
  ocrEngine: z.enum(['off', 'tesseract', 'vision']).optional(),
  /** Tesseract languages, e.g. "deu+eng". */
  ocrLanguages: z.string().regex(OCR_LANGUAGES_RE, 'Sprachen wie „deu+eng“').optional(),
  /** The vision model (an Ask AI model id); null = none. */
  ocrVisionModelId: z.string().min(1).max(64).nullable().optional(),
});

/* ---------------- invites ---------------- */

export const createInviteSchema = z.object({
  label: z.string().trim().max(100).default(''),
  /** ISO timestamp; null = never expires. */
  expiresAt: z.iso.datetime({ offset: true }).nullable().default(null),
  /** null = unlimited. */
  maxUses: z.number().int().min(1).max(10_000).nullable().default(null),
  vaults: z.array(z.object({ vaultId: z.string().min(1).max(64), role: memberRoleSchema })).max(100).default([]),
});

/** Later changes to an invite (admin popup). */
export const updateInviteSchema = z
  .object({
    label: z.string().trim().max(100),
    /** ISO timestamp (may lie in the past = expired); null = never expires. */
    expiresAt: z.iso.datetime({ offset: true }).nullable(),
    maxUses: z.number().int().min(1).max(10_000).nullable(),
    vaults: z.array(z.object({ vaultId: z.string().min(1).max(64), role: memberRoleSchema })).max(100),
    disabled: z.boolean(),
  })
  .partial()
  .strict();

export const acceptInviteSchema = z.object({
  username: usernameSchema,
  displayName: displayNameSchema.optional(),
  password: passwordSchema,
});

export interface InviteDTO {
  id: string;
  token: string;
  label: string;
  createdAt: string;
  createdBy: UserSummary | null;
  expiresAt: string | null;
  maxUses: number | null;
  uses: number;
  disabled: boolean;
  status: 'active' | 'disabled' | 'expired' | 'used-up';
  vaults: { vaultId: string; name: string | null; role: MemberRole }[];
  usedBy: { user: UserSummary; usedAt: string }[];
}

/** What an invite link reveals publicly (before registering). */
export interface InviteInfo {
  valid: boolean;
  serverName: string;
  vaults: string[];
}

export const vaultNameSchema = z.string().trim().min(1, 'Name darf nicht leer sein').max(100);

export const createVaultSchema = z.object({
  name: vaultNameSchema,
  description: z.string().trim().max(500).optional(),
});

export const importVaultQuerySchema = z.object({
  name: vaultNameSchema.optional().or(z.literal('').transform(() => undefined)),
  description: z.string().trim().max(500).optional(),
  fileName: z.string().max(255).optional(),
});

/** Quick-pick icons of a vault (1.1.1 ids, still valid); any icon name of the full set is allowed too. */
export const VAULT_ICONS = [
  'book-open', 'notebook', 'book', 'library', 'graduation-cap', 'briefcase', 'building', 'home', 'heart', 'star',
  'folder', 'archive', 'code', 'terminal', 'flask', 'lightbulb', 'palette', 'music', 'camera', 'film',
  'gamepad', 'plane', 'map', 'globe', 'wallet', 'piggy-bank', 'dumbbell', 'utensils', 'leaf', 'calendar',
  'users', 'shield', 'lock',
] as const;
/** Icon name (kebab-case, e.g. "rocket", "gamepad-2"); unknown names fall back to the default notebook. */
export type VaultIconId = string;
export const vaultIconSchema = z.string().max(60).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const updateVaultSchema = z.object({
  name: vaultNameSchema.optional(),
  description: z.string().trim().max(500).optional(),
  /** Notes open in reading mode by default (wikis, reference vaults). */
  readModeDefault: z.boolean().optional(),
  /** Icon in front of the vault name (null = default). */
  icon: vaultIconSchema.nullable().optional(),
  /** Leave the vault out of the overview search (for all members). */
  hideFromSearch: z.boolean().optional(),
});

/* ---------------- vault overview (per user) ---------------- */

export const VAULT_LAYOUTS = ['grid', 'list', 'compact', 'folder'] as const;
export type VaultLayout = (typeof VAULT_LAYOUTS)[number];
export const VAULT_SORTS = ['manual', 'name-asc', 'name-desc', 'updated', 'opened', 'created'] as const;
export type VaultSort = (typeof VAULT_SORTS)[number];

export const vaultGroupSchema = z.object({
  name: z.string().trim().min(1, 'Name darf nicht leer sein').max(64),
  layout: z.enum(VAULT_LAYOUTS).optional(),
  sort: z.enum(VAULT_SORTS).optional(),
  collapsed: z.boolean().optional(),
});
export const updateVaultGroupSchema = vaultGroupSchema.partial();

export const vaultStateSchema = z.object({
  groupId: z.string().max(64).nullable().optional(),
  position: z.number().finite().nullable().optional(),
  archived: z.boolean().optional(),
});

export const overviewSectionSchema = z.object({
  layout: z.enum(VAULT_LAYOUTS).optional(),
  sort: z.enum(VAULT_SORTS).optional(),
  collapsed: z.boolean().optional(),
});
export const overviewPrefsSchema = z.object({
  own: overviewSectionSchema.optional(),
  shared: overviewSectionSchema.optional(),
  /** Display order of the user's groups. */
  groupOrder: z.array(z.string().max(64)).max(500).optional(),
});

export const ARCHIVE_LOCKS = ['none', 'password', 'pin'] as const;
export type ArchiveLock = (typeof ARCHIVE_LOCKS)[number];
/** New PINs: 6 to 8 digits (A1-16; older 4-digit PINs still unlock until they are changed). */
export const archivePinSchema = z.string().regex(/^\d{6,8}$/, 'PIN muss aus 6 bis 8 Ziffern bestehen');
export const archiveLockSchema = z
  .object({ mode: z.enum(ARCHIVE_LOCKS), currentPassword: z.string().min(1, 'Aktuelles Passwort erforderlich').max(256), pin: archivePinSchema.optional() })
  .refine((v) => v.mode !== 'pin' || !!v.pin, { message: 'PIN fehlt', path: ['pin'] });
export const archiveUnlockSchema = z.object({ secret: z.string().min(1).max(256) });

/* ---------------- properties, bases, file order ---------------- */

/** Property types as stored by Obsidian in .obsidian/types.json. */
export const PROPERTY_TYPES = ['text', 'multitext', 'number', 'checkbox', 'date', 'datetime', 'tags', 'aliases'] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];
export const propertyTypesSchema = z.record(z.string().min(1).max(200), z.enum(PROPERTY_TYPES));

export const patchPropertiesSchema = z.object({
  path: z.string().min(1).max(1024),
  set: z.record(z.string().min(1).max(200), z.unknown()).default({}),
  remove: z.array(z.string().min(1).max(200)).max(200).default([]),
  /** Rewrite the whole frontmatter like Obsidian's processFrontMatter (bases: cells, kanban). */
  rewrite: z.boolean().default(false),
});

export const fileOrderSchema = z.object({
  /** Folder path ("" = vault root). */
  folder: z.string().max(1024),
  /** Entry names (not paths) in display order; an empty list resets to alphabetical order. */
  names: z.array(z.string().min(1).max(255)).max(10_000),
});

/** "owner" transfers ownership to that member. */
export const setMemberSchema = z.object({ role: z.enum(['owner', 'editor', 'viewer']) });

export const updateProfileSchema = z.object({
  displayName: displayNameSchema.refine((s) => s.length > 0, 'Name darf nicht leer sein').optional(),
  presence: z.enum(PRESENCE_STATES).optional(),
  allowInvites: z.boolean().optional(),
});

export const protectionPasswordSchema = z.string().min(4, 'Kennwort muss mindestens 4 Zeichen haben').max(256);

export const createProtectionSchema = z.object({
  path: z.string().min(1).max(1024),
  password: protectionPasswordSchema,
  lockRead: z.boolean().default(false),
});

export const unlockSchema = z.object({ password: z.string().min(1).max(256) });

export const updateProtectionSchema = z.object({
  password: z.string().min(1).max(256),
  newPassword: protectionPasswordSchema.optional(),
  lockRead: z.boolean().optional(),
});

export const groupSchema = z.object({
  name: z.string().trim().min(1).max(64),
  description: z.string().trim().max(300).optional(),
});

export const SHARE_CODE_VALIDITY_HOURS = [1, 24, 168] as const;

export const createShareCodeSchema = z.object({
  role: memberRoleSchema,
  validHours: z.union([z.literal(1), z.literal(24), z.literal(168)]).default(24),
});

/** Share codes: VSC- + 4 blocks of 4 Crockford base32 chars (80 bit). */
export const SHARE_CODE_RE = /^VSC(?:-[0-9A-HJKMNP-TV-Z]{4}){4}$/;

export function normalizeShareCode(input: string): string {
  const raw = input.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/^VSC/, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (raw.length !== 16) return '';
  return `VSC-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

export const redeemShareCodeSchema = z.object({ code: z.string().min(10).max(40) });

export const createEntrySchema = z.object({
  path: z.string().min(1).max(1024),
  type: z.enum(['file', 'folder']),
  content: z.string().max(10_000_000).optional(),
});

export const moveEntrySchema = z.object({
  from: z.string().min(1).max(1024),
  to: z.string().min(1).max(1024),
});

export const exportQuerySchema = z.object({
  scope: z.enum(['page', 'folder', 'vault']).default('page'),
  path: z.string().optional(),
  format: z.enum(['html', 'pdf', 'md', 'zip-html', 'zip-md']).default('html'),
});

/* ------------------------------------------------------------------ */
/* Response types                                                      */
/* ------------------------------------------------------------------ */

export type SetupInput = z.infer<typeof setupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type CreateInviteInput = z.infer<typeof createInviteSchema>;
export type UpdateInviteInput = z.infer<typeof updateInviteSchema>;
export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type ServerSettingsInput = z.infer<typeof serverSettingsSchema>;
export type ExportQuery = z.infer<typeof exportQuerySchema>;

export interface ServerInfo {
  product: 'vault-server';
  version: string;
  apiVersion: number;
  serverName: string;
  setupRequired: boolean;
  /** 0 = default logo, otherwise the version of the custom icon (cache key for /branding/icon). */
  iconVersion?: number;
  showNameOnLogin?: boolean;
  showNameInHeader?: boolean;
  /** Tile URL template for map views (empty = maps disabled). */
  mapTileUrl?: string;
  /** Weather widget available (server has it enabled). */
  weatherEnabled?: boolean;
  /** Registration through invite links is enabled. */
  invitesEnabled?: boolean;
  /** Ask AI is switched on and at least one model is enabled (users still need the right "ai.use"). */
  aiEnabled?: boolean;
  /** Server colour for the login page ('' = theme default). */
  accent?: string;
  /** Default view of the login galaxy (visitors can switch). */
  galaxyView?: GalaxyView;
  /** Default form of the galaxies (users can choose their own). */
  galaxyShape?: GalaxyShape;
  /** Default of the low performance mode of the galaxies. */
  galaxyLowPerf?: boolean;
  /** 2.34: default theme family of the server (login page and accounts on server default). */
  defaultAppTheme?: BaseTheme;
  /** Link previews allowed by the admin (2.24; missing = allowed, older servers have none). */
  linkPreviews?: boolean;
}

export type GalaxyView = 'full' | 'zoom';
export const GALAXY_SHAPES = ['spiral', 'barred', 'irregular', 'elliptical', 'ring'] as const;
export type GalaxyShape = (typeof GALAXY_SHAPES)[number];

export interface UserDTO {
  id: string;
  username: string;
  displayName: string;
  isAdmin: boolean;
  disabled: boolean;
  /** Rights that apply (2.25): the user's own and those of their groups. */
  capabilities: Capability[];
  /** The user's own rights (what the admin switched on for this person); before 2.25 the same as `capabilities`. */
  personalCapabilities?: Capability[];
  createdAt: string;
  /** 0 = no avatar; a new, never reused value on every upload (cache busting). */
  avatarVersion: number;
  presence: PresenceState;
  allowInvites: boolean;
  /** How the vault archive is protected. */
  archiveLock: ArchiveLock;
}

/** Minimal public view of a user, used for the sharing picker. */
export interface UserSummary {
  id: string;
  username: string;
  displayName: string;
  avatarVersion?: number;
  allowInvites?: boolean;
}

export interface GroupDTO {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  members: UserSummary[];
  vaults: { id: string; name: string; owner: UserSummary; role: MemberRole; maxRole: MemberRole; linkedAt: string }[];
  /** The group new users join (2.25). */
  isDefault?: boolean;
}

export interface ShareCodeDTO {
  id: string;
  /** Last block of the code, to recognise it. */
  hint: string;
  role: MemberRole;
  createdAt: string;
  expiresAt: string;
  createdBy: string;
  /** Only present once, directly after creation. */
  code?: string;
}

export interface LinkedGroupDTO {
  id: string;
  name: string;
  role: MemberRole;
  maxRole: MemberRole;
  memberCount: number;
  linkedAt: string;
}

export interface ProtectionDTO {
  id: string;
  path: string;
  isFolder: boolean;
  lockRead: boolean;
  unlocked: boolean;
  unlockedUntil: string | null;
  createdAt: string;
}

export interface AuthResult {
  user: UserDTO;
  /** Bearer token for native clients. Web clients rely on the httpOnly cookie instead. */
  token: string;
  expiresAt: string;
}

export interface SessionDTO {
  id: string;
  device: string;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

export interface ServerSettings {
  serverName: string;
  showNameOnLogin: boolean;
  showNameInHeader: boolean;
  /** Before 2.25: rights of new users. Still read for older clients; the default group replaces it. */
  defaultCapabilities: Capability[];
  /** Group new users join (2.25); null = none (then `defaultCapabilities` apply as personal rights). */
  defaultGroupId: string | null;
  invitesEnabled: boolean;
  /** Server colour (#RRGGBB) or '' (none). */
  defaultAccent: string;
  galaxyView: GalaxyView;
  galaxyShape: GalaxyShape;
  galaxyLowPerf: boolean;
  /** 2.34: default theme of accounts that never picked their own. */
  defaultAppTheme: BaseTheme;
  /** Link previews (2.24): the server fetches metadata of linked pages (default on). */
  linkPreviews: boolean;
  /** X posts through fxtwitter (2.26, default on); off: X's own oEmbed (text, author, date). */
  linkPreviewsX: boolean;
  /** Days the audit log keeps its entries (2.25, E7; default 365, 0 = unlimited). */
  auditRetentionDays: number;
  /** 2.30 (D): picture text for the search (default Tesseract). */
  ocrEngine: OcrEngine;
  ocrLanguages: string;
  ocrVisionModelId: string | null;
  /** The admin who chose the vision model: the recognition runs with their access to models (and counts for them). */
  ocrVisionBy: string | null;
}

export interface VaultDTO {
  id: string;
  name: string;
  description: string;
  owner: UserSummary;
  role: VaultRole;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
  readModeDefault: boolean;
  icon: VaultIconId | null;
  /** Not listed in the overview search (set by the owner, applies to all members). */
  hideFromSearch: boolean;
  /** Shown as a course (2.27, from the vault settings): lists open it as a course. */
  course?: boolean;
  /* Per-user overview state (only in the user's own vault list). */
  groupId?: string | null;
  position?: number | null;
  archived?: boolean;
  lastOpenedAt?: string | null;
}

export interface VaultGroupDTO {
  id: string;
  name: string;
  layout: VaultLayout;
  sort: VaultSort;
  collapsed: boolean;
}

export interface OverviewSection {
  layout: VaultLayout;
  sort: VaultSort;
  collapsed: boolean;
}

export interface OverviewDTO {
  /** In display order. */
  groups: VaultGroupDTO[];
  own: OverviewSection;
  shared: OverviewSection;
  archiveLock: ArchiveLock;
  /** Archive is accessible for this session (always true without a lock). */
  archiveUnlocked: boolean;
  archiveUnlockedUntil: string | null;
}

/** The vault graph: every vault of the user (not archived, not hidden from search) with folders and notes. */
export interface VaultUniverse {
  serverName: string;
  /** `course`: the vault is a course (2.30) – hidden in the graph unless the reader shows courses. */
  vaults: { id: string; name: string; icon: VaultIconId | null; course?: boolean; entries: { path: string; type: 'file' | 'folder' }[]; truncated: boolean }[];
  /** Links from a note into another vault (`[[Vault:Path]]`, `obsidian://open?vault=…`); toPath null = the vault itself or not found. */
  links: { fromVault: string; fromPath: string; toVault: string; toPath: string | null }[];
}

export interface VaultSearchResult {
  vault: { id: string; name: string; description: string; icon?: VaultIconId | null };
  /** Name or description matched the query. */
  nameMatch: boolean;
  hits: SearchHit[];
}

/** One file as seen by a base. Notes carry their parsed frontmatter, tags and links. */
export interface BaseFileDTO {
  path: string;
  size: number;
  ctime: number;
  mtime: number;
  props?: Record<string, unknown>;
  tags?: string[];
  links?: string[];
  embeds?: string[];
  /** Body links and embeds in document order (link text as written, display text). */
  refs?: { link: string; display: string; embed: boolean }[];
}

export interface VaultMemberDTO {
  user: UserSummary;
  role: VaultRole;
  addedAt: string;
  /** Set when access comes from a user group instead of a direct invitation. */
  viaGroup?: { id: string; name: string };
}

export interface TreeEntry {
  path: string;
  type: 'file' | 'folder';
  /** Stable id of text files; used as realtime document name. */
  id?: string;
  /** Password protection on this path itself (folders protect their contents). */
  protection?: { id: string; lockRead: boolean };
  size?: number;
  mtime?: number;
  ctime?: number;
  /** A text file larger than MAX_TEXT_BYTES (2.24, V1-03): no realtime document – shown with "Herunterladen" only. */
  tooLarge?: boolean;
}

/** Headings and blocks of a note for `[[Note#` / `[[Note#^` suggestions (GET /vaults/:id/outline, 2.19). Lines 0-based. */
export interface NoteOutlineDTO {
  path: string;
  headings: { level: number; text: string; line: number }[];
  blocks: { kind: 'paragraph' | 'list' | 'quote' | 'table' | 'code' | 'math'; line: number; end: number; text: string; id?: string }[];
}

/** An alias of a note (frontmatter `aliases`) for the [[ suggestions (GET /vaults/:id/aliases, 2.19). */
export interface NoteAliasDTO {
  path: string;
  alias: string;
}

export interface SearchHit {
  path: string;
  title: string;
  /** First place (HTML with <mark>); kept for older clients. */
  snippet: string;
  /** Every place of the query in the note (close ones share a snippet); `nth` names it for the jump. */
  matches?: { snippet: string; nth: number }[];
  /** Places in total (more than `matches` lists when the note is very long). */
  total?: number;
  /** 2.30 (D): a picture whose recognised text matched (opens the picture; `title` is its file name). */
  kind?: 'image';
}

export interface LinkInfo {
  path: string;
  title: string;
  count: number;
  /** Backlinks: the lines of the source with the link in <mark> (HTML), at most 20; none for links in properties. */
  places?: { snippet: string }[];
}

export interface TagInfo {
  tag: string;
  count: number;
}

/** A node of the local graph (2.19): a note, a link without a note yet ("ghost") or a tag. */
export interface LocalGraphNodeDTO {
  /** Vault path for notes; `\0ghost:<target>` / `\0tag:<tag>` otherwise. */
  id: string;
  kind: 'note' | 'ghost' | 'tag';
  title: string;
  /** Link steps from the note the graph is about (0 = the note itself; tags: the depth of their note + 1). */
  depth: number;
  /** Read-locked note: shown, but its links (and tags) stay hidden. */
  locked?: boolean;
  /** Ghost: the link target as written (for creating the note). */
  target?: string;
}

/** GET /vaults/:id/graph/local – the neighbourhood of one note up to `depth` link steps (2.19). */
export interface LocalGraphDTO {
  path: string;
  depth: number;
  nodes: LocalGraphNodeDTO[];
  /** Source → target (notes and ghosts) or note → tag. */
  edges: [string, string][];
  /** More notes were in reach than the graph shows (closest ones first). */
  truncated: boolean;
}

/** A note of the vault graph (2.20). Read-locked notes come without tags (`locked`), like everywhere else. */
export interface VaultGraphNodeDTO {
  path: string;
  title: string;
  /** Tags of the note (first spelling, no duplicates ignoring case); left out when it has none or is read-locked. */
  tags?: string[];
  /** Creation time of the file (ms), as in the file tree. */
  ctime?: number;
  locked?: true;
}

/**
 * GET /vaults/:id/graph – the whole vault as a graph (2.20, graph view). `nodes`/`edges` are the notes and the links
 * between them (as before); attachments (any other file of the tree), links to them and links without a note are
 * extra lists. Nothing comes from read-locked notes but their node (no links, no tags).
 */
export interface VaultGraphDTO {
  nodes: VaultGraphNodeDTO[];
  /** Note → note (resolved, no self links, one per direction). */
  edges: [string, string][];
  /** Files of the tree that are no notes (images, PDFs, canvases …). */
  files: { path: string; title: string; ctime?: number }[];
  /** Note → file (links and embeds). */
  fileEdges: [string, string][];
  /** Link targets without a note: id `\0ghost:<lower-case name>`, the name as written first (`target`). */
  ghosts: { id: string; title: string; target: string }[];
  /** Note → ghost id. */
  ghostEdges: [string, string][];
  /** More files or ghosts than the graph lists (a very large vault). */
  truncated: boolean;
}

/** One place where a note mentions the title or an alias of another note without linking it (2.19). */
export interface MentionPlaceDTO {
  /** The line around the place, HTML with the mention in <mark>. */
  snippet: string;
  /** Number of the place among the mentions of the source (0-based) – names it for "Verlinken". */
  nth: number;
  /** The text as it stands (title or alias in any case). */
  text: string;
}

/** GET /vaults/:id/mentions – notes that mention the note without linking to it (2.19). */
export interface UnlinkedMentionsDTO {
  /** Title and aliases looked for. */
  terms: string[];
  notes: { path: string; title: string; count: number; places: MentionPlaceDTO[] }[];
  /** Offset for the next page, null when every candidate was read. */
  next: number | null;
}

/** One link written for a mention: where it stands now in the source (live text) and the text it replaced. */
export interface MentionEditDTO {
  at: number;
  link: string;
  text: string;
}

/** POST /vaults/:id/mentions/link – the links written per source (for "Rückgängig") and the sources that failed. */
export interface MentionLinkResultDTO {
  linked: number;
  changes: { source: string; edits: MentionEditDTO[] }[];
  failed: { source: string; message: string }[];
}

export interface FileVersionDTO {
  id: number;
  path: string;
  createdAt: string;
  size: number;
  author: string | null;
}

/** Vault statistics (word stats panel); read-locked notes are not counted. */
export interface VaultStatsDTO {
  notes: number;
  words: number;
  chars: number;
  attachments: number;
  /** Notes skipped because they are locked for this session. */
  locked: number;
  /** Notes skipped because they are over the edit limit (10 MB, R2-U09); missing when none. */
  tooLarge?: number;
}

/* ---------------- start page widgets ---------------- */

export interface GeoPlaceDTO {
  name: string;
  /** State / region and country, for telling places with the same name apart. */
  region: string;
  country: string;
  lat: number;
  lon: number;
}

export interface WeatherDTO {
  unit: 'c' | 'f';
  timezone: string;
  current: { temperature: number; code: number; isDay: boolean; time: string };
  daily: { date: string; code: number; max: number; min: number }[];
}

/** A note the user opened recently (start page widget). */
export interface RecentFileDTO {
  vaultId: string;
  vaultName: string;
  vaultIcon: string | null;
  /** The vault is a course (2.30): the note opens as a lesson, marked "Kurs". */
  vaultCourse?: boolean;
  path: string;
  openedAt: string;
  /** Last own edit (null = only opened). */
  editedAt: string | null;
}

export interface ApiErrorBody {
  error: string;
  message: string;
  details?: unknown;
}

/* ------------------------------------------------------------------ */
/* Realtime document naming                                            */
/* ------------------------------------------------------------------ */

/** Document holding the vault file tree (server-authoritative, read-only for clients). */
export function treeDocName(vaultId: string): string {
  return `${vaultId}/__tree`;
}

/** Document holding the content of one text file. */
export function fileDocName(vaultId: string, fileId: string): string {
  return `${vaultId}/${fileId}`;
}

export function parseDocName(name: string): { vaultId: string; fileId: string | null } | null {
  const m = /^([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)$/.exec(name);
  if (!m) return null;
  return { vaultId: m[1], fileId: m[2] === '__tree' ? null : m[2] };
}

/* ---------------- Task overview (2.19, U-T) ---------------- */

/** A task (`- [ ]` …) of a note as the index holds it. */
export interface TaskDTO {
  path: string;
  /** Line in the note (0-based, frontmatter included). */
  line: number;
  /** Character in the box: ' ' open, 'x'/'X' done, '/' in progress, '-' cancelled, others as written. */
  status: string;
  text: string;
  /** `YYYY-MM-DD` or null. */
  due: string | null;
  tags: string[];
}

export type TaskStatusFilter = 'open' | 'done' | 'all';
export type TaskSort = 'note' | 'due';

/** Tasks of a vault (read-locked notes left out): the ones asked for, at most `limit`, and the counts per state. */
export interface TaskListDTO {
  tasks: TaskDTO[];
  /** Tasks matching the search, open and done (cancelled counts as done, like the Tasks plugin). */
  counts: { open: number; done: number };
  /** Tasks matching search and state (more than `tasks` when cut at the limit). */
  total: number;
}
