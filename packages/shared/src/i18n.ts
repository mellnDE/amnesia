/**
 * Minimal translation layer: German source text is the key, the English dictionary maps it.
 * Missing entries fall back to the German text, so untranslated strings stay readable.
 *
 * The dictionary (`i18n-en.ts`, ~360 KB) is not imported here (R3-P06, 2.25): the web client loads it with
 * `loadEnglish()` only when the interface is English; the server and the tests register it synchronously with
 * `registerEnglish(EN)` from `@vault/shared/i18n-en`. Until then `EN` is empty and every text stays German.
 */

export type Language = 'de' | 'en';

let current: Language = 'de';

/** The English dictionary; filled by `registerEnglish` (same object, so imports of `EN` see the entries). */
export const EN: Record<string, string> = {};
let englishLoaded = false;

/** Registers the English dictionary (server start, test setup, or `loadEnglish`). */
export function registerEnglish(dict: Record<string, string>): void {
  Object.assign(EN, dict);
  englishLoaded = true;
}

/** Whether the English dictionary is there. */
export const englishReady = (): boolean => englishLoaded;

/** Loads the English dictionary on demand (own chunk in the web build). */
export async function loadEnglish(): Promise<void> {
  if (englishLoaded) return;
  const mod = await import('./i18n-en.js');
  registerEnglish(mod.EN);
}

export function setLanguage(lang: Language): void {
  current = lang;
}

export const getLanguage = (): Language => current;

/** BCP 47 locale for Intl formatting. */
export const locale = (): string => (current === 'en' ? 'en-US' : 'de-DE');

/** Resolves a setting ('auto' | 'de' | 'en') against the browser language. */
export function pickLanguage(setting: string | undefined, browser?: string): Language {
  if (setting === 'de' || setting === 'en') return setting;
  return (browser ?? '').toLowerCase().startsWith('de') ? 'de' : 'en';
}

type Vars = Record<string, string | number>;

const fill = (s: string, vars?: Vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s);

/** Translates `text` (German) into the current language; {x} is filled from `vars`. */
export function t(text: string, vars?: Vars): string {
  return fill(current === 'en' ? (EN[text] ?? text) : text, vars);
}

/**
 * A German text that means different things in English (2.18.2, Q-129, the heading "Ordner" = "Folders", the field
 * "Ordner" = "Folder"): `context` picks the entry "context|text" of the dictionary, else the plain one.
 */
export function tx(context: string, text: string, vars?: Vars): string {
  return fill(current === 'en' ? (EN[`${context}|${text}`] ?? EN[text] ?? text) : text, vars);
}

/** Singular/plural: `one` for n === 1, otherwise `many`; both may use {n}. */
export function tn(n: number, one: string, many: string, vars?: Vars): string {
  return t(n === 1 ? one : many, { n, ...vars });
}

/** Whether a German text has an English translation (tests). */
export const hasTranslation = (text: string): boolean => text in EN;
