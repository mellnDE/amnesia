import { z } from 'zod';
import {
  isSafeKey,
  sanitizeImportedThemeCss,
  sanitizeJsonValue,
  validateThemeContrast,
} from './theme-sanitize.js';
import {
  appearancePatchSchema,
  userSettingsPatchSchema,
  type CssSkin,
  type CustomPreset,
  type HomeSpace,
  type UserSettings,
  type UserSettingsPatch,
  type Widget,
} from './user-settings.js';

/**
 * Versioned user profile export/import (`vault-profile.v1.json`).
 * Strictly allowlist-based: secrets, auth tokens, sessions, passwords, PINs, `ghostCloudConsent`,
 * `ai.systemPrompt`, `ai.goalTools`, and model IDs are NEVER exported or imported.
 */

export const PROFILE_EXPORT_MAX_BYTES = 256 * 1024;

export type ProfileModuleKey = 'design' | 'spaces' | 'editor' | 'hotkeys' | 'wordStats' | 'locale';

const refNameSchema = z.object({ name: z.string().max(120), course: z.boolean().optional() }).strict();
const refTitleSchema = z.object({ title: z.string().max(120) }).strict();

const safeRecord = <T extends z.ZodType>(val: T) =>
  z.record(z.string().max(64), val).refine((r) => Object.keys(r).every(isSafeKey), 'Ungültiger Schlüssel');

const designModuleSchema = z
  .object({
    appearance: appearancePatchSchema,
    css: userSettingsPatchSchema.shape.css.unwrap().optional(),
    galaxy: userSettingsPatchSchema.shape.galaxy.unwrap().optional(),
  })
  .strict();

const spacesModuleSchema = z
  .object({
    navigation: userSettingsPatchSchema.shape.navigation.unwrap().optional(),
    overview: userSettingsPatchSchema.shape.overview.unwrap().optional(),
    spotlight: userSettingsPatchSchema.shape.spotlight.unwrap().optional(),
    home: userSettingsPatchSchema.shape.home.unwrap(),
    personalDatesIncluded: z.boolean().optional(),
  })
  .strict();

const editorExportSchema = userSettingsPatchSchema.shape.editor.unwrap().omit({ ghostCloudConsent: true });

