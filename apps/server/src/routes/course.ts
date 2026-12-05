import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  can,
  COURSE_LIMITS,
  courseAreaInputSchema,
  courseAreaPatchSchema,
  courseLinkInputSchema,
  courseLinkPatchSchema,
  courseNodeAreaSchema,
  courseProgressPutSchema,
  courseTopicAreaSchema,
  courseTargetInputSchema,
  courseTargetSkipSchema,
  exerciseCheckSchema,
  exerciseRunSchema,
  isMarkdown,
  practiceAnswerSchema,
  tutorSchema,
  LEARN,
  type ExerciseRunDTO,
  type LearnStatsDTO,
  type PracticeItemDTO,
  type UiLeaf,
  type CourseMapDTO,
  type CourseProgressItem,
  type CourseSummaryDTO,
  type CourseTargetDTO,
  type UserDTO,
} from '@vault/shared';
import { now } from '../db.js';
import { HttpError, badRequest, forbidden, notFound } from '../errors.js';
import { parse, requireCan, requireUser, userRateKey, vaultAccess, type Services } from '../app.js';
import { lessonBlocks } from '../services/course-learn.js';
import { familyAllowed } from '../services/ai/tool-policy.js';
import { topicKey } from '../services/course-map.js';

type VaultParams = { Params: { id: string } };
type Row = { path: string; done_at: string | null; state_json: string; updated_at: string };

const item = (r: Row): CourseProgressItem => {
  let state: CourseProgressItem['state'] = {};
  try {
    const v = JSON.parse(r.state_json);
    if (v && typeof v === 'object' && !Array.isArray(v)) state = v;
  } catch {
    /* broken: empty */
  }
  return { path: r.path, doneAt: r.done_at, state, updatedAt: r.updated_at };
};

/**
 * The course view (2.26, T5): each reader's own progress in a vault – lessons done and the state of their quizzes.
 * Reading the vault is enough (a reader learns, the notes stay unchanged); a user only ever sees and changes their own
 * rows. Read-locked lessons are left out of the answer (their names stay with the user, as the tabs keep them).
 */
/** A lesson of a course as the course view counts it: a note, not under a hidden (".") or private ("_") folder. */
export const isLessonPath = (p: string) => isMarkdown(p) && !p.split('/').some((part) => part.startsWith('.') || part.startsWith('_'));

/**
 * The vaults that are open courses for a user (2.27): in their list, not archived, marked as course and switched on.
 * `first` stops at the first hit (2.36: `GET /modules` only needs to know whether there is any).
 */
export async function courseVaultsOf(s: Services, userId: string, first = false) {
  const own = s.overview.decorate(userId, s.vaults.listForUser(userId)).filter((v) => !v.archived && s.workspace.config.isCourse(v.id));
  const out: { vault: (typeof own)[number]; settings: Awaited<ReturnType<Services['workspace']['config']['settings']>> }[] = [];
  for (const v of own) {
    const settings = await s.workspace.config.settings(v.id);
    if (!settings.course.enabled) continue;
    out.push({ vault: v, settings });
    if (first) break;
  }
  return out;
}

