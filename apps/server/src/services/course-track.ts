import {
  COURSE_TRACK_LIMITS,
  EMPTY_COURSE_TARGET,
  courseNodeKey,
  courseTrack,
  resolveCourseEnd,
  type CourseAreaDTO,
  type CourseLinkDTO,
  type CourseSummaryDTO,
  type CourseTargetDTO,
} from '@vault/shared';
import { now, type Database } from '../db.js';

type TargetRow = { user_id: string; target_vault: string | null; target_title: string; skipped_json: string; created_at: string };

/** What the reader sees of the map – the track is computed from exactly this, never from links of courses they cannot open. */
export interface CourseTrackView {
  courses: (CourseSummaryDTO & { areaId?: string | null })[];
  links: Pick<CourseLinkDTO, 'from' | 'to' | 'needs'>[];
  areas: Pick<CourseAreaDTO, 'id' | 'position'>[];
  topicAreas: { key: string; areaId: string }[];
}

/**
 * The fixed track (2.30, C): each user's target and the steps they skipped. The line itself is not stored – it is
 * computed per reader from the map as they see it (`courseTrack` in @vault/shared), so new links, new courses and
 * progress show at once and nothing of a course the reader cannot open leaks into it.
 */
export class CourseTrackService {
  constructor(private db: Database) {}

  private row(userId: string): TargetRow | undefined {
    return this.db.get<TargetRow>('SELECT * FROM course_targets WHERE user_id = ?', userId);
  }

  private skipped(r: TargetRow): string[] {
    try {
      const v = JSON.parse(r.skipped_json);
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, COURSE_TRACK_LIMITS.skipped) : [];
    } catch {
      return [];
    }
  }

  /** The node key of the stored target as the reader sees it now (a planned topic may have become a course); null: gone. */
  private keyOf(r: TargetRow, view: CourseTrackView): string | null {
    const end = resolveCourseEnd({ vaultId: r.target_vault, title: r.target_title }, view.courses);
    return end ? courseNodeKey(end) : null;
  }

  get(userId: string, view: CourseTrackView): CourseTargetDTO {
    const r = this.row(userId);
    if (!r) return EMPTY_COURSE_TARGET;
    const key = this.keyOf(r, view);
    const track = key ? courseTrack({ ...view, target: key, skipped: this.skipped(r) }) : null;
    // The course is no longer the reader's (archived, access lost) or the topic left their map: no title, no steps.
    if (!key || !track) return { ...EMPTY_COURSE_TARGET, lost: true };
    const last = track.steps[track.steps.length - 1];
    return {
      target: { key, vaultId: last.vaultId, title: last.title },
      steps: track.steps,
      current: track.current,
      passed: track.passed,
      finished: track.current >= track.steps.length,
      createdAt: r.created_at,
    };
  }

  /** Sets the target (replacing an earlier one and its skipped steps). False: no such node on the reader's map. */
  set(userId: string, input: { vaultId: string } | { title: string }, view: CourseTrackView): boolean {
    const end = 'vaultId' in input ? { vaultId: input.vaultId, title: '' } : { vaultId: null, title: input.title };
    const seen = resolveCourseEnd(end, view.courses);
    if (!seen || !courseTrack({ ...view, target: courseNodeKey(seen) })) return false;
    this.db.run(
      `INSERT INTO course_targets (user_id, target_vault, target_title, skipped_json, created_at) VALUES (?, ?, ?, '[]', ?)
       ON CONFLICT(user_id) DO UPDATE SET target_vault = excluded.target_vault, target_title = excluded.target_title, skipped_json = '[]', created_at = excluded.created_at`,
      userId,
      seen.vaultId,
      seen.title,
      now(),
    );
    return true;
  }

  clear(userId: string): void {
    this.db.run('DELETE FROM course_targets WHERE user_id = ?', userId);
  }

  /** Sets a step aside (or takes that back). False: no target, or the key is no step of the track, or it is the target. */
  skip(userId: string, key: string, skipped: boolean, view: CourseTrackView): boolean {
    const r = this.row(userId);
    const target = r && this.keyOf(r, view);
    if (!r || !target) return false;
    const track = courseTrack({ ...view, target });
    if (!track || key === target || !track.steps.some((s) => s.key === key)) return false;
    const keys = new Set(this.skipped(r));
    if (skipped) keys.add(key);
    else keys.delete(key);
    // Keys of steps that left the track are dropped on the way.
    const live = new Set(track.steps.map((s) => s.key));
    this.db.run('UPDATE course_targets SET skipped_json = ? WHERE user_id = ?', JSON.stringify([...keys].filter((k) => live.has(k)).slice(0, COURSE_TRACK_LIMITS.skipped)), userId);
    return true;
  }
}
