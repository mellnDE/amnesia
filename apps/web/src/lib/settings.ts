import { scopeSnippetCss } from './snippet-scope';
import { useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { USER_SETTINGS_DEFAULTS, baseThemeOf, type BaseTheme, englishReady, getLanguage, loadEnglish, mergeUserSettings, pickLanguage, resolveUserSettings, setLanguage, type UserSettings, type UserSettingsPatch } from '@vault/shared';
import { setTimeZone } from './time';
import { accentStrong, FIND_SURFACE as SPACE_FIND_SURFACE, findCurrentText, readableOn, textOn, TEXT_SURFACE as SPACE_TEXT_SURFACE } from './color-contrast';
import { api } from './connection';
import { toastError, useApp } from './store';

/**
 * Personal interface settings ("Einstellungen"), stored per account on the server. A copy in
 * localStorage only serves as start value (no flicker before the login / settings request).
 */
const CACHE_KEY = 'vault.settings';
/** Set while the cache holds a signed-in account's settings: its accent ('' = theme default) is then known. */
const OWNER_KEY = 'vault.settings.user';
/** Account id of the cached settings so switching accounts never flashes foreign spaces/themes. */
const OWNER_ID_KEY = 'vault.settings.ownerId';
/** Cached own-theme flags (`appTheme`) so reloads keep "Like the server" state without flicker. */
const OWN_THEME_KEY = 'vault.settings.ownTheme';

export interface OwnThemeFlags {
  appTheme: boolean;
}

const DEFAULT_OWN_THEME: OwnThemeFlags = { appTheme: false };

const settingsChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('vault.settings') : null;

function cachedOwner(): boolean {
  try {
    return localStorage.getItem(OWNER_KEY) === '1';
  } catch {
    return false;
  }
}

function cachedOwnTheme(ownCache: boolean): OwnThemeFlags {
  if (!ownCache) return { ...DEFAULT_OWN_THEME };
  try {
    const raw = localStorage.getItem(OWN_THEME_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<OwnThemeFlags>;
      return { appTheme: !!parsed.appTheme };
    }
  } catch {
    /* ignore */
  }
  // Legacy cache before 2.34 ownTheme tracking: keep the cached theme until /auth/me/settings responds.
  return { appTheme: true };
}

export function setCachedOwnTheme(flags: OwnThemeFlags | null) {
  try {
    if (flags) localStorage.setItem(OWN_THEME_KEY, JSON.stringify(flags));
    else localStorage.removeItem(OWN_THEME_KEY);
  } catch {
    /* ignore */
  }
}

function setCachedOwner(on: boolean, ownerId?: string) {
  try {
    if (on) {
      localStorage.setItem(OWNER_KEY, '1');
      if (ownerId) localStorage.setItem(OWNER_ID_KEY, ownerId);
    } else {
      localStorage.removeItem(OWNER_KEY);
      localStorage.removeItem(OWNER_ID_KEY);
    }
  } catch {
    /* ignore */
  }
}

function cached(): UserSettings {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) return resolveUserSettings(JSON.parse(raw));
    // 1.x stored only the theme, per device.
    const theme = localStorage.getItem('vault.theme');
    if (theme === 'dark' || theme === 'light') return resolveUserSettings({ appearance: { theme } });
  } catch {
    /* ignore */
  }
  return resolveUserSettings({});
}

function remember(s: UserSettings) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

interface SettingsState {
  settings: UserSettings;
  /** Loaded from the server for the current user. */
  loaded: boolean;
  /** The cached settings belong to the account signed in last (until logout): its own accent counts before loading. */
  ownCache: boolean;
  /** Whether appTheme is an explicit user choice rather than following the server default. */
  ownTheme: OwnThemeFlags;
}

const initialOwner = cachedOwner();
export const useSettings = create<SettingsState>(() => ({
  settings: cached(),
  loaded: false,
  ownCache: initialOwner,
  ownTheme: cachedOwnTheme(initialOwner),
}));

/**
 * The accent to show: the own one; while no account's settings are known (signed out, new visitor) the server colour.
 * An own '' (theme default) also counts once the settings are loaded or cached from the last signed-in account –
 * otherwise a reload would flash the server colour until /settings answers.
 */
export function pickAccent(own: string, known: boolean, server: string): string {
  return own || (known ? '' : server);
}