export async function courseRoutes(api: FastifyInstance, s: Services) {
  const { db, protections, users } = s;

  /**
   * The courses the user can open (2.27, learning path): name, topic, level, lessons and their own done ones. Only
   * vaults in their list (not the locked archive's: archived vaults are left out); read-locked lessons do not count.
   */
  const coursesOf = async (req: FastifyRequest): Promise<CourseSummaryDTO[]> => {
    const user = requireUser(req);
    const courses: CourseSummaryDTO[] = [];
    for (const { vault: v, settings } of await courseVaultsOf(s, user.id)) {
      const locked = protections.lockChecker(v.id, req.auth?.sessionId ?? null, 'read');
      const lessons = new Set(s.workspace.allPaths(v.id).filter((p) => isLessonPath(p) && !locked(p)));
      const done = db.all<{ path: string }>('SELECT path FROM course_progress WHERE user_id = ? AND vault_id = ? AND done_at IS NOT NULL', user.id, v.id).filter((r) => lessons.has(r.path)).length;
      const path = settings.course.path;
      courses.push({ vaultId: v.id, name: v.name, topic: path?.topic ?? null, aliases: path?.aliases ?? [], level: path?.level ?? null, lessons: lessons.size, done, hasPath: !!path });
    }
    return courses;
  };
  api.get('/courses', async (req): Promise<{ courses: CourseSummaryDTO[] }> => ({ courses: await coursesOf(req) }));

  /* ---------------- the central course map (2.28, C) ---------------- */

  /** Whether the user may change a course's place on the map (its links, its area): may edit the vault. */
  const canEditCourse = (user: UserDTO, vaultId: string) => s.vaults.exists(vaultId) && can(user, 'vault.write', { role: s.vaults.roleOf(user.id, vaultId) });
  /** Areas belong to all: admins and whoever may edit at least one course change them. */
  const canEditAreas = (user: UserDTO, courses: CourseSummaryDTO[]) => user.isAdmin || courses.some((c) => canEditCourse(user, c.vaultId));
  const assertCourse = (user: UserDTO, req: FastifyRequest, vaultId: string) => {
    vaultAccess(s, req, vaultId, 'vault.write');
    if (!s.workspace.config.isCourse(vaultId)) throw badRequest('Dieser Vault ist kein Kurs');
    return user;
  };

  /** 2.28 (C-10): areas of the planned topics the reader sees (named by links of their courses). */
  const topicAreasFor = (vaultIds: string[]) => {
    const seen = new Set(s.courseMap.plannedTopics(vaultIds).map((t) => t.key));
    return [...s.courseMap.liveTopicAreas()].filter(([k]) => seen.has(k)).map(([key, areaId]) => ({ key, areaId }));
  };

  api.get('/courses/map', async (req): Promise<CourseMapDTO> => {
    const user = requireUser(req);
    const courses = await coursesOf(req);
    const areaOf = s.courseMap.areaOf();
    const editable = (id: string) => canEditCourse(user, id);
    return {
      areas: s.courseMap.areas(),
      courses: courses.map((c) => ({ ...c, areaId: areaOf.get(c.vaultId) ?? null, canEdit: editable(c.vaultId) })),
      links: s.courseMap.links(courses, editable, new Set(s.courseMap.plannedTopics(courses.map((c) => c.vaultId)).map((t) => t.key)), canEditAreas(user, courses)),
      canEditAreas: canEditAreas(user, courses),
      topicAreas: topicAreasFor(courses.map((c) => c.vaultId)),
    };
  });

  /* ---------------- the fixed track to a target course (2.30, C) ---------------- */

  /** The map as this reader sees it: their courses with areas, the links resolved for them, areas of their planned topics. */
  const trackView = async (req: FastifyRequest) => {
    const user = requireUser(req);
    const courses = await coursesOf(req);
    const areaOf = s.courseMap.areaOf();
    const ids = courses.map((c) => c.vaultId);
    return {
      user,
      view: {
        courses: courses.map((c) => ({ ...c, areaId: areaOf.get(c.vaultId) ?? null })),
        links: s.courseMap.links(courses, () => false, new Set(s.courseMap.plannedTopics(ids).map((t) => t.key))),
        areas: s.courseMap.areas(),
        topicAreas: topicAreasFor(ids),
      },
    };
  };

  api.get('/courses/target', async (req): Promise<CourseTargetDTO> => {
    const { user, view } = await trackView(req);
    return s.courseTrack.get(user.id, view);
  });

  api.put('/courses/target', async (req): Promise<CourseTargetDTO> => {
    const input = parse(courseTargetInputSchema, req.body);
    const { user, view } = await trackView(req);
    // A course the user cannot open and a topic that is not on their map answer alike (nothing about foreign courses).
    if (!s.courseTrack.set(user.id, input, view)) throw notFound('Kurs oder Thema nicht gefunden');
    return s.courseTrack.get(user.id, view);
  });

  api.delete('/courses/target', async (req) => {
    s.courseTrack.clear(requireUser(req).id);
    return { ok: true };
  });

  api.post('/courses/target/skip', async (req): Promise<CourseTargetDTO> => {
    const input = parse(courseTargetSkipSchema, req.body);
    const { user, view } = await trackView(req);
    if (!s.courseTrack.skip(user.id, input.key, input.skipped ?? true, view)) throw notFound('Dieser Schritt gehört nicht zu deinem Pfad');
    return s.courseTrack.get(user.id, view);
  });

  api.post('/courses/links', async (req) => {
    const user = requireUser(req);
    const input = parse(courseLinkInputSchema, req.body);
    const ends = [input.from, input.to].flatMap((e) => ('vaultId' in e ? [e.vaultId] : []));
    if (!ends.length) {
      // 2.28 (C-12): two planned topics – both seen by the user, changed with the rights of areas.
      await areaEditor(req);
      const mine = new Set(s.courseMap.plannedTopics((await coursesOf(req)).map((c) => c.vaultId)).map((t) => t.key));
      const titles = [input.from, input.to].map((e) => ('title' in e ? e.title : ''));
      if (!titles.every((t) => mine.has(topicKey(t)))) throw badRequest('Zwei geplante Themen lassen sich nur verknüpfen, wenn beide schon in deinen Lernpfaden vorkommen');
      const id = s.courseMap.addLink(user.id, input, true);
      users.audit(user.id, 'course.link', undefined, { id, from: titles[0], to: titles[1] });
      return { id };
    }
    // Each course end must be a course the user can open; at least one they may edit.
    for (const id of ends) {
      vaultAccess(s, req, id, 'vault.read');
      if (!s.workspace.config.isCourse(id)) throw badRequest('Dieser Vault ist kein Kurs');
    }
    if (!ends.some((id) => canEditCourse(user, id))) throw forbidden('Du darfst keinen der beiden Kurse bearbeiten');
    const id = s.courseMap.addLink(user.id, input);
    users.audit(user.id, 'course.link', ends[0], { id });
    return { id };
  });

  const editableLink = async (req: FastifyRequest, id: string) => {
    const user = requireUser(req);
    const row = s.courseMap.link(id);
    if (!row) throw notFound('Verknüpfung nicht gefunden');
    const ends = s.courseMap.vaultEnds(row);
    if (!ends.length) {
      // 2.28 (C-12): two planned topics – seen when both are the reader's, changed with the rights of areas.
      const courses = await coursesOf(req);
      const mine = new Set(s.courseMap.plannedTopics(courses.map((c) => c.vaultId)).map((t) => t.key));
      if (!mine.has(topicKey(row.from_title)) || !mine.has(topicKey(row.to_title))) throw notFound('Verknüpfung nicht gefunden');
      if (!canEditAreas(user, courses)) throw forbidden('Nur wer einen Kurs bearbeiten darf, ändert diese Verknüpfung');
      return user;
    }
    // A link the user cannot see (no course end they can open) is "not found" for them.
    if (!ends.some((v) => s.vaults.exists(v) && can(user, 'vault.read', { role: s.vaults.roleOf(user.id, v) }))) throw notFound('Verknüpfung nicht gefunden');
    if (!ends.some((v) => canEditCourse(user, v))) throw forbidden('Du darfst keinen der beiden Kurse bearbeiten');
    return user;
  };

  api.patch<{ Params: { id: string } }>('/courses/links/:id', async (req) => {
    await editableLink(req, req.params.id);
    s.courseMap.patchLink(req.params.id, parse(courseLinkPatchSchema, req.body));
    return { ok: true };
  });

  api.delete<{ Params: { id: string } }>('/courses/links/:id', async (req) => {
    const user = await editableLink(req, req.params.id);
    s.courseMap.deleteLink(req.params.id);
    users.audit(user.id, 'course.unlink', undefined, { id: req.params.id });
    return { ok: true };
  });

  api.put<{ Params: { id: string } }>('/courses/:id/area', async (req) => {
    const user = assertCourse(requireUser(req), req, req.params.id);
    const { areaId } = parse(courseNodeAreaSchema, req.body);
    s.courseMap.setArea(req.params.id, areaId);
    users.audit(user.id, 'course.area', req.params.id, { areaId });
    return { ok: true };
  });

  const areaEditor = async (req: FastifyRequest) => {
    const user = requireUser(req);
    if (!canEditAreas(user, await coursesOf(req))) throw forbidden('Nur wer einen Kurs bearbeiten darf, ändert Bereiche');
    return user;
  };

  // 2.28 (C-10): the area of a planned topic the user sees (rights of areas).
  api.put('/courses/topics/area', async (req) => {
    const user = await areaEditor(req);
    const input = parse(courseTopicAreaSchema, req.body);
    const mine = s.courseMap.plannedTopics((await coursesOf(req)).map((c) => c.vaultId));
    const topic = mine.find((t) => t.key === topicKey(input.title));
    if (!topic) throw notFound('Geplantes Thema nicht gefunden');
    s.courseMap.setTopicArea(topic.title, input.areaId);
    users.audit(user.id, 'course.area', undefined, { topic: topic.title, areaId: input.areaId });
    return { ok: true };
  });

  api.post('/courses/areas', async (req) => {
    const user = await areaEditor(req);
    const input = parse(courseAreaInputSchema, req.body);
    return { area: s.courseMap.createArea(user.id, input.name, input.color) };
  });

  api.patch<{ Params: { id: string } }>('/courses/areas/:id', async (req) => {
    const user = await areaEditor(req);
    if (!user.isAdmin) {
      const editable = (await coursesOf(req)).filter((c) => canEditCourse(user, c.vaultId)).map((c) => c.vaultId);
      const editableTopics = s.courseMap.plannedTopics(editable).map((t) => t.key);
      s.courseMap.assertAreaEditableBy(req.params.id, user.id, editable, editableTopics, false);
    }
    return { area: s.courseMap.patchArea(req.params.id, parse(courseAreaPatchSchema, req.body)) };
  });

  api.delete<{ Params: { id: string } }>('/courses/areas/:id', async (req) => {
    const user = await areaEditor(req);
    if (!user.isAdmin) {
      const editable = (await coursesOf(req)).filter((c) => canEditCourse(user, c.vaultId)).map((c) => c.vaultId);
      const editableTopics = s.courseMap.plannedTopics(editable).map((t) => t.key);
      s.courseMap.assertAreaEditableBy(req.params.id, user.id, editable, editableTopics, true);
    }
    s.courseMap.deleteArea(req.params.id);
    users.audit(user.id, 'course.area.delete', undefined, { id: req.params.id });
    return { ok: true };
  });

  api.get<VaultParams>('/vaults/:id/course/progress', async (req): Promise<{ items: CourseProgressItem[] }> => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.read');
    const locked = protections.lockChecker(req.params.id, req.auth?.sessionId ?? null, 'read');
    const rows = db.all<Row>('SELECT path, done_at, state_json, updated_at FROM course_progress WHERE user_id = ? AND vault_id = ? ORDER BY path', user.id, req.params.id);
    return { items: rows.filter((r) => !locked(r.path)).map(item) };
  });

  api.put<VaultParams>('/vaults/:id/course/progress', { config: { rateLimit: { max: 240, timeWindow: '1 minute', keyGenerator: userRateKey('course-progress') } } }, async (req): Promise<{ item: CourseProgressItem }> => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.read');
    const input = parse(courseProgressPutSchema, req.body);
    const path = input.path.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!isMarkdown(path) || path.split('/').some((p) => p === '..' || p === '.' || !p)) throw badRequest('Ungültige Lektion');
    const vaultId = req.params.id;
    const t = now();
    const locked = protections.lockChecker(vaultId, req.auth?.sessionId ?? null, 'read');
    const text = locked(path) ? null : await s.workspace.readText(vaultId, path);
    let before: CourseProgressItem | null = null;
    const out = db.transaction(() => {
      const row = db.get<Row>('SELECT path, done_at, state_json, updated_at FROM course_progress WHERE user_id = ? AND vault_id = ? AND path = ?', user.id, vaultId, path);
      before = row ? item(row) : null;
      if (!row && (db.get<{ n: number }>('SELECT COUNT(*) AS n FROM course_progress WHERE user_id = ? AND vault_id = ?', user.id, vaultId)?.n ?? 0) >= COURSE_LIMITS.lessons) throw badRequest('Zu viele Lektionen mit Fortschritt in diesem Kurs');
      const state = row ? item(row).state : {};
      if (input.block !== undefined) {
        if (input.state === null) delete state[input.block];
        else if (input.state) state[input.block] = input.state;
      }
      // S-224: recompute quiz scores server-side before saving so /courses/learn never trusts forged scores.
      const normalized = s.courseLearn.normalizeState(text, state);
      const json = JSON.stringify(normalized);
      if (Buffer.byteLength(json) > COURSE_LIMITS.stateBytes) throw badRequest('Der Stand dieser Lektion ist zu groß');
      const doneAt = input.done === undefined ? (row?.done_at ?? null) : input.done ? (row?.done_at ?? t) : null;
      db.run(
        `INSERT INTO course_progress (user_id, vault_id, path, done_at, state_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, vault_id, path) DO UPDATE SET done_at = excluded.done_at, state_json = excluded.state_json, updated_at = excluded.updated_at`,
        user.id,
        vaultId,
        path,
        doneAt,
        json,
        t,
      );
      return { path, done_at: doneAt, state_json: json, updated_at: t };
    });
    const saved = item(out);
    // 2.29 (L-1, L-3): new answers become practice items, XP for what was done. Never fails the save.
    try {
      const was = before as CourseProgressItem | null;
      const lessons = s.workspace.allPaths(vaultId).filter((p) => isLessonPath(p));
      s.courseLearn.onProgress(user.id, vaultId, path, text, { done: !!was?.doneAt, state: was?.state ?? {} }, { done: !!saved.doneAt, state: saved.state }, lessons, s.workspace.config.isCourse(vaultId));
    } catch (e) {
      req.log.warn({ err: e }, 'course learn');
    }
    return { item: saved };
  });

  /* ---------------- 2.29: practice, XP and streak, tutor, code exercises (L-1 to L-4) ---------------- */

  /** A lesson of a course the user may read, as text (null: gone or read-locked). */
  const reader = (req: FastifyRequest, courses: CourseSummaryDTO[]) => {
    const mine = new Set(courses.map((c) => c.vaultId));
    return async (vaultId: string, path: string) => {
      if (!mine.has(vaultId) || !isLessonPath(path)) return null;
      if (protections.lockChecker(vaultId, req.auth?.sessionId ?? null, 'read')(path)) return null;
      return s.workspace.readText(vaultId, path);
    };
  };

  api.get('/courses/learn', async (req): Promise<LearnStatsDTO> => {
    const user = requireUser(req);
    const courses = await coursesOf(req);
    const vault = typeof (req.query as Record<string, unknown>)?.vault === 'string' ? String((req.query as Record<string, unknown>).vault) : undefined;
    // The checked quizzes of every readable course in one query (2.31, D: per course; no query per course).
    const ids = courses.map((c) => c.vaultId);
    const tally = new Map<string, { got: number; of: number; n: number }>();
    if (ids.length)
      for (const r of db.all<Row & { vault_id: string }>(`SELECT vault_id, state_json FROM course_progress WHERE user_id = ? AND vault_id IN (${ids.map(() => '?').join(',')})`, user.id, ...ids)) {
        const t = tally.get(r.vault_id) ?? { got: 0, of: 0, n: 0 };
        for (const block of Object.values(item({ ...r, path: '', done_at: null, updated_at: '' }).state))
          for (const v of Object.values(block ?? {}))
            if (v && typeof v === 'object' && (v as Record<string, unknown>).checked === true && Number((v as Record<string, unknown>).total) > 0 && !('code' in (v as object))) {
              t.got += Number((v as Record<string, unknown>).score) || 0;
              t.of += Number((v as Record<string, unknown>).total);
              t.n++;
            }
        tally.set(r.vault_id, t);
      }
    const shares = new Map([...tally].map(([id, t]) => [id, { quizzes: t.n, share: t.of ? Math.round((t.got / t.of) * 100) / 100 : null }]));
    const share = vault && ids.includes(vault) ? (shares.get(vault) ?? { quizzes: 0, share: null }) : undefined;
    return s.courseLearn.stats(user.id, ids, share ? vault : undefined, share, shares);
  });

  api.get('/courses/practice', async (req): Promise<{ items: PracticeItemDTO[] }> => {
    const user = requireUser(req);
    const courses = await coursesOf(req);
    return {
      items: await s.courseLearn.practice(
        user.id,
        courses.map((c) => ({ id: c.vaultId, name: c.name })),
        reader(req, courses),
      ),
    };
  });

  api.post('/courses/practice/answer', { config: { rateLimit: { max: 240, timeWindow: '1 minute', keyGenerator: userRateKey('course-practice') } } }, async (req) => {
    const user = requireUser(req);
    const input = parse(practiceAnswerSchema, req.body);
    const courses = await coursesOf(req);
    if (!courses.some((c) => c.vaultId === input.vaultId)) throw notFound('Kurs nicht gefunden');
    return s.courseLearn.answer(user.id, input, reader(req, courses));
  });

  /** The tutor (L-2): a hint by level (1 a nudge, 2 closer, 3 the solution after two hints) with the user's model. */
  api.post<VaultParams>('/vaults/:id/course/help', { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: userRateKey('course-help') } } }, async (req): Promise<{ text: string }> => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.read');
    requireCan(req, 'ai.use');
    if (!s.ai.settings().enabled) throw forbidden('Ask AI ist deaktiviert');
    const input = parse(tutorSchema, req.body);
    if (input.level === 3 && (input.hints?.length ?? 0) < 2) throw badRequest('Die Lösung gibt es nach zwei Hinweisen');
    const path = input.path.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!isLessonPath(path) || !s.workspace.config.isCourse(req.params.id)) throw notFound('Lektion nicht gefunden');
    if (protections.lockChecker(req.params.id, req.auth?.sessionId ?? null, 'read')(path)) throw forbidden('Diese Lektion ist geschützt');
    const lesson = await s.workspace.readText(req.params.id, path);
    if (lesson === null) throw notFound('Lektion nicht gefunden');
    const system = [
      'Du bist eine geduldige Lernhilfe in einem Kurs. Du hilfst beim Verstehen, statt Lösungen vorzusagen.',
      'Stufe 1: Stelle eine kurze Rückfrage oder gib einen kleinen Denkanstoß. Nenne die Lösung nicht.',
      'Stufe 2: Gib einen konkreteren Hinweis, der den Weg zeigt, und geh über die bisherigen Hinweise hinaus. Nenne die Lösung weiterhin nicht.',
      'Stufe 3: Erkläre die Lösung Schritt für Schritt und warum sie stimmt.',
      'Halte dich an den Stoff der Lektion. Antworte auf Deutsch, freundlich und knapp (höchstens sechs Sätze), in Markdown.',
    ].join('\n');
    const prompt = [
      `Stufe: ${input.level}`,
      `Lektion „${(path.split('/').pop() ?? path).replace(/\.md$/i, '')}“:\n${lesson.slice(0, 12_000)}`,
      input.question ? `Frage oder Aufgabe:\n${input.question}` : '',
      input.answer ? `Bisherige Antwort des Lernenden:\n${input.answer.slice(0, 6000)}` : '',
      input.hints?.length ? `Bisherige Hinweise:\n${input.hints.map((h, i) => `${i + 1}. ${h}`).join('\n')}` : '',
      input.ask ? `Anliegen:\n${input.ask}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const model = s.ai.appAskModel(user, 'standard');
    return { text: await s.ai.appAskRun(user, model, system, prompt) };
  });

  /** Who may run exercise code: the sandbox is on (admin) and the user's groups allow running code. */
  const codeAllowed = async (user: UserDTO) => {
    // Right after a start the sandbox may not be known yet: asked once more.
    if (s.ai.sandbox?.socket && !s.ai.codeUsable()) await s.ai.sandbox.status(true).catch(() => undefined);
    if (!s.ai.sandbox || !s.ai.codeUsable()) throw forbidden('Code-Übungen sind auf diesem Server ausgeschaltet (Administration → KI → Code ausführen)');
    if (!familyAllowed(db, user.id, 'code')) throw forbidden('Code ausführen ist für dich nicht freigegeben');
  };
  /** S-225: at most one concurrent exercise run per user so one reader cannot saturate all shared sandbox slots. */
  const activeExerciseUsers = new Set<string>();
  const FILES: Record<string, string> = { python: 'main.py', javascript: 'main.js', bash: 'main.sh' };
  const runCode = async (userId: string, lang: string, code: string): Promise<ExerciseRunDTO> => {
    if (activeExerciseUsers.has(userId)) throw new HttpError(429, 'rate_limited', 'Es läuft bereits eine Code-Übung für dich. Bitte kurz warten.');
    activeExerciseUsers.add(userId);
    try {
      const file = FILES[lang] ?? 'main.py';
      const r = await s.ai.sandbox!.run({ files: [{ path: file, data: Buffer.from(code) }], script: file, args: [], stdin: '', timeoutMs: 15_000 });
      return { ok: r.exitCode === 0 && !r.timedOut, stdout: r.stdout.slice(-20_000), stderr: r.stderr.slice(-20_000), timedOut: r.timedOut, ms: r.ms };
    } finally {
      activeExerciseUsers.delete(userId);
    }
  };

  api.post('/courses/exercise/run', { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: userRateKey('ex') } } }, async (req): Promise<ExerciseRunDTO> => {
    const user = requireUser(req);
    await codeAllowed(user);
    const input = parse(exerciseRunSchema, req.body);
    return runCode(user.id, input.lang, input.code);
  });

  /** Runs the reader's code with the exercise's tests (read from the lesson, never from the browser). */
  api.post<VaultParams>('/vaults/:id/course/exercise/check', { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: userRateKey('ex') } } }, async (req): Promise<ExerciseRunDTO & { passed: boolean; xp: number }> => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.read');
    await codeAllowed(user);
    const input = parse(exerciseCheckSchema, req.body);
    const path = input.path.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!isLessonPath(path) || protections.lockChecker(req.params.id, req.auth?.sessionId ?? null, 'read')(path)) throw notFound('Lektion nicht gefunden');
    const text = await s.workspace.readText(req.params.id, path);
    const leaf = text === null ? undefined : lessonBlocks(text).get(input.block)?.leaves.get(input.var);
    if (!leaf || leaf.type !== 'exercise') throw notFound('Übung nicht gefunden');
    const ex = leaf as Extract<UiLeaf, { type: 'exercise' }>;
    const lang = ex.lang ?? 'python';
    const sep = lang === 'python' || lang === 'bash' ? '\n\n# --- Tests ---\n' : '\n\n// --- Tests ---\n';
    const r = await runCode(user.id, lang, input.code + sep + ex.tests);
    const xp = r.ok && s.courseLearn.award(user.id, req.params.id, 'exercise', `${path}|${input.block}|${input.var}`, LEARN.xp.exercise) ? LEARN.xp.exercise : 0;
    return { ...r, passed: r.ok, xp };
  });

  /** Starts the course anew: the reader's progress in this vault is forgotten. */
  api.delete<VaultParams>('/vaults/:id/course/progress', async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.read');
    db.run('DELETE FROM course_progress WHERE user_id = ? AND vault_id = ?', user.id, req.params.id);
    return { ok: true };
  });
}
