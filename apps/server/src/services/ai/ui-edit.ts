import { fenced, parseUiSpec, splitUiBlocks, UI_LIMITS, type AiUiVersions } from '@vault/shared';

/**
 * "Bearbeiten lassen" (2.20 extra 4): the model changes one view or mini app of an answer on request. The answer's
 * text stays as it is (its block is the original, version 1); the versions live in `extra.uiVersions[block]`, the
 * card shows `sources[current]`.
 */

export const UI_EDIT_PROMPT = `Du änderst eine interaktive Ansicht (Block \`\`\`vault-ui mit JSON) oder eine Mini-App (Block \`\`\`vault-app mit HTML/CSS/JS) nach dem Wunsch des Nutzers.
- Gib NUR den vollständigen geänderten Block zurück, in derselben Art von Code-Block, ohne Text davor oder danach.
- Ändere nur, was gewünscht ist; alles andere bleibt gleich.
- Behalte die Namen der Variablen (state, computed, var) bei, damit eingegebene Werte erhalten bleiben. Neue Variablen bekommen neue Namen.
- Bei \`\`\`vault-ui: gültiges JSON mit denselben Bausteinen und Formeln wie bisher. Bei \`\`\`vault-app: weiter ohne Netzwerk und ohne externe Dateien.`;

/** What the model is asked: the block as shown and the wish (and, on the retry, why its last answer failed). */
export function uiEditRequest(kind: 'ui' | 'app', source: string, ask: string, retry?: { output: string; error: string }): string {
  let out = `Aktueller Block:\n${fenced(kind, source)}\n\nÄnderungswunsch: ${ask}`;
  if (retry) out += `\n\nDein letzter Vorschlag war ungültig: ${retry.error}\nVorschlag:\n${retry.output.slice(0, 4000)}\n\nGib den korrigierten, vollständigen Block aus.`;
  return out;
}

/** The changed block of the model's answer: a block of the same kind, else a lone code block, else the bare text. */
export function extractEditedBlock(kind: 'ui' | 'app', output: string): string | null {
  const blocks = splitUiBlocks(output).flatMap((s) => (s.kind === 'md' ? [] : [s]));
  const same = blocks.find((s) => s.kind === kind) ?? blocks[0];
  if (same) return same.source.trim() || null;
  // Some models use ```json / ```html instead.
  const other = /^ {0,3}(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n {0,3}\1[ \t]*$/m.exec(output);
  if (other) return other[2].trim() || null;
  const bare = output.trim();
  if (kind === 'ui' ? /^[[{]/.test(bare) : /^</.test(bare)) return bare;
  return null;
}

/** Whether a changed block is usable; null: fine, else a sentence for the model / the user. */
export function checkEditedBlock(kind: 'ui' | 'app', source: string | null): string | null {
  if (!source) return 'Die Antwort enthielt keinen Block.';
  if (kind === 'app') return source.length > UI_LIMITS.appSource ? `Die Mini-App ist zu groß (höchstens ${UI_LIMITS.appSource} Zeichen).` : null;
  const r = parseUiSpec(source);
  return r.ok ? null : r.error;
}

/**
 * The versions with a new one added and shown: the original stays first; beyond the limit the oldest change after it
 * goes (with its wish).
 */
export function addUiVersion(prev: AiUiVersions | undefined, original: string, source: string, ask: string): AiUiVersions {
  const sources = prev?.sources.length ? [...prev.sources] : [original];
  const asks = prev?.sources.length ? [...prev.asks] : [];
  sources.push(source);
  asks.push(ask.slice(0, 500));
  while (sources.length > UI_LIMITS.versions) {
    sources.splice(1, 1);
    asks.splice(0, 1);
  }
  return { sources, asks, current: sources.length - 1 };
}

/**
 * Asks for a change: one retry with the error when the first answer is not a valid block. Returns the source, or the
 * error (the route answers 400 with it).
 */
export async function runUiEdit(
  kind: 'ui' | 'app',
  source: string,
  ask: string,
  call: (system: string, prompt: string) => Promise<string>,
): Promise<{ ok: true; source: string } | { ok: false; error: string }> {
  let output = await call(UI_EDIT_PROMPT, uiEditRequest(kind, source, ask));
  let block = extractEditedBlock(kind, output);
  let error = checkEditedBlock(kind, block);
  if (error) {
    output = await call(UI_EDIT_PROMPT, uiEditRequest(kind, source, ask, { output, error }));
    block = extractEditedBlock(kind, output);
    error = checkEditedBlock(kind, block);
  }
  return error || !block ? { ok: false, error: error ?? 'Die Antwort enthielt keinen Block.' } : { ok: true, source: block };
}
