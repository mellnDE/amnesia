import { t } from '@vault/shared';

/** "Kurs" next to a vault name (2.30, B): courses are left off the start page, but search and widgets still find them. */
export function CourseBadge() {
  return <span className="course-badge">{t('Kurs')}</span>;
}
