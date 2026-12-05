import { memoryCategory, type AiMemoryCategory, type AiMemoryCategoryDTO } from '@vault/shared';
/**
 * When the memory learns from a message (AiService.learn): only lasting facts the user states about themselves –
 * a plain question ("Was ist ein Quasar?") is no fact about the user, even if a small task model makes
 * "Der Nutzer interessiert sich für Quasare." out of it.
 */

/** The user asks to remember something ("Merk dir: …", "Remember that …"); not "Do you remember …?". */
export function asksToRemember(text: string): boolean {
  return (
    /\b(merk|merke|merken|notier|speicher)\w*\s+(dir|dass|:)|\bvergiss nicht\b|\bdon'?t forget\b/i.test(text) ||
    /\bremember\s+(that|this|:)|(^|[.!?,;:]\s*)(please\s+)?remember\b/i.test(text)
  );
}

/**
 * Requests that only address the assistant ("erklär mir", "kannst du mir", "tell me"): their "mir"/"me" says nothing
 * about the user.
 */
const REQUEST = new RegExp(
  [
    '(erklär|zeig|sag|gib|nenn|schreib|hilf|beschreib|übersetz|fass|zähl|empfiehl|bring|mach|such|find)\\p{L}*\\s+(mir|mich|uns)',
    '(kannst|könntest|kann|würdest|wirst|magst)\\s+(du|man)\\s+(mir|mich|uns)',
    '(tell|show|give|help|teach|explain\\s+to|write|find|send|remind)\\s+(me|us)',
  ]
    .map((p) => `(?<!\\p{L})(${p})(?!\\p{L})`)
    .join('|'),
  'giu',
);

