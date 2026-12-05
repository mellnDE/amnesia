# Bases – Obsidian-Kompatibilität

Bases (`.base`-Dateien, ```` ```base ````-Blöcke, `![[x.base#Ansicht]]`) verhalten sich wie in **Obsidian 1.14.4**.
Grundlage ist ein Reverse Engineering der lokal installierten Obsidian-App (`~/Library/Application Support/obsidian/obsidian-1.14.4.asar` → `app.js`, mit esbuild formatiert) und des offiziellen, MIT-lizenzierten Plugins **obsidian-maps** (Kartenansicht). Obsidian-Code wurde nicht kopiert, sondern das Verhalten nachgebaut; die Tests in `packages/bases/test/bases.test.ts` halten die beobachteten Ergebnisse fest.

## Aufbau

| Datei | Inhalt |
|---|---|
| `packages/bases/src/values.ts` | Wertklassen wie in Obsidian (Null, Error, String, Number, Boolean, List, Tag/TagList, Object, RegExp, Date/RelativeDate, Duration, Icon, URL, Link, Image, HTML, File) mit `toString`, `isTruthy`, `equals`, `looseEquals`, `objectAccess`, `keys` |
| `packages/bases/src/expr.ts` | Parser mit genau Obsidians Grammatik (Lezer): `!`/`-` unär, `* / %`, `+ -`, Vergleiche, `== !=`, `&& ||`, Aufrufe, `.`/`[]`, Listen, Strings in `"` oder `'`, Regex; kein `?:`, keine Objekte, kein `===` |
| `packages/bases/src/evaluate.ts` | Formeln, `BaseContext` (Dateien, Link-Auflösung, Backlinks, `this`), `RowContext` (Obsidians BasesEntry), Funktionsregister mit Parametertypen und Typfehlern, Operatoren |
| `packages/bases/src/engine.ts` | `.base` lesen/prüfen, Property-IDs, `runView` (Filter → manuelle Gruppen → Suche → Sortierung → Limit → Gruppen), Zusammenfassungen, Kanban-Spalten, Vorgaben für neue Notizen |
| `packages/bases/src/conditions.ts` | Filter-Editor-Bedingungen ↔ Ausdrücke, Operatoren je Eigenschaftstyp (`operatorsFor`), YAML-Bearbeitung |
| `packages/bases/src/edits.ts` | Alle Schreibaktionen an der `.base` wie Obsidian (Sortieren, Gruppieren, Zusammenfassungen, Ansichten, Formeln …), `cellWrite` (Zelle/Kanban → Frontmatter), `renameViewLinks` |
| `packages/bases/src/map.ts` | Logik des Maps-Plugins: `mapConfig`, `mapCenter`, `coordinateFromValue`, `mapMarkers` |
| `packages/bases/src/format.ts` | moment.js-kompatibles `format()` inkl. `L`, `LT`, `LL` … (Deutsch/Englisch); seit 2.18.3 `MMM`/`ddd` auf Deutsch mit den moment-Kurznamen samt Punkt („Okt.“, „Do.“, Listen in `@vault/shared` `moment-names.ts`, gemeinsam mit Tagesnotizen und Vorlagen) |
| `packages/bases/src/widgets.ts` | Typ von Formelspalten für den Filter-Editor (`formulaWidgets`: Formel gegen eine Musternotiz auswerten wie Obsidians MockContext → Operatoren je Ergebnistyp) |
| `packages/bases/src/index.ts` | öffentliche Exporte des Pakets |
| `apps/web/src/workspace/bases/` | `BaseView` (Werkzeugleiste, Panels, Undo), `TableView`, `CardsView` (Karten + Liste), `KanbanView`, `MapView`, `panels.tsx`, `ValueView`, `FilterEditor`, `FormulaInput` (Formel-Editor mit Vorschlägen), `groups.tsx` (Gruppen-Panel), `shared.ts` (gemeinsame Helfer), `EmbeddedBase` (```` ```base ````-Blöcke und `![[x.base]]`) |

## Wichtige Regeln (so macht es Obsidian)

**Werte aus dem Frontmatter**
- Text `[[Notiz|Alias]]` → Link; Text ohne Leerzeichen, den `new URL()` akzeptiert → URL; `YYYY-MM-DD` → Datum (ohne Zeit), `YYYY-MM-DD[ T]HH:mm[:ss][Zone]` → Datum mit Zeit.
- Schlüssel `tags` → Tag-Liste (`#tag`, verschachtelte Tags passen auf Elterntags).
- Zahlen in Text bleiben Text (Typen aus `types.json` werden nicht angewendet).
- Eigenschaftsnamen sind beim Lesen unabhängig von Groß-/Kleinschreibung; `file.hasProperty()` nicht.

**Datei-Eigenschaften:** `file.file`, `name` (Notizen ohne `.md`, andere Dateien mit Endung), `basename`, `fullname`, `path`, `folder` (`/` im Wurzelordner), `ext`, `ctime`, `mtime`, `size`, `links` (Body, Einbettungen, Links in Eigenschaften), `embeds`, `backlinks`, `tags` (Body + Frontmatter, mit `#`), `properties`.

**Operatoren**
- `==`/`!=` vergleichen „lose“: `5 == "5"`, `[x] == x`, Link == Datei, Link == `"[[Name]]"`, Datum == `"YYYY-MM-DD"`.
- `<`, `>` … mit `null` ergeben `null`; Datum/Dauer in ms, Zahlen numerisch, sonst Text.
- `&&`/`||` liefern immer Wahrheitswerte; `!null` ist `null`.
- `+` mit Text verkettet; Zahl/0 = `∞`; Datum ± Dauer (Text wird als Dauer gelesen); Datum − Datum = Dauer; unpassende Typen → Fehler „Ungültiger Operator zwischen …“.
- Dauer-Text: nur **eine** Einheit (`"3d"`, `"2 weeks"`, `"1M"`) oder ISO mit `T` (`P1DT2H`).

**Funktionen:** genau Obsidians Satz (global: `now today date if random min max list link number duration image icon file html escapeHTML`; je Typ siehe `evaluate.ts`). Methoden auf `null` ergeben `null` (kein Fehler); ein `null`-Argument macht den Aufruf `null`; falsche Typen → „Typfehler in …“; `list.join()` braucht ein Trennzeichen; `map/filter/reduce` mit `value`, `index`, `acc` bzw. bei Objekten `key`, `value`.

**Ansicht berechnen (`runView`)**
1. Filter der Base UND Filter der Ansicht (`and`/`or`/`not`; Fehler schließen die Datei aus und werden gemeldet).
2. Bei `groupOrder` (manuelle Gruppen) bleiben nur Dateien in gelisteten Gruppen.
3. Suche: alle Wörter müssen in den angezeigten Eigenschaften vorkommen.
4. Vorsortierung nach Pfad, dann `sort` (ohne Sortierung: `file.name`); `null` immer zuletzt, Wahrheitswerte nach Wahrheit, sonst natürliche Textsortierung.
5. `limit`, danach Gruppen (lose gleich; Reihenfolge nach Schlüssel, „Keine“ zuletzt; Kanban: „Keine“ zuerst).

**Schreiben in die .base-Datei:** Property-IDs ohne `note.` (`status`, `file.name`, `formula.x`), wie Obsidian. `columnSize` und Ansichtsoptionen mit Eigenschaften (`image`, `coordinates` …) behalten die interne ID (`note.cover`).

**Zusammenfassungen:** eingebaut je Typ des ersten Werts – Zahl: Average, Min, Max, Sum, Range, Median, Stddev; Datum: Earliest, Latest, Range; Wahrheitswert: Checked, Unchecked; alle: Empty, Filled, Unique. Eigene unter `summaries:` (Formel über `values`).

**Neue Notizen („Neu“):** Ordner = `newItemFolder` → Ordner der Vorlage → Filter (`file.inFolder()`, `file.folder ==`) → Ordner der Base. Frontmatter aus den Filtern (`==`, `>=`, `<=`, `contains*`, `startsWith`, `endsWith`, `!x.isEmpty()`, `file.hasTag()`, `file.hasProperty()`), dazu leere Schlüssel für alle angezeigten Notiz-Eigenschaften; mit `newItemTemplate` nur das Frontmatter der Vorlage. Passt die Notiz nicht zu den Filtern, kommt der Hinweis „Diese Notiz wird herausgefiltert …“.

## Layouts und Optionen

| Layout | Optionen (Schlüssel in der Ansicht) |
|---|---|
| Tabelle | `rowHeight` (`medium`, `tall`, `extra`), `columnSize` (Griff am Kopf mit Maus, Stift und ab 2.32 auch per Finger – auf Touch ein breiterer Streifen), `summaries`; Kopfmenü: Sortieren A→Z/Z→A (setzt die Eigenschaft an die erste Stelle), Sortierung zurücksetzen, nach Eigenschaft gruppieren, Zusammenfassen, Eigenschaft/Formel bearbeiten, Spaltengröße zurücksetzen, Spalte ausblenden; Zellen von Notiz-Eigenschaften editierbar (Entf leert), ⌘/Strg+Z rückgängig |
| Karten | `cardSize` (50–800, 200), `image`, `imageFit` (`contain`), `imageAspectRatio` (0,25–2,5, 1); erste Eigenschaft = Titel; Bild: Link/Datei/URL, `#rrggbb` = Farbfläche |
| Liste | `markers` (`bullet`/`number`/`none`), `indentProperties`, `separator` (`, `) |
| Kanban | `columnWidth` (200–500, 280), `image`, `imageFit`, `imageAspectRatio` (0,5); Karten zwischen Spalten ziehen (Notiz-Eigenschaft bzw. Ordner), Spalten ziehen/ausblenden → `groupOrder`; bei Formel/Datei-Eigenschaft nur lesbar |
| Karte (Maps-Plugin) | `coordinates` (Liste `[lat, lng]` oder Text `"lat, lng"`), `markerIcon` (Lucide-Name), `markerColor` (CSS-Farbe), `defaultZoom` (4), `center` (Formel oder `"[lat, lng]"`), `minZoom`, `maxZoom`, `mapHeight` (eingebettet, 400), `mapTiles`/`mapTilesDark` (Raster-URLs `{z}/{x}/{y}`); Popup beim Überfahren, Klick öffnet, Rechtsklick: neue Notiz an dieser Stelle, Koordinaten kopieren, Mittelpunkt/Zoom festlegen |

Allgemein: Der Ergebnis-Knopf zählt wie in Obsidian vor der Suche (höchstens bis zum Limit), die Suche zeigt ihre eigene Zahl. Ansichten hinzufügen/duplizieren/löschen/als Standard (an erste Stelle), Name prüfen (nicht leer, eindeutig, ohne `# : | ^ %% [[ ]]`), Ergebnis-Menü (Limit, Alle anzeigen, Kopieren als TSV/HTML, CSV-Export), Suche, Gruppen-Panel (A→Z, Z→A, Manuell mit Ein-/Ausblenden, Reihenfolge, „Gruppe hinzufügen“), Eigenschaften-Panel (Reihenfolge, Anzeigenamen, „Suchen oder erstellen“, Formeln), `newItemFolder`/`newItemTemplate`.

## Formel-Editor
Alle Formelfelder (Formeln, eigene Zusammenfassungen, freie Filterausdrücke, Kartenmittelpunkt) nutzen `FormulaInput`: Vorschläge wie in Obsidian (Funktionen mit `()`, Eigenschaften – Namen mit Leerzeichen als `note["…"]` –, `file.`-Felder und -Methoden, `formula.`, `note.`, `this.`, nach einem anderen `.` alle Methoden und Felder), Pfeiltasten/Enter/Tab, ⌘/Strg+Leertaste öffnet die Liste, Syntaxfehler erscheinen sofort unter dem Feld. Katalog: `completions()` in `evaluate.ts` (aus dem Funktionsregister).

## Nachweis gegen das echte Obsidian (Orakel)
Die Referenzwerte aus Obsidian 1.14.4 sind als Fixtures hinterlegt und werden automatisch verglichen (`packages/bases/test/obsidian-oracle.test.ts`, Fixture `test/fixtures/obsidian-1.14.4/`):
- **3.003 Formelwerte** (231 Ausdrücke × 13 Dateien: Typ und Text jedes Ergebnisses, Fehler als Fehler),
- **12 Ansichten** (Filter inkl. `and`/`or`/`not`, Sortierung mit gemischten Typen und leeren Werten, Limit, Gruppen, manuelle Gruppen, Kanban-Spalten, Ergebniszahl),
- **168 Zusammenfassungen**, **5 Suchanfragen**, **2× „Neu“** (Ordner und Frontmatter Byte für Byte).
- **Phase 2 (Schreiben, `oracle2.cjs`):** 33 Änderungen an der `.base` über Obsidians eigene APIs (Sortieren aus dem Spaltenkopf, Sortierliste, Gruppieren/Manuell, Eigenschaften, Zusammenfassungen, Limit, Ansicht anlegen/duplizieren/verschieben/umbenennen/löschen, Formel anlegen/löschen, Anzeigename, Layout-Optionen) – unser Ergebnis (`edits.ts`) ist Text für Text gleich; 14 Frontmatter-Schreibvorgänge (Zelle setzen/leeren, Liste, Kanban-Karte in eine Spalte bzw. nach „Keine“) byte-gleich (`cellWrite`); 5 Kartenansichten des Maps-Plugins (Konfiguration mit Grenzen, Mittelpunkt als Formel, Marker mit Symbol/Farbe) gleich (`map.ts`); 26 Bedingungen aus Obsidians Filter-Editor (Text jeder Bedingung je Operator und Typ, und welche Operatoren je Eigenschaftstyp angeboten werden) gleich (`conditions.ts`, `operatorsFor`).

Ergebnis: **0 Abweichungen.** Gefunden und behoben wurden dabei (Phase 2: Reihenfolge neuer Ansichts-Schlüssel, leere Werte als `key:`, Flow-Listen `[x]`, Operatoren je Typ, Bedingungen erst mit Wert speichern, Ansicht umbenennen passt `![[x.base#Ansicht]]` in anderen Notizen an): Reihenfolge von `file.links` (Frontmatter, Body-Links, dann Einbettungen; Duplikate bleiben; Anzeige „Notiz > Überschrift“), `file.tags` (Body vor Frontmatter, Groß-/Kleinschreibung getrennt), Reihenfolge von `file.backlinks`, `list.unique()` (Zahl-Schlüssel aufsteigend), ungültige Datumswerte, Markdown-Links in `<…>`, Suche ohne Anführungszeichen-Phrasen.

## Bedienung (mit Obsidian 1.14.4 abgeglichen)
- **Spaltenkopf:** Klick schaltet die Sortierung um (A→Z, Z→A, aus; die Spalte rückt an die erste Stelle), Rechtsklick öffnet das Menü – auf Touch-Geräten öffnet ein Tipp das Menü (wie Obsidian mobil). Reihenfolge wie Obsidian: Spalte ausblenden, Zusammenfassen..., Nach dieser Eigenschaft gruppieren | Sortieren A → Z, Z → A, Sortierung zurücksetzen | Eigenschaft/Formel bearbeiten... | Eigenschaftentyp (Kontrollkästchen, Datum, Datum und Uhrzeit, Liste, Zahl, Text). Spaltengröße per Ziehen; „Spaltengröße ändern/zurücksetzen“ nur auf Touch-Geräten.
- **Zusammenfassen:** jede Option mit ihrem aktuellen Wert, dann „Zusammenfassung hinzufügen“.
- **Zellen:** ein Klick bearbeitet sofort, Enter ebenfalls, Escape verwirft und lässt den Fokus auf der Zelle, Pfeiltasten wandern zwischen Zellen, Entf leert.
- **Rechtsklick auf Karte, Kanban-Karte, Dateilink:** Obsidians Dateimenü (In neuem Tab öffnen | Umbenennen, Verschieben nach … | Pfad kopieren | Datei löschen). Was die App nicht kennt (geteilte Ansicht, Fenster, Lesezeichen, Finder), entfällt.
- **Gemessen im laufenden Obsidian:** Kanban-Karte per echtem Drag-and-drop in eine andere Spalte → Frontmatter byte-gleich zu unserem; Kanban-Spalte ziehen → `groupOrder` aller Spalten vor `order`, „Keine“ als leerer Eintrag `- ` (Regressionstest mit Obsidians Datei); Karte: „Set default center point“ schreibt `center: "[lat, lng]"` (5 Nachkommastellen), „Set default zoom“ eine Nachkommastelle, „New note“ legt `Unbenannt.md` im Filterordner mit `ort: ["lat", "lng"]` (Texte) an und öffnet den schwebenden Editor – wie bei uns; Rechtsklick auf einen Marker: Dateimenü, „Copy coordinates“ (ungerundet), „Delete file“; Eigenschaftstyp ändern schreibt `.obsidian/types.json` mit `aliases`, `cssclasses`, `tags` zuerst, 2 Leerzeichen, ohne Zeilenumbruch am Ende.
- **Kanban-Spalte (Rechtsklick):** Element hinzufügen | Spalte ausblenden, Gruppen bearbeiten …; **Karte (Rechtsklick, englisch wie das Maps-Plugin):** „New note“, „Copy coordinates“, „Set default center point“, „Set default zoom (n)“; **Marker (Rechtsklick):** Obsidians Dateimenü, dazu „Copy coordinates“ und „Delete file“.
- **Texte wie Obsidian (Deutsch):** aus Obsidians eigenen Übersetzungen übernommen („Sicht“, „Galerie“, „Sicht konfigurieren“, „Name anzeigen“, Fehlermeldungen der .base wörtlich, Befehle „Basen: …“); die Optionen und die Kontextmenüs des Maps-Plugins (Karte und Marker, auch „Delete file“) sind wie dort englisch – bewusst, auch nach der Begriffs-Durchsicht von 2.18.1.
- **Anlegen wie Obsidian:** „Neue Base“/„Neue Base einfügen“ legt eine leere `Unbenannt.base` dort an, wo neue Notizen landen (bzw. im gewählten Ordner), und öffnet den Titel zum Umbenennen – eine leere Base zeigt eine Tabelle „Sicht“ mit dem Dateinamen über alle Dateien. „Sicht hinzufügen“ legt eine Tabelle „Sicht“ („Sicht 2“ …) an und öffnet ihre Einstellungen (dort „Layout“); Rechtsklick auf den Sichten-Knopf öffnet die Einstellungen. „Formel hinzufügen“ legt `Unbenannt: ""` an, blendet sie ein und öffnet den Editor; „Zusammenfassung hinzufügen“ legt `new summary: ""` an.
- **Filter-Editor wie Obsidian (gemessen):** Operator-Texte englisch wie in Obsidian (auch auf Deutsch), je Typ: Zahl „= ≠ < ≤ > ≥“, Datum „on / not on / before / on or before / after / on or after“, Liste „is exactly / is not exactly“, Text „is / is not“; Reihenfolge: Gleichheit, Vergleiche, Funktionen, dann ihre Verneinungen. Typen wie Obsidians MetadataTypeManager (`propertyWidgets`): types.json und eingebaute Typen, sonst entscheidet der erste nicht-leere Wert in Pfad-Reihenfolge (Datum nur `YYYY-MM-DD`, Datum+Zeit nur `YYYY-MM-DDTHH:mm`, Listen nur aus Text, sonst „unknown“ → nur is / is not / is empty). Formeln: Ergebnis auf einer Platzhalter-Notiz ausgewertet (`formulaWidgets`) – Datei/`this` → Dateifunktionen, Dauer → is / is not, Link → zusätzlich `linksTo`. `file.links/backlinks/embeds/tags` sind Listen. Bedingungen mit nicht angebotenem Operator erscheinen als Ausdruck (wie Obsidians „Komplexe Filter“).
- **Filter-Menü:** „Alle Sichten“ (eingeklappt) über „Diese Sicht“, je mit Anzahl; die Zahl am Knopf zählt nur die Filter dieser Sicht.
- **Frontmatter schreiben (Zelle, Kanban):** wie `processFrontMatter` – das Frontmatter wird neu geschrieben (YAML 1.2, Datumswerte bleiben Text, Anführungszeichen nur wo nötig, Listen als Blocklisten, Kommentare entfallen), gemessen und als Fixture geprüft (`rewriteFrontmatter`). Das Eigenschaften-Panel der Notiz schreibt weiter schonend (Kommentare bleiben).

## Darstellung
- „Neu“ öffnet die neue Notiz wie Obsidian am Desktop in einem schwebenden Editor an der Base (Titel markiert, Hinweis „herausgefiltert“ live), auf schmalen Bildschirmen in einem Tab wie Obsidian auf dem Handy.
- Eingeklappte Gruppen: Schlüssel wie Obsidian (`Typ:Wert`, z. B. `String:Offen`) pro Base und Ansicht im localStorage.
- Kartenhintergrund ohne eigene `mapTiles`: `MAP_TILE_URL` des Servers, standardmäßig wie im Maps-Plugin OpenFreeMap (`styles/bright`, dunkel `styles/dark`). Die Plugin-Einstellung „Hintergründe“ entspricht hier `MAP_TILE_URL` bzw. `mapTiles` je Ansicht.

## Grenzen der Auswertung (2.24, Prüfung Q1-01/Q1-02)
Eine Formel darf weder den Server noch den Browser abstürzen lassen oder blockieren. Der Auswerter (`packages/bases/src/budget.ts`, `EVAL_LIMITS`) rechnet deshalb mit einem Budget – im Browser wie auf dem Server:
- **Schritte:** 500 000 je Formel einer Zeile bzw. je Filter, 5 Mio. für eine ganze Ansicht (`runView`, alle Zeilen, Filter, Sortierung, Gruppen zusammen). Jeder ausgewertete Knoten kostet einen Schritt, große Texte (1 je 256 Zeichen) und Listen (1 je 16 Einträge) kosten zusätzlich. Ist das Budget weg: „Formel zu aufwendig (Rechenbudget erschöpft)“ als Fehler der Zelle bzw. des Filters.
- **Größen:** Texte höchstens 1 Mio. Zeichen, Listen höchstens 100 000 Einträge (`repeat`, `split`, `replace`, `join`, `+`, `flat`, Listen-Literal prüfen **vorher**, nichts Übergroßes wird angelegt). Verschachtelung höchstens 200 Ebenen.
- **Reguläre Ausdrücke:** Muster mit verschachtelten Wiederholungen (`(a+)+`, `(a*b?)*`), mehrdeutiger Alternative in einer Wiederholung (`(a|a)*`, `(\w|\d)+`) oder Rückverweisen (`\1`, `\k<n>`) und Muster über 1 000 Zeichen werden abgelehnt („Regulärer Ausdruck zu aufwendig …“); `matches`, `replace` und `split` mit Regex laufen auf höchstens 100 000 Zeichen. `(foo|bar)+`, `\d+-\w+`, `[a-z]+@…` gehen weiter. Abweichung von Obsidian: dort laufen solche Muster (und blockieren ggf.).
- **Server:** `POST /ai/ui-data` und `vault.ai.ask` werten Base-Ansichten in einem `worker_thread` aus (`services/bases-runner.ts`, `bases-worker.ts`, `bases-view.ts`): höchstens 2 Worker, je 256 MB Heap und 5 s je Ansicht; danach wird der Worker beendet und nur diese Quelle bekommt einen Fehler. Die Route verlangt `ai.use` und ist auf 120 Anfragen/min je Nutzer begrenzt.
