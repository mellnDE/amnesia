import { z } from 'zod';
import { AI_EFFORTS, type AiEffort } from './ai-effort.js';
import { NOTIFICATION_SETTINGS_DEFAULTS, notificationSettingsShape } from './notifications.js';
import {
  APP_THEMES,
  BASE_THEMES,
  customThemeConfigSchema,
  isSafeKey,
  type AppTheme,
  type BaseTheme,
  type CustomThemeConfig,
} from './theme-sanitize.js';

/**
 * Personal interface settings ("Einstellungen"): stored per account on the server, so they follow the
 * user to every device and vault. Unlike the account settings they only affect the interface.
 * Every field falls back to its default when missing or invalid.
 */

export const OWN_APP_THEMES = APP_THEMES;

/**
 * Migrates legacy `appTheme: 'nature'` inside an appearance object: dark → `'leaf'`, anything else
 * (explicit `'light'`, `'system'`, or isolated PATCH without `theme`) → `'honey'`.
 */
export function migrateLegacyNatureAppearance(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const r = raw as Record<string, unknown>;
  if (r.appTheme !== 'nature') return raw;
  return { ...r, appTheme: r.theme === 'dark' ? 'leaf' : 'honey' };
}

const migrateLegacySpaceTheme = (v: unknown) => (v === 'nature' ? 'honey' : v);

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Farbe als #RRGGBB');
const fontName = z.string().trim().max(200).regex(/^[^;{}<>]*$/, 'Ungültige Schriftart');

const appearanceShape = {
  theme: z.enum(['system', 'light', 'dark']),
  /** Accent colour (#RRGGBB); empty = theme default. */
  accent: z.union([hex, z.literal('')]),
  fontUi: fontName,
  fontText: fontName,
  fontMono: fontName,
  /** Text size of notes in px. */
  textSize: z.number().int().min(12).max(28),
  /** Interface density. */
  uiScale: z.enum(['compact', 'normal', 'large']),
  readableLineLength: z.boolean(),
  /** Maximum line width in px (readableLineLength). */
  lineWidth: z.number().int().min(480).max(1600),
  /** Note title above the text (inline title). */
  inlineTitle: z.boolean(),
  showRibbon: z.boolean(),
  reduceMotion: z.boolean(),
  /** 2.29 (L-3): XP, streak and badges in courses and on the practice page. */
  courseGame: z.boolean(),
  /** 2.33: Visual theme family (independent of dark/light polarity). */
  appTheme: z.enum(APP_THEMES),
  /** 2.33: Structured custom theme configuration (declarative tokens, WCAG validated). */
  customTheme: customThemeConfigSchema.nullable(),
  /** 2.33: Base corner radius in px (0..24; presets: sharp=0, subtle=4, rounded=8, pill=16). */
  cornerRadius: z.number().int().min(0).max(24),
  /** 2.33: The 48px AppTopbar also in the vault, Ask AI and a course (off: only on the overview pages). */
  showShellInWorkspace: z.boolean(),
  /** 2.34: How the spaces show in the top bar: their name, their symbol (name as tooltip) or both. */
  spaceTabs: z.enum(['name', 'icon', 'both']),
  /** 2.35: Glass of the Aero theme: 'soft' (calm, ~55 % white) or 'strong' (more sky shines through). */
  aeroGlass: z.enum(['soft', 'strong']),
};

const skinSchema = z.object({
  id: z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().trim().min(1).max(60),
  css: z.string().max(65_536),
  enabled: z.boolean(),
});
export type CssSkin = z.infer<typeof skinSchema>;

const cssShape = {
  skins: z.array(skinSchema).max(20),
  /** Apply the CSS snippets of vaults (.vault/snippets). */
  vaultSnippets: z.boolean(),
};

const editorShape = {
  /** View of newly opened notes (the vault's reading mode default takes precedence). */
  defaultView: z.enum(['edit', 'read']),
  /** Live preview (rendered while editing) or plain Markdown source. */
  mode: z.enum(['live', 'source']),
  /** Properties (frontmatter) in the document. */
  properties: z.enum(['visible', 'hidden', 'source']),
  lineNumbers: z.boolean(),
  /** Fold headings and indented blocks. */
  folding: z.boolean(),
  activeLine: z.boolean(),
  spellcheck: z.boolean(),
  closeBrackets: z.boolean(),
  /** Typing *, _, ~, =, ` with a selection wraps it. */
  pairMarkdown: z.boolean(),
  /** Continue lists, tasks and quotes on Enter. */
  smartLists: z.boolean(),
  /** Pasted HTML (web pages) becomes Markdown; off = plain text (2.18.3, Q-169, like Obsidian). */
  pasteHtmlToMarkdown: z.boolean(),
  indentWithTabs: z.boolean(),
  tabSize: z.union([z.literal(2), z.literal(4)]),
  selectionToolbar: z.boolean(),
  /** Ask AI on a selection: translate, rephrase, fix … (2.15.0). */
  aiActions: z.boolean(),
  /** Page preview: hovering a link shows the note (reading view; editor with Ctrl/Cmd; touch: long press), 2.19. */
  pagePreview: z.boolean(),
  /** A web link alone on a line as a card (2.24; editor, reading view, AI answers). */
  linkPreviews: z.boolean(),
  /** YouTube videos of link cards play in the note (youtube-nocookie.com); off = a click opens the video (2.24). */
  playVideos: z.boolean(),
  /** Writing suggestions of the AI after a pause in typing (2.19, K9; off by default, the admin must allow them). */
  ghostText: z.boolean(),
  /** Pause before a suggestion (ms). */
  ghostDelay: z.union([z.literal(300), z.literal(600), z.literal(1000)]),
  /** Consent to send to a model that is not local: the recipient's key (`ghostText.consentKey`); '' = none (B-19, M1). */
  ghostCloudConsent: z.string().max(128),
  vim: z.boolean(),
};

const filesShape = {
  confirmDelete: z.boolean(),
};

const overviewShape = {
  /** Standard search: always shown in the page (otherwise opened by shortcut or magnifier). */
  alwaysShowSearch: z.boolean(),
  /** Typing on the start page (outside of fields) opens its search with the typed text. */
  typeToSearch: z.boolean(),
  /** Search of the start page: in the page ("standard") or as an overlay ("spotlight"). */
  searchMode: z.enum(['standard', 'spotlight']),
  /** Legacy (2.2.0): top | center | bottom. Only read to derive `searchMode` and `spotlight`. */
  searchPosition: z.enum(['top', 'center', 'bottom']),
  /** After login: the vault overview or the last opened vault. */
  startPage: z.enum(['overview', 'lastVault']),
};

