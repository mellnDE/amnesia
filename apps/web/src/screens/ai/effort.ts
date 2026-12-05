import type { AiEffort } from '@vault/shared';

/** Names of the reasoning levels (slider in the input, settings, flag of a question). */
export const EFFORT_NAMES: Record<AiEffort, string> = { low: 'Niedrig', medium: 'Mittel', high: 'Hoch', xhigh: 'Sehr hoch', max: 'Maximal' };
