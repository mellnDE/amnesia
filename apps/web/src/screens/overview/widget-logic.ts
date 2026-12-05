import { getLanguage, SPECIAL_DAY_IDS, t, WIDGET_CONFIG_DEFAULTS, WIDGET_TYPES, type CourseSummaryDTO, type ModuleInfo, type ModuleWidgetInfo, type SpecialDayId, type VaultDTO, type Widget, type WidgetConfig, type WidgetSize, type WidgetType } from '@vault/shared';
import { formatDate } from '../../lib/date-format';
import { zonedParts, type ZonedParts } from '../../lib/time';

/** Pure helpers of the start page widgets (testable without React). */

export const WIDGET_LABELS: Record<WidgetType, string> = {
  greeting: 'Begrüßung',
  clock: 'Uhrzeit & Datum',
  weather: 'Wetter',
  text: 'Eigener Text',
  recent: 'Zuletzt geöffnet',
  continue: 'Weitermachen',
  note: 'Notiz anzeigen',
  spacer: 'Abstand',
  custom: 'Eigenes Widget',
  review: 'Tagesrückblick',
  aiApp: 'App aus „Meine Apps“',
  module: 'Modul-Widget',
  course: 'Kurs',
  vaults: 'Vaults',
  aiQuick: 'Ask AI Schnellstart',
  bookmarks: 'Lesezeichen',
};

export const SIZE_LABELS = { small: 'Schmal', medium: 'Mittel', large: 'Breit' } as const;

export type GreetingPhase = 'morning' | 'day' | 'evening' | 'night';
export const PHASE_LABELS: Record<GreetingPhase, string> = { morning: 'Morgen', day: 'Tag', evening: 'Abend', night: 'Nacht' };

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/**
 * Phase of the day for the greeting. Each phase starts at its time and lasts until the next start
 * (in order of time, wrapping over midnight), so the user may set the times freely.
 */
export function greetingPhase(date: Date, cfg: WidgetConfig<'greeting'>): GreetingPhase {
  const z = zonedParts(date);
  const now = z.hour * 60 + z.minute;
  const starts = (['morning', 'day', 'evening', 'night'] as const).map((p) => ({ p, at: minutes(cfg[`${p}From`]) })).sort((a, b) => a.at - b.at);
  let current = starts[starts.length - 1].p; // before the first start: the last phase of the previous day
  for (const s of starts) if (now >= s.at) current = s.p;
  return current;
}

export interface PlaceholderContext {
  displayName: string;
  username: string;
  date: Date;
}

/** {name}, {vorname}, {username}, {datum}, {uhrzeit}, {wochentag} (also English: firstname, date, time, weekday); unknown placeholders stay as typed. */
export function fillPlaceholders(text: string, ctx: PlaceholderContext): string {
  const firstName = ctx.displayName.trim().split(/\s+/)[0] ?? ctx.displayName;
  const date = formatDate(ctx.date, t('D. MMMM YYYY'));
  const time = formatDate(ctx.date, 'HH:mm');
  const weekday = formatDate(ctx.date, 'dddd');
  const values: Record<string, string> = {
    name: ctx.displayName,
    vorname: firstName,
    firstname: firstName,
    username: ctx.username,
    datum: date,
    date,
    uhrzeit: time,
    time,
    wochentag: weekday,
    weekday,
  };
  return text.replace(/\{(\w+)\}/g, (m, key: string) => values[key.toLowerCase()] ?? m);
}

export const placeholderHelp = () => t('{name}, {vorname}, {username}, {datum}, {uhrzeit}, {wochentag}');

/* ---------------- special days and rotating greetings ---------------- */