const spotlightShape = {
  /** Overlay at the top (upper third) or at the bottom of the window. */
  position: z.enum(['top', 'bottom']),
  /** Position bottom: permanent bar on the start page. */
  dockOnHome: z.boolean(),
  /** Spotlight also searches the user's own Ask AI chats. */
  searchChats: z.boolean(),
};

const aiShape = {
  /** Preferred model ('' = the server's default). */
  defaultModel: z.string().max(64),
  /** Personal instructions ("Über mich"), added to every chat. */
  systemPrompt: z.string().max(5000),
  temperature: z.number().min(0).max(2).nullable(),
  maxTokens: z.number().int().min(1).max(1_000_000).nullable(),
  /** Enter sends (Shift+Enter = new line); off: Mod+Enter sends. */
  enterSends: z.boolean(),
  wide: z.boolean(),
  /** Status while answering: Claude Code style ("Grübelt …") when on, a shimmering "Denke nach …" when off. */
  statusMessages: z.boolean(),
  greeting: z.boolean(),
  autoTitle: z.boolean(),
  /** Enter in Spotlight and the start page search asks the AI (instead of opening the first result). */
  spotlightEnter: z.boolean(),
  /** "Ask AI" is offered in the start page search and in Spotlight. */
  inSearch: z.boolean(),
  /** Web search is switched on for new questions. */
  webSearch: z.boolean(),
  /** Models that can think do so (switchable per question). */
  think: z.boolean(),
  /** How hard they think by default (the slider in the input field changes it per question). */
  effort: z.enum(AI_EFFORTS),
  /** Thoughts are shown expanded. */
  showReasoning: z.boolean(),
  /** The AI uses what it knows about the user (memory). */
  memory: z.boolean(),
  /** The AI saves new facts about the user from chats on its own. */
  memoryAuto: z.boolean(),
  /** Suggested follow-up questions under the last answer. */
  followUps: z.boolean(),
  /** Skills switched off by the user (ids; 2.14). */
  skillsOff: z.array(z.string().max(64)).max(500),
  /** The model may load active skills on its own when they fit (not only with /name). */
  skillsAuto: z.boolean(),
  /** The model may run code in the sandbox (default of the switch in the input; 2.14.0 follow-up). */
  toolsCode: z.boolean(),
  /** The model may search and read the user's notes (default of the switch in the input). */
  toolsVault: z.boolean(),
  /** "Vault-Wissen" (2.19, K2): search the vaults before each answer – in the AI mode and in a vault's AI panel. */
  vaultKnowledge: z.boolean(),
  vaultKnowledgePanel: z.boolean(),
  /** Chat models may make pictures (default of the switch in the input; 2.17.0). */
  toolsImages: z.boolean(),
  /** Interactive views and questions in answers (2.20; default of the switch in the input). */
  toolsUi: z.boolean(),
  /** Mini apps with code in a sandbox (2.20; default of the switch in the input). */
  toolsApps: z.boolean(),
  /** Mini apps may ask the AI after the consent per app (2.20, `vault.ai.ask`). */
  toolsAppsAi: z.boolean(),
  /** The model may search and read the file library "Dateien" (2.24; default of the switch in the input). */
  toolsFiles: z.boolean(),
  /** Image model of the editor and the image tool ('' = the server's default). */
  imageModel: z.string().max(64),
  /** Default aspect ratio of new pictures. */
  imageAspect: z.string().max(10),
  /** The page "Dateien" (2.23): tiles or a list. */
  libraryView: z.enum(['grid', 'list']),
  /** 2.32 (D): the folders of "Dateien" as tiles above the files or as a tree beside them (phones: always tiles). */
  libraryFolders: z.enum(['tiles', 'tree']),
  /** Live voice mode (2.18 beta): captions under the galaxy, "mhm" in pauses, the tone shown, the voice, the camera. */
  liveCaptions: z.boolean(),
  liveBackchannels: z.boolean(),
  liveTone: z.boolean(),
  liveVoice: z.string().max(100),
  liveCamera: z.enum(['user', 'environment']),
  /** Enter while an answer runs (2.22): queue the message (sent when it ends) or interrupt the answer with it. */
  enterWhileBusy: z.enum(['queue', 'interrupt']),
  /** Turns a goal (/goal) may take by default (capped by the admin). */
  goalTurns: z.number().int().min(1).max(100),
  /** 2.32 (F): rounds (model calls) one helper may take per call, within the admin's tool limit. */
  helperTurns: z.number().int().min(1).max(20),
  /** 2.32 (F-18): the card shown on a helper's name (in a question, its step, the @ menu) – full, compact or none. */
  helperCard: z.enum(['full', 'compact', 'off']),
  /** 2.28 (B2): the tools last allowed beforehand in the goal's start dialog (`source:key`), offered again. */
  goalTools: z.array(z.string().max(500)).max(200),
  /** The model of spoken conversations ('' = the admin's default, else the chat's; beta.3). */
  liveModel: z.string().max(64),
  /** beta.3: the admin's router may answer simple questions. Replaced by liveRouterModel (false became 'off'). */
  liveRouter: z.boolean(),
  /** The fast model of spoken conversations (beta.4): '' = the admin's router, 'off' = none, else a model id. */
  liveRouterModel: z.string().max(64),
  /** The fast model does single tool steps itself (beta.5): '' = as the admin set it, 'on', 'off'. Ignored since 2.18.1 (R-7). */
  liveFastTools: z.enum(['', 'on', 'off']),
  /** How long a pause ends my turn (beta.5): '' = as the admin set it. */
  liveEndPause: z.enum(['', 'short', 'normal', 'long']),
  /** Reading answers and notes aloud (2.19, K8): the voice of the live mode (if set up) or the browser's, and its speed. */
  readAloud: z.enum(['live', 'browser']),
  readAloudRate: z.number().min(0.5).max(2),
};

const galaxyShape = {
  /** Form of the galaxies ('server' = the server's default). */
  shape: z.enum(['server', 'spiral', 'barred', 'irregular', 'elliptical', 'ring']),
  /** Low performance mode ('server' = the server's default). */
  lowPerf: z.enum(['server', 'on', 'off']),
  /** 2.30 (B): courses as stars of the vault graph (off: notes only, the user's choice). */
  showCourses: z.boolean(),
};

