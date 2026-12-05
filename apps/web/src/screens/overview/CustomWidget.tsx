import { useEffect, useMemo, useRef, useState } from 'react';
import { getLanguage, noteTitle, t, type RecentFileDTO, type VaultDTO, type WidgetConfig } from '@vault/shared';
import { api } from '../../lib/connection';
import { useApp } from '../../lib/store';
import { useSettings } from '../../lib/settings';
import { HOTKEY_EVENT, hotkeyNow, specKeys } from '../../lib/hotkeys';
import { formatDate } from '../../lib/date-format';
import { browserTimeZone, timeZone } from '../../lib/time';
import { fillPlaceholders, pickGreeting, weatherInfo } from './widget-logic';
import { openWidgetSettings, useCachedLoad, useWeather } from './Widgets';

/**
 * Custom widget: the user's HTML, CSS and JavaScript in a sandboxed frame. The frame is served by
 * the server with a CSP `sandbox` (opaque origin: no cookies, no storage, no access to this page or
 * the API session); the iframe adds its own sandbox attribute on top. Only the height comes back.
 */

const THEME_VARS = ['--accent', '--accent-contrast', '--text', '--text-muted', '--text-faint', '--bg', '--bg-secondary', '--bg-elevated', '--border', '--font-ui', '--font-mono', '--radius'];

function themeVars(): Record<string, string> {
  const cs = getComputedStyle(document.documentElement);
  return Object.fromEntries(THEME_VARS.map((v) => [v, cs.getPropertyValue(v).trim()]));
}

/** Variables offered to the widget: as {placeholders} in the HTML and as `vault.data` in JavaScript. */
export const CUSTOM_VARIABLES: [string, string][] = [
  ['name', 'Anzeigename'],
  ['vorname', 'Vorname'],
  ['username', 'Benutzername'],
  ['begruessung', 'Begrüßung (wie im Begrüßungs-Widget)'],
  ['datum', 'Datum'],
  ['uhrzeit', 'Uhrzeit'],
  ['wochentag', 'Wochentag'],
  ['wetter.temp', 'Temperatur'],
  ['wetter.text', 'Wetterlage'],
  ['wetter.ort', 'Ort des Wetters'],
  ['wetter.min', 'Tiefstwert heute'],
  ['wetter.max', 'Höchstwert heute'],
  ['vaults.anzahl', 'Anzahl deiner Vaults'],
  ['zuletzt.titel', 'Zuletzt bearbeitete Notiz'],
  ['zuletzt.vault', 'Vault der zuletzt bearbeiteten Notiz'],
  ['akzent', 'Akzentfarbe'],
  ['theme', 'light oder dark'],
  ['sprache', 'de oder en'],
  ['zeitzone', 'Zeitzone'],
];

function useNowMinute() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let id: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const wait = 60_000 - (Date.now() % 60_000) + 20;
      id = setTimeout(() => {
        if (!document.hidden) setNow(new Date());
        schedule();
      }, wait);
    };
    const onVis = () => {
      if (!document.hidden) setNow(new Date());
    };
    schedule();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearTimeout(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);
  return now;
}

/** Values of all variables (German names plus English aliases). */
export function useCustomVars(): Record<string, unknown> {
  const now = useNowMinute();
  const user = useApp((s) => s.user);
  const widgets = useSettings((s) => s.settings.home.widgets);
  const accent = useSettings((s) => s.settings.appearance.accent);
  const greetingCfg = widgets.find((w) => w.type === 'greeting')?.config as WidgetConfig<'greeting'> | undefined;
  const place = widgets.map((w) => w.config as Partial<WidgetConfig<'weather'>>).find((c) => c.lat != null && c.lon != null);
  const { data: weather } = useWeather(place?.lat ?? null, place?.lon ?? null, place?.unit ?? 'c');
  const { data: vaults } = useCachedLoad<VaultDTO[]>('vaults', () => api.vaults(), 5 * 60_000);
  const { data: recent } = useCachedLoad<RecentFileDTO[]>('recent:edited:1', () => api.recentFiles(1, 'edited').catch(() => []), 0);
  const ctx = { displayName: user?.displayName ?? '', username: user?.username ?? '', date: now };
  const firstName = ctx.displayName.trim().split(/\s+/)[0] ?? '';
  const greeting = greetingCfg ? fillPlaceholders(pickGreeting(now, greetingCfg).text, ctx) : '';
  const forced = document.documentElement.dataset.theme;
  const dark = forced ? forced === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  const w = weather
    ? {
        temp: Math.round(weather.current.temperature),
        text: weatherInfo(weather.current.code).label,
        ort: place?.place ?? '',
        place: place?.place ?? '',
        min: weather.daily[0] ? Math.round(weather.daily[0].min) : null,
        max: weather.daily[0] ? Math.round(weather.daily[0].max) : null,
      }
    : null;
  const last = recent?.[0];
  const r = last ? { titel: noteTitle(last.path), title: noteTitle(last.path), vault: last.vaultName, pfad: last.path, path: last.path } : null;
  const date = formatDate(now, t('D. MMMM YYYY'));
  const time = formatDate(now, 'HH:mm');
  const weekday = formatDate(now, 'dddd');
  const zone = timeZone() ?? browserTimeZone();
  return {
    name: ctx.displayName,
    vorname: firstName,
    firstname: firstName,
    username: ctx.username,
    begruessung: greeting,
    greeting,
    datum: date,
    date,
    uhrzeit: time,
    time,
    wochentag: weekday,
    weekday,
    wetter: w,
    weather: w,
    vaults: { anzahl: vaults?.length ?? null, count: vaults?.length ?? null },
    zuletzt: r,
    recent: r,
    akzent: accent || getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    accent: accent || getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    theme: dark ? 'dark' : 'light',
    sprache: getLanguage(),
    language: getLanguage(),
    zeitzone: zone,
    timezone: zone,
    now: now.toISOString(),
  };
}

