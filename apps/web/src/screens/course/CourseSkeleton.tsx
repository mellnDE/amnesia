import { t } from '@vault/shared';

/**
 * The frame of a course while it loads (2.27): header, chapter rows and lesson lines in the course's own layout – the
 * same place everything will be, so nothing jumps, and no "Lädt …" texts one after the other. Small, not lazy: shown
 * before the vault and the course chunk are there.
 */
export function CourseSkeleton({ name }: { name?: string }) {
  return (
    <div className="course is-loading" aria-busy="true" aria-label={t('Kurs wird geladen')}>
      <header className="course-top">
        <span className="course-sk course-sk-icon" />
        {name ? <h1 className="course-title">{name}</h1> : <span className="course-sk course-sk-title" />}
      </header>
      <div className="course-body">
        <nav className="course-nav" aria-hidden>
          <CourseNavSkeleton />
        </nav>
        <main className="course-main">
          <LessonSkeleton />
        </main>
      </div>
    </div>
  );
}

export function CourseNavSkeleton() {
  return (
    <div className="course-sk-nav" aria-hidden>
      {[62, 0, 78, 70, 54, 0, 74, 66].map((w, i) => (w ? <span key={i} className="course-sk course-sk-row" style={{ width: `${w}%` }} /> : <span key={i} className="course-sk course-sk-chapter" />))}
    </div>
  );
}

export function LessonSkeleton() {
  return (
    <div className="course-lesson course-sk-lesson" aria-hidden>
      <span className="course-sk course-sk-crumb" />
      <span className="course-sk course-sk-h1" />
      {[100, 96, 88, 0, 100, 92, 64].map((w, i) => (w ? <span key={i} className="course-sk course-sk-line" style={{ width: `${w}%` }} /> : <span key={i} className="course-sk-gap" />))}
    </div>
  );
}