/** Whether the English texts are there (R3-P06, 2.25): the App renders again once they arrived. */
export const useEnglishReady = create<{ ready: boolean }>(() => ({ ready: englishReady() }));
let englishLoading: Promise<void> | null = null;

/**
 * Loads the English texts (own chunk, ~90 KB brotli – German users never fetch it). The same promise while loading;
 * after a failure the next call tries again.
 */
export function ensureEnglish(): Promise<void> {
  if (englishReady()) return Promise.resolve();
  englishLoading ??= loadEnglish().then(
    () => {
      // Language first, then the signal: the App renders again only when t() already answers in English.
      applyLocale(useSettings.getState().settings);
      useEnglishReady.setState({ ready: true });
    },
    (e: unknown) => {
      englishLoading = null;
      throw e;
    },
  );
  return englishLoading;
}

/** The pending load of the English texts, if any (main.tsx waits for it before the first render: no flicker). */
export const englishPending = (): Promise<void> | null => (englishReady() ? null : englishLoading);

/** Language and time zone of the interface (before anything renders, then on every change). */
export function applyLocale(s: UserSettings) {
  const lang = pickLanguage(s.locale.language, typeof navigator !== 'undefined' ? navigator.language : 'de');
  // English without its texts yet: stay German (no English dates next to German texts) and switch once they are there.
  if (lang === 'en' && !englishReady()) void ensureEnglish().catch(() => undefined);
  setLanguage(lang === 'en' && !englishReady() ? 'de' : lang);
  setTimeZone(s.locale.timeZone);
  if (typeof document !== 'undefined') document.documentElement.lang = getLanguage();
}
applyLocale(useSettings.getState().settings);

/** Current settings (outside React). */
export const settingsNow = () => useSettings.getState().settings;

let pending: UserSettingsPatch = {};
let timer: ReturnType<typeof setTimeout> | null = null;
let editSeq = 0;
let saveSeq = 0;
let inFlightSaves = 0;

function mergePatch(a: UserSettingsPatch, b: UserSettingsPatch): UserSettingsPatch {
  return mergeUserSettings(a, b) as UserSettingsPatch;
}

/** Applies a change immediately and saves it (debounced) to the server. */
export function updateSettings(patch: UserSettingsPatch) {
  const prev = useSettings.getState();
  const ownTheme: OwnThemeFlags = {
    appTheme: patch.appearance?.appTheme !== undefined ? patch.appearance.appTheme !== 'server' : prev.ownTheme.appTheme,
  };
  const next = withServerDefaults(resolveUserSettings(mergeUserSettings(prev.settings, patch)), ownTheme);
  editSeq++;
  applyLocale(next);
  useSettings.setState({ settings: next, ownTheme });
  remember(next);
  setCachedOwnTheme(ownTheme);
  applySettings(next);
  pending = mergePatch(pending, patch);
  if (timer) clearTimeout(timer);
  timer = setTimeout(flushSettings, 400);
}

function takeSettings(raw: unknown, ownTheme?: OwnThemeFlags) {
  const own = ownTheme ?? useSettings.getState().ownTheme;
  const next = withServerDefaults(resolveUserSettings(raw), own);
  applyLocale(next);
  useSettings.setState({ settings: next, ...(ownTheme ? { ownTheme } : {}) });
  remember(next);
  if (ownTheme) setCachedOwnTheme(ownTheme);
  applySettings(next);
}

/** Sends the pending changes now; `false` when the server did not take them (fields then show "not saved", W-16). */
export async function flushSettings(keepalive = false): Promise<boolean> {
  if (timer) clearTimeout(timer);
  timer = null;
  const patch = pending;
  pending = {};
  if (!Object.keys(patch).length) return true;
  const mySeq = ++saveSeq;
  const sentEditSeq = editSeq;
  inFlightSaves++;
  try {
    const res = await api.saveUserSettings(patch, keepalive ? { keepalive: true } : undefined);
    const saved = res.settings;
    // The server's flags win (R5-R30): they also cover a theme field another tab changed meanwhile.
    const ownTheme = res.ownTheme ?? useSettings.getState().ownTheme;
    // Ignore stale responses if a newer save started or newer local edits occurred while awaiting (R7-S02).
    if (mySeq === saveSeq && sentEditSeq === editSeq && !timer && !Object.keys(pending).length) {
      takeSettings(saved, ownTheme);
      try {
        settingsChannel?.postMessage({ userId: useApp.getState().user?.id ?? null, settings: saved, ownTheme });
      } catch {
        /* ignore */
      }
    }
    return true;
  } catch (e) {
    toastError(e);
    return false;
  } finally {
    inFlightSaves--;
  }
}

