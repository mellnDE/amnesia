/**
 * How many optional pages of Einstellungen › Ask AI (live mode, images, memory) the signed-in user gets, from /auth/me
 * at the start (2.25.1, Prüfbericht P2-a); null before it is known. Kept in step with the AI config once it is loaded.
 */
let pages: number | null = null;
export const aiSettingsPages = (): number | null => pages;
export function setAiSettingsPages(n: number | null | undefined) {
  pages = typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 3 ? n : null;
}