/** 2.33: Configurable target for App start and clicking "Zur Startseite" across all modules. */
export const navTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('home') }).strict(),
  z.object({ kind: z.literal('space'), spaceId: z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/) }).strict(),
  z.object({ kind: z.literal('lastVault') }).strict(),
  z.object({ kind: z.literal('ai') }).strict(),
  z.object({ kind: z.literal('learn') }).strict(),
  /** 2.35 M1: a module from the register (built-in or, from 2.36, installed); unknown ids fall back to home. */
  z.object({ kind: z.literal('module'), id: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/) }).strict(),
]);
export type NavTarget = z.infer<typeof navTargetSchema>;

const navigationShape = {
  /** Target right after login / app start. */
  startTarget: navTargetSchema,
  /** Target when clicking Home / "Zur Startseite" in any module. */
  homeTarget: navTargetSchema,
  /** When true, clicking Home uses startTarget. */
  homeMatchesStart: z.boolean(),
  /** 2.36 A4: modules this user keeps out of the area pill (still reachable by address and as start target). */
  modulesHidden: z.array(z.string().regex(/^[a-z][a-z0-9-]{1,39}$/)).max(50),
  /** 2.36 A4: the user's order of the pill entries (ids not listed follow in manifest order). */
  modulesOrder: z.array(z.string().regex(/^[a-z][a-z0-9-]{1,39}$/)).max(50),
};

const wordStatsShape = {
  statusBar: z.enum(['time', 'words', 'chars', 'off']),
  wordsPerMinute: z.number().int().min(50).max(1000),
  /** Vault statistics in the right sidebar. */
  vaultPanel: z.boolean(),
  countCode: z.boolean(),
  countFrontmatter: z.boolean(),
};

/* ---------------- start page widgets ---------------- */

const localeShape = {
  /** Interface language; auto = browser language. */
  language: z.enum(['auto', 'de', 'en']),
  /** IANA time zone for clocks, greetings and dates; auto = browser. */
  timeZone: z.string().max(64).refine((tz) => tz === 'auto' || isTimeZone(tz), 'Unbekannte Zeitzone'),
};

function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Uhrzeit als HH:MM');
const widgetText = z.string().max(200);
/** Greeting text per phase: one variant per line. */
const phaseText = z.string().max(2000);
const monthDay = z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Datum als MM-TT');

/** Built-in special days of the greeting. */
export const SPECIAL_DAY_IDS = ['birthday', 'newyear', 'easter', 'halloween', 'christmas', 'newyeareve'] as const;
export type SpecialDayId = (typeof SPECIAL_DAY_IDS)[number];
export const SPECIAL_DAY_ICONS = ['cake', 'gift', 'tree', 'egg', 'ghost', 'party', 'heart', 'star', 'sun', 'flower'] as const;

const specialDaySchema = z.object({ enabled: z.boolean(), text: widgetText });
const customDaySchema = z.object({
  id: z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/),
  date: monthDay,
  text: widgetText,
  /** One of SPECIAL_DAY_ICONS or any icon of the icon picker (as for vaults). */
  icon: z.string().max(60).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
});
export type CustomDay = z.infer<typeof customDaySchema>;

const customCode = { html: z.string().max(20_000), css: z.string().max(20_000), js: z.string().max(20_000) };
const presetSchema = z.object({ id: z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/), name: z.string().trim().min(1).max(60), ...customCode });
export type CustomPreset = z.infer<typeof presetSchema>;

const placeShape = {
  place: z.string().max(160),
  lat: z.number().min(-90).max(90).nullable(),
  lon: z.number().min(-180).max(180).nullable(),
  unit: z.enum(['c', 'f']),
};

/** Configuration shape per widget type. */
export const WIDGET_CONFIG_SHAPES = {
  /** Greeting by time of day; the phases start at the given times. */
  greeting: {
    morning: phaseText,
    day: phaseText,
    evening: phaseText,
    night: phaseText,
    morningFrom: time,
    dayFrom: time,
    eveningFrom: time,
    nightFrom: time,
    /** Icon for the time of day in front of the greeting. */
    icon: z.boolean(),
    /** Small info line below: time, date, weather. */
    showTime: z.boolean(),
    showDate: z.boolean(),
    dateFormat: z.string().max(60),
    showWeather: z.boolean(),
    ...placeShape,
    /** Pick one of several variants (lines) per visit instead of always the first. */
    rotate: z.boolean(),
    /** Mix in the built-in (playful) greetings per time of day and weekday. */
    builtinPool: z.boolean(),
    /** Greetings for special days (holidays, birthday, own days). */
    specialDays: z.boolean(),
    days: z.partialRecord(z.enum(SPECIAL_DAY_IDS), specialDaySchema.partial()),
    /** Birthday as MM-DD, empty = none. */
    birthday: z.union([monthDay, z.literal('')]),
    customDays: z.array(customDaySchema).max(50),
  },
  clock: { showTime: z.boolean(), seconds: z.boolean(), showDate: z.boolean(), dateFormat: z.string().max(60) },
  weather: { ...placeShape, forecast: z.boolean() },
  /** Free text with placeholders and simple Markdown. */
  text: { title: z.string().max(100), text: z.string().max(4000) },
  recent: { count: z.number().int().min(3).max(20), mode: z.enum(['opened', 'edited']) },
  /** "Continue where you left off": the last edited file. */
  continue: { mode: z.enum(['opened', 'edited']) },
  /** User-defined HTML/CSS/JS, rendered in a sandboxed frame. */
  custom: { ...customCode, presetId: z.string().max(40), height: z.union([z.literal('auto'), z.number().int().min(40).max(800)]) },
  /** Shows a note from a vault (read only). */
  note: { vaultId: z.string().max(64), path: z.string().max(1024), maxHeight: z.number().int().min(120).max(1200) },
  /** Empty space (layout). */
  spacer: { height: z.number().int().min(4).max(400) },
  /** Daily review by the AI (2.19, K6): what changed in the notes today or since yesterday, made on request. */
  review: { since: z.enum(['today', 'yesterday']) },
  /** A view or mini app of "Meine Apps" (2.20); added from the gallery. */
  aiApp: { appId: z.string().max(64) },
  /** 2.37: A widget provided by an installed module. */
  module: {
    moduleId: z.string().min(1).max(40),
    widgetId: z.string().min(1).max(40),
    height: z.number().int().min(120).max(800).optional(),
  },
  /**
   * Learning (2.32): `path` – the fixed path (step n of m, the next step, due exercises, streak/XP with "XP und Serie
   * zeigen"); `course` – the progress of one course (`courseId` = its vault, empty: the course worked on last);
   * `practice` (2.33) – compact due practice summary & quick launch.
   */
  course: { mode: z.enum(['path', 'course', 'practice']), courseId: z.string().max(64) },
  /** 2.33: Modular Vaults section widget – placeable and filterable inside any Custom Space. */
  vaults: {
    title: z.string().max(60),
    scope: z.enum(['all', 'own', 'shared', 'group', 'pinned']),
    groupIds: z.array(z.string().max(64)).max(50),
    vaultIds: z.array(z.string().max(64)).max(100),
    layout: z.enum(['grid', 'list', 'compact']),
    sort: z.enum(['manual', 'name-asc', 'name-desc', 'updated', 'opened', 'created']),
    showHeader: z.boolean(),
    excludeCourses: z.boolean(),
    collapsed: z.boolean(),
  },
  /** 2.33: Ask AI quick composer / project folder / recent chats widget. */
  aiQuick: {
    mode: z.enum(['composer', 'folder', 'recentChats']),
    folderId: z.string().max(64),
    title: z.string().max(60),
    placeholder: z.string().max(120),
    chatCount: z.number().int().min(2).max(10),
    showSuggestions: z.boolean(),
  },
  /** 2.33: Cross-vault bookmarks / quick jumps widget. */
  bookmarks: {
    title: z.string().max(60),
    mode: z.enum(['pinned', 'vaultBookmarks']),
    vaultIds: z.array(z.string().max(64)).max(20),
    items: z
      .array(
        z.object({
          vaultId: z.string().max(64),
          path: z.string().max(1024),
          label: z.string().max(80).optional(),
        }),
      )
      .max(30),
  },
} satisfies Record<string, Record<string, z.ZodType>>;