if (typeof window !== 'undefined') {
  settingsChannel?.addEventListener('message', (ev: MessageEvent) => {
    const msg = ev.data as { userId?: string | null; settings?: unknown; ownTheme?: OwnThemeFlags } | null;
    const me = useApp.getState().user?.id ?? null;
    // Own unsaved or in-flight changes win: they are sent shortly and would otherwise be overwritten here.
    if (!msg?.settings || (me && msg.userId && msg.userId !== me) || timer || Object.keys(pending).length || inFlightSaves > 0) return;
    takeSettings(msg.settings, msg.ownTheme);
  });
  if (typeof useApp.subscribe === 'function') {
    useApp.subscribe((cur, prev) => {
      if (cur.info?.galaxyLowPerf !== prev.info?.galaxyLowPerf) applySettings();
    });
  }
  const flushOnLeave = () => {
    if (Object.keys(pending).length) void flushSettings(true);
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushOnLeave();
  });
  window.addEventListener('pagehide', flushOnLeave);
}

/** Loads the settings of the signed-in user (after login / boot). */
export async function loadSettings() {
  try {
    const res =
      typeof api.request === 'function'
        ? await api.request<{ settings: UserSettings; ownTheme?: OwnThemeFlags }>('GET', '/auth/me/settings')
        : { settings: await api.userSettings(), ownTheme: undefined };
    let s = res.settings;
    const ownTheme: OwnThemeFlags = {
      appTheme: res.ownTheme?.appTheme ?? true,
    };
    // Carry over the per-device theme of 1.x once.
    let legacyTheme: string | null = null;
    try {
      legacyTheme = localStorage.getItem('vault.theme');
      localStorage.removeItem('vault.theme');
    } catch {
      /* ignore */
    }
    if ((legacyTheme === 'dark' || legacyTheme === 'light') && s.appearance.theme === 'system') {
      s = await api.updateUserSettings({ appearance: { theme: legacyTheme } });
    }
    applyLocale(s);
    useSettings.setState({ settings: s, loaded: true, ownCache: true, ownTheme });
    remember(s);
    setCachedOwner(true, useApp.getState().user?.id);
    setCachedOwnTheme(ownTheme);
    applySettings(s);
  } catch {
    /* offline or logged out: keep the cached values */
  }
}

/** Refreshes `ownTheme` flags from the server (e.g. after a profile import) when no local edits are pending. */
export async function syncOwnTheme() {
  if (inFlightSaves > 0 || timer || Object.keys(pending).length || typeof api.request !== 'function') return;
  try {
    const res = await api.request<{ settings: UserSettings; ownTheme?: OwnThemeFlags }>('GET', '/auth/me/settings');
    if (inFlightSaves > 0 || timer || Object.keys(pending).length || !res.ownTheme) return;
    const ownTheme: OwnThemeFlags = { appTheme: !!res.ownTheme.appTheme };
    useSettings.setState({ settings: res.settings, ownTheme });
    remember(res.settings);
    setCachedOwnTheme(ownTheme);
    applySettings(res.settings);
  } catch {
    /* ignore */
  }
}

/** Resets to defaults locally (logout); the server keeps the user's settings. */
export function resetLocalSettings() {
  const ownTheme: OwnThemeFlags = { ...DEFAULT_OWN_THEME };
  const s = withServerDefaults(resolveUserSettings({}), ownTheme);
  applyLocale(s);
  useSettings.setState({ settings: s, loaded: false, ownCache: false, ownTheme });
  setCachedOwner(false);
  setCachedOwnTheme(null);
  applySettings(s);
}

const FONT_FALLBACK = {
  ui: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, 'Helvetica Neue', Arial, sans-serif",
  mono: "'SF Mono', 'JetBrains Mono', Menlo, Consolas, monospace",
};
const UI_SIZE = { compact: '13px', normal: '14px', large: '15.5px' } as const;