/** App shortcuts the frame hands back to the page (the page cannot see keys typed inside the frame). */
const FORWARDED = ['home.search'];
const forwardedKeys = () =>
  FORWARDED.flatMap((id) => {
    const spec = hotkeyNow(id);
    return spec ? [{ id, ...specKeys(spec) }] : [];
  });

/** Height a frame reported last, per widget code: mounted again it starts there instead of 60 px (no jump below it). */
const lastHeights = new Map<string, number>();

/** The sandboxed frame; `code` changes restart it (new frame). */
export function SandboxFrame({ html, css, js, height, vars, title }: { html: string; css: string; js: string; height: 'auto' | number; vars: Record<string, unknown>; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const heightKey = `${title}\n${html}\n${css}\n${js}`;
  const [auto, setAutoState] = useState(() => lastHeights.get(heightKey) ?? 60);
  const setAuto = (h: number) => {
    if (lastHeights.size >= 50 && !lastHeights.has(heightKey)) {
      const oldest = lastHeights.keys().next().value;
      if (oldest !== undefined) lastHeights.delete(oldest);
    }
    lastHeights.set(heightKey, h);
    setAutoState(h);
  };
  const varsRef = useRef(vars);
  varsRef.current = vars;
  const code = useMemo(() => ({ html, css, js }), [html, css, js]);
  const [generation, setGeneration] = useState(0);
  // A new frame for new code: scripts of the old code must not keep running.
  useEffect(() => setGeneration((g) => g + 1), [code]);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const win = frame.current?.contentWindow;
      if (!win || e.source !== win || !e.data || typeof e.data !== 'object') return;
      if (e.data.type === 'vault-widget-ready') win.postMessage({ type: 'init', ...code, vars: varsRef.current, theme: themeVars(), keys: forwardedKeys() }, '*');
      else if (e.data.type === 'vault-widget-key' && FORWARDED.includes(e.data.id)) window.dispatchEvent(new CustomEvent(HOTKEY_EVENT, { detail: e.data.id }));
      else if (e.data.type === 'vault-widget-height' && typeof e.data.height === 'number') setAuto(Math.max(20, Math.min(800, Math.round(e.data.height))));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [code, generation]);
  useEffect(() => {
    frame.current?.contentWindow?.postMessage({ type: 'vars', vars, theme: themeVars() }, '*');
  }, [vars]);
  return (
    <iframe
      key={generation}
      ref={frame}
      className="custom-widget-frame"
      title={title}
      src={api.url('/widgets/sandbox')}
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      style={{ height: height === 'auto' ? auto : height }}
    />
  );
}

export function CustomWidget({ id, cfg }: { id: string; cfg: WidgetConfig<'custom'> }) {
  const vars = useCustomVars();
  // Stable identity while the values stay the same (no message storm on re-renders).
  const json = JSON.stringify(vars);
  const stable = useMemo(() => JSON.parse(json) as Record<string, unknown>, [json]);
  if (!cfg.html.trim() && !cfg.js.trim())
    return (
      <div className="widget-notice faint">
        <button className="link-btn" onClick={() => openWidgetSettings(id)}>
          {t('Eigenes Widget gestalten')}
        </button>
      </div>
    );
  return <SandboxFrame html={cfg.html} css={cfg.css} js={cfg.js} height={cfg.height} vars={stable} title={t('Eigenes Widget')} />;
}
