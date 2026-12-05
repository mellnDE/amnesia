import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT } from '@vault/shared';

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  /** Directory with the built web client (served at "/"). Null disables static serving. */
  webDir: string | null;
  sessionTtlDays: number;
  /** Login attempts per user and IP within 5 minutes. */
  loginRateLimit: number;
  /** Failed logins per IP within 5 minutes, across all user names (A1-02). */
  loginIpFailureLimit: number;
  /** Audit log retention in days (0 = keep) and the most entries kept (0 = no limit) (A1-06). */
  /** AUDIT_RETENTION_DAYS: cap of the retention setting (null = not set, 0 = no cap). */
  auditRetentionDays: number | null;
  auditMaxRows: number;
  /** Set the Secure flag on the session cookie (enable behind HTTPS). "auto" = based on request protocol. */
  cookieSecure: boolean | 'auto';
  trustProxy: boolean;
  /** Address of the server as users reach it (e.g. https://vault.example.com); else taken from each request. */
  publicUrl: string | null;
  /** Tile server for map views of bases ({z}/{x}/{y}); empty disables online maps. */
  mapTileUrl: string;
  /** Weather widget (Open-Meteo, requested by the server). */
  weather: { enabled: boolean; weatherUrl: string; geocodingUrl: string };
  /** Chromium executable for PDF export. Auto-detected when unset. */
  chromiumPath: string | null;
  /** Optional admin bootstrap for headless setups. */
  bootstrapAdmin: { username: string; password: string } | null;
  /** Debounce for persisting CRDT documents and writing them to disk (ms). */
  storeDebounceMs: number;
  logLevel: string;
  /** Watch vault folders for external changes (SMB, Obsidian desktop, …). */
  watchFiles: boolean;
  /** Ask AI: key for the stored API keys (base64, 32 bytes; else DATA_DIR/secret.key) and a fake LLM for tests. */
  ai: { secretKey: string | null; mockProvider: boolean; chatgptAuthUrl: string; chatgptShareAll: boolean; claudeCodeRegistry: string; claudeShareAll: boolean; antigravityReleases: string; antigravityShareAll: boolean; sandboxSocket: string | null };
  /** Vault import from archives (zip, 7z, rar, tar …) via bsdtar/libarchive. */
  import: { bsdtarPath: string; maxUploadBytes: number; maxExtractedBytes: number; maxFiles: number; timeoutMs: number; perTenMinutes: number };
  /** 2.37: isolated backend runner and internal outbound proxy for installed modules. */
  modules: { runnerSocket: string | null; proxySocket: string | null };
}

const here = path.dirname(fileURLToPath(import.meta.url));

function firstExisting(candidates: string[]): string | null {
  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  return null;
}