function fontStack(name: string, fallback: string): string {
  const n = name.trim();
  if (!n) return fallback;
  // A single family name without quotes/commas is quoted (names with spaces).
  const family = /[,'"]/.test(n) ? n : `"${n}"`;
  return `${family}, ${fallback}`;
}

/** Own <style> blocks at the end of <head>: vault snippets first, the user's skins last (they win). */
function styleElement(id: 'vault-snippets' | 'user-skins'): HTMLStyleElement {
  let el = document.getElementById(id) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = id;
    const skins = document.getElementById('user-skins');
    if (id === 'vault-snippets' && skins) document.head.insertBefore(el, skins);
    else document.head.appendChild(el);
  }
  return el;
}

let vaultSnippets: { name: string; css: string }[] = [];

/** The accent in use: the own one, signed out the server colour ('' = theme default). */
export function useAccent(): string {
  const own = useSettings((s) => s.settings.appearance.accent);
  const known = useSettings((s) => s.loaded || s.ownCache);
  const server = useApp((s) => s.info?.accent ?? '');
  return pickAccent(own, known, server);
}

/** Accent of the theme family when none is chosen ('' = the violet of Space), for the logo and the default swatch (= styles.css). */
export function themeAccent(
  appTheme: string | undefined,
  light = typeof document !== 'undefined' && document.documentElement.dataset.colorScheme === 'light',
): string {
  if (appTheme === 'honey') return '#FCC419';
  if (appTheme === 'leaf') return light ? '#2F9E44' : '#4ADE80';
  if (appTheme === 'classic') return light ? '#4F46E5' : '#818CF8';
  if (appTheme === 'aero') return light ? '#1B8FD8' : '#3CC0FF';
  if (appTheme === 'channels') return light ? '#2BB6E8' : '#46C8F5';
  return '';
}

/** Theme family a custom theme builds on (the logo colour follows the family). */
export function accentFamily(a: Pick<UserSettings['appearance'], 'appTheme' | 'customTheme'>): string {
  return baseThemeOf(a.appTheme, a.customTheme?.base);
}

/** Colour of the default logo and the favicon: own/server accent, else the accent of the theme family. */
export function useLogoAccent(): string {
  const family = useSettings((s) => accentFamily(s.settings.appearance));
  // The family accent differs per scheme: "System" follows the OS live (its switch changes no setting).
  const theme = useSettings((s) => s.settings.appearance.theme);
  const osLight = useSyncExternalStore(subscribeOsScheme, osPrefersLight, () => false);
  return useAccent() || themeAccent(family, theme === 'system' ? osLight : theme === 'light');
}

const lightQuery = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: light)') : null);
const osPrefersLight = () => !!lightQuery()?.matches;
function subscribeOsScheme(cb: () => void): () => void {
  const q = lightQuery();
  q?.addEventListener?.('change', cb);
  return () => q?.removeEventListener?.('change', cb);
}

/** Server colour and default theme (from /info): used before login and when an account follows the server default. */
let serverAccent = '';
let serverAppTheme: BaseTheme = 'space';

function withServerDefaults(s: UserSettings, own: OwnThemeFlags): UserSettings {
  const nextTheme = own.appTheme ? s.appearance.appTheme : serverAppTheme;
  if (nextTheme === s.appearance.appTheme) return s;
  return {
    ...s,
    appearance: { ...s.appearance, appTheme: nextTheme },
  };
}

export function setServerAccent(accent: string | undefined) {
  if ((accent ?? '') === serverAccent) return;
  serverAccent = accent ?? '';
  applySettings();
}

export function setServerTheme(appTheme?: BaseTheme) {
  const nextTheme = appTheme ?? 'space';
  if (nextTheme === serverAppTheme) return;
  serverAppTheme = nextTheme;
  const st = useSettings.getState();
  const own = st.loaded || st.ownCache ? st.ownTheme : DEFAULT_OWN_THEME;
  const patched = withServerDefaults(st.settings, own);
  if (patched !== st.settings) useSettings.setState({ settings: patched });
  applySettings(patched);
}

const THEME_SURFACES = {
  space: { text: SPACE_TEXT_SURFACE, find: SPACE_FIND_SURFACE },
  honey: { text: { dark: '#231d13', light: '#fdf0c8' }, find: { dark: '#18140d', light: '#fffaeb' } },
  leaf: { text: { dark: '#1b241d', light: '#ebf4e9' }, find: { dark: '#131915', light: '#f6faf5' } },
  classic: { text: { dark: '#212124', light: '#eff1f5' }, find: { dark: '#19191b', light: '#f8f9fb' } },
  aero: { text: { dark: '#0d2a42', light: '#eaf6fd' }, find: { dark: '#061827', light: '#f4fbff' } },
  channels: { text: { dark: '#232830', light: '#e4e7ec' }, find: { dark: '#15181d', light: '#eef0f3' } },
} as const satisfies Record<BaseTheme, unknown>;

