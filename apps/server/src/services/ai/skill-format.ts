import path from 'node:path';
import { unzipSync } from 'fflate';
import { parse as parseYaml } from 'yaml';
import { AI_SKILL_NAME } from '@vault/shared';

/**
 * The Agent Skills format (agentskills.io, 2.14): a folder with `SKILL.md` – YAML frontmatter (`name`,
 * `description`, optional `license`, `compatibility`, `metadata`, `allowed-tools`) and Markdown instructions –
 * plus optional `scripts/`, `references/` and `assets/`. Parsing and unpacking only; storing is `skills.ts`.
 */

export const SKILL_LIMITS = {
  /** Bytes of one skill (all its files). */
  skillBytes: 10 * 1024 * 1024,
  files: 200,
  /** Bytes unpacked from one archive (several skills). */
  archiveBytes: 50 * 1024 * 1024,
  /** Characters of SKILL.md. */
  bodyChars: 200_000,
  /** Own skills of one user (each up to `skillBytes`). */
  perUser: 200,
};

/** Spec: lowercase letters, digits and single hyphens, not at the start or end, at most 64 characters. */
export const SKILL_NAME = AI_SKILL_NAME;

export class SkillError extends Error {}

export interface SkillFile {
  /** Path inside the skill folder, `/`-separated (`scripts/run.py`). */
  path: string;
  data: Uint8Array;
}

export interface ParsedSkill {
  name: string;
  description: string;
  /** Markdown after the frontmatter. */
  body: string;
  /** The other fields of the frontmatter (license, compatibility, metadata, allowed-tools …). */
  meta: Record<string, unknown>;
  files: SkillFile[];
  /** Notes for the user (name taken from the folder …). */
  warnings: string[];
}

/** A name in the spec's form made from any text (folder names like "My Skill" → "my-skill"). */
export function skillSlug(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
}

/** Frontmatter and body of a SKILL.md. */
export function parseSkillMd(text: string, folder = ''): Omit<ParsedSkill, 'files'> {
  const src = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(src);
  if (!m) throw new SkillError('SKILL.md beginnt nicht mit einem YAML-Kopf (---)');
  let head: unknown;
  try {
    head = parseYaml(m[1]);
  } catch (e) {
    throw new SkillError(`YAML-Kopf der SKILL.md ist ungültig: ${(e as Error).message.split('\n')[0]}`);
  }
  if (!head || typeof head !== 'object' || Array.isArray(head)) throw new SkillError('Der YAML-Kopf der SKILL.md muss Felder enthalten (name, description)');
  const { name: rawName, description: rawDesc, ...meta } = head as Record<string, unknown>;
  const warnings: string[] = [];
  const description = typeof rawDesc === 'string' ? rawDesc.trim() : '';
  if (!description) throw new SkillError('In der SKILL.md fehlt „description“');
  if (description.length > 1024) throw new SkillError('„description“ ist länger als 1024 Zeichen');
  let name = typeof rawName === 'string' ? rawName.trim() : '';
  if (!SKILL_NAME.test(name)) {
    const fixed = skillSlug(name || folder);
    if (!SKILL_NAME.test(fixed)) throw new SkillError(name ? `Ungültiger Name „${name}“ (nur a–z, 0–9 und Bindestriche)` : 'In der SKILL.md fehlt „name“');
    warnings.push(name ? `Name „${name}“ angepasst zu „${fixed}“` : `Name aus dem Ordner übernommen: „${fixed}“`);
    name = fixed;
  }
  const body = src.slice(m[0].length).trim();
  if (body.length > SKILL_LIMITS.bodyChars) throw new SkillError('SKILL.md ist zu lang');
  return { name, description, body, meta: jsonMeta(meta), warnings };
}

