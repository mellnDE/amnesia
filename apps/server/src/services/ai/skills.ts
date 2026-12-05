import fs from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { stringify as stringifyYaml } from 'yaml';
import type { AiSkillAdminDTO, AiSkillDetail, AiSkillDTO, AiSkillFile, AiSkillImportResult, AiSkillPatch, UserDTO } from '@vault/shared';
import { now, type Database, type Row } from '../../db.js';
import { badRequest, conflict, forbidden, notFound } from '../../errors.js';
import { newId, type UserService } from '../users.js';
import { fetchPublic, WebError } from './web.js';
import { SKILL_LIMITS, SkillError, skillFromFiles, skillsFromZip, type ParsedSkill, type SkillFile } from './skill-format.js';
import { parseJson } from './ai-util.js';

/**
 * Skills of Ask AI (2.14): the admin's global ones (owner NULL, for everyone or chosen users and groups) and each
 * user's own. Text lives in `ai_skills`, the files (scripts, references, assets) under `DATA_DIR/ai-skills/<id>/`.
 */

/** Largest upload or download of a skill archive. */
export const SKILL_UPLOAD_MAX = 30 * 1024 * 1024;

export class SkillService {
  readonly dir: string;

  constructor(
    private db: Database,
    dataDir: string,
    private users: UserService,
    /** Server settings of skills (switched off, users may add their own). */
    private settings: () => { enabled: boolean; userSkills: boolean },
  ) {
    this.dir = path.join(dataDir, 'ai-skills');
  }

  /* ---------------- reading ---------------- */

  private off(userId: string): Set<string> {
    return new Set(this.users.userSettings(userId).ai.skillsOff ?? []);
  }

