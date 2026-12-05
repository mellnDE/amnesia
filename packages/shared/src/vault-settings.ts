import { coursePathSchema, type CoursePath } from './course-path.js';
import { z } from 'zod';
import { isSafeKey } from './theme-sanitize.js';

/**
 * Vault configuration shared by all members, stored in the vault itself under `.vault/`
 * (like Obsidian's `.obsidian` folder) so it travels with the files:
 *   .vault/settings.json    this schema
 *   .vault/order.json       custom file order: { "<folder>": ["name", …] } ("" = root)
 *   .vault/snippets/*.css   CSS snippets applied for all members (each member can turn them off)
 *
 * Every field falls back to its default, so a hand-edited or partly broken file never breaks the vault.
 */
export const VAULT_DIR = '.vault';
export const VAULT_SETTINGS_FILE = '.vault/settings.json';
export const VAULT_ORDER_FILE = '.vault/order.json';
export const VAULT_SNIPPETS_DIR = '.vault/snippets';

const folderSchema = z.string().trim().max(300).regex(/^[^\\:*?"<>|]*$/, 'Ungültiger Ordner');
const formatSchema = z.string().trim().min(1).max(60);

/* Strict field definitions (API patches); the file is read leniently field by field (see lenient()). */
const structureShape = {
  /** File tree order: alphabetical or the custom drag & drop order (.vault/order.json). */
  sort: z.enum(['alphabetical', 'custom']),
  foldersFirst: z.boolean(),
  /** Entries not yet placed in the custom order. */
  unsorted: z.enum(['start', 'end']),
};

const filesShape = {
  /** Where new notes go: vault root, folder of the current note, or a fixed folder. */
  newNoteLocation: z.enum(['root', 'current', 'folder']),
  newNoteFolder: folderSchema,
  /** Where pasted/dropped attachments go. */
  attachmentLocation: z.enum(['same', 'subfolder', 'folder']),
  attachmentFolder: folderSchema,
  /** Name of the subfolder next to the note (attachmentLocation = subfolder). */
  attachmentSubfolder: folderSchema,
  linkFormat: z.enum(['shortest', 'relative', 'absolute']),
  useWikilinks: z.boolean(),
  /** Rewrite links in other notes when a file is renamed or moved. */
  updateLinks: z.boolean(),
  /** Deleted files: vault trash (.trash) or permanently. */
  deleteMode: z.enum(['trash', 'permanent']),
};

const tocShape = {
  linkStyle: z.enum(['wikilink', 'markdown', 'text']),
  listStyle: z.enum(['bullet', 'numbered']),
  minLevel: z.number().int().min(1).max(6),
  maxLevel: z.number().int().min(1).max(6),
  indent: z.enum(['2', '4', 'tab']),
  title: z.string().max(100),
  autoUpdate: z.boolean(),
};

const dailyNotesShape = {
  folder: folderSchema,
  /** Date format of the file name (tokens: YYYY, MM, DD, dddd …). */
  format: formatSchema,
  /** Template note (path) used for new daily notes. */
  template: z.string().trim().max(300),
};

const templatesShape = {
  folder: folderSchema,
  dateFormat: formatSchema,
  timeFormat: formatSchema,
};

const historyShape = {
  /** Minimum minutes between two versions of a file. */
  intervalMinutes: z.number().int().min(1).max(1440),
  /** Versions kept per file (0 = unlimited). */
  maxVersions: z.number().int().min(0).max(10000),
  /** Versions older than this are removed (0 = keep forever). */
  maxDays: z.number().int().min(0).max(3650),
};

const snippetListSchema = z.array(z.string().max(100)).max(100);
/** 2.26 (T5): the vault is a course – it opens in the course view (chapters, lessons, each reader's progress). */
const courseShape = {
  enabled: z.boolean(),
  /** 2.27: a passed quiz (or a mini app's score) marks its lesson as done. */
  autoDone: z.boolean(),
  /** 2.27: the learning path (before, after; like roadmap.sh). */
  path: coursePathSchema.nullable(),
};

/** Object whose invalid fields are dropped (→ default) instead of failing the whole file. */
function lenient(shape: Record<string, z.ZodType>) {
  return z.object(Object.fromEntries(Object.entries(shape).map(([k, t]) => [k, t.optional().catch(undefined)]))).catch({});
}

export const vaultSettingsSchema = z
  .object({
    structure: lenient(structureShape).optional(),
    files: lenient(filesShape).optional(),
    toc: lenient(tocShape).optional(),
    dailyNotes: lenient(dailyNotesShape).optional(),
    templates: lenient(templatesShape).optional(),
    history: lenient(historyShape).optional(),
    course: lenient(courseShape).optional(),
    /** File names (without .css) of active snippets in .vault/snippets. */
    snippets: snippetListSchema.optional().catch(undefined),
  })
  .passthrough()
  .catch({});

export type VaultSettingsInput = z.infer<typeof vaultSettingsSchema>;

export const VAULT_SETTINGS_DEFAULTS = {
  structure: { sort: 'alphabetical' as 'alphabetical' | 'custom', foldersFirst: true, unsorted: 'end' as 'start' | 'end' },
  files: {
    newNoteLocation: 'root' as 'root' | 'current' | 'folder',
    newNoteFolder: '',
    attachmentLocation: 'same' as 'same' | 'subfolder' | 'folder',
    attachmentFolder: 'Anhänge',
    attachmentSubfolder: 'Anhänge',
    linkFormat: 'shortest' as 'shortest' | 'relative' | 'absolute',
    useWikilinks: true,
    updateLinks: true,
    deleteMode: 'trash' as 'trash' | 'permanent',
  },
  toc: {
    linkStyle: 'wikilink' as 'wikilink' | 'markdown' | 'text',
    listStyle: 'bullet' as 'bullet' | 'numbered',
    minLevel: 2,
    maxLevel: 6,
    indent: '2' as '2' | '4' | 'tab',
    title: '',
    autoUpdate: false,
  },
  dailyNotes: { folder: '', format: 'YYYY-MM-DD', template: '' },
  templates: { folder: 'Vorlagen', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' },
  history: { intervalMinutes: 5, maxVersions: 200, maxDays: 0 },
  course: { enabled: false, autoDone: true, path: null as CoursePath | null },
  snippets: [] as string[],
};

export type VaultSettings = typeof VAULT_SETTINGS_DEFAULTS;
export type TocSettings = VaultSettings['toc'];

/** Effective settings: stored values (validated field by field) over the defaults. */
export function resolveVaultSettings(raw: unknown): VaultSettings {
  const v = vaultSettingsSchema.parse(raw ?? {}) as Record<string, any>;
  const d = VAULT_SETTINGS_DEFAULTS;
  const section = <K extends keyof VaultSettings>(k: K) => ({ ...(d[k] as object), ...clean(v[k]) }) as VaultSettings[K];
  return {
    structure: section('structure'),
    files: section('files'),
    toc: section('toc'),
    dailyNotes: section('dailyNotes'),
    templates: section('templates'),
    history: section('history'),
    course: section('course'),
    snippets: Array.isArray(v.snippets) ? v.snippets : [],
  };
}

/** Drops undefined values (fields that failed validation fall back to defaults). */
function clean(o: unknown): Record<string, unknown> {
  if (!o || typeof o !== 'object') return {};
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

/** Patch for PUT /vaults/:id/settings: sections are merged, unknown keys in the file are kept. */
export const vaultSettingsPatchSchema = z
  .object({
    structure: z.object(structureShape).partial().strict(),
    files: z.object(filesShape).partial().strict(),
    toc: z.object(tocShape).partial().strict(),
    dailyNotes: z.object(dailyNotesShape).partial().strict(),
    templates: z.object(templatesShape).partial().strict(),
    history: z.object(historyShape).partial().strict(),
    course: z.object(courseShape).partial().strict(),
    snippets: snippetListSchema,
  })
  .partial()
  .strict();

export type VaultSettingsPatch = z.infer<typeof vaultSettingsPatchSchema>;

/** Snippet names: letters, digits, space, dot, dash, underscore. */
export const snippetNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[\p{L}\p{N} ._-]+$/u, 'Nur Buchstaben, Ziffern, Leerzeichen, „.“, „_“ und „-“');

/**
 * CSS applied for other users must not leak requests to third parties: @import and url() other
 * than data: URIs are removed (also used for snippets shown to the author).
 */
export function sanitizeSharedCss(css: string): string {
  // Canonical form first, so nothing hides behind comments or escapes (u\72l(, @\69mport, u/**/rl( …).
  // Repeated until nothing changes: an escaped backslash would otherwise become a new escape after one pass.
  let plain = css;
  for (let i = 0; i < 8; i++) {
    const next = plain
      .replace(/\/\*[\s\S]*?(\*\/|$)/g, '')
      .replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?/g, (_, hex: string) => {
        const cp = parseInt(hex, 16);
        return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '\uFFFD';
      })
      .replace(/\\([^\n\r\f0-9a-fA-F])/g, '$1');
    if (next === plain) break;
    plain = next;
  }
  // Whatever escapes are left (deeper nesting) are dropped rather than handed to the browser.
  plain = plain.replace(/\\/g, '');
  return plain
    .replace(/@import[^;]*;?/gi, '/* Import entfernt */')
    // An unclosed url( runs to the end of the style sheet (CSS closes it there), so it counts too.
    .replace(/url\s*\((?!\s*['"]?data:)[^)]*(\)|$)/gi, 'none /* Adresse entfernt */')
    // Functions that take a plain string as an image address.
    .replace(/(?<![\w-])(?:-webkit-)?(?:image-set|image|cross-fade)\s*\(/gi, 'none /* entfernt */ (')
    .replace(/<\/style/gi, '<\\/style');
}

/** Applies a patch to the stored file content (sections merged, snippet list replaced, unknown keys kept). */
export function mergeVaultSettings(stored: unknown, patch: VaultSettingsPatch): Record<string, unknown> {
  const base = (stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}) as Record<string, any>;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(base)) {
    if (isSafeKey(k)) out[k] = v;
  }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || !isSafeKey(k)) continue;
    if (Array.isArray(v)) {
      out[k] = v;
    } else {
      const merged: Record<string, unknown> = {};
      if (base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
        for (const [bk, bv] of Object.entries(base[k] as Record<string, unknown>)) {
          if (isSafeKey(bk)) merged[bk] = bv;
        }
      }
      for (const [vk, vv] of Object.entries(v as Record<string, unknown>)) {
        if (isSafeKey(vk)) merged[vk] = vv;
      }
      out[k] = merged;
    }
  }
  return out;
}