export const vaultProfileV1Schema = z
  .object({
    format: z.literal('vault-profile'),
    version: z.literal(1),
    exportedAt: z.string().max(40),
    appVersion: z.string().max(32).optional(),
    sourceServerName: z.string().max(100).optional(),
    modules: z
      .object({
        design: designModuleSchema.optional(),
        spaces: spacesModuleSchema.optional(),
        editor: editorExportSchema.optional(),
        hotkeys: userSettingsPatchSchema.shape.hotkeys.unwrap().optional(),
        wordStats: userSettingsPatchSchema.shape.wordStats.unwrap().optional(),
        locale: userSettingsPatchSchema.shape.locale.unwrap().optional(),
      })
      .strict(),
    refs: z
      .object({
        vaults: safeRecord(refNameSchema).optional(),
        vaultGroups: safeRecord(refNameSchema).optional(),
        aiFolders: safeRecord(refNameSchema).optional(),
        aiApps: safeRecord(refTitleSchema).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type VaultProfileV1 = z.infer<typeof vaultProfileV1Schema>;

export interface ProfileExportOptions {
  modules?: ProfileModuleKey[];
  includePersonalDates?: boolean;
  includeCustomWidgets?: boolean;
  appVersion?: string;
  sourceServerName?: string;
  refs?: VaultProfileV1['refs'];
  /** Whether appTheme is an explicit user choice (when false, omit so import stays on server default). */
  ownTheme?: { appTheme?: boolean };
}

function scrubWidgetForExport(w: Widget, includePersonalDates: boolean, includeCustomWidgets: boolean): Widget | null {
  if (w.type === 'custom' && !includeCustomWidgets) return null;
  if (w.type === 'greeting' && !includePersonalDates) {
    const cfg = w.config as Widget<'greeting'>['config'];
    return {
      ...w,
      config: { ...cfg, birthday: '', customDays: [], place: '', lat: null, lon: null },
    };
  }
  if (w.type === 'weather' && !includePersonalDates) {
    const cfg = w.config as Widget<'weather'>['config'];
    return { ...w, config: { ...cfg, place: '', lat: null, lon: null } };
  }
  return w;
}

/** Builds a strictly allowlisted, secret-free VaultProfileV1 object from effective user settings. */
export function buildProfileExport(settings: UserSettings, opts: ProfileExportOptions = {}): VaultProfileV1 {
  const mods = new Set<ProfileModuleKey>(opts.modules ?? ['design', 'spaces', 'editor', 'hotkeys', 'wordStats', 'locale']);
  const includePersonal = opts.includePersonalDates === true;
  const includeCustom = opts.includeCustomWidgets === true;
  const out: VaultProfileV1['modules'] = {};

  if (mods.has('design')) {
    const appearance: Record<string, unknown> = { ...settings.appearance };
    const galaxy: Record<string, unknown> = { ...settings.galaxy };
    if (opts.ownTheme?.appTheme === false) delete appearance.appTheme;
    out.design = {
      appearance: appearance as VaultProfileV1['modules']['design'] extends { appearance: infer A } ? A : never,
      css: {
        vaultSnippets: settings.css.vaultSnippets,
        skins: settings.css.skins.map((s) => ({ ...s })),
      },
      galaxy: galaxy as any,
    };
  }

  if (mods.has('spaces')) {
    const cleanSpaces = settings.home.spaces.map((sp) => ({
      ...sp,
      // The space's AI folder is personal like the widgets' folders (2.34).
      aiFolderId: includePersonal ? sp.aiFolderId : '',
      widgets: sp.widgets
        .map((w) => scrubWidgetForExport(w, includePersonal, includeCustom))
        .filter((w): w is Widget => !!w),
    }));
    const defaultSpace = cleanSpaces.find((s) => s.id === 'default') ?? cleanSpaces[0];
    out.spaces = {
      navigation: { ...settings.navigation },
      overview: { ...settings.overview },
      spotlight: { ...settings.spotlight },
      home: {
        enabled: settings.home.enabled,
        hideWidgetsOnSearch: settings.home.hideWidgetsOnSearch,
        showVaultsHeader: settings.home.showVaultsHeader,
        replaceWidgetsWithSearch: settings.home.replaceWidgetsWithSearch,
        rotation: { ...settings.home.rotation },
        presets: includeCustom ? settings.home.presets.map((p) => ({ ...p })) : [],
        activeSpaceId: settings.home.activeSpaceId,
        spaces: cleanSpaces as any,
        widgets: (defaultSpace?.widgets ?? []) as any,
      },
      personalDatesIncluded: includePersonal,
    };
  }

  if (mods.has('editor')) {
    const { ghostCloudConsent: _dropped, ...safeEditor } = settings.editor;
    out.editor = safeEditor;
  }

  if (mods.has('hotkeys')) {
    const hk: Record<string, string | null> = {};
    for (const [k, v] of Object.entries(settings.hotkeys)) {
      if (isSafeKey(k)) hk[k] = v;
    }
    out.hotkeys = hk;
  }

  if (mods.has('wordStats')) out.wordStats = { ...settings.wordStats };
  if (mods.has('locale')) out.locale = { ...settings.locale };

  return {
    format: 'vault-profile',
    version: 1,
    exportedAt: new Date().toISOString(),
    ...(opts.appVersion ? { appVersion: opts.appVersion } : {}),
    ...(opts.sourceServerName ? { sourceServerName: opts.sourceServerName } : {}),
    modules: out,
    ...(opts.refs ? { refs: opts.refs } : {}),
  };
}

export interface ProfileImportOptions {
  mode: 'merge' | 'replace';
  modules?: ProfileModuleKey[];
  /** Explicit opt-in required to import executable custom HTML/JS widgets (default: false). */
  allowCustomWidgets?: boolean;
  /** Explicit opt-in required to import custom CSS skins (sanitized either way; default: false, S-230). */
  allowCssSkins?: boolean;
  /** How to handle the 'default' space during merge ('overwrite' | 'asNew'). */
  defaultSpaceStrategy?: 'overwrite' | 'asNew';
  /** Caller-accessible resource IDs for server-side IDOR filtering (omitted on client preview). */
  accessible?: {
    vaultIds?: Set<string>;
    courseIds?: Set<string>;
    groupIds?: Set<string>;
    aiFolderIds?: Set<string>;
    aiAppIds?: Set<string>;
  };
}

export interface ProfileImportResult {
  patch: UserSettingsPatch;
  skippedRefs: number;
  strippedCustomWidgets: number;
  sanitizedSkins: number;
  warnings: string[];
}

export function parseProfileJson(raw: unknown): VaultProfileV1 {
  const clean = typeof raw === 'string' ? sanitizeJsonValue(JSON.parse(raw), 10) : sanitizeJsonValue(raw, 10);
  return vaultProfileV1Schema.parse(clean);
}

/**
 * Validates, sanitizes and converts an imported VaultProfileV1 into a safe `UserSettingsPatch`.
 * - Enforces WCAG contrast check on imported custom themes.
 * - Sanitizes any imported CSS skins with `sanitizeImportedThemeCss()`.
 * - Strips executable `custom` HTML/JS widgets unless `allowCustomWidgets: true`.
 * - Filters referenced vault/course/group/folder/app IDs against `accessible` (IDOR defense without existence oracle).
 */
export function prepareProfileImport(
  current: UserSettings,
  profile: VaultProfileV1,
  opts: ProfileImportOptions,
): ProfileImportResult {
  const wanted = new Set<ProfileModuleKey>(
    opts.modules ?? (Object.keys(profile.modules) as ProfileModuleKey[]),
  );
  const allowCustom = opts.allowCustomWidgets === true;
  const allowSkins = opts.allowCssSkins === true;
  const acc = opts.accessible;
  const patch: UserSettingsPatch = {};
  let skippedRefs = 0;
  let strippedCustomWidgets = 0;
  let sanitizedSkins = 0;
  const warnings: string[] = [];

  if (wanted.has('design') && profile.modules.design) {
    const d = profile.modules.design;
    if (d.appearance) {
      const nextApp: Record<string, any> = { ...d.appearance };
      delete nextApp.alwaysGalaxyAnimations;
      if (nextApp.customTheme) {
        const check = validateThemeContrast(nextApp.customTheme);
        if (!check.ok) {
          warnings.push(...check.issues);
          nextApp.customTheme = null;
          if (nextApp.appTheme === 'custom') nextApp.appTheme = 'space';
        }
      }
      if (nextApp.appTheme === 'custom' && !nextApp.customTheme) nextApp.appTheme = 'space';
      if (opts.mode === 'replace' && nextApp.appTheme === undefined) nextApp.appTheme = 'server';
      patch.appearance = nextApp;
    }
    if (d.css) {
      const rawSkins: CssSkin[] = allowSkins ? (d.css.skins ?? []) : [];
      const cleanedSkins: CssSkin[] = rawSkins.map((s) => {
        const css = sanitizeImportedThemeCss(s.css);
        if (css !== s.css) sanitizedSkins++;
        return { ...s, css };
      });
      if (opts.mode === 'merge') {
        const existing = new Map(current.css.skins.map((s) => [s.id, s]));
        for (const s of cleanedSkins) existing.set(s.id, s);
        patch.css = {
          ...(d.css.vaultSnippets !== undefined ? { vaultSnippets: d.css.vaultSnippets } : {}),
          skins: [...existing.values()].slice(0, 20),
        };
      } else {
        patch.css = {
          ...(d.css.vaultSnippets !== undefined ? { vaultSnippets: d.css.vaultSnippets } : {}),
          skins: cleanedSkins.slice(0, 20),
        };
      }
    }
    if (d.galaxy) {
      const nextGal: Record<string, any> = { ...d.galaxy };
      delete nextGal.natureShape;
      patch.galaxy = nextGal;
    }
  }

  const sanitizeWidget = (w: any): any | null => {
    if (!w || typeof w !== 'object') return null;
    if (w.type === 'custom' && !allowCustom) {
      strippedCustomWidgets++;
      return null;
    }
    const cfg = { ...(w.config ?? {}) };
    // Server-side (acc given) every reference check fails closed (R5-R25 follow-up): a missing ID set drops the
    // reference instead of letting a foreign ID through. Client preview passes no `accessible` and filters nothing.
    if (acc) {
      if (w.type === 'note' && cfg.vaultId && !acc.vaultIds?.has(cfg.vaultId)) {
        cfg.vaultId = '';
        cfg.path = '';
        skippedRefs++;
      } else if (w.type === 'course' && cfg.courseId && !acc.courseIds?.has(cfg.courseId)) {
        cfg.courseId = '';
        skippedRefs++;
      } else if (w.type === 'aiApp' && cfg.appId && !acc.aiAppIds?.has(cfg.appId)) {
        cfg.appId = '';
        skippedRefs++;
      } else if (w.type === 'aiQuick' && cfg.folderId && !acc.aiFolderIds?.has(cfg.folderId)) {
        cfg.folderId = '';
        skippedRefs++;
      } else if (w.type === 'vaults') {
        if (Array.isArray(cfg.vaultIds)) {
          const before = cfg.vaultIds.length;
          cfg.vaultIds = cfg.vaultIds.filter((id: string) => !!acc.vaultIds?.has(id));
          skippedRefs += before - cfg.vaultIds.length;
        }
        if (Array.isArray(cfg.groupIds)) {
          const before = cfg.groupIds.length;
          cfg.groupIds = cfg.groupIds.filter((id: string) => !!acc.groupIds?.has(id));
          skippedRefs += before - cfg.groupIds.length;
        }
      } else if (w.type === 'bookmarks') {
        if (Array.isArray(cfg.vaultIds)) {
          const before = cfg.vaultIds.length;
          cfg.vaultIds = cfg.vaultIds.filter((id: string) => !!acc.vaultIds?.has(id));
          skippedRefs += before - cfg.vaultIds.length;
        }
        if (Array.isArray(cfg.items)) {
          const before = cfg.items.length;
          cfg.items = cfg.items.filter((it: any) => it && !!acc.vaultIds?.has(it.vaultId));
          skippedRefs += before - cfg.items.length;
        }
      }
    }
    return { ...w, config: cfg };
  };

  if (wanted.has('spaces') && profile.modules.spaces) {
    const spMod = profile.modules.spaces;
    if (spMod.overview) patch.overview = { ...spMod.overview };
    if (spMod.spotlight) patch.spotlight = { ...spMod.spotlight };

    const importedSpaces = (spMod.home.spaces ?? []).map((sp) => ({
      ...sp,
      // A space's AI folder only when the importer may use it (2.34; IDOR filter like the widgets' folders).
      // Fail closed (R5-R25): when `accessible` is passed, foreign or unverified folders are stripped; client preview leaves it intact (R7-S04).
      aiFolderId: acc && sp.aiFolderId && !acc.aiFolderIds?.has(sp.aiFolderId) ? (skippedRefs++, '') : (sp.aiFolderId ?? ''),
      widgets: (sp.widgets ?? []).map(sanitizeWidget).filter((x): x is NonNullable<typeof x> => !!x),
    }));

    let nextSpaces: any[];
    if (opts.mode === 'merge') {
      nextSpaces = [...current.home.spaces];
      const usedIds = new Set(nextSpaces.map((s) => s.id));
      for (const imp of importedSpaces) {
        if (imp.id === 'default' && (opts.defaultSpaceStrategy ?? 'overwrite') === 'overwrite') {
          const idx = nextSpaces.findIndex((s) => s.id === 'default');
          if (idx >= 0) nextSpaces[idx] = imp;
          else nextSpaces.unshift(imp);
        } else {
          let id = imp.id;
          let suffix = 2;
          while (usedIds.has(id)) {
            id = `${imp.id.slice(0, 34)}_${suffix++}`;
          }
          usedIds.add(id);
          nextSpaces.push({ ...imp, id });
        }
      }
      nextSpaces = nextSpaces.slice(0, 20);
    } else {
      nextSpaces = importedSpaces.length ? importedSpaces.slice(0, 20) : current.home.spaces;
    }

    const nextPresets: CustomPreset[] = allowCustom
      ? opts.mode === 'merge'
        ? [...new Map([...current.home.presets, ...(spMod.home.presets ?? [])].map((p) => [p.id, p])).values()].slice(0, 50)
        : (spMod.home.presets ?? []).slice(0, 50)
      : opts.mode === 'merge'
        ? current.home.presets
        : [];

    const defaultSp = nextSpaces.find((s) => s.id === 'default') ?? nextSpaces[0];
    patch.home = {
      ...(spMod.home.enabled !== undefined ? { enabled: spMod.home.enabled } : {}),
      ...(spMod.home.hideWidgetsOnSearch !== undefined ? { hideWidgetsOnSearch: spMod.home.hideWidgetsOnSearch } : {}),
      ...(spMod.home.showVaultsHeader !== undefined ? { showVaultsHeader: spMod.home.showVaultsHeader } : {}),
      ...(spMod.home.replaceWidgetsWithSearch !== undefined ? { replaceWidgetsWithSearch: spMod.home.replaceWidgetsWithSearch } : {}),
      ...(spMod.home.rotation !== undefined ? { rotation: spMod.home.rotation } : {}),
      presets: nextPresets,
      spaces: nextSpaces,
      widgets: defaultSp?.widgets ?? [],
      activeSpaceId: nextSpaces.some((s) => s.id === spMod.home.activeSpaceId) ? spMod.home.activeSpaceId : (defaultSp?.id ?? 'default'),
    };

    if (spMod.navigation) {
      const validIds = new Set(nextSpaces.map((s) => s.id));
      const fixTarget = (t: any) => (t?.kind === 'space' && !validIds.has(t.spaceId) ? { kind: 'home' as const } : t);
      patch.navigation = {
        ...(spMod.navigation.startTarget ? { startTarget: fixTarget(spMod.navigation.startTarget) } : {}),
        ...(spMod.navigation.homeTarget ? { homeTarget: fixTarget(spMod.navigation.homeTarget) } : {}),
        ...(spMod.navigation.homeMatchesStart !== undefined ? { homeMatchesStart: spMod.navigation.homeMatchesStart } : {}),
      };
    }
  }

  if (wanted.has('editor') && profile.modules.editor) {
    patch.editor = { ...profile.modules.editor };
  }

  if (wanted.has('hotkeys') && profile.modules.hotkeys) {
    const clean: Record<string, string | null> = opts.mode === 'merge' ? { ...current.hotkeys } : {};
    for (const [k, v] of Object.entries(profile.modules.hotkeys)) {
      if (isSafeKey(k)) clean[k] = v;
    }
    patch.hotkeys = clean;
  }

  if (wanted.has('wordStats') && profile.modules.wordStats) patch.wordStats = { ...profile.modules.wordStats };
  if (wanted.has('locale') && profile.modules.locale) patch.locale = { ...profile.modules.locale };

  return { patch, skippedRefs, strippedCustomWidgets, sanitizedSkins, warnings };
}
