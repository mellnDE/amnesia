/**
 * 2.35 M1: the module register – manifest schema v1 and the built-in modules (Start, Ask AI, Lernen).
 *
 * In 2.35 only the built-in modules exist; the web app takes its area pill and its screen switch from the register
 * (apps/web/src/modules) and the server lists the modules a user may see (`GET /api/v1/modules`). The manifest is
 * already shaped for installable modules (2.36+: host, sandbox, signatures – docs/MODULES.md), so nothing here has to
 * change shape then. Fields that only installable modules use are optional.
 */
import { z } from 'zod';

/** Version of the host API a module is written against. */
export const MODULE_API_VERSION = 1;

/** Module ids: lowercase, start with a letter, 2–40 characters (also the address `#/m/<id>`). */
export const MODULE_ID_RE = /^[a-z][a-z0-9-]{1,39}$/;

/** Places in the app a module can fill. */
export const MODULE_SLOTS = ['nav', 'settingsPage', 'adminPage', 'startWidget', 'commands', 'noteMenu'] as const;
export type ModuleSlot = (typeof MODULE_SLOTS)[number];

const localized = z.string().min(1).max(80);

/** A module's own sub-address (`#/m/<id>/<path>`): plain path characters, no "..". */
export const modulePathSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9._~\-/]*$/)
  .refine((p) => !p.split('/').some((x) => x === '..' || x === '.'), 'Ungültiger Pfad');

export const moduleWidgetDeclSchema = z
  .object({
    id: z.string().regex(MODULE_ID_RE),
    title: localized,
    i18n: z.record(z.string().regex(/^[a-z]{2}$/), z.object({ title: localized }).strict()).optional(),
    entry: z.string().min(1).max(200),
    defaultHeight: z.number().int().min(120).max(800).optional(),
    minHeight: z.number().int().min(100).max(600).optional(),
    maxHeight: z.number().int().min(160).max(1000).optional(),
  })
  .strict();
export type ModuleWidgetDecl = z.infer<typeof moduleWidgetDeclSchema>;

export const moduleCommandDeclSchema = z
  .object({
    id: z.string().regex(MODULE_ID_RE),
    title: localized,
    i18n: z.record(z.string().regex(/^[a-z]{2}$/), z.object({ title: localized }).strict()).optional(),
    icon: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(),
    action: z.discriminatedUnion('type', [
      z.object({ type: z.literal('route'), path: modulePathSchema }).strict(),
      z.object({ type: z.literal('backend'), method: z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/) }).strict(),
    ]),
    scope: z.enum(['global', 'vault']).optional(),
  })
  .strict();
export type ModuleCommandDecl = z.infer<typeof moduleCommandDeclSchema>;

export const moduleManifestSchema = z
  .object({
    id: z.string().regex(MODULE_ID_RE),
    /** Semantic version of the module itself. */
    version: z.string().regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/),
    apiVersion: z.number().int().min(1).max(MODULE_API_VERSION),
    /** German name (the key of `t()`); further languages in `i18n`. */
    name: localized,
    i18n: z.record(z.string().regex(/^[a-z]{2}$/), z.object({ name: localized }).strict()).optional(),
    /** A lucide icon name. */
    icon: z.string().regex(/^[a-z0-9-]{1,40}$/),
    /** Place in the area pill (lower first). Missing: the module has no pill entry. */
    nav: z.object({ order: z.number().int().min(0).max(1000) }).strict().optional(),
    /** Its own addresses below `#/m/<id>/`. */
    routes: z.array(z.string().regex(/^[a-z0-9/_:-]{0,80}$/)).max(20).optional(),
    /** Declared places. In 2.35 the web app fills only `nav` (pill + screen); the others are wired from 2.36 on. */
    slots: z.array(z.enum(MODULE_SLOTS)).max(MODULE_SLOTS.length).optional(),
    /** Capabilities a user needs to see the module (all of them). */
    requires: z.array(z.string().min(1).max(40)).max(10).optional(),
    /** Host permissions the module asks for (2.36+, e.g. `notes:read`, `net:<host>`). */
    permissions: z.array(z.string().min(1).max(120)).max(40).optional(),
    provides: z.array(z.string().regex(/^[a-z][a-z0-9-]*@\d+$/)).max(20).optional(),
    consumes: z.array(z.string().regex(/^[a-z][a-z0-9-]*@\d+$/)).max(20).optional(),
    /** Entry points of an installable module (2.36+). */
    frontend: z.string().max(200).optional(),
    backend: z.string().max(200).optional(),
    /** Start page / space widgets provided by this module (2.37+). */
    widgets: z.array(moduleWidgetDeclSchema).max(6).optional(),
    /** Command palette entries provided by this module (2.37+). */
    commands: z.array(moduleCommandDeclSchema).max(20).optional(),
    /** Only an admin can trust a (signed) module; built-in modules are trusted. */
    trusted: z.boolean().optional(),
    builtin: z.boolean().optional(),
  })
  .strict();