function resolveLowPerf(mode: UserSettings['galaxy']['lowPerf']): boolean {
  return mode === 'server' ? !!useApp.getState?.()?.info?.galaxyLowPerf : mode === 'on';
}

/** The radius scale of the style sheet (8 px = its defaults) for another base radius (lg/xl capped at 28 px). */
export function radiusVars(radius: number): Record<string, string> {
  const r = (f: number, max?: number) => {
    const px = Math.round(radius * f);
    return `${max === undefined ? px : Math.min(px, max)}px`;
  };
  return { '--radius-xs': r(0.5), '--radius-sm': r(0.625), '--radius': r(1), '--radius-md': r(1), '--radius-lg': r(1.5, 28), '--radius-xl': r(2, 28), '--rs': String(Math.round((radius / 8) * 1000) / 1000) };
}

/**
 * "System" follows the OS live (R5-R15): a switch of light/dark there re-applies the settings, so colours,
 * `data-color-scheme` and the AI animations (honey ↔ leaves in Natur) change together, not only after a reload.
 */
if (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && !(window as { __vaultSchemeWatch?: boolean }).__vaultSchemeWatch) {
  // Once per page (a hot reload of this module must not add another).
  (window as { __vaultSchemeWatch?: boolean }).__vaultSchemeWatch = true;
  window.matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', () => {
    if (settingsNow().appearance.theme === 'system') applySettings();
  });
}

