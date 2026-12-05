import type { LiveProsody } from './ai-live.js';

/**
 * The tone of an utterance in words, for the model (`<stimme>`) and for the status line ("Stimme: leiser"). The
 * client measures pitch, loudness and pace against the speaker's own baseline, which follows them slowly (L-34); we
 * only name clear differences in neutral words – no mood to mirror (2.18.1, V-4), never a diagnosis.
 */
export interface ToneReading {
  /** For the model, e.g. "spricht schneller und höher als sonst". */
  text: string;
  /** Short label for the status line ("lebhaft", "müde", "zögernd", "verändert"; see prosodyLabel). */
  label: string;
}

/** Pitch spread (semitones) from which the stress counts as lively: everyday speech often spans 7 or more (V-4). */
export const LIVELY_RANGE = 11;

/** The voice in words; null when it sounds as usual (then no `<stimme>` goes to the model). */
export function describeProsody(p: LiveProsody): ToneReading | null {
  if (p.seconds < 0.8 || p.pitchHz <= 0) return null;
  const traits: string[] = [];
  // About two semitones (beta.5, L-34: at -8 % nearly every turn was "tiefer … müde").
  const higher = p.pitchRel >= 1.12;
  const lower = p.pitchRel <= 0.89;
  const louder = p.loudRel >= 1.4;
  const quieter = p.loudRel <= 0.7;
  const faster = p.rateRel >= 1.15;
  const slower = p.rateRel <= 0.85;
  const flat = p.pitchRange < 2.2;
  const lively = p.pitchRange > LIVELY_RANGE;
  const hesitant = p.pauses > 0.35;
  const shaky = p.jitter > 0.05;
  if (!p.learning) {
    const parts = [
      faster && (p.rateRel >= 1.35 ? 'deutlich schneller' : 'schneller'),
      slower && (p.rateRel <= 0.7 ? 'deutlich langsamer' : 'langsamer'),
      higher && (p.pitchRel >= 1.25 ? 'deutlich höher' : 'höher'),
      lower && 'tiefer',
      louder && (p.loudRel >= 2 ? 'deutlich lauter' : 'lauter'),
      quieter && 'leiser',
    ].filter(Boolean) as string[];
    if (parts.length) traits.push(`spricht ${joinAnd(parts)} als sonst`);
  }
  if (flat) traits.push('eher monoton');
  else if (lively) traits.push('mit starker Betonung');
  if (hesitant) traits.push('mit vielen Pausen');
  if (shaky) traits.push('die Stimme zittert etwas');
  if (!traits.length) return null;

  let label = 'verändert';
  let impression = '';
  if (!p.learning && (faster || higher) && (louder || lively) && !slower) label = 'lebhaft';
  else if (!p.learning && [slower, quieter, lower].filter(Boolean).length >= 2 && flat && !faster) {
    label = 'müde';
    impression = 'wirkt eher müde';
  } else if (hesitant || (shaky && !louder)) {
    label = 'zögernd';
    impression = 'wirkt nachdenklich oder unsicher';
  } else if (lively && !louder) label = 'lebhaft';
  return { text: [traits.join(', '), impression].filter(Boolean).join('; '), label };
}

/** The label for the status line ("Stimme: ruhig" when it sounds as usual); null when there was too little voice. */
export function prosodyLabel(p: LiveProsody): string | null {
  if (p.seconds < 0.8 || p.pitchHz <= 0) return null;
  return describeProsody(p)?.label ?? 'ruhig';
}

function joinAnd(parts: string[]): string {
  return parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} und ${parts.at(-1)}`;
}