export type ModuleManifest = z.infer<typeof moduleManifestSchema>;

export interface ModuleWidgetInfo {
  id: string;
  title: string;
  i18n?: Record<string, { title: string }>;
  entry: string;
  defaultHeight: number;
  minHeight: number;
  maxHeight: number;
}

export interface ModuleCommandInfo {
  id: string;
  title: string;
  i18n?: Record<string, { title: string }>;
  icon?: string;
  action: { type: 'route'; path: string } | { type: 'backend'; method: string };
  scope: 'global' | 'vault';
}

/** What `GET /api/v1/modules` returns per module. */
export interface ModuleInfo {
  id: string;
  version: string;
  name: string;
  icon: string;
  builtin: boolean;
  order: number | null;
  /** 2.36: names in further languages (installed modules). */
  i18n?: Record<string, { name: string }>;
  /** 2.36: an installed module's page below `/api/v1/` (`module-files/<id>/<token>/<frontend>`); the token is its secret. */
  entry?: string;
  /** 2.37: module widgets, commands, backend & trust indicators. */
  widgets?: ModuleWidgetInfo[];
  commands?: ModuleCommandInfo[];
  hasBackend?: boolean;
  trusted?: boolean;
}

/** The built-in modules; their code stays where it is (VaultListScreen, ChatScreen, LearnScreen). */
export const BUILTIN_MODULES: readonly ModuleManifest[] = [
  { id: 'home', version: '1.0.0', apiVersion: 1, name: 'Start', i18n: { en: { name: 'Home' } }, icon: 'home', nav: { order: 0 }, slots: ['nav', 'startWidget'], builtin: true, trusted: true },
  { id: 'ai', version: '1.0.0', apiVersion: 1, name: 'Ask AI', i18n: { en: { name: 'Ask AI' } }, icon: 'message-square', nav: { order: 10 }, slots: ['nav', 'settingsPage', 'adminPage', 'commands'], requires: ['ai.use'], provides: ['ai@1'], builtin: true, trusted: true },
  { id: 'learn', version: '1.0.0', apiVersion: 1, name: 'Lernen', i18n: { en: { name: 'Learn' } }, icon: 'graduation-cap', nav: { order: 20 }, slots: ['nav'], provides: ['learn@1'], builtin: true, trusted: true },
];

export const BUILTIN_MODULE_IDS = BUILTIN_MODULES.map((m) => m.id);

/** The manifest as listed to a client. */
export function moduleInfo(m: ModuleManifest): ModuleInfo {
  return { id: m.id, version: m.version, name: m.name, icon: m.icon, builtin: !!m.builtin, order: m.nav?.order ?? null };
}

/* ---------------- 2.36 B: installed modules ---------------- */

/**
 * Host rights an installed module may ask for (catalog v1). Unknown rights refuse the installation. A module never sees
 * more than the signed-in user may: every call runs with the user's own rights *and* the module's grants. `storage` is
 * always granted (its own key-value store); writing notes comes later (2.37).
 */
export const MODULE_PERMISSIONS = ['vaults:read', 'notes:recent', 'notes:read', 'notes:write', 'notes:delete', 'learn:read', 'notify', 'storage'] as const;
export type ModulePermission = (typeof MODULE_PERMISSIONS)[number];