/** Applies appearance settings to the document: theme, CSS variables, classes and the user's CSS skins. */
export function applySettings(s: UserSettings = settingsNow()) {
  const root = document.documentElement;
  // Signed out (login, setup, invite): a returning visitor keeps their own cached colour, new ones see the server's.
  const st = useSettings.getState();
  const own = st.loaded || st.ownCache ? st.ownTheme : DEFAULT_OWN_THEME;
  const effectiveTheme = own.appTheme ? s.appearance.appTheme || 'space' : serverAppTheme;
  const a = {
    ...s.appearance,
    appTheme: effectiveTheme,
    accent: pickAccent(s.appearance.accent, st.loaded || st.ownCache, serverAccent),
  };
  if (a.theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', a.theme);
  const resolvedScheme =
    a.theme === 'system'
      ? typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark'
      : a.theme;
  root.setAttribute('data-color-scheme', resolvedScheme);
  root.setAttribute('data-app-theme', a.appTheme || 'space');
  if (resolveLowPerf(s.galaxy.lowPerf)) root.setAttribute('data-perf', '1');
  else root.removeAttribute('data-perf');
  // The AI animations of the theme (2.34, screens/ai/theme-figures.ts): honey, leaf, classic, or space.
  // A custom theme animates like the family it is based on (R5-R16).
  const baseFamily = baseThemeOf(a.appTheme, a.customTheme?.base);
  // Kanäle draws the Classic figures (lines and dots) in its own blue.
  root.setAttribute('data-ai-anim', baseFamily === 'channels' ? 'classic' : baseFamily);
  if (a.appTheme === 'aero') root.setAttribute('data-aero-glass', a.aeroGlass === 'strong' ? 'strong' : 'soft');
  else root.removeAttribute('data-aero-glass');
  const { text: TEXT_SURFACE, find: FIND_SURFACE } = THEME_SURFACES[baseFamily];

  // Declarative custom theme overrides (only when appTheme === 'custom' and valid palette exists).
  const customPal = a.appTheme === 'custom' && a.customTheme ? a.customTheme[resolvedScheme] : null;
  if (!a.accent && customPal?.accent) a.accent = customPal.accent;
  const radius = Math.max(0, Math.min(24, Math.round(a.cornerRadius ?? 8)));
  const customVars: Record<string, string | null> = customPal
    ? {
        '--bg': customPal.bg,
        '--bg-secondary': customPal.bgSecondary,
        '--bg-elevated': customPal.bgElevated,
        '--border': customPal.border,
        '--text': customPal.text,
        '--surface-canvas': customPal.bg,
        '--surface-sunken': customPal.bgSecondary,
        '--surface-elevated': customPal.bgElevated,
        '--surface-input': customPal.bgElevated,
      }
    : {
        '--bg': null,
        '--bg-secondary': null,
        '--bg-elevated': null,
        '--border': null,
        '--text': null,
        '--surface-canvas': null,
        '--surface-sunken': null,
        '--surface-elevated': null,
        '--surface-input': null,
      };
  const vars: Record<string, string | null> = {
    ...customVars,
    '--accent': a.accent || null,
    '--accent-strong': a.accent ? `color-mix(in srgb, ${a.accent} 82%, black)` : null,
    // Also for elements with their own theme (a space in Honey/Leaf): their theme block takes these first (2.34).
    '--user-accent': a.accent || null,
    '--user-accent-strong': a.accent ? `color-mix(in srgb, ${a.accent} 82%, black)` : null,
    // Readable text on the filled accent and the accent as text colour per theme (2.18.1, U-3); the CSS picks
    // `--accent-text-dark` / `--accent-text-light` for `--accent-text` in the theme blocks.
    '--accent-contrast': a.accent ? textOn(accentStrong(a.accent)) : null,
    '--accent-text-dark': a.accent ? readableOn(a.accent, customPal && resolvedScheme === 'dark' ? customPal.bgElevated : TEXT_SURFACE.dark) : null,
    '--accent-text-light': a.accent ? readableOn(a.accent, customPal && resolvedScheme === 'light' ? customPal.bgElevated : TEXT_SURFACE.light) : null,
    // Text on the current find place (accent 60 % over the page) per theme; the CSS picks it in `--find-current-text`.
    '--find-current-text-dark': a.accent ? findCurrentText(a.accent, FIND_SURFACE.dark) : null,
    '--find-current-text-light': a.accent ? findCurrentText(a.accent, FIND_SURFACE.light) : null,
    // The default radius leaves the style sheet (and skins setting :root { --radius … }) in charge.
    ...(radius === 8 ? Object.fromEntries(Object.keys(radiusVars(8)).map((k) => [k, null])) : radiusVars(radius)),
    '--font-ui': a.fontUi ? fontStack(a.fontUi, FONT_FALLBACK.ui) : null,
    '--font-text': a.fontText ? fontStack(a.fontText, FONT_FALLBACK.ui) : null,
    '--font-mono': a.fontMono ? fontStack(a.fontMono, FONT_FALLBACK.mono) : null,
    '--editor-font-size': `${a.textSize}px`,
    '--line-width': a.readableLineLength ? `${a.lineWidth}px` : 'none',
    '--ui-font-size': UI_SIZE[a.uiScale],
  };
  // An own accent tints the surfaces of Honey and Leaf too (styles.css, [data-accent='custom']).
  if (a.accent) root.setAttribute('data-accent', 'custom');
  else root.removeAttribute('data-accent');
  for (const [k, v] of Object.entries(vars)) {
    if (v === null) root.style.removeProperty(k);
    else root.style.setProperty(k, v);
  }
  if (typeof document !== 'undefined') {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]:not([media])') ?? document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) {
      const computedBg = typeof getComputedStyle === 'function' ? getComputedStyle(root).getPropertyValue('--bg-secondary').trim() : '';
      meta.content = computedBg || (resolvedScheme === 'light' ? '#f6f6f8' : '#17171c');
    }
  }
  root.classList.toggle('hide-inline-title', !a.inlineTitle);
  root.classList.toggle('hide-ribbon', !a.showRibbon);
  root.classList.toggle('reduce-motion', a.reduceMotion);
  root.classList.toggle('show-active-line', s.editor.activeLine);
  styleElement('user-skins').textContent = s.css.skins
    .filter((k) => k.enabled)
    .map((k) => `/* ${k.name.replace(/\*\//g, '')} */\n${k.css}`)
    .join('\n\n');
  applyVaultSnippets(vaultSnippets);
}

/** CSS snippets of the open vault (already sanitized by the server); [] removes them. */
export function applyVaultSnippets(snippets: { name: string; css: string }[]) {
  vaultSnippets = snippets;
  const on = settingsNow().css.vaultSnippets;
  // Each snippet on its own and only inside the note (S-231): see lib/snippet-scope.ts.
  styleElement('vault-snippets').textContent = on ? snippets.map((x) => `/* ${x.name.replace(/[^\w .-]/g, '')} */\n${scopeSnippetCss(x.css)}`).join('\n\n') : '';
}

export { USER_SETTINGS_DEFAULTS };