/** Frontmatter fields as plain JSON (YAML dates become strings). */
function jsonMeta(meta: Record<string, unknown>): Record<string, unknown> {
  try {
    return JSON.parse(JSON.stringify(meta)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * A safe path inside a skill: `/`-separated, no `..`, not absolute, no hidden system folders. Null when it has to be
 * left out.
 */
export function safeSkillPath(raw: string): string | null {
  const p = raw.replace(/\\/g, '/');
  if (p.startsWith('/') || /^[a-zA-Z]:/.test(p)) return null;
  const parts = p.split('/').filter((s) => s && s !== '.');
  if (!parts.length || parts.some((s) => s === '..' || s.includes('\0'))) return null;
  if (parts[0] === '__MACOSX' || parts.at(-1) === '.DS_Store') return null;
  return parts.join('/');
}

/**
 * The skills in a zip archive (`.zip` or `.skill`): every folder with a `SKILL.md` is one skill, its files are
 * everything below it. Sizes are checked before anything is inflated (zip bombs), paths are normalised (zip slip).
 */
export function skillsFromZip(zip: Uint8Array, only?: string): ParsedSkill[] {
  let total = 0;
  let count = 0;
  // Only a folder of the archive (a GitHub folder inside the repository's zip; "*/" = below any top folder).
  const inside = (name: string) => {
    if (!only) return true;
    const any = only.startsWith('*/');
    const rel = any ? name.split('/').slice(1).join('/') : name;
    const prefix = any ? only.slice(2) : only;
    return rel === prefix || rel.startsWith(`${prefix}/`);
  };
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(zip, {
      filter: (f) => {
        if (f.name.endsWith('/') || !safeSkillPath(f.name) || !inside(f.name)) return false;
        count++;
        total += f.originalSize;
        if (count > SKILL_LIMITS.files * 10) throw new SkillError('Das Archiv enthält zu viele Dateien');
        if (total > SKILL_LIMITS.archiveBytes) throw new SkillError(`Das Archiv ist entpackt größer als ${SKILL_LIMITS.archiveBytes / 1024 / 1024} MB`);
        return true;
      },
    });
  } catch (e) {
    if (e instanceof SkillError) throw e;
    throw new SkillError('Die Datei ist kein gültiges Zip-Archiv');
  }
  const files = Object.entries(entries).map(([name, data]) => ({ path: safeSkillPath(name)!, data }));
  // Inflated sizes may lie in the header: count again.
  if (files.reduce((n, f) => n + f.data.length, 0) > SKILL_LIMITS.archiveBytes) throw new SkillError('Das Archiv ist entpackt zu groß');
  const roots = files
    .filter((f) => path.posix.basename(f.path) === 'SKILL.md')
    .map((f) => path.posix.dirname(f.path))
    .map((d) => (d === '.' ? '' : d))
    // A SKILL.md inside another skill (e.g. an example in assets/) belongs to that skill.
    .sort((a, b) => a.length - b.length)
    .filter((d, i, all) => !all.slice(0, i).some((r) => r === '' || d.startsWith(`${r}/`)));
  if (!roots.length) throw new SkillError(only ? 'In diesem Ordner ist keine SKILL.md' : 'Im Archiv ist keine SKILL.md');
  return roots.map((root) => {
    const own = files
      .filter((f) => (root ? f.path.startsWith(`${root}/`) : true))
      .map((f) => ({ path: root ? f.path.slice(root.length + 1) : f.path, data: f.data }));
    return skillFromFiles(own, path.posix.basename(root));
  });
}

/** One skill from its files (SKILL.md plus the rest), checked against the limits. */
export function skillFromFiles(files: SkillFile[], folder = ''): ParsedSkill {
  const md = files.find((f) => f.path === 'SKILL.md');
  if (!md) throw new SkillError('SKILL.md fehlt');
  const parsed = parseSkillMd(Buffer.from(md.data).toString('utf8'), folder);
  const rest = files.filter((f) => f.path !== 'SKILL.md');
  if (rest.length > SKILL_LIMITS.files) throw new SkillError(`Skill „${parsed.name}“ hat mehr als ${SKILL_LIMITS.files} Dateien`);
  if (files.reduce((n, f) => n + f.data.length, 0) > SKILL_LIMITS.skillBytes) throw new SkillError(`Skill „${parsed.name}“ ist größer als ${SKILL_LIMITS.skillBytes / 1024 / 1024} MB`);
  if (folder && skillSlug(folder) !== parsed.name && !parsed.warnings.length) parsed.warnings.push(`Ordner „${folder}“ und Name „${parsed.name}“ weichen ab`);
  return { ...parsed, files: rest };
}

/**
 * Text of a skill command with `$ARGUMENTS` replaced (like Claude Code). Without the placeholder the arguments are
 * appended. `$1` … is left alone: skill bodies are full of shell code.
 */
export function fillArguments(body: string, args: string): string {
  const a = args.trim();
  if (body.includes('$ARGUMENTS')) return body.replace(/\$ARGUMENTS\b/g, () => a);
  return a ? `${body}\n\nARGUMENTS: ${a}` : body;
}