/** Plain-language text per right (German keys of `t()`); `warn` is shown in the install dialog (Sonnet R1-04). */
export const MODULE_PERMISSION_TEXT: Record<ModulePermission, { label: string; desc: string; warn?: string }> = {
  'vaults:read': { label: 'Vaults auflisten', desc: 'Namen, Symbole und Farben der Vaults des Nutzers' },
  'notes:recent': { label: 'Zuletzt geöffnete Notizen', desc: 'Pfad und Zeitpunkte, kein Inhalt' },
  'notes:read': { label: 'Notizen lesen', desc: 'Inhalt einzelner Notizen, die der Nutzer lesen darf', warn: 'Kann gelesene Inhalte trotz Abschottung nach außen geben. Nur Modulen geben, denen du vertraust.' },
  'notes:write': { label: 'Notizen schreiben', desc: 'Neue Notizen anlegen, bestehende bearbeiten und anhängen', warn: 'Kann les- und schreibbare Notizen anlegen und verändern. Nur Modulen geben, denen du vertraust.' },
  'notes:delete': { label: 'Notizen löschen', desc: 'Notizen in den Papierkorb verschieben oder löschen', warn: 'Kann bestehende Notizen in den Papierkorb verschieben bzw. löschen. Nur Modulen geben, denen du vertraust.' },
  'learn:read': { label: 'Lernstand lesen', desc: 'Fällige Karten, Punkte und Serie' },
  notify: { label: 'Benachrichtigungen senden', desc: 'Kurze Hinweise ohne Links, als „Modul …“ gekennzeichnet' },
  storage: { label: 'Eigener Speicher', desc: 'Bis 1 MB je Nutzer, nur für dieses Modul' },
};

export const MODULE_LIMITS = {
  /** The uploaded ZIP. */
  uploadBytes: 20 * 1024 * 1024,
  extractedBytes: 50 * 1024 * 1024,
  files: 500,
  extractMs: 60_000,
  manifestBytes: 64 * 1024,
  /** One HTML page (read whole for the shim on every load, without a session). */
  htmlBytes: 2 * 1024 * 1024,
  /** Key-value store per module and user (keys and values together). */
  storagePerUser: 1024 * 1024,
  keyLength: 200,
  valueBytes: 256 * 1024,
  /** Keys per module and user (Sonnet B-06). */
  storageKeys: 1000,
  /** Notices per module and user and day (Sonnet B-03). */
  notifyPerDay: 20,
  notifyTitle: 80,
  notifyBody: 200,
  /** A note read through `notes.read`. */
  noteBytes: 512 * 1024,
  recentMax: 50,
} as const;

const vaultIdArg = z.string().min(1).max(64);
const noLinks = (v: string) => !/(https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|net|org|de|io|app|xyz|ru|cn)\b)/i.test(v);
const storageKey = z.string().min(1).max(MODULE_LIMITS.keyLength);

/** The host calls of API v1: their right and the schema of their arguments (checked at the server, Sonnet R2-01). */
export const MODULE_HOST_CALLS = {
  'vaults.list': { permission: 'vaults:read', args: z.object({}).strict() },
  'notes.recent': { permission: 'notes:recent', args: z.object({ limit: z.number().int().min(1).max(MODULE_LIMITS.recentMax).optional() }).strict() },
  'notes.read': { permission: 'notes:read', args: z.object({ vaultId: vaultIdArg, path: z.string().min(1).max(1024) }).strict() },
  'notes.create': { permission: 'notes:write', args: z.object({ vaultId: vaultIdArg, path: z.string().min(1).max(1024), text: z.string().max(MODULE_LIMITS.noteBytes) }).strict() },
  'notes.write': { permission: 'notes:write', args: z.object({ vaultId: vaultIdArg, path: z.string().min(1).max(1024), text: z.string().max(MODULE_LIMITS.noteBytes) }).strict() },
  'notes.append': { permission: 'notes:write', args: z.object({ vaultId: vaultIdArg, path: z.string().min(1).max(1024), text: z.string().min(1).max(MODULE_LIMITS.noteBytes) }).strict() },
  'notes.delete': { permission: 'notes:delete', args: z.object({ vaultId: vaultIdArg, path: z.string().min(1).max(1024) }).strict() },
  'learn.stats': { permission: 'learn:read', args: z.object({}).strict() },
  notify: {
    permission: 'notify',
    args: z
      .object({
        title: z.string().min(1).max(MODULE_LIMITS.notifyTitle).refine(noLinks, 'Keine Links in Benachrichtigungen'),
        body: z.string().max(MODULE_LIMITS.notifyBody).refine(noLinks, 'Keine Links in Benachrichtigungen').optional(),
      })
      .strict(),
  },
  'storage.get': { permission: 'storage', args: z.object({ key: storageKey }).strict() },
  'storage.set': { permission: 'storage', args: z.object({ key: storageKey, value: z.unknown() }).strict() },
  'storage.remove': { permission: 'storage', args: z.object({ key: storageKey }).strict() },
  'storage.list': { permission: 'storage', args: z.object({}).strict() },
  'backend.call': { permission: 'storage', args: z.object({ method: z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/), payload: z.unknown().optional() }).strict() },
} as const satisfies Record<string, { permission: ModulePermission; args: z.ZodType }>;
export type ModuleHostMethod = keyof typeof MODULE_HOST_CALLS;
export const MODULE_HOST_METHODS = Object.keys(MODULE_HOST_CALLS) as ModuleHostMethod[];