export type WidgetType = keyof typeof WIDGET_CONFIG_SHAPES;
export const WIDGET_TYPES = Object.keys(WIDGET_CONFIG_SHAPES) as WidgetType[];

export const WIDGET_CONFIG_DEFAULTS = {
  greeting: {
    morning: 'Guten Morgen, {name}',
    day: 'Guten Tag, {name}',
    evening: 'Guten Abend, {name}',
    night: 'Gute Nacht, {name}',
    morningFrom: '05:00',
    dayFrom: '11:00',
    eveningFrom: '18:00',
    nightFrom: '22:00',
    icon: true,
    showTime: true,
    showDate: true,
    dateFormat: 'dddd, D. MMMM',
    showWeather: false,
    place: '',
    lat: null as number | null,
    lon: null as number | null,
    unit: 'c' as 'c' | 'f',
    rotate: true,
    builtinPool: true,
    specialDays: true,
    days: {} as Partial<Record<SpecialDayId, Partial<{ enabled: boolean; text: string }>>>,
    birthday: '',
    customDays: [] as CustomDay[],
  },
  clock: { showTime: true, seconds: false, showDate: true, dateFormat: 'dddd, D. MMMM YYYY' },
  weather: { place: '', lat: null as number | null, lon: null as number | null, unit: 'c' as 'c' | 'f', forecast: true },
  text: { title: '', text: '' },
  recent: { count: 6, mode: 'opened' as 'opened' | 'edited' },
  continue: { mode: 'edited' as 'opened' | 'edited' },
  custom: { html: '', css: '', js: '', presetId: '', height: 'auto' as 'auto' | number },
  note: { vaultId: '', path: '', maxHeight: 320 },
  spacer: { height: 32 },
  review: { since: 'today' as 'today' | 'yesterday' },
  aiApp: { appId: '' },
  module: { moduleId: '', widgetId: '' } as { moduleId: string; widgetId: string; height?: number },
  course: { mode: 'path' as 'path' | 'course' | 'practice', courseId: '' },
  vaults: {
    title: '',
    scope: 'all' as 'all' | 'own' | 'shared' | 'group' | 'pinned',
    groupIds: [] as string[],
    vaultIds: [] as string[],
    layout: 'grid' as 'grid' | 'list' | 'compact',
    sort: 'manual' as 'manual' | 'name-asc' | 'name-desc' | 'updated' | 'opened' | 'created',
    showHeader: true,
    excludeCourses: true,
    collapsed: false,
  },
  aiQuick: {
    mode: 'composer' as 'composer' | 'folder' | 'recentChats',
    folderId: '',
    title: '',
    placeholder: '',
    chatCount: 5,
    showSuggestions: true,
  },
  bookmarks: {
    title: '',
    mode: 'pinned' as 'pinned' | 'vaultBookmarks',
    vaultIds: [] as string[],
    items: [] as { vaultId: string; path: string; label?: string }[],
  },
};

export type WidgetConfig<T extends WidgetType = WidgetType> = (typeof WIDGET_CONFIG_DEFAULTS)[T];
export type WidgetSize = 'small' | 'medium' | 'large';

export interface Widget<T extends WidgetType = WidgetType> {
  id: string;
  type: T;
  enabled: boolean;
  size: WidgetSize;
  /** Shares the cell of the previous widget and rotates with it. */
  stackWithPrev: boolean;
  /** Joins the group of the previous widget: shown side by side with it, as one element (also inside a rotation). */
  groupWithPrev: boolean;
  config: WidgetConfig<T>;
}

const widgetBase = {
  id: z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/),
  enabled: z.boolean(),
  size: z.enum(['small', 'medium', 'large']),
  stackWithPrev: z.boolean().optional(),
  groupWithPrev: z.boolean().optional(),
};

/** Strict widget for patches: the config is checked against its type. */
const widgetPatchSchema = z.discriminatedUnion(
  'type',
  WIDGET_TYPES.map((t) => z.object({ ...widgetBase, type: z.literal(t), config: z.object(WIDGET_CONFIG_SHAPES[t]).partial().strict() })) as any,
);

