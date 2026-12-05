import { readingMinutes } from '@vault/markdown';
import { locale, t, tn } from '@vault/shared';

/** The word statistics of the status bar (settings → Wortstatistik); "1 Wort", not "1 Wörter" (2.18.2, Q-30). */
export function wordStatLabel(mode: string, words: number, chars: number, wordsPerMinute: number): string {
  const fmt = (n: number) => n.toLocaleString(locale());
  if (mode === 'time') return tn(words, '≈ {min} min Lesezeit · {words} Wort', '≈ {min} min Lesezeit · {words} Wörter', { min: Math.max(1, readingMinutes(words, wordsPerMinute)), words: fmt(words) });
  if (mode === 'chars') {
    // "1 character" in English (German "Zeichen" has one form).
    if (chars === 1) return tn(words, '1 Zeichen · {words} Wort', '1 Zeichen · {words} Wörter', { words: fmt(words) });
    return tn(words, '{chars} Zeichen · {words} Wort', '{chars} Zeichen · {words} Wörter', { chars: fmt(chars), words: fmt(words) });
  }
  return tn(words, '{words} Wort', '{words} Wörter', { words: fmt(words) });
}

/** The status bar while text is selected (Q-78, like Obsidian): "12 von 340 Wörtern". */
export function selectionStatLabel(selected: number, words: number): string {
  const fmt = (n: number) => n.toLocaleString(locale());
  return tn(words, '{selected} von {words} Wort', '{selected} von {words} Wörtern', { selected: fmt(selected), words: fmt(words) });
}

/** The translated singular `key`, or `fallback` where the language has none (German: same as the plural). */
function singularOf(key: string, fallback: string): string {
  const one = t(key);
  return one === key ? t(fallback) : one;
}

export type VaultStat = 'notes' | 'words' | 'chars' | 'minutes' | 'attachments';

/** Label next to a count of the vault statistics (right sidebar): "1 Anhang", not "1 Anhänge" (Q-30). */
export function vaultStatLabel(kind: VaultStat, n: number): string {
  switch (kind) {
    case 'notes':
      return tn(n, 'Notiz', 'Notizen');
    case 'words':
      return tn(n, 'Wort', 'Wörter');
    case 'minutes':
      return tn(n, 'Minute Lesezeit', 'Minuten Lesezeit');
    case 'attachments':
      return tn(n, 'Anhang', 'Anhänge');
    case 'chars':
      // German has one form, English two: the singular has a key of its own, used only where it is translated
      // (in German "Zeichen (1)" would show as it is).
      return n === 1 ? singularOf('Zeichen (1)', 'Zeichen') : t('Zeichen');
  }
}
