/**
 * Words the recognition gets wrong in this app (beta.5, L-29). Parakeet knows no "Vault" and hears "Vult", "Volt",
 * "Wult", "Wald" or even "Wort"; hotwords do not work with its TDT model in sherpa-onnx, and a second recognizer
 * with a fixed language was worse overall. So the transcript is mended where it is clear: before "namens" or the
 * name of one of the user's vaults, and words that exist in no language.
 */
const HEARD = 'Vult|Wult|Wuld|Wolt|Volt|Would|Wald|Walt|Fault|Faul|Faulen|Wort|Vaulte?';
const NONWORDS = /\b(Vult|Wult|Wuld|Wolt)\b/gi;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function mendTranscript(text: string, vaultNames: string[]): string {
  // "Notiznamens Ideen": the recognition glues "namens" to the word before (L-45).
  let t = text.replace(/(\p{L}{3,})namens\b/gu, '$1 namens').replace(NONWORDS, 'Vault');
  t = t.replace(new RegExp(`\\b(${HEARD})(\\s+)(namens|mit dem Namen)\\b`, 'gi'), 'Vault$2$3');
  const names = vaultNames
    .map((n) => n.trim())
    .filter((n) => n.length >= 2 && n.length <= 60)
    .sort((a, b) => b.length - a.length)
    .slice(0, 200)
    .map(escape);
  if (!names.length) return t;
  const list = names.join('|');
  // "im Volt Linux", "in dem Wort Linux" → "Vault Linux"; "Voltauto" for the vault "Auto" → "Vault Auto".
  t = t.replace(new RegExp(`\\b(${HEARD})\\s+(${list})(?=[\\s.,!?;:]|$)`, 'gi'), (_, _w, name) => `Vault ${name}`);
  t = t.replace(new RegExp(`\\b(${HEARD})(${list})(?=[\\s.,!?;:]|$)`, 'gi'), (_, _w, name: string) => `Vault ${name[0].toUpperCase()}${name.slice(1)}`);
  return t;
}