export const DEFAULT_WIDGETS: Widget[] = [
  { id: 'spacer-top', type: 'spacer', enabled: true, size: 'large', stackWithPrev: false, groupWithPrev: false, config: WIDGET_CONFIG_DEFAULTS.spacer },
  { id: 'greeting', type: 'greeting', enabled: true, size: 'large', stackWithPrev: false, groupWithPrev: false, config: WIDGET_CONFIG_DEFAULTS.greeting },
  { id: 'spacer-bottom', type: 'spacer', enabled: true, size: 'large', stackWithPrev: false, groupWithPrev: false, config: WIDGET_CONFIG_DEFAULTS.spacer },
];

/** Stored widget → effective widget (unknown types and broken entries are dropped, config completed). */
export function resolveWidget(raw: unknown): Widget | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const type = r.type as WidgetType;
  if (!WIDGET_TYPES.includes(type)) return null;
  const id = widgetBase.id.safeParse(r.id);
  if (!id.success) return null;
  const config = lenient(WIDGET_CONFIG_SHAPES[type]).parse(r.config ?? {});
  return {
    id: id.data,
    type,
    enabled: typeof r.enabled === 'boolean' ? r.enabled : true,
    size: widgetBase.size.safeParse(r.size).data ?? 'medium',
    stackWithPrev: r.stackWithPrev === true && r.groupWithPrev !== true,
    groupWithPrev: r.groupWithPrev === true,
    config: { ...WIDGET_CONFIG_DEFAULTS[type], ...defined(config) } as WidgetConfig,
  };
}

export const CORNER_RADIUS_PRESETS = {
  sharp: 0,
  subtle: 4,
  rounded: 8,
  pill: 16,
} as const;
export type CornerRadiusPreset = keyof typeof CORNER_RADIUS_PRESETS;

export type SpaceDensity = 'compact' | 'normal' | 'spacious';
export type SpaceWidth = 'normal' | 'wide' | 'full';

const spaceLayoutShape = {
  density: z.enum(['compact', 'normal', 'spacious']),
  maxWidth: z.enum(['normal', 'wide', 'full']),
  cornerRadius: z.number().int().min(0).max(24).nullable(),
  showSearch: z.boolean(),
  hideWidgetsOnSearch: z.boolean(),
  replaceWidgetsWithSearch: z.boolean(),
  showVaultsHeader: z.boolean(),
};

export interface SpaceLayout {
  density: SpaceDensity;
  maxWidth: SpaceWidth;
  cornerRadius: number | null;
  showSearch: boolean;
  hideWidgetsOnSearch: boolean;
  replaceWidgetsWithSearch: boolean;
  showVaultsHeader: boolean;
}

export const DEFAULT_SPACE_LAYOUT: SpaceLayout = {
  density: 'normal',
  maxWidth: 'normal',
  cornerRadius: null,
  showSearch: true,
  hideWidgetsOnSearch: true,
  replaceWidgetsWithSearch: false,
  showVaultsHeader: true,
};

export interface HomeSpace {
  id: string;
  name: string;
  icon: string;
  accent: string;
  theme: 'inherit' | BaseTheme;
  layout: SpaceLayout;
  rotation: { all: boolean; interval: number };
  widgets: Widget[];
  /** 2.34: The search of this space looks in its own vaults ('space') or everywhere ('all'); the start page: always all. */
  searchScope: 'space' | 'all';
  /** 2.34: AI folder for questions asked from this space (search, Ask AI widget); '' = none. */
  aiFolderId: string;
}

export const DEFAULT_HOME_SPACE: HomeSpace = {
  id: 'default',
  name: 'Startseite',
  icon: 'home',
  accent: '',
  theme: 'inherit',
  layout: { ...DEFAULT_SPACE_LAYOUT },
  rotation: { all: false, interval: 12 },
  widgets: DEFAULT_WIDGETS,
  searchScope: 'all',
  aiFolderId: '',
};

const aiFolderIdSchema = z.union([z.literal(''), z.string().max(64).regex(/^[A-Za-z0-9_-]+$/)]);
const spaceThemeSchema = z.enum(['inherit', ...BASE_THEMES]);

const homeSpacePatchSchema = z
  .object({
    id: z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/),
    name: z.string().trim().min(1).max(40),
    icon: z.string().max(60).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    accent: z.union([hex, z.literal('')]),
    theme: z.preprocess(migrateLegacySpaceTheme, spaceThemeSchema),
    layout: z.object(spaceLayoutShape).partial().strict(),
    rotation: z.object({ all: z.boolean(), interval: z.number().int().min(5).max(600) }),
    widgets: z.array(widgetPatchSchema).max(40),
    searchScope: z.enum(['space', 'all']).optional(),
    aiFolderId: aiFolderIdSchema.optional(),
  })
  .strict();

export function resolveHomeSpace(raw: unknown): HomeSpace | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/).safeParse(r.id);
  if (!id.success || !isSafeKey(id.data)) return null;
  const name = z.string().trim().min(1).max(40).safeParse(r.name).data ?? (id.data === 'default' ? 'Startseite' : id.data);
  const icon = z.string().max(60).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).safeParse(r.icon).data ?? (id.data === 'default' ? 'home' : 'layout-grid');
  const accent = z.union([hex, z.literal('')]).safeParse(r.accent).data ?? '';
  const theme = spaceThemeSchema.safeParse(migrateLegacySpaceTheme(r.theme)).data ?? 'inherit';
  const layoutParsed = lenient(spaceLayoutShape).parse(r.layout ?? {});
  const rotationParsed = z.object({ all: z.boolean(), interval: z.number().int().min(5).max(600) }).safeParse(r.rotation).data ?? { all: false, interval: 12 };
  const widgets = Array.isArray(r.widgets)
    ? uniqueIds(r.widgets.slice(0, 40).map(resolveWidget).filter((w: Widget | null): w is Widget => !!w))
    : id.data === 'default'
      ? DEFAULT_WIDGETS
      : [];
  // Own spaces search their own vaults unless set otherwise (2.34, wish of the user; also for spaces from 2.33).
  const searchScope = id.data === 'default' ? 'all' : (z.enum(['space', 'all']).safeParse(r.searchScope).data ?? 'space');
  const aiFolderId = aiFolderIdSchema.safeParse(r.aiFolderId).data ?? '';
  return {
    id: id.data,
    name,
    icon,
    accent,
    theme,
    searchScope,
    aiFolderId,
    layout: { ...DEFAULT_SPACE_LAYOUT, ...defined(layoutParsed) } as SpaceLayout,
    rotation: rotationParsed,
    widgets,
  };
}