export function detectChromium(): string | null {
  return firstExisting([
    process.env.CHROMIUM_PATH ?? '',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ]);
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const env = process.env;
  const dataDir = path.resolve(env.DATA_DIR ?? path.join(process.cwd(), 'data'));
  const webDir =
    env.WEB_DIR !== undefined
      ? env.WEB_DIR || null
      : firstExisting([path.resolve(here, '../../web/dist'), path.resolve(here, '../web'), path.resolve(here, 'web')]);
  const cookieSecure = env.COOKIE_SECURE === 'true' ? true : env.COOKIE_SECURE === 'false' ? false : 'auto';

  return {
    port: Number(env.PORT ?? DEFAULT_PORT),
    host: env.HOST ?? '0.0.0.0',
    dataDir,
    webDir,
    sessionTtlDays: Number(env.SESSION_TTL_DAYS ?? 30),
    loginRateLimit: Math.max(1, Number(env.LOGIN_RATE_LIMIT ?? 10) || 10),
    loginIpFailureLimit: Math.max(1, Number(env.LOGIN_IP_FAILURE_LIMIT ?? 30) || 30),
    // 2.25 (E7): an upper bound of the setting Admin › Server › Protokoll (365 days by default); unset = the setting alone.
    auditRetentionDays: env.AUDIT_RETENTION_DAYS === undefined || env.AUDIT_RETENTION_DAYS === '' ? null : Math.max(0, Number(env.AUDIT_RETENTION_DAYS) || 0),
    auditMaxRows: Math.max(0, Number(env.AUDIT_MAX_ROWS ?? 200_000) || 0),
    cookieSecure,
    trustProxy: env.TRUST_PROXY === 'true',
    publicUrl: env.PUBLIC_URL ? env.PUBLIC_URL.replace(/\/+$/, '') : null,
    // Default like Obsidian's Maps plugin: OpenFreeMap vector style (dark variant in dark mode).
    mapTileUrl: env.MAP_TILE_URL ?? 'https://tiles.openfreemap.org/styles/bright',
    weather: {
      enabled: env.WEATHER_ENABLED !== 'false',
      weatherUrl: env.WEATHER_API_URL || 'https://api.open-meteo.com/v1/forecast',
      geocodingUrl: env.GEOCODING_API_URL || 'https://geocoding-api.open-meteo.com/v1/search',
    },
    chromiumPath: env.CHROMIUM_PATH ?? null,
    bootstrapAdmin: env.ADMIN_USERNAME && env.ADMIN_PASSWORD ? { username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD } : null,
    storeDebounceMs: Number(env.STORE_DEBOUNCE_MS ?? 2000),
    logLevel: env.LOG_LEVEL ?? 'info',
    watchFiles: env.WATCH_FILES !== 'false',
    ai: {
      secretKey: env.AI_SECRET_KEY || null,
      mockProvider: env.AI_MOCK === '1',
      /** OpenAI's sign-in server for ChatGPT connections (only changed for tests). */
      chatgptAuthUrl: env.AI_CHATGPT_AUTH_URL || 'https://auth.openai.com',
      /** Test mode only: unlocks "Gehört zu: Alle" for ChatGPT plan connections (not for real use). */
      chatgptShareAll: env.AI_CHATGPT_SHARE_ALL === '1' || env.AI_CHATGPT_SHARE_ALL === 'true',
      /** npm registry for installing Claude Code (only changed for tests). */
      claudeCodeRegistry: env.AI_CLAUDE_CODE_REGISTRY || 'https://registry.npmjs.org',
      /** Test mode only: unlocks "Gehört zu: Alle" for Claude connections (not for real use, see docs/AI.md). */
      claudeShareAll: env.AI_CLAUDE_SHARE_ALL === '1' || env.AI_CLAUDE_SHARE_ALL === 'true',
      /** Release server of the Antigravity CLI (manifests per platform; only changed for tests). */
      antigravityReleases: env.AI_ANTIGRAVITY_RELEASES || 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app',
      /** Test mode only: unlocks "Gehört zu: Alle" for Gemini plan connections (2.32 G; not for real use). */
      antigravityShareAll: env.AI_ANTIGRAVITY_SHARE_ALL === '1' || env.AI_ANTIGRAVITY_SHARE_ALL === 'true',
      /** Unix socket of the sandbox container for scripts of skills (2.14; empty = scripts off). */
      sandboxSocket: env.SANDBOX_SOCKET || null,
    },
    import: {
      bsdtarPath: env.BSDTAR_PATH ?? 'bsdtar',
      maxUploadBytes: Number(env.IMPORT_MAX_UPLOAD_MB ?? 500) * 1024 * 1024,
      maxExtractedBytes: Number(env.IMPORT_MAX_EXTRACTED_MB ?? 2048) * 1024 * 1024,
      maxFiles: Number(env.IMPORT_MAX_FILES ?? 50_000),
      timeoutMs: 10 * 60_000,
      perTenMinutes: 5,
    },
    modules: {
      runnerSocket: env.MODULE_RUNNER_SOCKET || null,
      proxySocket: env.MODULE_PROXY_SOCKET || (env.MODULE_RUNNER_SOCKET ? path.join(path.dirname(env.MODULE_RUNNER_SOCKET), 'proxy.sock') : null),
    },
    ...overrides,
  };
}