/** File types a module may ship, with the type they are served as (anything else: 404, the packer warns). */
export const MODULE_FILE_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
};

export const MODULE_ACCESS = ['none', 'all', 'groups'] as const;
export type ModuleAccess = (typeof MODULE_ACCESS)[number];

/** An installed module as the administration sees it. */
export interface ModuleAdminDTO {
  id: string;
  version: string;
  name: string;
  icon: string;
  manifest: ModuleManifest;
  /** Unpacked size in bytes. */
  size: number;
  enabled: boolean;
  /** Asks for rights not yet confirmed (new install or an update with more rights): off until confirmed. */
  pending: boolean;
  access: ModuleAccess;
  groupIds: string[];
  /** Rights the admin confirmed. */
  granted: ModulePermission[];
  /** Rights the manifest asks for (`storage` always included). */
  requested: ModulePermission[];
  /** New with every upload (also of the same version): what a confirmation is bound to (security check 2.36, V-04). */
  revision: string;
  installedAt: string;
  installedBy: string | null;
  updatedAt: string;
  /** 2.37: ed25519 signature, trust & backend/network rights. */
  signedBy: string | null;
  signatureKeyName: string | null;
  signatureValid: boolean;
  trusted: boolean;
  trustedRequested: boolean;
  hasBackend: boolean;
  netGranted: string[];
  netRequested: string[];
}

/** The answer of an installation or update: what changed in the rights (for the dialog). */
export interface ModuleInstallResult {
  module: ModuleAdminDTO;
  /** `downgrade`: the new version is lower than the installed one (allowed, shown as a hint). */
  update: { from: string; downgrade: boolean } | null;
  added: ModulePermission[];
  removed: ModulePermission[];
  netAdded: string[];
  netRemoved: string[];
}

export interface ModuleTrustedKeyDTO {
  id: string;
  name: string;
  fingerprint: string;
  addedAt: string;
  addedBy: string | null;
}

export const moduleTrustedKeyCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    publicKeyPem: z.string().min(32).max(4096),
  })
  .strict();
export type ModuleTrustedKeyCreate = z.infer<typeof moduleTrustedKeyCreateSchema>;

export const moduleAdminPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    access: z.enum(MODULE_ACCESS).optional(),
    groupIds: z.array(z.string().min(1).max(64)).max(200).optional(),
    /** Confirms the requested rights (install, update with more rights). */
    confirm: z.literal(true).optional(),
    /** Explicit confirmation for `notes:write` / `notes:delete`. */
    confirmWrite: z.literal(true).optional(),
    /** Grants or revokes `trusted` status. */
    trusted: z.boolean().optional(),
    /** Explicit confirmation for `trusted: true`. */
    confirmTrust: z.literal(true).optional(),
    /**
     * With `confirm` / `confirmTrust` / `trusted`: the revision of the upload the admin saw (`ModuleAdminDTO.revision`).
     * Any upload meanwhile – even of the same version number – is refused with 409 (Sonnet B-05, security check V-04).
     */
    revision: z.string().regex(/^[0-9a-f]{16}$/).optional(),
  })
  .strict()
  .refine((p) => !p.confirm || !!p.revision, { message: 'Zum Bestätigen gehört die Revision', path: ['revision'] })
  .refine((p) => !p.confirmTrust || (!!p.confirm && !!p.revision), { message: 'Zum Bestätigen von „trusted“ gehören confirm und Revision', path: ['confirmTrust'] })
  .refine((p) => !p.trusted || !!p.revision, { message: 'Zum Setzen von „trusted“ gehört die Revision', path: ['revision'] });