const homeShape = {
  /** Show the widgets on the start page at all. */
  enabled: z.boolean(),
  /** Hide the widgets while text is in the search. */
  hideWidgetsOnSearch: z.boolean(),
  /** Title row "Meine Vaults" with its buttons. */
  showVaultsHeader: z.boolean(),
  /** The opened search takes the place (and height) of the widgets. */
  replaceWidgetsWithSearch: z.boolean(),
  /** Widget rotation: all = the whole block shows one widget at a time; interval in seconds (also for stacks). */
  rotation: z.object({ all: z.boolean(), interval: z.number().int().min(5).max(600) }),
  /** Saved custom widgets. */
  presets: z.array(presetSchema).max(50),
  /** 2.33: Last active space id on the home screen. */
  activeSpaceId: z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/),
  /** 2.33: Modular start page & custom spaces (max 20). */
  spaces: z.array(homeSpacePatchSchema).min(1).max(20),
};

/** Command id → shortcut spec ("Mod+Shift+K"), null = no shortcut. */
const hotkeySpec = z.string().max(40).regex(/^(?:(?:Mod|Ctrl|Alt|Shift)\+)*[^+\s]{1,12}$/);
const hotkeysSchema = z
  .record(z.string().max(120), hotkeySpec.nullable())
  .refine((rec) => Object.keys(rec).every(isSafeKey), 'Ungültiger Tastenkürzel-Schlüssel');

const lenientShape = (shape: Record<string, z.ZodType>) => Object.fromEntries(Object.entries(shape).map(([k, t]) => [k, t.optional().catch(undefined)]));

function lenient(shape: Record<string, z.ZodType>) {
  return z.object(lenientShape(shape)).catch({});
}

export const userSettingsSchema = z
  .object({
    appearance: z.preprocess(migrateLegacyNatureAppearance, lenient(appearanceShape)).optional(),
    css: lenient(cssShape).optional(),
    editor: lenient(editorShape).optional(),
    files: lenient(filesShape).optional(),
    overview: lenient(overviewShape).optional(),
    spotlight: lenient(spotlightShape).optional(),
    navigation: lenient(navigationShape).optional(),
    ai: lenient(aiShape).optional(),
    galaxy: lenient(galaxyShape).optional(),
    wordStats: lenient(wordStatsShape).optional(),
    locale: lenient(localeShape).optional(),
    notifications: lenient(notificationSettingsShape).optional(),
    hotkeys: hotkeysSchema.optional().catch(undefined),
    home: z
      .object({
        ...lenientShape({
          enabled: homeShape.enabled,
          hideWidgetsOnSearch: homeShape.hideWidgetsOnSearch,
          showVaultsHeader: homeShape.showVaultsHeader,
          replaceWidgetsWithSearch: homeShape.replaceWidgetsWithSearch,
          rotation: homeShape.rotation,
          presets: homeShape.presets,
          activeSpaceId: homeShape.activeSpaceId,
        }),
        widgets: z.array(z.unknown()).max(40).optional().catch(undefined),
        spaces: z.array(z.unknown()).max(20).optional().catch(undefined),
      })
      .catch({})
      .optional(),
  })
  .catch({});

const appearancePatchShape = {
  ...appearanceShape,
  /** 2.34: 'server' clears the user's own theme override on PATCH. */
  appTheme: z.enum(['server', ...APP_THEMES]),
  /**
   * Removed in 2.34 (R5-W06). Still accepted from older clients and profile exports so their strict patches don't fail;
   * `updateUserSettings` drops it.
   */
  alwaysGalaxyAnimations: z.boolean(),
};

export const appearancePatchSchema = z.preprocess(migrateLegacyNatureAppearance, z.object(appearancePatchShape).partial().strict());

const galaxyPatchShape = {
  ...galaxyShape,
  /**
   * Removed in 2.34 (R7-W01): Honey uses honeycomb and Leaf uses the knowledge tree. Still accepted from older clients
   * and profile exports so their strict patches don't fail; `updateUserSettings` drops it.
   */
  natureShape: z.enum(['server', 'honeycomb', 'tree']),
};

export const userSettingsPatchSchema = z
  .object({
    appearance: appearancePatchSchema,
    css: z.object(cssShape).partial().strict(),
    editor: z.object(editorShape).partial().strict(),
    files: z.object(filesShape).partial().strict(),
    overview: z.object(overviewShape).partial().strict(),
    spotlight: z.object(spotlightShape).partial().strict(),
    navigation: z.object(navigationShape).partial().strict(),
    ai: z.object(aiShape).partial().strict(),
    galaxy: z.object(galaxyPatchShape).partial().strict(),
    wordStats: z.object(wordStatsShape).partial().strict(),
    locale: z.object(localeShape).partial().strict(),
    /** 2.32 (E): notifications; `kinds` replaces the per-kind choices. */
    notifications: z.object(notificationSettingsShape).partial().strict(),
    /** Replaces the whole hotkey map. */
    hotkeys: hotkeysSchema,
    /** `widgets` / `spaces` replace their lists (order = display order). */
    home: z.object({ ...homeShape, widgets: z.array(widgetPatchSchema).max(40) }).partial().strict(),
  })
  .partial()
  .strict();

export type UserSettingsPatch = z.infer<typeof userSettingsPatchSchema>;

