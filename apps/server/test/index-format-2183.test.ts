import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Database } from '../src/db.js';
import { INDEX_FORMAT, Indexer } from '../src/services/indexer.js';

/*
 * 2.18.3, Q-198: unchanged notes are not indexed again after a restart – so what the index stores must not change
 * without raising INDEX_FORMAT (otherwise old notes keep the old extraction for good). This fingerprint of one note
 * with every kind of content fails when the extraction (links, tags, properties, counts, FTS text, tasks) changes: then raise
 * INDEX_FORMAT in indexer.ts and set both values here.
 */

const NOTE = [
  '---',
  'title: Beispiel',
  'tags: [projekt, "ideen/neu"]',
  'datum: 2026-10-22',
  'verweis: "[[Ziel]]"',
  'zahl: 3.5',
  '---',
  '# Überschrift',
  '',
  'Text mit [[Ziel|Anzeige]], [[Ordner/Zwei#Abschnitt]], ![[Bild.png|200]] und [md](Weiter%20Notiz.md).',
  'Ein #tag und #verschachtelt/tief, kein #1 und kein Tag in `#code`.',
  '',
  '```js',
  'const x = "[[kein Link]]"; // #keinTag',
  '```',
  '',
  '%% Kommentar mit [[Im Kommentar]] %%',
  '',
  '[ref]: Ref%20Ziel.md',
  'Siehe [Referenz][ref] und <b>fett</b> – Wörter’s-Bindestrich 42.',
  '',
  '> [!note] Callout mit [[Callout Ziel]]',
  '- [ ] Aufgabe ![alt|10x20](a.png)',
  // 2.19 (U-T): status characters, due dates (Tasks plugin, Dataview, a day that does not exist) and tags of tasks.
  '- [x] Erledigt 📅 2026-11-02 #projekt ^blk',
  '  - [/] Halb [due:: 2026-11-03]',
  '1. [-] Abgebrochen 📅 2026-02-30',
].join('\r\n');

describe('Q-198: INDEX_FORMAT and what the index stores', () => {
  it('the fingerprint of the stored index belongs to this INDEX_FORMAT', () => {
    const db = new Database(':memory:');
    const ix = new Indexer(db, () => ['Notiz.md', 'Ziel.md', 'Ordner/Zwei.md', 'Bild.png', 'Weiter Notiz.md', 'Ref Ziel.md', 'a.png']);
    ix.index('v', 'Notiz.md', NOTE);
    const rows = {
      fts: db.all('SELECT title, body FROM note_fts'),
      links: db.all('SELECT src, target FROM note_links ORDER BY rowid'),
      tags: db.all('SELECT path, tag FROM note_tags ORDER BY rowid'),
      props: db.all('SELECT path, props, embeds, stats, refs FROM note_props'),
      // 2.19 (U-T): tasks, INDEX_FORMAT 2.
      tasks: db.all('SELECT path, line, status, done, text, due, tags FROM note_tasks ORDER BY path, line'),
    };
    const hash = crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 16);
    expect({ INDEX_FORMAT, hash }, JSON.stringify(rows, null, 1)).toEqual({ INDEX_FORMAT: 3, hash: 'b5bd6d113dcdd122' }); // 3 (2.24): bounded per note, same rows for normal notes
  });
});