export type ModuleAdminPatch = z.infer<typeof moduleAdminPatchSchema>;

const NET_PERM_RE = /^net:([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)(?::([1-9]\d{0,4}))?$/;
const FORBIDDEN_HOST_SUFFIXES = ['.local', '.internal', '.localhost', '.arpa'] as const;

/** Parses and normalizes a `net:<host>` or `net:<host>:<port>` permission; returns normalized `host` / `host:port` or null. */
export function parseNetPermission(perm: string): string | null {
  if (typeof perm !== 'string') return null;
  const lower = perm.toLowerCase();
  const m = NET_PERM_RE.exec(lower);
  if (!m) return null;
  const host = m[1];
  const portStr = m[2];
  if (host.length > 253) return null;
  if (host === 'localhost' || FORBIDDEN_HOST_SUFFIXES.some((s) => host.endsWith(s))) return null;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return null;
  const tld = host.slice(host.lastIndexOf('.') + 1);
  if (!/^[a-z][a-z0-9-]{1,}$/.test(tld)) return null;
  if (portStr !== undefined) {
    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return `${host}:${port}`;
  }
  return host;
}

export function isValidNetPermission(perm: string): boolean {
  return parseNetPermission(perm) !== null;
}

/** The rights a manifest asks for, `storage` always among them; validated `net:<host>` rights in `net`; unknown names in `unknown`. */
export function requestedPermissions(m: ModuleManifest): { known: ModulePermission[]; net: string[]; unknown: string[] } {
  const known = new Set<ModulePermission>(['storage']);
  const net = new Set<string>();
  const unknown: string[] = [];
  for (const p of m.permissions ?? []) {
    if ((MODULE_PERMISSIONS as readonly string[]).includes(p)) known.add(p as ModulePermission);
    else {
      const host = parseNetPermission(p);
      if (host) net.add(`net:${host}`);
      else unknown.push(p);
    }
  }
  return { known: MODULE_PERMISSIONS.filter((p) => known.has(p)), net: [...net].sort(), unknown };
}

const ANTI_SPOOF_RE = /[\p{Cc}\p{Cf}"'„“”‚‘’«»‹›]/u;

function isCleanRelPath(p: string, extRe: RegExp): boolean {
  if (!p || p.startsWith('/') || p.includes('\\') || p.includes('\0')) return false;
  const parts = p.split('/');
  if (parts.some((s) => !s || s === '.' || s === '..' || s.startsWith('.'))) return false;
  return extRe.test(p);
}

/**
 * What the server refuses in a (schema-valid) manifest of an installable module, in this order; the first one is the
 * answer of the installation. `npm run module:pack` checks the same before it builds a ZIP.
 */
export function moduleManifestProblems(m: ModuleManifest): string[] {
  const out: string[] = [];
  if (BUILTIN_MODULE_IDS.includes(m.id)) out.push(`„${m.id}“ ist ein eingebautes Modul`);
  // The name marks the module's notices ("Modul „X“: …"): no quotes or line breaks to fake another sender (Sonnet B-12).
  const names = [m.name, ...Object.values(m.i18n ?? {}).map((l) => l.name)];
  if (names.some((n) => ANTI_SPOOF_RE.test(n))) out.push('Der Name des Moduls darf keine Anführungszeichen oder Steuerzeichen enthalten');
  const uiTitles: string[] = [];
  for (const w of m.widgets ?? []) {
    uiTitles.push(w.title, ...Object.values(w.i18n ?? {}).map((l) => l.title));
  }
  for (const c of m.commands ?? []) {
    uiTitles.push(c.title, ...Object.values(c.i18n ?? {}).map((l) => l.title));
  }
  if (uiTitles.some((t) => ANTI_SPOOF_RE.test(t))) out.push('Titel von Widgets und Befehlen dürfen keine Anführungszeichen oder Steuerzeichen enthalten');
  if (m.builtin) out.push('Installierte Module dürfen nicht „builtin“ sein');
  if (m.backend !== undefined && !isCleanRelPath(m.backend, /\.m?js$/i)) {
    out.push('„backend“ muss ein relativer Pfad zu einer .js- oder .mjs-Datei im Modul sein');
  }
  const { net, unknown } = requestedPermissions(m);
  if (net.length && !m.backend) out.push('Netzwerk-Rechte (net:…) erfordern ein Modul-Backend („backend“)');
  if ((m.commands ?? []).some((c) => c.action.type === 'backend') && !m.backend) {
    out.push('Backend-Befehle erfordern ein Modul-Backend („backend“)');
  }
  if (unknown.length) out.push(`Unbekannte Rechte: ${unknown.join(', ')}`);
  const widgetIds = new Set<string>();
  for (const w of m.widgets ?? []) {
    if (widgetIds.has(w.id)) {
      out.push(`Doppelte Widget-ID: „${w.id}“`);
      break;
    }
    widgetIds.add(w.id);
  }
  for (const w of m.widgets ?? []) {
    if (!isCleanRelPath(w.entry, /\.html?$/i)) out.push(`Widget „${w.id}“: entry muss eine relative HTML-Datei im Modul sein`);
    if (
      (w.minHeight !== undefined && w.maxHeight !== undefined && w.minHeight > w.maxHeight) ||
      (w.defaultHeight !== undefined && w.minHeight !== undefined && w.defaultHeight < w.minHeight) ||
      (w.defaultHeight !== undefined && w.maxHeight !== undefined && w.defaultHeight > w.maxHeight)
    ) {
      out.push(`Widget „${w.id}“: minHeight <= defaultHeight <= maxHeight verletzt`);
    }
  }
  const commandIds = new Set<string>();
  for (const c of m.commands ?? []) {
    if (commandIds.has(c.id)) {
      out.push(`Doppelte Befehls-ID: „${c.id}“`);
      break;
    }
    commandIds.add(c.id);
  }
  if (!m.frontend) out.push('„frontend“ fehlt (die HTML-Seite des Moduls)');
  return out;
}

/* ---------------- 2.36 C: the frame protocol (app ⇄ module page) ---------------- */

/**
 * Theme tokens the app hands to a module page (CSS variables of the app, set on the frame's root by the SDK), so a
 * module looks like the theme around it. Values are colours, fonts, radii and shadows only.
 */
export const MODULE_THEME_TOKENS = [
  '--bg',
  '--bg-secondary',
  '--bg-elevated',
  '--bg-hover',
  '--bg-active',
  '--border',
  '--text',
  '--text-muted',
  '--text-faint',
  '--accent',
  '--accent-strong',
  '--accent-contrast',
  '--accent-text',
  '--danger',
  '--success',
  '--warning',
  '--font-ui',
  '--font-text',
  '--font-mono',
  '--radius',
  '--radius-sm',
  '--radius-md',
  '--radius-lg',
  '--shadow',
] as const;

export const MODULE_FRAME_LIMITS = {
  /** One message from the frame (JSON length); a storage value of 256 KB fits. */
  messageBytes: 320 * 1024,
  /** Calls of one frame waiting for an answer at once. */
  pending: 16,
} as const;

/** A request through the frame's port: a host call (MODULE_HOST_CALLS) or `navigate`. */
export const moduleFrameRequestSchema = z
  .object({
    id: z.number().int().min(0).max(2 ** 31),
    method: z.string().min(1).max(40),
    args: z.unknown().optional(),
  })
  .strict();
export type ModuleFrameRequest = z.infer<typeof moduleFrameRequestSchema>;

/** What the app sends once the frame asked (`vault:ready`): with the port, and again on each change. */
export interface ModuleFrameInit {
  module: { id: string; version: string };
  lang: string;
  scheme: 'light' | 'dark';
  theme: Record<string, string>;
  path: string;
}