export const USER_SETTINGS_DEFAULTS = {
  appearance: {
    theme: 'system' as 'system' | 'light' | 'dark',
    accent: '',
    fontUi: '',
    fontText: '',
    fontMono: '',
    textSize: 16,
    uiScale: 'normal' as 'compact' | 'normal' | 'large',
    readableLineLength: true,
    lineWidth: 760,
    inlineTitle: true,
    showRibbon: true,
    reduceMotion: false,
    courseGame: true,
    appTheme: 'space' as AppTheme,
    customTheme: null as CustomThemeConfig | null,
    cornerRadius: 8,
    showShellInWorkspace: false,
    spaceTabs: 'name' as 'name' | 'icon' | 'both',
    aeroGlass: 'soft' as 'soft' | 'strong',
  },
  css: { skins: [] as CssSkin[], vaultSnippets: true },
  editor: {
    defaultView: 'edit' as 'edit' | 'read',
    mode: 'live' as 'live' | 'source',
    properties: 'visible' as 'visible' | 'hidden' | 'source',
    lineNumbers: false,
    folding: false,
    activeLine: false,
    spellcheck: true,
    closeBrackets: true,
    pairMarkdown: true,
    smartLists: true,
    pasteHtmlToMarkdown: true,
    indentWithTabs: false,
    tabSize: 4 as 2 | 4,
    selectionToolbar: true,
    aiActions: true,
    pagePreview: true,
    linkPreviews: true,
    playVideos: false,
    ghostText: false,
    ghostDelay: 600 as 300 | 600 | 1000,
    ghostCloudConsent: '',
    vim: false,
  },
  files: { confirmDelete: true },
  overview: { alwaysShowSearch: false, typeToSearch: true, searchMode: 'standard' as 'standard' | 'spotlight', startPage: 'overview' as 'overview' | 'lastVault' },
  spotlight: { position: 'top' as 'top' | 'bottom', dockOnHome: false, searchChats: true },
  navigation: {
    startTarget: { kind: 'home' } as NavTarget,
    homeTarget: { kind: 'home' } as NavTarget,
    homeMatchesStart: false,
    modulesHidden: [] as string[],
    modulesOrder: [] as string[],
  },
  ai: {
    defaultModel: '',
    systemPrompt: '',
    temperature: null as number | null,
    maxTokens: null as number | null,
    enterSends: true,
    wide: false,
    statusMessages: true,
    greeting: true,
    autoTitle: true,
    spotlightEnter: true,
    inSearch: true,
    webSearch: false,
    think: true,
    effort: 'medium' as AiEffort,
    showReasoning: false,
    memory: true,
    memoryAuto: false,
    followUps: true,
    skillsOff: [] as string[],
    skillsAuto: true,
    toolsCode: true,
    toolsVault: true,
    vaultKnowledge: false,
    vaultKnowledgePanel: true,
    toolsImages: true,
    toolsUi: true,
    toolsApps: true,
    toolsAppsAi: true,
    toolsFiles: true,
    imageModel: '',
    imageAspect: '1:1',
    libraryView: 'grid' as 'grid' | 'list',
    libraryFolders: 'tiles' as 'tiles' | 'tree',
    helperTurns: 6,
    helperCard: 'full' as 'full' | 'compact' | 'off',
    liveCaptions: true,
    liveBackchannels: true,
    liveTone: false,
    liveVoice: '',
    liveModel: '',
    liveRouter: true,
    liveRouterModel: '',
    liveFastTools: '' as '' | 'on' | 'off',
    liveEndPause: '' as '' | 'short' | 'normal' | 'long',
    liveCamera: 'user' as 'user' | 'environment',
    enterWhileBusy: 'queue' as 'queue' | 'interrupt',
    goalTurns: 10,
    goalTools: [] as string[],
    readAloud: 'live' as 'live' | 'browser',
    readAloudRate: 1,
  },
  galaxy: {
    shape: 'server' as 'server' | 'spiral' | 'barred' | 'irregular' | 'elliptical' | 'ring',
    lowPerf: 'server' as 'server' | 'on' | 'off',
    showCourses: false,
  },
  wordStats: {
    statusBar: 'words' as 'time' | 'words' | 'chars' | 'off',
    wordsPerMinute: 200,
    vaultPanel: true,
    countCode: false,
    countFrontmatter: false,
  },
  locale: { language: 'auto' as 'auto' | 'de' | 'en', timeZone: 'auto' },
  notifications: NOTIFICATION_SETTINGS_DEFAULTS,
  hotkeys: {} as Record<string, string | null>,
  home: {
    enabled: true,
    hideWidgetsOnSearch: true,
    showVaultsHeader: true,
    replaceWidgetsWithSearch: false,
    rotation: { all: false, interval: 12 },
    presets: [] as CustomPreset[],
    activeSpaceId: 'default',
    spaces: [DEFAULT_HOME_SPACE] as HomeSpace[],
    widgets: DEFAULT_WIDGETS,
  },
};

export type UserSettings = typeof USER_SETTINGS_DEFAULTS;

/** Effective settings: stored values (validated field by field) over the defaults. */
export function resolveUserSettings(raw: unknown): UserSettings {
  const v = userSettingsSchema.parse(raw ?? {}) as Record<string, any>;
  const d = USER_SETTINGS_DEFAULTS;
  const section = <K extends Exclude<keyof UserSettings, 'hotkeys' | 'home' | 'navigation'>>(k: K) => ({ ...d[k], ...defined(v[k]) }) as UserSettings[K];
  const ov = searchSettings(v.overview, v.spotlight);

  // Seamless migration: legacy overview.startPage === 'lastVault' carries over into navigation.startTarget.
  const navStored = defined(v.navigation);
  const navigation: UserSettings['navigation'] = {
    ...d.navigation,
    ...navStored,
  } as UserSettings['navigation'];
  if (navStored.startTarget === undefined && ov.overview.startPage === 'lastVault') {
    navigation.startTarget = { kind: 'lastVault' };
  }

  const hideWidgetsOnSearch = v.home?.hideWidgetsOnSearch ?? d.home.hideWidgetsOnSearch;
  const showVaultsHeader = v.home?.showVaultsHeader ?? d.home.showVaultsHeader;
  const replaceWidgetsWithSearch = v.home?.replaceWidgetsWithSearch ?? d.home.replaceWidgetsWithSearch;
  const rotation = v.home?.rotation ?? d.home.rotation;
  const legacyWidgets = Array.isArray(v.home?.widgets) ? uniqueIds(v.home.widgets.map(resolveWidget).filter((w: Widget | null): w is Widget => !!w)) : d.home.widgets;

  let spaces: HomeSpace[];
  if (Array.isArray(v.home?.spaces) && v.home.spaces.length) {
    const seen = new Set<string>();
    spaces = v.home.spaces
      .map(resolveHomeSpace)
      .filter((sp: HomeSpace | null): sp is HomeSpace => !!sp && !seen.has(sp.id) && !!seen.add(sp.id));
    if (!spaces.length) {
      spaces = [{ ...DEFAULT_HOME_SPACE, layout: { ...DEFAULT_SPACE_LAYOUT, hideWidgetsOnSearch, showVaultsHeader, replaceWidgetsWithSearch }, rotation, widgets: legacyWidgets }];
    }
  } else {
    spaces = [{ ...DEFAULT_HOME_SPACE, layout: { ...DEFAULT_SPACE_LAYOUT, hideWidgetsOnSearch, showVaultsHeader, replaceWidgetsWithSearch }, rotation, widgets: legacyWidgets }];
  }

  const defaultSpace = spaces.find((sp) => sp.id === 'default') ?? spaces[0];
  const rawActive = typeof v.home?.activeSpaceId === 'string' ? v.home.activeSpaceId : d.home.activeSpaceId;
  const activeSpaceId = spaces.some((sp) => sp.id === rawActive) ? rawActive : defaultSpace.id;

  // Strip any prototype keys from hotkeys defensively.
  const safeHotkeys: Record<string, string | null> = {};
  if (v.hotkeys && typeof v.hotkeys === 'object') {
    for (const [hk, hv] of Object.entries(v.hotkeys as Record<string, string | null>)) {
      if (isSafeKey(hk)) safeHotkeys[hk] = hv;
    }
  }

  return {
    appearance: section('appearance'),
    css: section('css'),
    editor: section('editor'),
    files: section('files'),
    ...ov,
    navigation,
    ai: aiSettings(section('ai'), v.ai),
    galaxy: section('galaxy'),
    wordStats: section('wordStats'),
    locale: section('locale'),
    notifications: section('notifications'),
    hotkeys: safeHotkeys,
    home: {
      enabled: v.home?.enabled ?? d.home.enabled,
      hideWidgetsOnSearch: defaultSpace.layout.hideWidgetsOnSearch,
      showVaultsHeader: defaultSpace.layout.showVaultsHeader,
      replaceWidgetsWithSearch: defaultSpace.layout.replaceWidgetsWithSearch,
      rotation: defaultSpace.rotation,
      presets: v.home?.presets ?? d.home.presets,
      activeSpaceId,
      spaces,
      widgets: Array.isArray(v.home?.spaces) && v.home.spaces.length ? defaultSpace.widgets : legacyWidgets,
    },
  };
}

