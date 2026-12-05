import { t, type AiFeedbackReason } from '@vault/shared';

/** The chips of "thumbs down" (2.19, K12), in their order; also named in the admin's statistics. */
export const FEEDBACK_REASON_LABELS: Record<AiFeedbackReason, () => string> = {
  wrong: () => t('Falsch'),
  long: () => t('Zu lang'),
  short: () => t('Zu kurz'),
  notes: () => t('Notizen ignoriert'),
  language: () => t('Sprache'),
};