  private dto(r: Row, off: Set<string>): AiSkillDTO {
    const files = parseJson<AiSkillFile[]>(r.files_json, []);
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      scope: r.owner_id ? 'own' : 'global',
      enabled: !!r.enabled,
      active: !!r.enabled && !off.has(r.id),
      files,
      hasScripts: files.some((f) => f.path.startsWith('scripts/')),
      source: r.source,
      meta: parseJson<Record<string, unknown>>(r.meta_json, {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  /** The skills a user may use: their own (when users may have some) and the global ones they are allowed. */
  private visibleRows(user: UserDTO): Row[] {
    const s = this.settings();
    if (!s.enabled) return [];
    return this.db.all(
      `SELECT * FROM ai_skills s
       WHERE (s.owner_id = ? AND ? = 1)
          OR (s.owner_id IS NULL AND s.enabled = 1 AND (
                s.access = 'all'
                OR EXISTS (SELECT 1 FROM ai_skill_users su WHERE su.skill_id = s.id AND su.user_id = ?)
                OR EXISTS (SELECT 1 FROM ai_skill_groups sg JOIN group_members gm ON gm.group_id = sg.group_id WHERE sg.skill_id = s.id AND gm.user_id = ?)))
       ORDER BY s.name, s.owner_id IS NULL`,
      user.id,
      s.userSkills ? 1 : 0,
      user.id,
      user.id,
    );
  }

  list(user: UserDTO): AiSkillDTO[] {
    const off = this.off(user.id);
    return this.visibleRows(user).map((r) => this.dto(r, off));
  }

  private visibleRow(user: UserDTO, id: string): Row {
    const r = this.visibleRows(user).find((x) => x.id === id);
    if (!r) throw notFound('Skill nicht gefunden');
    return r;
  }

  detail(user: UserDTO, id: string): AiSkillDetail {
    const r = this.visibleRow(user, id);
    return { ...this.dto(r, this.off(user.id)), body: r.body };
  }

  /** Skills by id that the user may use now (enabled; unknown ids are left out). */
  usable(user: UserDTO, ids: string[]): AiSkillDetail[] {
    if (!ids.length) return [];
    const off = this.off(user.id);
    const rows = this.visibleRows(user);
    return ids
      .map((id) => rows.find((r) => r.id === id && r.enabled))
      .filter((r): r is Row => !!r)
      .map((r) => ({ ...this.dto(r, off), body: r.body }));
  }

  /** Active skills for the model to choose from (by name and description). */
  active(user: UserDTO): AiSkillDTO[] {
    return this.list(user).filter((s) => s.active);
  }

  /** A skill the user may use, by name (the model calls them by name); own ones first. */
  byName(user: UserDTO, name: string): AiSkillDetail | null {
    const off = this.off(user.id);
    const rows = this.visibleRows(user).filter((r) => r.name === name && r.enabled);
    const r = rows.find((x) => x.owner_id) ?? rows[0];
    return r ? { ...this.dto(r, off), body: r.body } : null;
  }

  /** A file of a skill (safe path inside its folder). */
  readFile(skillId: string, rel: string): Buffer {
    const base = path.join(this.dir, skillId);
    const file = path.resolve(base, rel);
    if (!file.startsWith(base + path.sep)) throw badRequest('Ungültiger Pfad');
    try {
      return fs.readFileSync(file);
    } catch {
      throw notFound('Datei nicht gefunden');
    }
  }

  /** All files of a skill (for the sandbox). */
  files(skillId: string): SkillFile[] {
    const r = this.db.get<{ files_json: string }>('SELECT files_json FROM ai_skills WHERE id = ?', skillId);
    return parseJson<AiSkillFile[]>(r?.files_json, []).map((f) => ({ path: f.path, data: this.readFile(skillId, f.path) }));
  }

  /* ---------------- writing ---------------- */

  /** Who writes: a user for their own skills (if allowed), `null` = the admin for global ones. */
  private checkOwner(owner: string | null) {
    const s = this.settings();
    if (owner && !s.userSkills) throw forbidden('Eigene Skills sind auf diesem Server abgeschaltet');
  }

  private ownRow(owner: string | null, id: string): Row {
    const r = this.db.get('SELECT * FROM ai_skills WHERE id = ?', id);
    if (!r || (r.owner_id ?? null) !== owner) throw notFound('Skill nicht gefunden');
    return r;
  }

  private writeFiles(id: string, files: SkillFile[]) {
    const base = path.join(this.dir, id);
    fs.rmSync(base, { recursive: true, force: true });
    fs.mkdirSync(base, { recursive: true });
    for (const f of files) {
      const file = path.resolve(base, f.path);
      if (!file.startsWith(base + path.sep)) continue;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, f.data, { mode: 0o644 });
    }
  }

  /** Stores parsed skills (new, or replacing one of the same name when `replace`). */
  private store(owner: string | null, parsed: ParsedSkill[], source: AiSkillDTO['source'], replace: boolean): string[] {
    this.checkOwner(owner);
    const names = parsed.map((p) => p.name);
    const twice = names.find((n, i) => names.indexOf(n) !== i);
    if (twice) throw badRequest(`Der Skill „${twice}“ ist mehrfach enthalten`);
    const existing = new Map(
      this.db
        .all<{ id: string; name: string }>(`SELECT id, name FROM ai_skills WHERE ${owner ? 'owner_id = ?' : 'owner_id IS NULL'}`, ...(owner ? [owner] : []))
        .map((r) => [r.name, r.id]),
    );
    const clash = names.filter((n) => existing.has(n));
    if (owner && existing.size + names.length - clash.length > SKILL_LIMITS.perUser) throw badRequest(`Höchstens ${SKILL_LIMITS.perUser} eigene Skills`);
    if (clash.length && !replace) throw conflict(`Es gibt schon einen Skill mit dem Namen ${clash.map((n) => `„${n}“`).join(', ')}. Ersetzen?`);
    const ids: string[] = [];
    this.db.transaction(() => {
      for (const p of parsed) {
        const files = p.files.map((f) => ({ path: f.path, size: f.data.length }));
        const at = now();
        const old = existing.get(p.name);
        const id = old ?? newId();
        if (old) {
          this.db.run(
            'UPDATE ai_skills SET description = ?, body = ?, meta_json = ?, files_json = ?, source = ?, updated_at = ? WHERE id = ?',
            p.description,
            p.body,
            JSON.stringify(p.meta),
            JSON.stringify(files),
            source,
            at,
            id,
          );
        } else {
          this.db.run(
            'INSERT INTO ai_skills (id, owner_id, name, description, body, meta_json, files_json, enabled, access, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)',
            id,
            owner,
            p.name,
            p.description,
            p.body,
            JSON.stringify(p.meta),
            JSON.stringify(files),
            'all',
            source,
            at,
            at,
          );
        }
        ids.push(id);
      }
    });
    parsed.forEach((p, i) => this.writeFiles(ids[i], p.files));
    return ids;
  }

  /** Import from an uploaded file: a zip / .skill archive (one or more skills) or a single SKILL.md. */
  importFile(owner: string | null, name: string, data: Buffer, replace = false): { ids: string[]; warnings: string[] } {
    if (data.length > SKILL_UPLOAD_MAX) throw badRequest(`Die Datei ist größer als ${SKILL_UPLOAD_MAX / 1024 / 1024} MB`);
    const parsed = this.parse(name, data);
    return { ids: this.store(owner, parsed, 'upload', replace), warnings: parsed.flatMap((p) => p.warnings) };
  }

  private parse(name: string, data: Buffer, only?: string): ParsedSkill[] {
    try {
      const isZip = data.length > 4 && data[0] === 0x50 && data[1] === 0x4b;
      if (isZip) return skillsFromZip(new Uint8Array(data), only);
      if (/\.(zip|skill)$/i.test(name)) throw new SkillError('Die Datei ist kein gültiges Zip-Archiv');
      const folder = path.basename(name).toLowerCase() === 'skill.md' ? '' : path.basename(name).replace(/\.md$/i, '');
      return [skillFromFiles([{ path: 'SKILL.md', data: new Uint8Array(data) }], folder)];
    } catch (e) {
      if (e instanceof SkillError) throw badRequest(e.message);
      throw e;
    }
  }

  /**
   * Import from an address: a zip / .skill file, a SKILL.md, or a GitHub folder or file
   * (github.com/<owner>/<repo>/tree|blob/<branch>/<path>) – loaded like a web page (public addresses only).
   */
  async importUrl(owner: string | null, url: string, replace = false): Promise<{ ids: string[]; warnings: string[] }> {
    this.checkOwner(owner);
    const gh = githubSource(url);
    let page;
    try {
      page = await fetchPublic(gh?.download ?? url, { maxBytes: SKILL_UPLOAD_MAX, timeoutMs: 30_000 });
    } catch (e) {
      throw badRequest(e instanceof WebError ? `Laden fehlgeschlagen: ${e.message}` : 'Laden fehlgeschlagen');
    }
    const parsed = this.parse(gh?.file ?? new URL(url).pathname, page.body, gh?.folder);
    return { ids: this.store(owner, parsed, 'url', replace), warnings: parsed.flatMap((p) => p.warnings) };
  }

  /** A skill written in the dialog (no files). */
  create(owner: string | null, input: { name: string; description: string; body: string; enabled?: boolean }): string {
    const parsed: ParsedSkill = { name: input.name, description: input.description, body: input.body, meta: {}, files: [], warnings: [] };
    const [id] = this.store(owner, [parsed], 'manual', false);
    if (input.enabled === false) this.db.run('UPDATE ai_skills SET enabled = 0 WHERE id = ?', id);
    return id;
  }

  update(owner: string | null, id: string, patch: AiSkillPatch) {
    this.checkOwner(owner);
    const r = this.ownRow(owner, id);
    if (patch.name && patch.name !== r.name) {
      const taken = this.db.get(`SELECT 1 FROM ai_skills WHERE name = ? AND id <> ? AND ${owner ? 'owner_id = ?' : 'owner_id IS NULL'}`, patch.name, id, ...(owner ? [owner] : []));
      if (taken) throw conflict(`Es gibt schon einen Skill mit dem Namen „${patch.name}“`);
    }
    this.db.transaction(() => {
      this.db.run(
        'UPDATE ai_skills SET name = ?, description = ?, body = ?, enabled = ?, access = ?, updated_at = ? WHERE id = ?',
        patch.name ?? r.name,
        patch.description ?? r.description,
        patch.body ?? r.body,
        patch.enabled === undefined ? r.enabled : patch.enabled ? 1 : 0,
        owner ? 'all' : (patch.access ?? r.access),
        now(),
        id,
      );
      if (owner) return;
      if (patch.users) {
        this.db.run('DELETE FROM ai_skill_users WHERE skill_id = ?', id);
        for (const u of new Set(patch.users)) this.db.run('INSERT OR IGNORE INTO ai_skill_users (skill_id, user_id) SELECT ?, id FROM users WHERE id = ?', id, u);
      }
      if (patch.groups) {
        this.db.run('DELETE FROM ai_skill_groups WHERE skill_id = ?', id);
        for (const g of new Set(patch.groups)) this.db.run('INSERT OR IGNORE INTO ai_skill_groups (skill_id, group_id) SELECT ?, id FROM groups WHERE id = ?', id, g);
      }
    });
  }

  delete(owner: string | null, id: string) {
    this.ownRow(owner, id);
    this.db.run('DELETE FROM ai_skills WHERE id = ?', id);
    fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
  }

  /** Files of skills whose owner is gone (cascade in the database) are removed. */
  cleanup() {
    if (!fs.existsSync(this.dir)) return;
    const ids = new Set(this.db.all<{ id: string }>('SELECT id FROM ai_skills').map((r) => r.id));
    for (const name of fs.readdirSync(this.dir)) if (!ids.has(name)) fs.rmSync(path.join(this.dir, name), { recursive: true, force: true });
  }

  /** The skill as a zip in the Agent Skills layout (`<name>/SKILL.md` plus its files). */
  exportZip(user: UserDTO | null, id: string): { name: string; data: Uint8Array } {
    const r = user ? this.visibleRow(user, id) : this.ownRow(null, id);
    const meta = parseJson<Record<string, unknown>>(r.meta_json, {});
    const md = `---\n${stringifyYaml({ name: r.name, description: r.description, ...meta }).trim()}\n---\n\n${r.body}\n`;
    const entries: Record<string, Uint8Array> = { [`${r.name}/SKILL.md`]: strToU8(md) };
    for (const f of parseJson<AiSkillFile[]>(r.files_json, [])) entries[`${r.name}/${f.path}`] = new Uint8Array(this.readFile(r.id, f.path));
    return { name: `${r.name}.zip`, data: zipSync(entries) };
  }

  /* ---------------- admin ---------------- */

  adminList(): AiSkillAdminDTO[] {
    return this.db.all('SELECT * FROM ai_skills WHERE owner_id IS NULL ORDER BY name').map((r) => ({
      ...this.dto(r, new Set()),
      body: r.body,
      access: r.access,
      users: this.db.all<{ user_id: string }>('SELECT user_id FROM ai_skill_users WHERE skill_id = ?', r.id).map((x) => x.user_id),
      groups: this.db.all<{ group_id: string }>('SELECT group_id FROM ai_skill_groups WHERE skill_id = ?', r.id).map((x) => x.group_id),
    }));
  }

  /** Result of an import for the client: the stored skills as the importer sees them. */
  importResult(user: UserDTO | null, r: { ids: string[]; warnings: string[] }): AiSkillImportResult {
    const off = user ? this.off(user.id) : new Set<string>();
    const rows = r.ids.map((id) => this.db.get('SELECT * FROM ai_skills WHERE id = ?', id)).filter((x): x is Row => !!x);
    return { skills: rows.map((row) => this.dto(row, off)), warnings: r.warnings };
  }
}

/**
 * A GitHub address as something to download: a folder (`/tree/<branch>/<path>`) or the whole repository becomes the
 * repository's zip (only the folder is read), a file (`/blob/…`) its raw content.
 */
export function githubSource(url: string): { download: string; folder?: string; file?: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.hostname !== 'github.com') return null;
  const [owner, repo, kind, branch, ...rest] = u.pathname.split('/').filter(Boolean);
  if (!owner || !repo) return null;
  const name = repo.replace(/\.git$/, '');
  if (kind === 'blob' && branch && rest.length) {
    return { download: `https://raw.githubusercontent.com/${owner}/${name}/${branch}/${rest.join('/')}`, file: rest.at(-1) };
  }
  const ref = kind === 'tree' && branch ? `refs/heads/${branch}` : 'HEAD';
  // GitHub redirects to codeload; the zip's top folder is "<repo>-<branch>": any top folder counts.
  return { download: `https://github.com/${owner}/${name}/archive/${ref}.zip`, folder: kind === 'tree' && rest.length ? `*/${rest.join('/')}` : undefined };
}