/**
 * AI settings; "fast answers" off of beta.3 (liveRouter false) is the fast model "off" now. "Schnelles Modell nutzt
 * Werkzeuge" is no longer a personal setting (2.18.1, R-7: the admin's default, switched in the conversation), so a
 * stored choice no longer applies unseen.
 */
function aiSettings(ai: UserSettings['ai'], stored: Record<string, any> | undefined): UserSettings['ai'] {
  const out = ai.liveFastTools ? { ...ai, liveFastTools: '' as const } : ai;
  return stored?.liveRouter === false && stored.liveRouterModel === undefined ? { ...out, liveRouterModel: 'off' } : out;
}

/** Overview and Spotlight settings; settings of 2.2.0 (searchPosition) are carried over. */
function searchSettings(o: Record<string, any> | undefined, sp: Record<string, any> | undefined): Pick<UserSettings, 'overview' | 'spotlight'> {
  const d = USER_SETTINGS_DEFAULTS;
  const { searchPosition: legacy, ...rest } = defined(o) as Record<string, any>;
  const overview = { ...d.overview, ...rest } as UserSettings['overview'];
  const spotlight = { ...d.spotlight, ...defined(sp) } as UserSettings['spotlight'];
  if (legacy && legacy !== 'top') {
    if (rest.searchMode === undefined) overview.searchMode = 'spotlight';
    if (sp?.position === undefined) spotlight.position = legacy === 'bottom' ? 'bottom' : 'top';
    if (sp?.dockOnHome === undefined && legacy === 'bottom') spotlight.dockOnHome = !!rest.alwaysShowSearch;
    // In 2.2.0 "always show" belonged to the bottom bar there, not to the standard search.
    if (legacy === 'bottom' && rest.searchMode === undefined) overview.alwaysShowSearch = false;
  }
  return { overview, spotlight };
}

function uniqueIds(widgets: Widget[]): Widget[] {
  const seen = new Set<string>();
  return widgets.filter((w) => !seen.has(w.id) && !!seen.add(w.id));
}

/** Applies a patch to stored settings (sections merged, hotkeys replaced, prototype-safe). */
export function mergeUserSettings(stored: unknown, patch: UserSettingsPatch): Record<string, unknown> {
  const base = (stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}) as Record<string, any>;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(base)) {
    if (isSafeKey(k)) out[k] = v;
  }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || !isSafeKey(k)) continue;
    if (k === 'hotkeys') {
      const clean: Record<string, unknown> = {};
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [hk, hv] of Object.entries(v as Record<string, unknown>)) {
          if (isSafeKey(hk)) clean[hk] = hv;
        }
      }
      out[k] = clean;
    } else {
      const merged: Record<string, unknown> = {};
      if (base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
        for (const [bk, bv] of Object.entries(base[k] as Record<string, unknown>)) {
          if (isSafeKey(bk)) merged[bk] = bv;
        }
      }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [vk, vv] of Object.entries(v as Record<string, unknown>)) {
          if (isSafeKey(vk)) merged[vk] = vv;
        }
      }
      // The start page reads the default space; legacy fields patched without `home.spaces` (the settings of the
      // start page, older clients) go there too: widgets, rotation and the three layout switches.
      const hv = v as Record<string, unknown>;
      if (k === 'home' && !('spaces' in hv) && Array.isArray(merged.spaces)) {
        const layoutKeys = (['hideWidgetsOnSearch', 'showVaultsHeader', 'replaceWidgetsWithSearch'] as const).filter((x) => x in hv);
        if ('widgets' in hv || 'rotation' in hv || layoutKeys.length) {
          const list = merged.spaces as Record<string, any>[];
          const target = list.some((x) => x?.id === 'default') ? 'default' : list[0]?.id;
          merged.spaces = list.map((sp) =>
            sp && typeof sp === 'object' && sp.id === target
              ? {
                  ...sp,
                  ...('widgets' in hv ? { widgets: hv.widgets } : {}),
                  ...('rotation' in hv ? { rotation: hv.rotation } : {}),
                  ...(layoutKeys.length ? { layout: { ...sp.layout, ...Object.fromEntries(layoutKeys.map((x) => [x, hv[x]])) } } : {}),
                }
              : sp,
          );
        }
      }
      out[k] = merged;
    }
  }
  return out;
}

function defined(o: unknown): Record<string, unknown> {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(o as Record<string, unknown>)) {
    if (x !== undefined && isSafeKey(k)) out[k] = x;
  }
  return out;
}