// Letters around a word (\b only knows ASCII: "übersetz" would never start a word).
const FIRST_PERSON = /(?<!\p{L})(ich|mein|meine|meinen|meinem|meiner|meines|mir|mich|wir|uns|unser|unsere|unseren|unserem|unserer|i|i'm|i've|i'd|i'll|my|mine|me|myself|we|we're|our|ours|us)(?!\p{L})/iu;

/** The message says something about the user (first person beyond a mere "tell me"). */
export function speaksAboutSelf(text: string): boolean {
  return FIRST_PERSON.test(text.replace(REQUEST, ' '));
}

/** A "fact" that only retells what the user asked or looked up – no lasting fact about the user. */
export function isQuestionEcho(fact: string): boolean {
  return /\b(interessiert sich|interessiert ist|fragt|fragte|gefragt|möchte wissen|will wissen|wollte wissen|wissen möchte|wissen will|wissen wollte|sucht nach informationen|informiert sich|is interested in|interested in learning|asks|asked|is asking|wants to know|wanted to know|would like to know|is curious|is looking for information)\b/i.test(
    fact,
  );
}

/** The fixed categories as the task model reads them (2.21): key, what belongs there, one example topic. */
const FIXED_GUIDE =
  'Kategorien (Schlüssel: Inhalt, Beispiel-Thema): antwortstil: wie der Nutzer Antworten haben will (Länge, Sprache, Ton, Format), Thema z. B. „Sprache“; ' +
  'person: Name, Wohnort, Familie, Alter, Gesundheit, Thema z. B. „Familie“; arbeit: Beruf, Firma, längerfristige Projekte und Ziele, Thema = Name des Projekts oder Bereichs, z. B. „Vault Server“; ' +
  'vorlieben: Hobbys, Essen, Reisen, Geschmack, Thema z. B. „Essen“; ';

/** Text of the user's that goes into a prompt as data: one line, no quotes or brackets that could end it. */
const plain = (text: string, max: number) =>
  text
    .replace(/[\u0000-\u001f\u007f"„“”«»<>`{}[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

/**
 * The categories for the task model (2.24: built per user): the fixed ones, then the user's own with key, name and
 * description (preferred where they fit – the user made them for that), "sonstiges" last.
 */
export function categoryGuide(categories: AiMemoryCategoryDTO[] = []): string {
  const own = categories.filter((c) => c.own);
  const ownText = own.length
    ? `Eigene Kategorien des Nutzers (passt ein Fakt dazu, nimm sie statt einer festen; Schlüssel genau so schreiben): ${own
        .map((c) => `${c.key} („${plain(c.name, 40)}“${c.description ? `: ${plain(c.description, 300)}` : ''})`)
        .join('; ')}; `
    : '';
  return `${FIXED_GUIDE}${ownText}sonstiges: was nirgends passt. Das Thema ist ein bis drei Wörter.`;
}

/** Learning from a message (2.21; 2.24 with the user's own categories). */
export const memoryLearnPrompt = (categories: AiMemoryCategoryDTO[] = []) =>
  'Du pflegst das Gedächtnis eines Assistenten über seinen Nutzer. Lies die Nachricht des Nutzers und finde nur dauerhafte Fakten über den Nutzer selbst, die in späteren, anderen Gesprächen helfen: Name, Beruf, Wohnort, Familie, feste Vorlieben, längerfristige Ziele und Projekte, Wünsche zur Art der Antworten. ' +
  'Nur was der Nutzer ausdrücklich über sich sagt oder sich merken lassen will. NICHT merken: Fragen und Themen, nach denen er fragt (wer fragt „Was ist X?“, interessiert sich damit nicht dauerhaft für X), einmalige Aufgaben und Bitten, Wissen über die Welt, Vermutungen, Vorübergehendes, Passwörter oder Zugangsdaten. ' +
  'Im Zweifel nichts merken. Meist ist es höchstens ein Fakt. ' +
  `${categoryGuide(categories)} ` +
  'Ordne jeden Fakt als „kategorie/Thema“ ein. Ändert die Nachricht einen bekannten Fakt (neuer Wohnort, Projekt fertig), ersetze ihn über seine Nummer statt einen zweiten anzulegen. ' +
  'Beispiele: „Was ist ein Quasar?“ → {"neu": [], "ersetzt": []}; „Ich bin Lehrerin und brauche ein Arbeitsblatt“ → {"neu": [{"kategorie": "arbeit/Beruf", "fakt": "Die Nutzerin ist Lehrerin."}], "ersetzt": []}; ' +
  '„Antworte mir bitte immer auf Englisch“ → {"neu": [{"kategorie": "antwortstil/Sprache", "fakt": "Der Nutzer möchte Antworten auf Englisch."}], "ersetzt": []}; bekannt „3. Der Nutzer wohnt in Köln.“, Nachricht „Ich bin nach Leipzig gezogen“ → {"neu": [], "ersetzt": [{"nr": 3, "kategorie": "person/Wohnort", "fakt": "Der Nutzer wohnt in Leipzig."}]}. ' +
  'Formuliere jeden Fakt als kurzen Satz in der dritten Person („Der Nutzer …“) in der Sprache der Nachricht. Lass Fakten weg, die schon bekannt sind. Antworte nur mit JSON: {"neu": [{"kategorie": "…", "fakt": "…"}], "ersetzt": [{"nr": 1, "kategorie": "…", "fakt": "…"}]}.';

export const MEMORY_PROMPT = memoryLearnPrompt();

/** Sorting entries in (2.21, "Einsortieren" and entries added without a category): only categories, no new facts. */
export const memorySortPrompt = (categories: AiMemoryCategoryDTO[] = []) =>
  'Du ordnest Einträge aus dem Gedächtnis eines Assistenten über seinen Nutzer in Kategorien ein. ' +
  `${categoryGuide(categories)} ` +
  'Gleiche Themen schreibst du gleich. Steht ein Fakt doppelt, gib bei der späteren Nummer "doppelt": Nummer des ersten an. Antworte nur mit JSON: {"einträge": [{"nr": 1, "kategorie": "person/Wohnort"}, {"nr": 2, "kategorie": "arbeit/Vault Server", "doppelt": 1}]}.';
export const MEMORY_SORT_PROMPT = memorySortPrompt();

/** A model's memory answer (2.21): new facts and replaced ones with their place; plain strings (older form) count too. */
export interface LearnedFact {
  fact: string;
  category: AiMemoryCategory;
  topic: string;
  /** Number in the "known" list this fact replaces (1-based). */
  replaces?: number;
}
export function learnedFacts(json: unknown, max = 3, maxLen = 300, categories: AiMemoryCategoryDTO[] = []): LearnedFact[] {
  const j = (json ?? {}) as Record<string, unknown>;
  const out: LearnedFact[] = [];
  const take = (x: unknown, replace: boolean) => {
    const item = typeof x === 'string' ? { fakt: x } : ((x ?? {}) as Record<string, unknown>);
    const fact = typeof item.fakt === 'string' ? item.fakt.replace(/\s+/g, ' ').trim() : '';
    if (fact.length < 2 || fact.length > maxLen) return;
    const nr = Number(item.nr);
    if (replace && !(Number.isInteger(nr) && nr > 0)) return;
    out.push({ fact, ...memoryCategory(item.kategorie, categories.filter((c) => c.own)), ...(replace ? { replaces: nr } : {}) });
  };
  for (const x of Array.isArray(j.neu) ? j.neu : []) take(x, false);
  for (const x of Array.isArray(j.ersetzt) ? j.ersetzt : []) take(x, true);
  return out.slice(0, max);
}
