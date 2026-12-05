/**
 * How hard a model thinks (reasoning effort), from low to max; a model offers only some of them (2.35: "xhigh" –
 * "Sehr hoch" – where Claude Code or Antigravity list it). One list for every schema (settings, live mode, models).
 */
export const AI_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type AiEffort = (typeof AI_EFFORTS)[number];

/**
 * The level a model gets when the wanted one is not among its levels (2.35): the next lower one it offers, else its
 * lowest – never a higher one ("Sehr hoch" on a model with "Hoch" and "Maximal" thinks "Hoch", not "Maximal").
 */
export function clampEffort(wanted: AiEffort, levels: readonly AiEffort[]): AiEffort | null {
  if (!levels.length) return null;
  if (levels.includes(wanted)) return wanted;
  const at = AI_EFFORTS.indexOf(wanted);
  const lower = levels.filter((l) => AI_EFFORTS.indexOf(l) < at).sort((a, b) => AI_EFFORTS.indexOf(b) - AI_EFFORTS.indexOf(a));
  return lower[0] ?? [...levels].sort((a, b) => AI_EFFORTS.indexOf(a) - AI_EFFORTS.indexOf(b))[0];
}
