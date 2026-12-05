import {
  COURSE_MAP_LIMITS,
  courseNamed,
  courseNodeKey,
  resolveCourseEnd,
  type CourseAreaColor,
  type AiCourseAreasCard,
  type CourseAreaDTO,
  type CourseAreaEnd,
  type CourseAreaStepResolved,
  type CourseLinkDTO,
  type CourseLinkInput,
  type CourseLinkPatch,
  type CourseMapEnd,
  type CoursePath,
  type CourseSummaryDTO,
} from '@vault/shared';
import { now, type Database } from '../db.js';
import { badRequest, forbidden, notFound } from '../errors.js';
import { newId } from './users.js';

interface AreaRow {
  id: string;
  name: string;
  color: string;
  position: number;
}
interface LinkRow {
  id: string;
  from_vault: string | null;
  from_title: string;
  to_vault: string | null;
  to_title: string;
  why: string;
  guide: string;
  needs_json: string;
  origin: string | null;
}

const areaDto = (r: AreaRow): CourseAreaDTO => ({ id: r.id, name: r.name, color: r.color as CourseAreaColor, position: r.position });
const needsOf = (r: LinkRow): string[] => {
  try {
    const v = JSON.parse(r.needs_json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};
/** The node key of a planned topic (as the map keys it: `t:` + the title in lower case). */
export const topicKey = (title: string) => courseNodeKey({ vaultId: null, title });
/** The key of a resolved assign step: the course's vault id or the planned topic's key. */
const nodeOf = (st: { vaultId?: string; topic?: string; course: string }) => st.vaultId ?? topicKey(st.topic ?? st.course);
const endOf = (vault: string | null, title: string): CourseMapEnd => ({ vaultId: vault, title });
/** The key of a link end in a rebuild (2.28, C-11): `v:` + vault, a planned topic by its node key. */
const endKey = (e: CourseAreaEnd) => ('vaultId' in e ? `v:${e.vaultId}` : topicKey(e.title));
const rowKey = (vault: string | null, title: string) => (vault ? `v:${vault}` : topicKey(title));

/**
 * What a rebuild leaves for the caller to do in the courses' learning paths (outside the database transaction): a
 * link that came from a path goes out of that path too (else it comes back when the path is saved); a merged topic
 * becomes another name of the course.
 */
export type CoursePathEdit =
  | { vaultId: string; drop: { list: 'prerequisites' | 'next'; end: CourseMapEnd } }
  | { vaultId: string; alias: string };

/** A course as the import matches titles against it (all course vaults of the server, not one reader's). */
export interface CourseRef {
  vaultId: string;
  name: string;
  topic: string | null;
  aliases: string[];
}

/**
 * The central course map (2.28, C): areas, the area of each course and the links between courses. A link made from a
 * course's learning path (`course.path` in its vault settings) remembers that course in `origin` – setting the path
 * again replaces those links; links made on the map have no origin and stay.
 */
export class CourseMapService {
  constructor(private db: Database) {}

  areas(): CourseAreaDTO[] {
    return this.db.all<AreaRow>('SELECT id, name, color, position FROM course_areas ORDER BY position, name').map(areaDto);
  }

  createArea(userId: string | null, name: string, color: CourseAreaColor = 'violet'): CourseAreaDTO {
    const n = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM course_areas')!.n;
    if (n >= COURSE_MAP_LIMITS.areas) throw badRequest('Zu viele Bereiche');
    const same = this.db.get<AreaRow>('SELECT * FROM course_areas WHERE lower(name) = lower(?)', name);
    if (same) return areaDto(same);
    const row: AreaRow = { id: newId(), name, color, position: n };
    this.db.run('INSERT INTO course_areas (id, name, color, position, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)', row.id, name, color, n, userId, now());
    return areaDto(row);
  }

  patchArea(id: string, patch: { name?: string; color?: CourseAreaColor; position?: number }): CourseAreaDTO {
    const row = this.db.get<AreaRow>('SELECT id, name, color, position FROM course_areas WHERE id = ?', id);
    if (!row) throw notFound('Bereich nicht gefunden');
    if (patch.position !== undefined && patch.position !== row.position) {
      // Moved: the others close up around it.
      const ids = this.areas().map((a) => a.id).filter((x) => x !== id);
      ids.splice(Math.min(patch.position, ids.length), 0, id);
      this.db.transaction(() => ids.forEach((x, i) => this.db.run('UPDATE course_areas SET position = ? WHERE id = ?', i, x)));
    }
    if (patch.name !== undefined || patch.color !== undefined) this.db.run('UPDATE course_areas SET name = ?, color = ? WHERE id = ?', patch.name ?? row.name, patch.color ?? row.color, id);
    return areaDto(this.db.get<AreaRow>('SELECT id, name, color, position FROM course_areas WHERE id = ?', id)!);
  }

  deleteArea(id: string): void {
    // Its courses keep their links and go to "Ohne Bereich" (ON DELETE SET NULL).
    if (!this.db.run('DELETE FROM course_areas WHERE id = ?', id).changes) throw notFound('Bereich nicht gefunden');
  }

  /**
   * S-220: non-admins may only rename/recolor/move areas that hold no courses or planned topics of other users
   * (and either were created by them or contain at least one course/topic they may edit). Deleting by a non-admin
   * additionally requires the area to be empty.
   */
  assertAreaEditableBy(areaId: string, userId: string, editableVaultIds: string[], editableTopicKeys: string[], forDelete = false): void {
    const row = this.db.get<{ id: string; created_by: string | null }>('SELECT id, created_by FROM course_areas WHERE id = ?', areaId);
    if (!row) throw notFound('Bereich nicht gefunden');
    const vaultsIn = this.db.all<{ vault_id: string }>('SELECT vault_id FROM course_nodes WHERE area_id = ?', areaId).map((r) => r.vault_id);
    const topicsIn = [...this.liveTopicAreas()].filter(([, a]) => a === areaId).map(([k]) => k);
    const editVaults = new Set(editableVaultIds);
    const editTopics = new Set(editableTopicKeys);
    if (vaultsIn.some((v) => !editVaults.has(v)) || topicsIn.some((k) => !editTopics.has(k))) {
      throw forbidden('Dieser Bereich enthält Kurse oder Themen anderer Benutzer');
    }
    if (forDelete && (vaultsIn.length > 0 || topicsIn.length > 0)) {
      throw forbidden('Nur leere Bereiche können gelöscht werden');
    }
    const touchesOwn = vaultsIn.some((v) => editVaults.has(v)) || topicsIn.some((k) => editTopics.has(k));
    if (row.created_by !== userId && !touchesOwn) {
      throw forbidden('Fremde Bereiche können nur von Admins geändert werden');
    }
  }

  /** The area of each course that has one. */
  areaOf(): Map<string, string> {
    return new Map(this.db.all<{ vault_id: string; area_id: string }>('SELECT vault_id, area_id FROM course_nodes WHERE area_id IS NOT NULL').map((r) => [r.vault_id, r.area_id]));
  }

  setArea(vaultId: string, areaId: string | null): void {
    if (areaId && !this.db.get('SELECT 1 FROM course_areas WHERE id = ?', areaId)) throw notFound('Bereich nicht gefunden');
    this.db.run(
      'INSERT INTO course_nodes (vault_id, area_id, updated_at) VALUES (?, ?, ?) ON CONFLICT(vault_id) DO UPDATE SET area_id = excluded.area_id, updated_at = excluded.updated_at',
      vaultId,
      areaId,
      now(),
    );
  }

  /**
   * A rebuild of the areas as the AI asks for it (2.28, C-7), played through without writing: the card for the
   * approval, or why it cannot be done. Areas go by name (any case); one made by an earlier step counts. An area is
   * only deleted when no course is left in it – any user's course, also ones the asking user cannot see.
   */
  planAreaSteps(steps: CourseAreaStepResolved[]): { card: AiCourseAreasCard } | { error: string } {
    type Sim = { key: string; name: string; color: CourseAreaColor };
    const list: Sim[] = this.areas().map((a) => ({ key: a.id, name: a.name, color: a.color }));
    // Courses by vault id, planned topics by their node key (`t:…`, only ones still named by a link).
    const member = new Map<string, string>([...this.areaOf(), ...this.liveTopicAreas()]);
    const before = new Map(member);
    const fold = (n: string) => n.trim().toLocaleLowerCase('de');
    const named = (n: string) => list.find((a) => fold(a.name) === fold(n));
    const card: AiCourseAreasCard = { steps: [], moves: [] };
    // 2.28 (C-11): the links as "from>to" keys, played through like the areas.
    const edges = new Set(this.db.all<LinkRow>('SELECT * FROM course_links').map((r) => `${rowKey(r.from_vault, r.from_title)}>${rowKey(r.to_vault, r.to_title)}`));
    const live = this.liveTopics();
    const links: NonNullable<AiCourseAreasCard['links']> = [];
    const unlinks: NonNullable<AiCourseAreasCard['unlinks']> = [];
    const merges: NonNullable<AiCourseAreasCard['merges']> = [];
    const missing = (n: string) => ({ error: `Den Bereich „${n}“ gibt es nicht. Vorhanden: ${list.map((a) => a.name).join(', ') || 'keiner'}.` });
    let made = 0;
    for (const st of steps) {
      if (st.op === 'create') {
        if (named(st.name)) continue;
        if (list.length >= COURSE_MAP_LIMITS.areas) return { error: 'Zu viele Bereiche.' };
        const color = st.color ?? 'violet';
        list.push({ key: `new:${made++}`, name: st.name.trim(), color });
        card.steps.push({ op: 'create', name: st.name.trim(), color });
      } else if (st.op === 'link') {
        const f = endKey(st.from);
        const t = endKey(st.to);
        if (f === t) return { error: `„${st.from.name}“ baut nicht auf sich selbst auf.` };
        if (edges.has(`${f}>${t}`)) continue;
        if (edges.size >= COURSE_MAP_LIMITS.links) return { error: 'Zu viele Verknüpfungen.' };
        edges.add(`${f}>${t}`);
        links.push({ from: st.from.name, to: st.to.name, ...(st.why ? { why: st.why } : {}), ...('vaultId' in st.from ? {} : { fromPlanned: true as const }), ...('vaultId' in st.to ? {} : { toPlanned: true as const }) });
      } else if (st.op === 'unlink') {
        const k = `${endKey(st.from)}>${endKey(st.to)}`;
        if (!edges.has(k)) return { error: `Die Verknüpfung „${st.from.name}“ → „${st.to.name}“ gibt es nicht.` };
        edges.delete(k);
        unlinks.push({ from: st.from.name, to: st.to.name });
      } else if (st.op === 'merge') {
        const k = topicKey(st.topic);
        if (!live.has(k)) return { error: `„${st.topic}“ ist kein geplantes Thema.` };
        const v = `v:${st.vaultId}`;
        for (const e of [...edges]) {
          const [f, t] = e.split('>');
          if (f !== k && t !== k) continue;
          edges.delete(e);
          const nf = f === k ? v : f;
          const nt = t === k ? v : t;
          if (nf !== nt) edges.add(`${nf}>${nt}`);
        }
        live.delete(k);
        member.delete(k);
        merges.push({ topic: st.topic, into: st.into });
      } else if (st.op === 'assign') {
        const a = st.area === null ? null : named(st.area);
        if (a === undefined) return missing(st.area!);
        const k = nodeOf(st);
        if (a) member.set(k, a.key);
        else member.delete(k);
      } else {
        const a = named(st.area);
        if (!a) return missing(st.area);
        if (st.op === 'rename') {
          const other = named(st.name);
          if (other && other !== a) return { error: `Einen Bereich „${other.name}“ gibt es schon – hänge die Kurse mit assign um und lösche den leeren Bereich.` };
          card.steps.push({ op: 'rename', area: a.name, name: st.name.trim() });
          a.name = st.name.trim();
        } else if (st.op === 'color') {
          a.color = st.color;
          card.steps.push({ op: 'color', area: a.name, color: st.color });
        } else if (st.op === 'move') {
          list.splice(list.indexOf(a), 1);
          list.splice(Math.min(st.position, list.length), 0, a);
          card.steps.push({ op: 'move', area: a.name, position: Math.min(st.position, list.length - 1) });
        } else {
          const left = [...member.values()].filter((k) => k === a.key).length;
          if (left) return { error: `„${a.name}“ enthält noch ${left === 1 ? 'einen Kurs bzw. ein geplantes Thema' : `${left} Kurse bzw. geplante Themen`} – nur leere Bereiche dürfen gelöscht werden. Hänge sie vorher mit assign um.` };
          list.splice(list.indexOf(a), 1);
          card.steps.push({ op: 'delete', area: a.name });
        }
      }
    }
    // The courses moved, by their names at the end (an area renamed later shows its new name).
    const nameOf = (key: string | undefined) => (key ? (list.find((a) => a.key === key)?.name ?? this.areas().find((a) => a.id === key)?.name ?? null) : null);
    const shown = new Set<string>();
    for (const st of steps) {
      if (st.op !== 'assign' || shown.has(nodeOf(st))) continue;
      shown.add(nodeOf(st));
      const from = nameOf(before.get(nodeOf(st)));
      const to = nameOf(member.get(nodeOf(st)));
      if (from !== to) card.moves.push({ course: st.course, from, to, ...(st.vaultId ? {} : { planned: true as const }) });
    }
    if (links.length) card.links = links;
    if (unlinks.length) card.unlinks = unlinks;
    if (merges.length) card.merges = merges;
    if (!card.steps.length && !card.moves.length && !links.length && !unlinks.length && !merges.length) return { error: 'Damit ändert sich nichts.' };
    return { card };
  }

  /**
   * Carries out a rebuild planned with `planAreaSteps` (checked again first) in one transaction; returns the card and
   * what is left to do in learning paths (`CoursePathEdit`).
   */
  applyAreaSteps(userId: string | null, steps: CourseAreaStepResolved[]): { card: AiCourseAreasCard; pathEdits: CoursePathEdit[] } {
    const plan = this.planAreaSteps(steps);
    if ('error' in plan) throw badRequest(plan.error);
    const fold = (n: string) => n.trim().toLocaleLowerCase('de');
    const id = (n: string) => {
      const a = this.areas().find((x) => fold(x.name) === fold(n));
      if (!a) throw notFound('Bereich nicht gefunden');
      return a.id;
    };
    const pathEdits: CoursePathEdit[] = [];
    this.db.transaction(() => {
      for (const st of steps) {
        if (st.op === 'link') {
          const f = endKey(st.from);
          const t = endKey(st.to);
          if (this.linkRows(f, t).length) continue;
          this.insertLink(userId, st.from, st.to, st.why ?? '');
        } else if (st.op === 'unlink') {
          for (const r of this.linkRows(endKey(st.from), endKey(st.to))) {
            if (r.origin && r.origin === r.to_vault) pathEdits.push({ vaultId: r.origin, drop: { list: 'prerequisites', end: endOf(r.from_vault, r.from_title) } });
            else if (r.origin === r.from_vault && r.origin) pathEdits.push({ vaultId: r.origin, drop: { list: 'next', end: endOf(r.to_vault, r.to_title) } });
            this.db.run('DELETE FROM course_links WHERE id = ?', r.id);
          }
        } else if (st.op === 'merge') {
          this.mergeTopic(st.vaultId, st.topic);
          pathEdits.push({ vaultId: st.vaultId, alias: st.topic.trim() });
        } else if (st.op === 'create') this.createArea(userId, st.name.trim(), st.color);
        else if (st.op === 'assign' && st.vaultId) this.setArea(st.vaultId, st.area === null ? null : id(st.area));
        else if (st.op === 'assign') this.setTopicArea(st.topic ?? st.course, st.area === null ? null : id(st.area));
        else if (st.op === 'rename') this.patchArea(id(st.area), { name: st.name.trim() });
        else if (st.op === 'color') this.patchArea(id(st.area), { color: st.color });
        else if (st.op === 'move') this.patchArea(id(st.area), { position: st.position });
        else this.deleteArea(id(st.area));
      }
    });
    return { card: plan.card, pathEdits };
  }

  /** The links between two ends (keys as `endKey`; a title in any case). */
  private linkRows(from: string, to: string): LinkRow[] {
    return this.db.all<LinkRow>('SELECT * FROM course_links').filter((r) => rowKey(r.from_vault, r.from_title) === from && rowKey(r.to_vault, r.to_title) === to);
  }

  private insertLink(userId: string | null, from: CourseAreaEnd, to: CourseAreaEnd, why: string): void {
    const end = (e: CourseAreaEnd) => ('vaultId' in e ? { vault: e.vaultId, title: '' } : { vault: null, title: e.title.trim() });
    const f = end(from);
    const t = end(to);
    this.db.run(
      'INSERT INTO course_links (id, from_vault, from_title, to_vault, to_title, why, guide, needs_json, origin, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)',
      newId(),
      f.vault,
      f.title,
      t.vault,
      t.title,
      why,
      '',
      '[]',
      userId,
      now(),
    );
  }

  /**
   * 2.28 (C-11): a planned topic is the course (two titles for one thing): its links point to the course (a link
   * between the two goes, a second copy of a link too), the course takes its area when it has none.
   */
  mergeTopic(vaultId: string, title: string): void {
    const k = topicKey(title);
    const v = `v:${vaultId}`;
    const seen = new Set<string>();
    for (const r of this.db.all<LinkRow>('SELECT * FROM course_links ORDER BY created_at, id')) {
      let f = rowKey(r.from_vault, r.from_title);
      let t = rowKey(r.to_vault, r.to_title);
      const hit = f === k || t === k;
      if (f === k) f = v;
      if (t === k) t = v;
      if (hit && f === t) {
        this.db.run('DELETE FROM course_links WHERE id = ?', r.id);
        continue;
      }
      if (seen.has(`${f}>${t}`)) {
        if (hit) this.db.run('DELETE FROM course_links WHERE id = ?', r.id);
        continue;
      }
      seen.add(`${f}>${t}`);
      if (r.from_vault === null && topicKey(r.from_title) === k) this.db.run("UPDATE course_links SET from_vault = ?, from_title = '' WHERE id = ?", vaultId, r.id);
      if (r.to_vault === null && topicKey(r.to_title) === k) this.db.run("UPDATE course_links SET to_vault = ?, to_title = '' WHERE id = ?", vaultId, r.id);
    }
    const area = this.topicAreas().get(k);
    if (area && !this.areaOf().get(vaultId)) this.setArea(vaultId, area);
    this.db.run('DELETE FROM course_topic_areas WHERE topic_key = ?', k);
  }

  /** 2.28 (C-11): every link by its ends (for the AI's look at the map). */
  linkEnds(): { from: CourseMapEnd; to: CourseMapEnd }[] {
    return this.db.all<LinkRow>('SELECT * FROM course_links ORDER BY created_at, id').map((r) => ({ from: endOf(r.from_vault, r.from_title), to: endOf(r.to_vault, r.to_title) }));
  }

  /* ---------------- planned topics in areas (2.28, C-10) ---------------- */

  /** The area of every planned topic that has one (node key `t:…` → area id), also of topics no link names any more. */
  topicAreas(): Map<string, string> {
    return new Map(this.db.all<{ topic_key: string; area_id: string }>('SELECT topic_key, area_id FROM course_topic_areas').map((r) => [r.topic_key, r.area_id]));
  }

  /** The node keys of the planned topics links name now. */
  liveTopics(): Set<string> {
    const rows = this.db.all<{ t: string }>("SELECT from_title AS t FROM course_links WHERE from_vault IS NULL AND from_title <> '' UNION SELECT to_title FROM course_links WHERE to_vault IS NULL AND to_title <> ''");
    return new Set(rows.map((r) => topicKey(r.t)));
  }

  /** Areas of planned topics still named by a link. */
  liveTopicAreas(): Map<string, string> {
    const live = this.liveTopics();
    return new Map([...this.topicAreas()].filter(([k]) => live.has(k)));
  }

  setTopicArea(title: string, areaId: string | null): void {
    const key = topicKey(title);
    if (!areaId) {
      this.db.run('DELETE FROM course_topic_areas WHERE topic_key = ?', key);
      return;
    }
    if (!this.db.get('SELECT 1 FROM course_areas WHERE id = ?', areaId)) throw notFound('Bereich nicht gefunden');
    this.db.run(
      'INSERT INTO course_topic_areas (topic_key, title, area_id, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(topic_key) DO UPDATE SET title = excluded.title, area_id = excluded.area_id, updated_at = excluded.updated_at',
      key,
      title.trim(),
      areaId,
      now(),
    );
  }

  /** The planned topics a reader sees: titles of planned ends of links whose other end is one of their courses. */
  plannedTopics(vaultIds: string[]): { key: string; title: string }[] {
    const mine = new Set(vaultIds);
    const out = new Map<string, string>();
    for (const r of this.db.all<LinkRow>('SELECT * FROM course_links')) {
      if (!r.from_vault && r.from_title && r.to_vault && mine.has(r.to_vault)) out.set(topicKey(r.from_title), r.from_title);
      if (!r.to_vault && r.to_title && r.from_vault && mine.has(r.from_vault)) out.set(topicKey(r.to_title), r.to_title);
    }
    return [...out].map(([key, title]) => ({ key, title }));
  }

  /** The area by name, made when missing (the AI names one when it creates a course). */
  areaNamed(userId: string | null, name: string): CourseAreaDTO {
    return this.createArea(userId, name.trim().slice(0, COURSE_MAP_LIMITS.areaName));
  }

  /**
   * The links as one reader sees them: ends resolved against their courses (a vault they cannot open drops the link,
   * a title naming one of their courses becomes that course), `canEdit` when they may change a course at an end.
   */
  links(courses: CourseSummaryDTO[], editable: (vaultId: string) => boolean, topics: Set<string> = new Set(), mayAreas = false): CourseLinkDTO[] {
    const out: CourseLinkDTO[] = [];
    const seen = new Set<string>();
    for (const r of this.db.all<LinkRow>('SELECT * FROM course_links ORDER BY created_at, id')) {
      const from = resolveCourseEnd(endOf(r.from_vault, r.from_title), courses);
      const to = resolveCourseEnd(endOf(r.to_vault, r.to_title), courses);
      if (!from || !to) continue;
      const pair = `${courseNodeKey(from)}>${courseNodeKey(to)}`;
      // Two links between the same two (a path and the map): one is enough; never a course on itself.
      if (seen.has(pair) || courseNodeKey(from) === courseNodeKey(to)) continue;
      seen.add(pair);
      const ends = [from.vaultId, to.vaultId].filter((x): x is string => !!x);
      // 2.28 (C-12): two planned topics – only when the reader sees both (named by links of their courses).
      if (!ends.length && !(topics.has(courseNodeKey(from)) && topics.has(courseNodeKey(to)))) continue;
      out.push({ id: r.id, from, to, why: r.why, guide: r.guide, needs: needsOf(r), canEdit: ends.length ? ends.some(editable) : mayAreas });
    }
    return out;
  }

  link(id: string): LinkRow | undefined {
    return this.db.get<LinkRow>('SELECT * FROM course_links WHERE id = ?', id);
  }

  /** The vault ends of a stored link (for the rights check). */
  vaultEnds(r: LinkRow): string[] {
    return [r.from_vault, r.to_vault].filter((x): x is string => !!x);
  }

  /** `topicsOk` (2.28, C-12): two planned topics may be linked (the caller checked they are the user's to see). */
  addLink(userId: string, input: CourseLinkInput, topicsOk = false): string {
    const n = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM course_links')!.n;
    if (n >= COURSE_MAP_LIMITS.links) throw badRequest('Zu viele Verknüpfungen');
    const from = 'vaultId' in input.from ? { vault: input.from.vaultId, title: '' } : { vault: null, title: input.from.title };
    const to = 'vaultId' in input.to ? { vault: input.to.vaultId, title: '' } : { vault: null, title: input.to.title };
    if (!from.vault && !to.vault && !topicsOk) throw badRequest('Mindestens ein Ende muss ein Kurs sein');
    if (!from.vault && !to.vault && topicKey(from.title) === topicKey(to.title)) throw badRequest('Ein Thema baut nicht auf sich selbst auf');
    if (from.vault && from.vault === to.vault) throw badRequest('Ein Kurs baut nicht auf sich selbst auf');
    const id = newId();
    this.db.run(
      'INSERT INTO course_links (id, from_vault, from_title, to_vault, to_title, why, guide, needs_json, origin, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)',
      id,
      from.vault,
      from.title,
      to.vault,
      to.title,
      input.why ?? '',
      input.guide ?? '',
      JSON.stringify(input.needs ?? []),
      userId,
      now(),
    );
    return id;
  }

  /** Changed on the map: the link is the map's now (no longer replaced when its course's path is set again). */
  patchLink(id: string, patch: CourseLinkPatch): void {
    const r = this.link(id);
    if (!r) throw notFound('Verknüpfung nicht gefunden');
    this.db.run(
      'UPDATE course_links SET why = ?, guide = ?, needs_json = ?, origin = NULL WHERE id = ?',
      patch.why ?? r.why,
      patch.guide ?? r.guide,
      patch.needs ? JSON.stringify(patch.needs) : r.needs_json,
      id,
    );
  }

  deleteLink(id: string): void {
    if (!this.db.run('DELETE FROM course_links WHERE id = ?', id).changes) throw notFound('Verknüpfung nicht gefunden');
  }

  /**
   * The links of a course's learning path (`course.path`): before → the course, the course → next. A title that names
   * another course of the server is stored with that course's vault (a fixed link); the rest stays a planned topic.
   * Replaces the links the path made before; links made on the map stay.
   */
  syncPath(vaultId: string, path: CoursePath | null, all: CourseRef[], userId: string | null = null): void {
    const match = (t: string) => all.find((c) => c.vaultId !== vaultId && courseNamed(c, t))?.vaultId ?? null;
    const at = now();
    const rows: Omit<LinkRow, 'id' | 'origin'>[] = [];
    for (const p of path?.prerequisites ?? []) {
      const v = match(p.title);
      rows.push({ from_vault: v, from_title: v ? '' : p.title, to_vault: vaultId, to_title: '', why: p.why ?? '', guide: p.guide ?? '', needs_json: '[]' });
    }
    for (const n of path?.next ?? []) {
      const v = match(n.title);
      rows.push({ from_vault: vaultId, from_title: '', to_vault: v, to_title: v ? '' : n.title, why: n.why ?? '', guide: '', needs_json: JSON.stringify(n.needs ?? []) });
    }
    this.db.transaction(() => {
      this.db.run('DELETE FROM course_links WHERE origin = ?', vaultId);
      for (const r of rows) {
        this.db.run(
          'INSERT INTO course_links (id, from_vault, from_title, to_vault, to_title, why, guide, needs_json, origin, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          newId(),
          r.from_vault,
          r.from_title,
          r.to_vault,
          r.to_title,
          r.why,
          r.guide,
          r.needs_json,
          vaultId,
          userId,
          at,
        );
      }
      this.db.run('INSERT OR IGNORE INTO course_path_imported (vault_id, at) VALUES (?, ?)', vaultId, at);
    });
  }

  /** Planned topics a new course names (its name, topic, other names) become links to that course. */
  adopt(course: CourseRef): number {
    let n = 0;
    // 2.28 (C-10): the course takes the area of the planned topic it was (when it has none of its own).
    const topics = this.db.all<{ topic_key: string; title: string; area_id: string }>('SELECT topic_key, title, area_id FROM course_topic_areas');
    const was = topics.find((t) => courseNamed(course, t.title));
    if (was) {
      if (!this.areaOf().get(course.vaultId)) this.setArea(course.vaultId, was.area_id);
      this.db.run('DELETE FROM course_topic_areas WHERE topic_key = ?', was.topic_key);
    }
    for (const r of this.db.all<LinkRow>("SELECT * FROM course_links WHERE (from_vault IS NULL AND from_title <> '') OR (to_vault IS NULL AND to_title <> '')")) {
      if (!r.from_vault && courseNamed(course, r.from_title) && r.to_vault !== course.vaultId) n += Number(this.db.run("UPDATE course_links SET from_vault = ?, from_title = '' WHERE id = ?", course.vaultId, r.id).changes);
      else if (!r.to_vault && courseNamed(course, r.to_title) && r.from_vault !== course.vaultId) n += Number(this.db.run("UPDATE course_links SET to_vault = ?, to_title = '' WHERE id = ?", course.vaultId, r.id).changes);
    }
    return n;
  }

  /** Whether a course's path was taken over already (once per vault; later changes come through `syncPath`). */
  imported(vaultId: string): boolean {
    return !!this.db.get('SELECT 1 FROM course_path_imported WHERE vault_id = ?', vaultId);
  }
}