/** Easter Sunday (Gregorian calendar, anonymous algorithm after Gauß / Meeus). */
export function easterSunday(year: number): { month: number; day: number } {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

export const SPECIAL_DAY_LABELS: Record<SpecialDayId, string> = {
  birthday: 'Geburtstag',
  newyear: 'Neujahr',
  easter: 'Ostern',
  halloween: 'Halloween',
  christmas: 'Weihnachten',
  newyeareve: 'Silvester',
};

/** Default texts of the built-in days (German; shown translated). */
export const SPECIAL_DAY_TEXTS: Record<SpecialDayId, string> = {
  birthday: 'Alles Gute, {name}!',
  newyear: 'Frohes neues Jahr, {name}!',
  easter: 'Frohe Ostern, {name}',
  halloween: 'Süßes oder Saures, {name}!',
  christmas: 'Frohe Weihnachten, {name}',
  newyeareve: 'Guten Rutsch, {name}!',
};

export const SPECIAL_DAY_ICON: Record<SpecialDayId, string> = {
  birthday: 'cake',
  newyear: 'party',
  easter: 'egg',
  halloween: 'ghost',
  christmas: 'tree',
  newyeareve: 'party',
};

const md = (month: number, day: number) => `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

function builtinDayMatches(id: SpecialDayId, p: ZonedParts, birthday: string): boolean {
  const today = md(p.month, p.day);
  switch (id) {
    case 'birthday':
      return !!birthday && birthday === today;
    case 'newyear':
      return today === '01-01';
    case 'easter': {
      const e = easterSunday(p.year);
      const sunday = new Date(Date.UTC(p.year, e.month - 1, e.day));
      const monday = new Date(sunday.getTime() + 86_400_000);
      return today === md(e.month, e.day) || today === md(monday.getUTCMonth() + 1, monday.getUTCDate());
    }
    case 'halloween':
      return today === '10-31';
    case 'christmas':
      return today === '12-24' || today === '12-25' || today === '12-26';
    case 'newyeareve':
      return today === '12-31';
  }
}

export interface SpecialGreeting {
  id: string;
  text: string;
  icon: string;
}

/** Text of a built-in day: the user's text, else the default (translated). */
export const specialDayText = (id: SpecialDayId, cfg: WidgetConfig<'greeting'>) => cfg.days[id]?.text || t(SPECIAL_DAY_TEXTS[id]);

/** Greeting of a special day today, or null. Birthday wins over own days, own days over holidays. */
export function specialDay(date: Date, cfg: WidgetConfig<'greeting'>): SpecialGreeting | null {
  if (!cfg.specialDays) return null;
  const p = zonedParts(date);
  const on = (id: SpecialDayId) => cfg.days[id]?.enabled !== false;
  if (on('birthday') && builtinDayMatches('birthday', p, cfg.birthday)) return { id: 'birthday', text: specialDayText('birthday', cfg), icon: SPECIAL_DAY_ICON.birthday };
  const own = cfg.customDays.find((d) => d.date === md(p.month, p.day) && d.text.trim());
  if (own) return { id: own.id, text: own.text, icon: own.icon };
  for (const id of SPECIAL_DAY_IDS) {
    if (id !== 'birthday' && on(id) && builtinDayMatches(id, p, cfg.birthday)) return { id, text: specialDayText(id, cfg), icon: SPECIAL_DAY_ICON[id] };
  }
  return null;
}

/** Built-in playful greetings per time of day (German keys, translated). */
const POOL: Record<GreetingPhase, string[]> = {
  morning: ['Na, schon Kaffee gehabt, {name}?', 'Frisch ans Werk, {name}', 'Morgen, {name}! Der Tag gehört dir.', 'Früher Vogel, {name}?'],
  day: ['Schön, dass du da bist, {name}', 'Hallo {name}, was steht an?', 'Mahlzeit, {name}!', 'Zeit für gute Ideen, {name}'],
  evening: ['Feierabend in Sicht, {name}?', 'Noch ein paar Gedanken festhalten, {name}?', 'Schönen Abend, {name}'],
  night: ['Noch wach, {name}?', 'Nachtschicht, {name}?', 'Die besten Ideen kommen nachts, {name}', 'Leise schreiben, {name} – alle schlafen'],
};

/** Weekday greetings (0 = Sunday), mixed in outside the night. */
const WEEKDAY_POOL: Record<number, string[]> = {
  0: ['Sonntagsgedanken, {name}?', 'Schönen Sonntag, {name}'],
  1: ['Montag. Wir schaffen das, {name}.', 'Neue Woche, neue Notizen, {name}'],
  3: ['Bergfest, {name}!'],
  5: ['Fast Wochenende, {name}', 'Freitag! Endspurt, {name}'],
  6: ['Schönes Wochenende, {name}'],
};

export const builtinGreetings = (phase: GreetingPhase, weekday: number): string[] => [...POOL[phase], ...(phase === 'night' ? [] : (WEEKDAY_POOL[weekday] ?? []))];

/** Lines of a phase text (one variant per line); the stock German text is shown translated. */
export function phaseVariants(cfg: WidgetConfig<'greeting'>, phase: GreetingPhase): string[] {
  const lines = cfg[phase]
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const stock = WIDGET_CONFIG_DEFAULTS.greeting[phase];
  return lines.map((l) => (l === stock ? t(stock) : l));
}

/** One random number per page load: the greeting stays the same while the page is open. */
const PAGE_SEED = Math.floor(Math.random() * 1_000_000);

export interface PickedGreeting {
  text: string;
  phase: GreetingPhase;
  /** Icon of a special day (otherwise the phase icon is used). */
  special: SpecialGreeting | null;
}

/** The greeting to show now: special day, else one variant (rotating) or the first line. */
export function pickGreeting(date: Date, cfg: WidgetConfig<'greeting'>, seed = PAGE_SEED): PickedGreeting {
  const phase = greetingPhase(date, cfg);
  const special = specialDay(date, cfg);
  if (special) return { text: special.text, phase, special };
  const own = phaseVariants(cfg, phase);
  if (!cfg.rotate) return { text: own[0] ?? '', phase, special: null };
  // Built-in phrases only join the stock text: own texts of the user are not diluted.
  const stock = cfg[phase].trim() === WIDGET_CONFIG_DEFAULTS.greeting[phase];
  const pool = [...own, ...(cfg.builtinPool && stock ? builtinGreetings(phase, zonedParts(date).weekday).map((g) => t(g)) : [])];
  const idx = (seed + ['morning', 'day', 'evening', 'night'].indexOf(phase)) % Math.max(pool.length, 1);
  return { text: pool[idx] ?? '', phase, special: null };
}

/* ---------------- rotation ---------------- */

/** Grid columns (of 12) per widget size. */
export const SIZE_SPAN: Record<WidgetSize, number> = { small: 4, medium: 6, large: 12 };

/** One slide of a cell: a single widget or a group of widgets shown side by side. */
export type WidgetSlide = Widget[];
/** One grid cell: one slide, or several slides that rotate. */
export type WidgetCell = WidgetSlide[];

/**
 * Display cells of the widget grid. A widget with `groupWithPrev` joins the group (slide) of the one before it;
 * one with `stackWithPrev` becomes another slide of the previous cell and rotates with it. With `all`, every
 * slide lands in one rotating cell (groups stay together).
 */
export function buildCells(widgets: Widget[], all: boolean): WidgetCell[] {
  const cells: WidgetCell[] = [];
  for (const w of widgets) {
    const cell = cells[cells.length - 1];
    if (w.groupWithPrev && cell) cell[cell.length - 1].push(w);
    else if ((w.stackWithPrev || all) && cell) cell.push([w]);
    else cells.push([[w]]);
  }
  return cells;
}

/** Columns a slide takes: the widths of its widgets added up (at most a full row). */
export function slideSpan(slide: WidgetSlide): number {
  return Math.min(12, slide.reduce((n, w) => n + SIZE_SPAN[w.size], 0));
}

/** Columns a cell takes: the widest slide; a rotation of all widgets always spans the row. */
export function cellSpan(cell: WidgetCell, all = false): number {
  return all ? 12 : Math.max(...cell.map(slideSpan));
}

export type WeatherKind = 'clear' | 'partly' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'snow' | 'showers' | 'thunder';

/** WMO weather code (Open-Meteo) → kind and description (current language). */
export function weatherInfo(code: number): { kind: WeatherKind; label: string } {
  if (code === 0) return { kind: 'clear', label: t('Klar') };
  if (code === 1) return { kind: 'partly', label: t('Überwiegend klar') };
  if (code === 2) return { kind: 'partly', label: t('Teilweise bewölkt') };
  if (code === 3) return { kind: 'cloudy', label: t('Bedeckt') };
  if (code === 45 || code === 48) return { kind: 'fog', label: t('Nebel') };
  if (code >= 51 && code <= 57) return { kind: 'drizzle', label: t('Nieselregen') };
  if (code >= 61 && code <= 67) return { kind: 'rain', label: code >= 66 ? t('Gefrierender Regen') : t('Regen') };
  if (code >= 71 && code <= 77) return { kind: 'snow', label: t('Schnee') };
  if (code >= 80 && code <= 82) return { kind: 'showers', label: t('Regenschauer') };
  if (code === 85 || code === 86) return { kind: 'snow', label: t('Schneeschauer') };
  if (code >= 95) return { kind: 'thunder', label: t('Gewitter') };
  return { kind: 'cloudy', label: t('Bewölkt') };
}

const randomId = () => Math.random().toString(36).slice(2, 10);

export function newWidget(type: WidgetType, existing: Widget[]): Widget {
  let id: string = type;
  while (existing.some((w) => w.id === id)) id = `${type}-${randomId()}`;
  const size = type === 'greeting' || type === 'note' || type === 'spacer' || type === 'custom' || type === 'review' || type === 'aiApp' || type === 'vaults' ? 'large' : 'medium';
  return { id, type, enabled: true, size, stackWithPrev: false, groupWithPrev: false, config: structuredClone(WIDGET_CONFIG_DEFAULTS[type]) } as Widget;
}

/** Moves the widget `id` in front of `beforeId` (null = to the end). */
export function moveWidget(list: Widget[], id: string, beforeId: string | null): Widget[] {
  const w = list.find((x) => x.id === id);
  if (!w || id === beforeId) return list;
  const rest = list.filter((x) => x.id !== id);
  const at = beforeId === null ? rest.length : rest.findIndex((x) => x.id === beforeId);
  rest.splice(at < 0 ? rest.length : at, 0, w);
  return rest;
}

/**
 * The widgets one may add: the daily review only with Ask AI (2.19, K6; the same in both menus, B-8 of 2.19.1), the
 * course widget only with courses (2.32). An app of "Meine Apps" (2.20) comes from the gallery ("Auf die Startseite"),
 * never from these menus.
 */
export const addableWidgetTypes = (ai: boolean, courses = true): WidgetType[] =>
  WIDGET_TYPES.filter((type) => type !== 'aiApp' && (type !== 'review' || ai) && (type !== 'aiQuick' || ai) && (type !== 'course' || courses));

/** The start page widgets with a widget for the app `appId` added at the end (null: it is there already). */
export function withAiAppWidget(widgets: Widget[], appId: string): Widget[] | null {
  if (widgets.some((w) => w.type === 'aiApp' && (w.config as WidgetConfig<'aiApp'>).appId === appId)) return null;
  const w = newWidget('aiApp', widgets) as Widget<'aiApp'>;
  return [...widgets, { ...w, size: 'large', config: { appId } } as Widget];
}

/** The course of the widget: the chosen one, else the begun and unfinished one opened last, else the first begun. */
export function pickCourse(courses: CourseSummaryDTO[], vaults: Pick<VaultDTO, 'id' | 'lastOpenedAt'>[], courseId: string): CourseSummaryDTO | null {
  if (courseId) return courses.find((c) => c.vaultId === courseId) ?? null;
  const opened = new Map(vaults.map((v) => [v.id, v.lastOpenedAt ?? '']));
  const begun = courses.filter((c) => c.done > 0 && c.done < c.lessons);
  const pool = begun.length ? begun : courses.filter((c) => c.done > 0);
  return [...pool].sort((a, b) => (opened.get(b.vaultId) ?? '').localeCompare(opened.get(a.vaultId) ?? ''))[0] ?? courses[0] ?? null;
}

/* ---------------- 2.37: module start widgets ---------------- */

export interface ModuleWidgetOption {
  moduleId: string;
  moduleName: string;
  widget: ModuleWidgetInfo;
  label: string;
}

/** Visible installed modules' declared start-page widgets, localized. */
export function moduleWidgetOptions(modules: readonly ModuleInfo[] | null | undefined, lang = getLanguage()): ModuleWidgetOption[] {
  if (!modules?.length) return [];
  const out: ModuleWidgetOption[] = [];
  for (const m of modules) {
    if (m.builtin || !m.widgets?.length) continue;
    const moduleName = m.i18n?.[lang]?.name ?? m.name;
    for (const w of m.widgets) {
      const title = w.i18n?.[lang]?.title ?? w.title;
      out.push({ moduleId: m.id, moduleName, widget: w, label: `${moduleName}: ${title}` });
    }
  }
  return out;
}

/** Resolves a configured module widget against the user's currently visible module list. */
export function findModuleWidget(modules: readonly ModuleInfo[] | null | undefined, moduleId: string, widgetId: string): { module: ModuleInfo; widget: ModuleWidgetInfo } | null {
  if (!modules?.length || !moduleId || !widgetId) return null;
  const mod = modules.find((m) => !m.builtin && m.id === moduleId);
  if (!mod?.widgets?.length) return null;
  const widget = mod.widgets.find((w) => w.id === widgetId);
  return widget ? { module: mod, widget } : null;
}

/** Clamps a configured height into the widget manifest's minHeight..maxHeight bounds. */
export function clampModuleWidgetHeight(height: number | undefined, widget: Pick<ModuleWidgetInfo, 'defaultHeight' | 'minHeight' | 'maxHeight'>): number {
  const raw = typeof height === 'number' && Number.isFinite(height) ? Math.round(height) : widget.defaultHeight;
  return Math.min(widget.maxHeight, Math.max(widget.minHeight, raw));
}

/** Creates a new module widget entry with its manifest defaults. */
export function newModuleWidget(opt: ModuleWidgetOption, existing: Widget[]): Widget<'module'> {
  const base = newWidget('module', existing) as Widget<'module'>;
  return {
    ...base,
    config: { moduleId: opt.moduleId, widgetId: opt.widget.id, height: opt.widget.defaultHeight },
  };
}

/** Display label of a widget (resolves module widget titles when available). */
export function moduleWidgetLabel(w: Widget, modules: readonly ModuleInfo[] | null | undefined, lang = getLanguage()): string {
  if (w.type === 'module') {
    const cfg = w.config as WidgetConfig<'module'>;
    const found = findModuleWidget(modules, cfg.moduleId, cfg.widgetId);
    if (found) {
      const modName = found.module.i18n?.[lang]?.name ?? found.module.name;
      const title = found.widget.i18n?.[lang]?.title ?? found.widget.title;
      return `${modName}: ${title}`;
    }
  }
  return t(WIDGET_LABELS[w.type]);
}

