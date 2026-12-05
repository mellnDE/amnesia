/**
 * Types of the module SDK v1 (`<script src="/api/v1/module-sdk/v1.js"></script>` defines the global `vault`).
 *
 * Every call goes through the app to the server, which checks the module's rights (module.json "permissions", confirmed
 * by the admin) and the signed-in user's own rights. A missing right rejects with `code: "module_permission"`.
 * Source of truth: apps/server/src/module-sdk.ts and MODULE_HOST_CALLS in packages/shared/src/modules.ts.
 */

/** CSS variables the app sets on the page's <html> (colours, fonts, radii, shadow of the current theme). */
type ThemeToken =
  | '--bg' | '--bg-secondary' | '--bg-elevated' | '--bg-hover' | '--bg-active' | '--border'
  | '--text' | '--text-muted' | '--text-faint'
  | '--accent' | '--accent-strong' | '--accent-contrast' | '--accent-text'
  | '--danger' | '--success' | '--warning'
  | '--font-ui' | '--font-text' | '--font-mono'
  | '--radius' | '--radius-sm' | '--radius-md' | '--radius-lg' | '--shadow';

interface VaultInit {
  module: { id: string; version: string };
  /** Language of the app, e.g. "de" or "en". */
  lang: string;
  scheme: 'light' | 'dark';
  theme: Partial<Record<ThemeToken, string>>;
  /**
   * The module's own sub-address (`#/m/<id>/<path>`), without slashes at the ends. Anyone can put a link with any path
   * in front of a user: treat it as untrusted input, like a URL parameter.
   */
  path: string;
}

/**
 * A rejected call. `code`: "module_permission" (right missing), "module_gone" (no longer shared), "rate_limited",
 * "busy", "too_large", "bad_request", "unknown_method", "not_found", "forbidden" (e.g. a protected note) …
 */
interface VaultError extends Error {
  code?: string;
  status?: number;
}

interface VaultSummary {
  id: string;
  name: string;
  /** Icon name of the vault (lucide), if set. */
  icon: string | null;
  /** The vault is a course. */
  course: boolean;
}

interface RecentNote {
  vaultId: string;
  vaultName: string;
  path: string;
  openedAt: string;
  /** Last own edit (null: only opened). */
  editedAt: string | null;
}

interface LearnStats {
  xp: number;
  /** XP earned today. */
  today: number;
  level: number;
  /** Days in a row. */
  streak: number;
  /** Cards due now. */
  due: number;
  /** All cards. */
  items: number;
}

/** JSON values only (stored at the server, at most 256 KB per value, 1 MB and 1000 keys per user). */
type VaultJson = null | boolean | number | string | VaultJson[] | { [key: string]: VaultJson };

interface VaultSDK {
  readonly apiVersion: 1;
  /** Resolves once the app answered; the other calls wait for it themselves. */
  ready(): Promise<VaultInit>;
  /** The last init (null before `ready`). */
  readonly info: VaultInit | null;
  /** Low-level: any host method by name. */
  call(method: string, args?: Record<string, unknown>): Promise<unknown>;
  /** Right `vaults:read`. Not archived vaults of the user. */
  vaults: { list(): Promise<VaultSummary[]> };
  notes: {
    /** Right `notes:recent`: recently opened notes, path and times, no content. `limit` 1–50, default 10. */
    recent(limit?: number): Promise<RecentNote[]>;
    /**
     * Right `notes:read`: one Markdown note (≤ 512 KB) the user may read. Never protected notes or hidden folders.
     * The admin is warned when granting it.
     */
    read(vaultId: string, path: string): Promise<{ vaultId: string; path: string; text: string }>;
    /** Right `notes:write`: creates a new Markdown note (fails if it already exists). */
    create(vaultId: string, path: string, text: string): Promise<{ vaultId: string; path: string }>;
    /** Right `notes:write`: overwrites an existing Markdown note. */
    write(vaultId: string, path: string, text: string): Promise<{ vaultId: string; path: string }>;
    /** Right `notes:write`: appends text to an existing Markdown note. */
    append(vaultId: string, path: string, text: string): Promise<{ vaultId: string; path: string }>;
    /** Right `notes:delete`: moves an existing Markdown note to the trash / deletes it. */
    delete(vaultId: string, path: string): Promise<{ vaultId: string; path: string }>;
  };
  /** Invokes the module's containerized backend handler (requires `"backend"` in `module.json`). */
  backend: { call(method: string, payload?: unknown): Promise<unknown> };
  /** Right `learn:read`. */
  learn: { stats(): Promise<LearnStats> };
  /** Right `notify`: a notice "Modul „<name>“: <title>", no links, at most 20 a day per user. */
  notify(title: string, body?: string): Promise<{ sent: boolean }>;
  /** Always granted: the module's own store per user. */
  storage: {
    get(key: string): Promise<VaultJson | null>;
    set(key: string, value: VaultJson): Promise<void>;
    remove(key: string): Promise<void>;
    list(): Promise<string[]>;
  };
  /** Changes the module's own sub-address (plain path characters, no ".."); at most 5 a second. */
  navigate(path: string): Promise<null>;
  /** Called now and on every change of theme, scheme or language. */
  onTheme(cb: (init: VaultInit) => void): void;
  /** Called now and whenever the sub-address changes (back button, links, navigate). */
  onRoute(cb: (path: string) => void): void;
}

declare const vault: VaultSDK;
