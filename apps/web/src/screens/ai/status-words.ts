import { getLanguage } from '@vault/shared';

/** Waiting messages while the model thinks, in the style of Claude Code ("Dilly-dallying…"). */
const DE = [
  'Grübelt',
  'Tüftelt',
  'Trödelt',
  'Sinniert',
  'Kombiniert',
  'Brütet',
  'Sortiert Gedanken',
  'Knobelt',
  'Philosophiert',
  'Rätselt',
  'Fabuliert',
  'Jongliert Ideen',
  'Wälzt Gedanken',
  'Puzzelt',
  'Werkelt',
  'Simmert',
  'Köchelt',
  'Destilliert',
  'Orakelt',
  'Schwadroniert',
  'Mäandert',
  'Fachsimpelt',
  'Feilt an Worten',
  'Hirnt',
  'Spintisiert',
  'Bastelt',
  'Kritzelt',
  'Ordnet',
  'Recherchiert im Kopf',
  'Schnürt Gedanken',
  'Grummelt',
  'Murmelt',
  'Sucht Worte',
  'Kalibriert',
  'Konstruiert',
  'Zaubert',
  'Strickt Sätze',
  'Schlendert',
  'Trudelt',
  'Kaut drauf herum',
];

const EN = [
  'Dilly-dallying',
  'Pondering',
  'Noodling',
  'Percolating',
  'Moseying',
  'Ruminating',
  'Mulling',
  'Cogitating',
  'Musing',
  'Brewing',
  'Simmering',
  'Marinating',
  'Puzzling',
  'Tinkering',
  'Finagling',
  'Concocting',
  'Conjuring',
  'Deliberating',
  'Ideating',
  'Synthesizing',
  'Wrangling',
  'Whirring',
  'Churning',
  'Scheming',
  'Spelunking',
  'Meandering',
  'Doodling',
  'Hatching',
  'Untangling',
  'Distilling',
  'Crafting',
  'Kneading',
  'Mustering',
  'Contemplating',
  'Philosophising',
  'Sauntering',
  'Smooshing',
  'Wibbling',
  'Shimmying',
  'Clauding',
];

export function statusWords(): string[] {
  return getLanguage() === 'en' ? EN : DE;
}

/** Next word, never the same twice in a row. */
export function nextStatusWord(prev: string | null, random = Math.random): string {
  const words = statusWords();
  let w = words[Math.floor(random() * words.length)];
  if (w === prev) w = words[(words.indexOf(w) + 1) % words.length];
  return w;
}
