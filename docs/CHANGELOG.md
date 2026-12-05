# Changelog

Jede Version ist ein Commit „X.Y.Z: …“ mit Tag `vX.Y.Z` und ein Release-Bundle unter `release/`. Datenbank-Migrationen liegen in `apps/server/src/db.ts` (`MIGRATIONS`, nur anhängen; der Stand steht in `user_version`).

Neue Einträge kommen **oben** hin.

---

## 2.37.0 – 2026-12-05 – Modul-Backends im Container, Schreibrechte, ed25519-Signaturen, Start-Widgets & Befehle, ChatGPT-Login gehärtet
- **Modul-Backends im eigenen Container (`module-runner`):**
  - Neuer Container `docker/module-runner/` (`network_mode: none`, `read_only`, `no-new-privileges`, `cap_drop: ALL` + `CHOWN`/`SETUID`/`SETGID`, Slot-UIDs `21001–21004`, Speicher-/PID-/CPU-Limits).
  - Server-Client `ModuleRunnerService` über `MODULE_RUNNER_SOCKET` (Unix-Socket); `backend.call` im Host-API (`vault.backend.call(method, payload)`) mit opakem `ctx.userId`, Timeout (15 s Standard, max. 30 s), 1 MB Ergebnislimit und `evict()` bei Update, Deaktivierung oder Deinstallation.
  - **Interner Netz-Proxy (`ModuleProxy`, `MODULE_PROXY_SOCKET`):** Backends erreichen externe Hosts ausschließlich über `ctx.fetch` und `net:<host>[:port]`-Grants; kurzlebige Tokens (max. 10 Requests pro Aufruf), strikte Host-Normalisierung (keine Wildcards, kein `localhost`/`.local`/`.internal`/IP-Literale), SSRF-Schutz (`isPrivateAddress` auf Ziel-IP und DNS-Antworten), manuelle Redirect-Revalidierung und Header-Bereinigung bei Origin-Wechsel.
  - `GET /module-files/:id/:token/*` verweigert `module.sig` sowie die Backend-Datei und den Backend-Ordner (404).
- **Schreib- und Löschrechte für Module:**
  - Neue Rechte `notes:write` (`vault.notes.create/write/append`) und `notes:delete` (`vault.notes.delete`) über CRDT (`Workspace`).
  - Eigene Admin-Bestätigung (`confirmWrite`) im Freigabe-Dialog und am Server (an `revision` gebunden).
  - Schnittmenge mit `vault.write`, nur Markdown-Dateien bis 512 KB, niemals versteckte Ordner (`.vault/`, `.obsidian/`, `.trash/`) und niemals passwortgeschützte Notizen (auch wenn in der Sitzung entsperrt); Audit `module.note.write` / `module.note.delete`.
- **„Vertraut“ nur mit ed25519-Signatur (Grundsatz 5a):**
  - `npm run module:keygen` (`scripts/module-keygen.ts`) und `npm run module:pack -- --sign <priv.pem>` (`scripts/module-pack.ts`).
  - Admin-Schlüsselverwaltung (`GET/POST/DELETE /admin/modules/keys`, Dialog „Schlüssel verwalten“ in Administration › Module), Migration `module_trusted_keys` + `modules.signed_by`/`trusted`.
  - Doppelte Schranke: gültige 1:1-ed25519-Signatur (`module.sig`, `services/module-signing.ts`) **und** explizite Admin-Bestätigung (`confirmTrust`) je Revision. `trusted: true` ohne gültige Signatur wird abgelehnt; Schlüsselentzug entzieht Vertrauen, setzt `pending = 1` und schaltet betroffene Module ab.
- **Start-Widgets & Befehle für Module:**
  - Manifest-Felder `widgets[]` (Start-Widgets im `<iframe sandbox="allow-scripts">` mit konfigurierbarer, geklemmter Höhe, Widget-Typ `module`) und `commands[]` (Befehlspalette und Spotlight mit `<Modul>: <Befehl>`-Präfix, Routen- oder Backend-Aktion, `scope: 'global' | 'vault'`).
  - Anti-Spoofing-Prüfung (`ANTI_SPOOF_RE`) für Modulnamen, Widget- und Befehlstitel inkl. `i18n`.
  - Neues Beispielmodul `modules/examples/note-helper` (mit Backend, Schreibrecht, Start-Widget und Befehlen) sowie Start-Widget im Beispiel `modules/examples/dashboard`.
- **ChatGPT-Login gehärtet:**
  - ID-Token-Prüfung per JWKS mit RS256-Signaturverifikation (`chatgpt-oauth.ts`), `urn:uuid:`-Validierung für `ext_agent_host_id` (`connections.ts`), Token-Widerruf beim Abmelden (`oauthLogout` / „Anderes Konto“ mit `resetClient`) und `expectedSub`-Bindung.
  - ChatGPT-Verbindungen in der Live-Sprachauswahl (`AdminLive`) und Live-Validierung ausgenommen.
- **Sicherheit & Tests:** Unabhängige Sicherheitsprüfung der 2.37- und ChatGPT-Auth-Diffs (inkl. `nextUrl.origin`-Redirect-Strip, case-insensitiver Backend-Dateisperre, Erhalt von `old.pending` bei Updates, strenger TLD-Prüfung in `parseNetPermission` und Runner-Status-Recovery), neue Sicherheits-Testsuite `apps/server/test/security-modules-2370.test.ts` sowie E2E-Suite `e2e/pack2370-modules.spec.ts`. Bedrohungsmodell in `docs/security/MODULES.md` und Doku in `docs/MODULES.md`, `docs/API.md`, `docs/ARCHITECTURE.md` ergänzt.

## 2.36 – unveröffentlicht (in Arbeit in `beta`)
- **Module in der Leiste je Nutzer:** Einstellungen › Startseite › „Module in der Leiste“ – Bereiche ausblenden (Start bleibt) und umsortieren. Ausgeblendete bleiben über ihre Adresse und als Startziel erreichbar; das gerade offene Modul bleibt in der Leiste.
- **Verfügbarkeit der Module entscheidet nur noch der Server** (`GET /modules`): „Lernen“ erscheint nur mit einem Kurs, den der Nutzer öffnen kann; Ask AI nur mit Modell und Recht. Die Web-App merkt sich die letzte Antwort je Nutzer (kein Flackern nach dem Neuladen) und fragt beim Tab-Wechsel, nach dem Umschalten eines Kurses und höchstens alle 30 s neu.
- **Startziel** bietet die Module aus dem Register an (gespeichert als `module:<id>`; alte Werte „Ask AI“/„Lernen“ gelten weiter).
- **Admin-Reiter und Einstellungs-Seiten von Ask AI** kommen aus den Slots des Moduls statt aus festen Listen (Adresse `#/admin/ki/…` bleibt). Unbekannte Admin-Adressen werden auf `#/admin` gesetzt.
- **Modul-Host am Server (Paket B):** Admins installieren Oberflächen-Module als ZIP (`POST /api/v1/admin/modules`), bestätigen ihre Rechte und geben sie für alle, für Gruppen oder niemanden frei. Neue Module sind zuerst aus. Ein Update mit mehr Rechten schaltet das Modul aus, bis der Admin bestätigt. Module erreichen den Server nur über die Host-API (Vaults, zuletzt geöffnete Notizen, Notiz lesen, Lernstand, Benachrichtigung, eigener Speicher bis 1 MB je Nutzer) – nie mit mehr Rechten als der Nutzer, geschützte Notizen nie. Dateien werden abgeschottet ausgeliefert (eigene CSP ohne Netz, Shim-Skript vorweg). Neue Benachrichtigungsart „Hinweise von Modulen“. Deinstallieren löscht Dateien und Daten. Oberfläche (Reiter „Module“) folgt.
- **Modulseiten (Paket C):** Freigegebene Module erscheinen in der Bereichs-Pille (mit Symbol und Namen je Sprache) und öffnen unter `#/m/<id>` in einem abgeschotteten Rahmen, der Farben und Schrift des aktuellen Themes übernimmt. Module nutzen das SDK `/api/v1/module-sdk/v1.js`. Eine neue Version lädt beim nächsten Öffnen neu; ein entzogenes Modul führt zur Startseite. In den nativen Apps zeigen Module vorerst einen Hinweis „nur im Browser“.
- **Administration › Module (Paket D):** Liste der installierten und eingebauten Module, rechts die Einzelheiten: ein/aus, wer das Modul sieht (alle, Gruppen, niemand), Rechte in Klartext, Update hochladen, Deinstallieren. Installieren und Updates mit neuen Rechten öffnen einen Dialog mit den Rechten bzw. ihren Änderungen; bestätigt wird genau die gezeigte Version.
- **Eigene Module bauen (Paket E):** Beispielmodul „Dashboard“ (`modules/examples/dashboard`: Vaults, zuletzt geöffnete Notizen, Lernstand, eigene Unteradresse je Vault, „Kompakt“ gespeichert) und Vorlage `templates/module-template` mit Typen für das SDK (`vault.d.ts`). `npm run module:pack -- <ordner>` prüft einen Modulordner wie der Server, warnt bei Inline-Skripten, Inline-Styles und fremden Adressen und baut die ZIP. Anleitung in `docs/MODULES.md`, Bedrohungsmodell in `docs/security/MODULES.md`.
- **Sicherheitsprüfung des Modulsystems (Paket F, S-234 bis S-237):** Der Shim wird ohne Regex eingesetzt (eine Seite mit vielen Kommentaren konnte den Server blockieren) und steht immer vor dem ersten Skript des Moduls. SVG-Dateien von Modulen führen keine Skripte mehr aus. Die Bestätigung der Rechte gilt genau dem gezeigten Upload (`revision`), nicht nur der Versionsnummer. HTML-Seiten von Modulen höchstens 2 MB.
- Wer einen Kurs öffnet, während „Lernen“ noch nicht angeboten wird, sieht den Bereich sofort (die App fragt den Server neu).
- Modul-Dateien kommen mit `X-DNS-Prefetch-Control: off`. Server und Packer nutzen eine gemeinsame Liste der Dateitypen und eine gemeinsame Manifest-Prüfung.

## 2.35 – unveröffentlicht (in Arbeit in `beta`)
- **Favicon** folgt der Theme-Farbe (Honig, Laub, Classic, eigenes Theme nach Basis; bei „System“ live mit dem OS).
- **KI-Ordner** zeigen links höchstens 10 Chats; der offene bleibt sichtbar; „Alle n Chats im Ordner“ führt zur Ordnerseite (gleiche Reihenfolge, Filterfeld).
- **Fork von Fork:** Leiste zeigt die Linie „Original › Fork 1 › Dieser Fork 1.2“, am Original die direkten Forks und „+n“, „Alle Forks“ als Baum. Titel „X · Fork 1.2“ statt „X (Fork) (Fork)“. Migration `ai_chat_forks.root_chat_id/fork_seq/fork_path`. Sicherheit S-233.
- **Modellauswahl:** Abzeichen vor dem Namen zeigt, wessen Kontingent (Claude/Anthropic, Google, OpenAI, lokal) und wie (Abo über Claude Code/Antigravity/ChatGPT, API-Schlüssel). „(Abo)“ entfällt aus den Namen (Migration für Abo-Verbindungen; auch von Admins so benannte Namen dort werden gekürzt). Logos aus simple-icons (CC0), nur zur Kennzeichnung.
- **Denkstufe „Sehr hoch“ (`xhigh`)**, wo Claude Code oder Antigravity sie melden (Gemini 4 Neon: Low/High/XHigh). Fehlt die gewünschte Stufe, gilt die nächstniedrigere (vorher die höchste). Neue Stufen erscheinen nach „Modelle abrufen“. Ältere Apps: ein Preset/Ordner mit „Sehr hoch“ kennen sie nicht.
- **Neues Theme „Frutiger Aero“** (hell und dunkel): Himmel und Wiese, Glasflächen mit Glanzkante, Aqua-Knöpfe, aufsteigende Blasen; Vault-Graph als schwebende Glasblasen; KI-Figuren als Blasen, Denkstufen-Regler als Aqua-Röhre. Einstellung „Glas: Dezent/Kräftig“. Im Leistungsmodus ohne Unschärfe und Blasen. Auch als Server-Standard wählbar.
- **Neues Theme „Kanäle“** (hell und dunkel): Die Startseite wird zu einem Kanalmenü. Die eigenen Vaults stehen als breite, farbige Kacheln in einem Raster über die ganze Breite, 4 × 3 je Seite (mobil 2 × 4). Freie Plätze sind sichtbar, einer davon legt mit „+“ einen neuen Vault an. Bei mehr Vaults blättert man mit Pfeilen, Punkten, Wischen oder Bild↑/↓. Unten steht eine Leiste mit Uhr, Datum, Einstellungen und Benachrichtigungen. Gruppen und geteilte Vaults folgen darunter. Beim Überfahren pulsiert der Rahmen der Kachel, ohne Bewegung leuchtet er ruhig.
- **Modul-Register (Grundlage für nachladbare Module):** Start, Ask AI und Lernen sind jetzt eingebaute Module. Die Bereichs-Pille und die Seitenweiche kommen aus einem Register. Neu sind die Adresse `#/m/<id>`, `GET /api/v1/modules` und das Manifest-Schema v1 (siehe `docs/MODULES.md`). Am Verhalten ändert sich nichts. Mobil kommt bei mehr als vier Modulen ein „Mehr“-Menü.
- Theme-Listen kommen jetzt aus einer Quelle (`BASE_THEMES`); neue Themes brauchen keine Änderung an jeder Auswahlstelle mehr.

## 2.34.0 – 2026-11-29 – Themes Honig und Laub, Spaces bearbeiten, Vault-Gruppen, Wissensbaum, KI-Animationen je Theme, Live-Latenz, S-231/S-232
- **Spaces:** Rechtsklick (und Touch-Langdruck) auf einen Space: „Bearbeiten …“ (Name, Symbol, Suchbereich, KI-Ordner, **„Suche anzeigen“** `layout.showSearch`), „Neuer Space …“, „Löschen …“, „Nach links/rechts verschieben“ (`Startseite` links fixiert, nicht löschbar; Start-/Home-Ziel fällt auf die Startseite zurück). Neuer Space per Dialog statt Namensabfrage. Spaces in der Leiste ziehbar, `+` bleibt rechts sichtbar, mobiler Chevron ab 1 Space inkl. Bearbeiten/Löschen. Einstellung „Spaces in der Leiste“: Name, Symbol (Name als Tooltip) oder beides. „Neuer Bereich“ heißt überall „Neuer Space“. Das „+“ fokussiert beim Anlegen den neuen Tab statt Fokusverlust. Die erste Vault-Gruppe eines neuen Space heißt „Vaults“, nicht wie der Space.
- **Suche und KI im Space:** Suchfeld steht in Spaces **oben über den Vault-Gruppen** (Variante A), auswertet sauber `activeSpace?.layout` (statt `home.*`) und schaltet über `layout.showSearch`. Die Suche eines eigenen Space sucht standardmäßig nur in seinen Vaults (pro Space umstellbar; Spotlight bleibt global; `GET /vaults/search?vaults=` dedupliziert und verengt nur, Rate-Limit `120/min`). „Ask AI“ aus der Suche und das Widget „Ask AI Schnellstart“ legen den Chat im KI-Ordner des Space an (Widget-Ordner hat Vorrang; gelöschte Ordner fallen sauber zurück).
- **Vault-Gruppen:** Mehrere Vault-Widgets je Space; im Bearbeiten-Modus Vaults ziehen oder per Pfeil-Buttons verschieben, „Verschieben nach …“, „In neue Gruppe verschieben“, „Aus dieser Gruppe entfernen“; Zahnrad und `WidgetConfigForm` der Gruppe/Widgets: Titel, Auswahl (Alle/Eigene/Geteilte/Auswahl mit Reihenfolge), Darstellung, Kurse ausblenden.
- **Topbar:** Kein Zahnrad mehr (Einstellungen im Konto-Menü). Konto-Menü und Space-Menüs öffnen unter ihrem Knopf statt an der Maus.
- **Themes:** Akzentfarbe wirkt in Natur und Classic wie in Space (`--accent-text`, `TEXT_SURFACE`/`FIND_SURFACE` je Theme, Auswahl, Seitenverlauf). Natur hell „Honig“: heller Honiggrund, kräftiges Gelb als Standard-Akzent, dunkles Bernstein für Links und Fokus-Ring; Natur dunkel bleibt grün (AA-Kontrast bei Hover & Suchtreffer). Ecken-Radius wirkt jetzt auf (fast) alle Rahmen und Knöpfe inkl. Kurskarte und Editor-Codeblöcke/Callouts (Faktor `--rs`, harte 28-px-Obergrenze). Standard-Theme (`'server'`-Option für Theme und Naturform, `/info` liefert `defaultAppTheme`/`defaultNatureShape`, `ownThemeFlags`) in der Administration. „Galaxie“ heißt „Graph-Ansicht“; die Einstellungen zeigen nur die Graph-Optionen des aktiven Themes.
- **Wissensbaum „Lebensbaum v3“:** Organischer S-Kurven-Stamm mit gerundeten Astübergängen, breite Offscreen-gecachte Laubkrone (kleinere Vaults bei vielen Vaults als tiefere Seitenäste), geschwungener Erdboden, je Vault eine Wurzel, durchgängiger Honig-Saftfluss von den Wurzeln bis zu den Blättern, Label-Halos mit 2D-Kollisionsvermeidung, Custom-Akzent-Unterstützung und 30-fps-Idle/`document.hidden`/`.reduce-motion`-A11y.
- **KI-Animationen je Theme:** Vollständig nach `vorschau-animationen.html` in Regler (`--pad: 15px`, Ranke/Waben/Doppelring), Denken-Pille (`ThinkPillIcon`), allen 8 Status-Phasen (inkl. `approval`/`image` und `--accent` in Honig), Werkzeug-Puls (`drawTool`) und Live-Kreis umgesetzt; Performance (`data-perf`, `document.hidden`) und `prefers-reduced-motion` reaktiv beobachtet. Space bleibt 100 % unverändert.
- **Lernen:** Ohne „Zurück zur Startseite“ und große Überschrift (die App-Leiste zeigt „Lernen“); im Lernpfad bleibt „Zurück zu Lernen“.
- **Sicherheit S-231:** Vault-Snippets wirken nur noch in Notizen (Browser-Parser, Selektor-Präfix, keine At-Regeln außer `@media`/`@supports`, keine verschachtelten Style-Regeln, `hostOnly`-Vererbung in `CSSNestedDeclarations` und verschachtelten `@media`/`@supports`-Blöcken, keine festen Positionen/hohen `z-index` > 10 bei erlaubten globalen Schlüsselwörtern). `.course-page .reading-view` ist `position: relative; overflow: clip` unter `.tutor-panel` (`z-index: 30`). **Folge:** Obsidian-Snippets, die Seitenleiste o. Ä. gestalten, wirken nicht mehr.
- **Runde 6 (Claude, Wünsche aus dem Test + Review der Runden 4/5):**
  - **Natur hell:** Notiz-Waben blass honiggelb (`#fff1c2`, Kontur `#e6b84a`); dezente Wabentextur oben rechts auf Startseite, Ask AI und Lernen (`.theme-texture`, aus im Leistungsmodus).
  - **Erscheinen-Animation** in Waben, Classic und Wissensbaum: neue Knoten ploppen auf, verschobene gleiten (0,4 s), der Baum blendet über (`graphTransition`).
  - **Wissensbaum:** Wurzelanlauf unter der Erde und weiche Astgabel (`trunkWidth`, `drawForkCrotch`).
  - **Reasoning-Pille auf „Maximal“ (eingeklappt):** hell Biene + Honigtropfen, dunkel Ranke + Blümchen/Glühwürmchen (`drawPillMax`); Space unverändert.
  - **Anmeldemaske je Theme:** Natur/Classic zeigen ihren Graphen mit Platzhalter-Vaults hinter der Karte (mit Effekten; ruhig nur im Leistungsmodus), Space wie bisher.
  - **Einstellung „Immer Galaxy-KI-Animationen verwenden“ entfernt** (alter Schlüssel wird toleriert und verworfen).
  - **Fixes:** Rechtsklick auf einen Space-Tab öffnet nicht mehr zusätzlich das Browser-Menü (`anchoredMenu`); OS-Wechsel hell/dunkel bei Theme „System“ schaltet die KI-Animationen mit (R5-R15); eigenes Theme auf Natur-/Classic-Basis bekommt deren Animationen (R5-R16); Gruppe ohne gewählte Gruppen zeigt wieder alle Vaults (R5-R23); Space-Suche bei > 100 Vaults nur in den ersten 100 mit Hinweis (R5-R24); Rückgängig beim Profil-Import setzt das eigene Theme richtig (R5-R29); Space-Menü-Aktionen nach Verschieben treffen den richtigen Space (R5-R33).
  - **Leistung Graph:** Label-Platzierung über ein 64-px-Raster (tausende Notizen), kein Dauer-Neuzeichnen beim Ruhen auf einem Knoten, kein Neuaufbau der Krone bei jedem Attributwechsel (R5-R01..R03).
  - **Sicherheit:** Profil-Import fail-closed bei fehlenden ID-Sets (R5-R25, Nachtrag zu S-229).
  - **Anmeldeseite Natur/Classic (Nachtrag):** Zoom-Ansicht wie im Space (Umschalter oben links, Server-Standard), Verschieben, Mausrad/Pinch und Hover; alle 22 Platzhalter-Vaults mit allen Namen (vorher 9); Labels weichen der Karte aus; auf dem Handy füllt der Graph den Bildschirm.
  - **Wissensbaum „Kurse zeigen“:** neue Äste wachsen aus dem Baum, dann Ordneräste und Zweige, zuletzt sprießen die Blätter (rund 2 s).
  - **Feinschliff Review:** Graph scharf nach Monitorwechsel und beim Zoomen, Wabenraster bleibt beim Herauszoomen, Mausrad in Firefox, Pinch ohne Sprung, Fokus im Graph-Dialog, Graph-Leiste mobil einzeilig; KI-Animationen mit einem gemeinsamen Theme-Beobachter; Vault-Reihenfolge auch per „Nach oben/unten“; Widget-Änderungen überschreiben keine Änderungen aus anderen Tabs; Suchtreffer als Listbox je Block.
- **Live-Modus schneller (Claude, Plan live-latenz):**
  - **Messen:** Details zeigen „Stimme zu Stimme“ (letztes Wort → erste gehörte Silbe; Tooltip: Pause bis Turn-Ende, Smart-Turn-Wert). Messskript.
  - **Vorausdenken in der Pause:** Sagt Smart Turn „fertig“, erkennt der Server die Sprache schon und fragt das schnelle Modell, bevor die Pause um ist (`pause`/`resume`/`turn_end.early`); geantwortet wird erst danach. Nicht bei Freigaben, gehaltenem Satz oder laufender Antwort.
  - **Modelle bleiben warm:** neues Wärmen beim Sprechen, wenn > 5 min her (Ollama entlud sie sonst mitten im Gespräch).
  - **Kein Abo-Modell als schnelles Modell:** Claude-/Gemini-CLI und ChatGPT-Abo bleiben als Weiche aus (zu langsam je Frage), mit Hinweis im Gespräch und in den Einstellungen.
  - **Sicherheit S-232:** Parakeet-Archiv upstream neu gepackt – Prüfsumme nach Inhaltsprüfung angepasst (vorher scheiterte der Download).
- **Runde 7 (Gemini, Nutzer-Wünsche `R7-W01..W07` & Gegenprüfung Runde 6, Plan plan-gemini-r7):**
  - **Themes „Honey“ und „Leaf“ (`R7-W01`):** „Natur“ in zwei eigenständige Themes mit eigenem Hell- und Dunkelmodus geteilt: **Honey** (bisher Natur hell + neu **Warmes Bienenwachs** dunkel, Waben-Graph, Biene/Honig-Animationen) und **Leaf** (bisher Natur dunkel + neu **Frisches Birken-Creme** hell, Wissensbaum-Graph, Blätter-/Glühwürmchen-Animationen). Bestehende `'nature'`-Einstellungen werden migriert (`light`/System → `honey`, `dark` → `leaf`), `natureShape` und der Graph-Umschalter entfallen (Altschlüssel werden beim Import/Patch toleriert und verworfen).
  - **Leaf-Hintergrund & Design-Akzente (`R7-W04`, `R7-W07`):** Leaf erhält oben rechts einen leichten Blattadern-Akzent (`.theme-texture` in Hell & Dunkel, im Leistungsmodus deaktiviert; `:root[data-perf='1']`-Spezifität behoben). Neu für Honey, Leaf und Classic (Space unverändert): Embleme in leeren Ansichten (V1), Akzentlinien in Topbar/Tabs (V2), dezentes 1-px-Top-Highlight auf Karten (V3) sowie Lernpfad-/Widget-Akzente (V5).
  - **Reasoning-Pille & -Regler auf „Maximal“ (`R7-W02`):** Leaf-Ranke schließt durchgehend um die ganze Pille mit auf der Welle sitzenden Blüten; Honey-Pfütze schließt bündig am unteren Pillenrand ab und hält den Tropfen über einen durchgehenden Meniskus verbunden; Regler-Tropfen und Slider-Ranke korrigiert.
  - **Wissensbaum nach Referenz, Wachsen & Zurückbilden (`R7-W03`):** Stammfuß und 3-stufig spitz auslaufende Brettwurzeln nach Nano-Banana-Referenz (`screens/r7-baum-referenz.jpg`) neu aufgebaut, einheitliche Rindenfarbe, durchgängige Rinden-/Saftadern, 3 Weltkoordinaten-Erd-Strata im Offscreen-Cache und ruhiger Rootstock. Wachsen ohne `trans.snap`-Überlagerung und mit parent-verankertem Ast-Morphing; beim Ausblenden von Kursen bildet sich der Baum rückwärts über `TREE_SHRINK` (`Blätter → Zweige → Äste + Knoten`) zurück.
  - **Gegenprüfung, Barrierefreiheit & Performance (`R7-S01..S04`, `G`, `T`, `A`, `L`, `N`):** Gelöschter Custom Space überschreibt `home.widgets` nicht mehr (`R7-S01`); WCAG-AA-Kontraste für `--focus-ring`, `--accent-text`, `--accent-strong`, `--success-contrast`, `--warning`, Callouts, Editor-Links und `.live-status` (`92 %`); Ask AI (`ChatScreen`, `Message`, `Markdown`), Sprachmodus (`LiveOverlay` ohne 54-ms-LongTask, Audio-Smoothing, Phasen-Akkumulator, `error`-Phase, Mobile-Layout) und Notizenansicht (`Properties` Frontmatter-Delta-Filter + Remote-Sync-Bypass, `ViewArea` `lineAtTopCached` + `ResizeObserver`, inkrementeller `MathScan`, Mermaid-Theme-Observer) deutlich beschleunigt und gehärtet.
- **Runde 7 – Nacharbeit (Claude, Wünsche aus dem Test):**
  - **Gegenprüfung (Sonnet):** gespeichertes `nature` wird beim ersten Speichern fest zu `honey`/`leaf` (nach dem damaligen Farbschema), sonst wechselte die Theme-Familie mit Hell/Dunkel; Lesemodus stellt die Scroll-Position auch wieder her, wenn der Text direkt nach dem ersten Rendern kommt; Tag-Liste höchstens 30 s gecacht.
  - **Baum ruhiger:** Wachsen und Zurückbilden mit sanfter Kurve (Smootherstep) statt schnellem Start; Wachsen ~3,6 s statt ~2 s (Äste, Ordner, Zweige, Blätter nacheinander), Knoten sprießen ohne Überschwinger; Zurückbilden als Kaskade (Blätter welken → Zweige → tiefste Äste zuerst, nichts hängt mehr in der Luft), übrige Äste gleiten in derselben Zeit; die Kamera gleitet mit statt im ersten Bild zu springen.
  - **Muster sichtbar:** Waben (Honig) und Blattadern (Laub) auf Startseite, Ask AI und Lernen waren unsichtbar (Regeln in `:where()` von jedem Seitenhintergrund überdeckt). Jetzt eine `::before`-Schicht in der Akzentfarbe, maskiert mit Muster + Verlauf von oben rechts; im Leistungsmodus aus.
  - **Akzent färbt alles:** Ein eigener Akzent tönt in Honig und Laub Flächen, Rahmen, Text, Markierung, Muster, „Denkt nach“-Verlauf und Baumkrone (`data-accent="custom"`, `color-mix`; AA-Kontrast für 6 Akzente geprüft); Spaces mit eigenem Theme behalten den eigenen Akzent (`--user-accent`).
  - **Laub hell:** frischeres Grün `#2f9e44` (Knöpfe `#1a7f3c`, Text `#166534`, AA), Vorschau vorschau-laub-hell-gruen.html, Variante B gewählt.
- **Keine Migration.** Neue Felder in den Einstellungen (`appearance.spaceTabs`, `HomeSpace.searchScope`/`aiFolderId`, `ownTheme`) und Server-Einstellungen (`defaultAppTheme`, `defaultNatureShape` legacy-toleriert) mit Standardwerten.

## 2.33.0 – 2026-11-28 – Themes (Space, Natur, Classic), Bereiche, App-Leiste, Profil-Transfer, Härtung S-220 bis S-230
- **Runde 1 (Gemini, `8e4cea2`):** Härtung S-220 bis S-226 (Kursbereiche, Bildgenerator-Kontingent, Helfer-Limits, Antigravity-Runden, Kurs-Fortschritt, Code-Übungen, Rate-Limit-Schlüssel), semantische Design-Tokens und Kontrast-Fixes.
- **Runde 2 (Gemini, `647e1c0`):** 3-Zonen-App-Leiste, eigene Bereiche (`#/space/<id>`) mit modularen Widgets und Ecken-Radius, konfigurierbares Ziel „Zur Startseite“, Profil-Export/-Import (`vault-profile.v1.json`, S-227 bis S-229), Themes Space/Natur/Classic mit eigenem Vault-Graphen, kleinerer Startdownload (nachgemessen: Vorlade-Assets 914 → 590 KB Brotli, −35 %; Geminis Angabe −55 % ging von einem anderen Ausgangswert aus), `ETag` für den Vault-Graphen.

### Gegenprüfung Runde 3 (Claude)
- **Sicherheit (S-230):** Abmelden in der App-Leiste über `signOut()` (Rückfrage bei Offline-Änderungen, Offline-Kopien gelöscht); Theme-Sanitizer: `z-index` nur ganze Zahl ≤ 90, `[class…]`/`[id…]` auch mit Namespace blockiert; CSS-Skins beim Profil-Import nur mit Opt-in.
- **App-Leiste nur auf Übersichten:** Vault, Ask AI und Kurs ohne Leiste (Einstellung „App-Leiste auch in Vault, Ask AI und Kurs“, Standard aus); Ask AI ragt mit Leiste nicht mehr aus dem Fenster; keine doppelten Glocken/Home-Knöpfe; eindeutige Beschriftungen („Suche überall öffnen“, „Hauptnavigation“).
- **Vault-Graph Natur/Classic:** echter Wissensbaum (Stamm, Äste nach Ordnern, Blätter), Honigwaben ohne Überlappung, Einpassen und Doppelklick, Zoom bleibt bei Aktualisierungen, „Bewegung reduzieren“ und Leistungsmodus beachtet.
- **Space unverändert:** KI-Animationen (`EffortSparkles`, `StatusGalaxy`, `LiveGalaxy`) zeichnen wieder wie in 2.32.0.
- **Fixes:** Kopfzeile steht beim Wechsel zwischen Übersicht, Archiv und Administration wieder still (Übergang hing an der alten Leiste); „Lernen“ mit Zähler hat einen zugänglichen Namen; Startseiten-Schalter (Widgets bei Suche, Suche ersetzt Widgets, Vault-Überschrift, Rotation) wirken wieder; Standard-Bereich mit 31–40 Widgets speicherbar; Tab-Sync der Einstellungen ohne verlorene Änderungen; Ecken-Radius 8 px lässt CSS-Skins mit `--radius` wieder greifen; Logo und Standard-Farbtupfer in der Theme-Farbe; Bereichswechsel auf dem Telefon; Vaults-Widget mit Fehleranzeige; „Zur Startseite“ in der Befehlspalette folgt dem eingestellten Ziel.

## 2.32.0 – 2026-11-28 – Benachrichtigungen, Helfer (Subagents), Gemini-Abo über Antigravity, Ordner in „Dateien“, Gedächtnis-Schalter, Kurs-Widget, Tabellen
- **Tabellen (A):** Markdown-Tabellen nicht mehr zu schmal (Spalten nach Inhalt, scrollt), Spaltenbreiten ziehbar (Doppelklick = automatisch), Breiten für alle in `.vault/tables.json`; Bases-Griff auch per Touch. Sicherheit S-216.
- **Kurs-Widget (B):** Startseiten-Widget „Kurs“ (Dein Pfad / Ein Kurs) mit Ring, Schritt, Fälligem, Serie und XP.
- **Gedächtnis-Schalter (C):** je Ordner (sofort für alle Chats) und je Chat („Wie Ordner“, „An“, „Aus“); Chip „Gedächtnis aus“. Migration `ai_chats.memory_mode`.
- **Ordner in „Dateien“ (D):** Bibliotheksordner (Kacheln oder Baum), Ziehen, „Verschieben nach …“, Ablage je KI-Ordner. Migration `ai_library_folders`.
- **Benachrichtigungen (E):** Glocke mit Liste, Popups oben rechts, System-Benachrichtigung, Einstellungsseite je Art; Auslöser für geplante Aufgaben, Vaults, Chats, /goal, Teilen, Kontingent, Kurs/Abzeichen, Serie, MCP und Admin-Hinweise. Live-Kanal `/events`. „Antwort fertig“ bleibt still, solange der Chat offen ist (auch im Ask-AI-Panel). Migration `notifications`. Sicherheit S-217.
- **Helfer / Subagents (F):** Das Chat-Modell gibt Teilaufgaben an eigene Helfer-Profile ab (`ask_helper`, Einstellungen › Ask AI › Helfer, `@Name`), mit denselben Werkzeugen und Freigaben wie der Chat; Helfer-Schritt in der Antwort, Familie „Helfer“ je Gruppe; ein laufender Helfer bleibt nach dem Neuladen sichtbar. Migration `ai_helpers`. Sicherheit S-218.
- **Gemini-Abo über die Antigravity CLI (G):** neuer Verbindungstyp „Gemini-Abo (über Antigravity CLI)“, wie das Claude-Abo. Die CLI lädt der Server auf Knopfdruck von Google (SHA-512 geprüft), er aktualisiert und entfernt sie auch. Anmeldung mit dem Code von Google. Antworten mit System-Prompt, Bildern, Gedanken und allen Werkzeugen über eine Brücke, Kontext-Ring aus dem gemeldeten Fenster. Nur für den Inhaber; Testmodus `AI_ANTIGRAVITY_SHARE_ALL=1`. Der Dialog nennt das Risiko nach den Bedingungen von Google. Anmelde-Routen gemeinsam für beide CLIs (`…/cli/login/*`). Limits des Abos (Gemini und Claude/GPT, 5 Stunden und Woche) auf der Verbindungskarte und in der Statistik; die Limit-Anzeige steht jetzt auch beim Claude-Abo in einer eigenen Zeile. Denkstufen der CLI erscheinen als ein Modell, die Stufe folgt „Nachdenken“. Echttest mit AI Pro, dabei behoben: Modellabruf (G-15), Einstellungen (G-16), Werkzeuge über die Brücke (G-17), Freigabe nur nach Werkzeugname (G-18). Bilder aus Geminis Bildgenerator hängen an der Antwort und liegen in „Dateien“, auch wenn ein Helfer sie erzeugt (G-21). Nach einem abgelehnten eigenen Werkzeug antwortet das Modell trotzdem (G-20). Sicherheit S-219.
- **Helfer nachgeschärft (nach dem Testserver):** Eigenes Symbol (Suche wie bei Vaults) und einer von 9 Farbtönen je Helfer, überall sichtbar (Liste, @-Menü, Schritt, Freigabe, gesendete Frage); Migration `ai_helpers.icon/color`. Nach der @-Auswahl schließt das Menü, der Name ist im Feld farbig hinterlegt, die Rücktaste löscht ihn ganz (F-16/F-17). CLI-Helfer brechen am Schrittlimit nicht mehr mitten im Satz ab, ihre Textstücke stehen in Absätzen (F-14/F-15). Werkzeug-Bilder heißen wie gespeichert (`.webp`), Bilder aus Geminis Bildgenerator ohne Zeitstempel; interne Pfade in Antworten der CLI-Modelle werden zum Dateinamen (G-23/G-24). Ein PATCH eines Helfers leert seine Anweisungen nicht mehr.
- **Helfer, Runde 3:** Karte beim Zeigen auf einen Helfer (Modell, Anbieter, sieht Bilder, denkt, Kontext, Stärken, eigene Anweisung) am Chip der Frage, am Helfer-Schritt und neben dem @-Menü, einstellbar Voll/Kompakt/Aus (F-18). Längerer Text vor einem Werkzeug- oder Helferaufruf (z. B. eine Geschichte) bleibt in der Antwort, nur kurze Ankündigungen klappen ein (F-19). `show_files` mit dem Namen eines Helfer-Bilds ist kein Fehler mehr (F-20). Der Bildgenerator der Gemini-CLI erscheint als Schritt „Bild erzeugen“ (G-25). „Antwort fertig“ entsteht nicht mehr, solange ein Tab den Chat zeigt; Öffnen des Chats räumt alte Einträge, ein Eintrag je Chat mit Titel, keine überholte Systemmeldung aus Hintergrund-Tabs (N-14 bis N-17).
- **Behoben nebenbei:** wiederholbare Migrationen (N-9), Kontrast im Kurs-Widget (N-10), Text „Aufgabenmodell nicht erreichbar“ (N-11), Gruppen mit „Auswahl, alles an“ bekommen neue Familien (F-3).

## 2.31.0 – 2026-11-17 – „Lernen“ vereinheitlicht
- **Eine feste Leiste für Kurse, Karte und Üben (A):** Zurück, „Lernen“ und die Tabs stehen links, die Aktion des Tabs rechts („Neuer Kurs“, „Neuer Bereich“, Schalter „XP und Serie zeigen“). Die Leiste läuft über die volle Breite und bleibt beim Tab-Wechsel und beim Nachladen an derselben Stelle (vorher sprangen die Tabs bei 1440 px um 196 px zur Seite). Am Handy stehen die Tabs als zweite Zeile über die volle Breite. Nur der Inhalt darunter scrollt. Neue Adressen `#/lernen/karte` und `#/lernen/ueben`; `#/kurse` und `#/ueben` leiten dorthin um. „Dein Pfad“ nutzt dieselbe Leiste.
- **Karte (B):** Beim ersten Aufbau kommen erst die Bereiche, dann die Karten, zuletzt die Pfeile (vorher standen die Pfeile vor den Bereichen da). Beim erneuten Wechsel auf „Karte“ wird nichts neu geladen: Sie steht sofort da, an derselben Stelle und im selben Ausschnitt, und frischt sich im Hintergrund auf. „Eckig“ ist entfernt, es bleibt bei Bögen. Laden, Fehler und „Noch keine Kurse“ sehen aus wie in der übrigen App.
- **Kurse-Tab (C):**
  - Band „Heute“: nächster Pfad-Schritt mit „Weiter“, fällige Übungen, Serie und XP; ohne Ziel „Ziel festlegen“.
  - Suche und Filter nach Stand (offen/begonnen/fertig) und Stufe; sie werden gemerkt.
  - Kacheln im Stil der Startseite mit Stufe, Lektionen, Grundlagen, Kurs-XP und Quizquote.
  - Alle Bereiche lassen sich einklappen; leere Bereiche erscheinen mit „Neuer Kurs“.
  - Geplante Themen der Karte stehen als eigene Kacheln mit „Mit KI erstellen“ da.
  - Beim Laden stehen Platzhalter in Endgröße, nichts rückt nach.
- **Fortschritt je Kurs, Üben (D):** `GET /courses/learn` liefert XP, Quizquote und fällige Fragen je Kurs (drei Abfragen für alle Kurse, nur lesbare Kurse). Der Chip im Kurskopf zeigt die XP dieses Kurses. Üben läuft in dieser Reihenfolge: Runde (behält ihre Größe), Fortschritt mit Tabelle je Kurs, Abzeichen.
- **Aufgeräumt:** Einstellung `appearance.courseArrows` und der eckige Layoutzweig sind entfernt, ebenso `TrackBand`, `stepAfter` und `patchCourseLink` (Client). Sicherheit S-215..31-lernen/befunde.md (L-1 bis L-10).
- **Tests:** Unit 4289 grün (4 übersprungen), neu `learn-2310`; Server `course-learn-2290` mit Liste je Kurs. Neuer E2E-Spec `pack2310-lernen` (7 Tests) misst Lage der Tabs, Reihenfolge der Einblendung und das Zurückkommen auf die Karte; die Gegenprobe gegen 2.30 ist rot. Angepasst wurden `pack2300-lernen`, `pack2290-learn` und `pack2280-course-map`.

## 2.30.0 – 2026-11-15 – Kurskarte ohne Bahnen-Flut, Bereich „Lernen“, festgelegter Pfad, SVG und GIF, Text in Bildern
- **SVG in Notizen und Kursen (A):** Rohes `<img src="Bilder/x.svg">` zeigt jetzt die Datei aus dem Vault (galt für jede Bildart: relative Adressen liefen ins Leere). Inline-`<svg>` bleibt als Zeichnung erhalten (Formen, Text, Verläufe; nichts Aktives, nichts Nachladendes). Bild-Bausteine nehmen `data:image/svg+xml`. `![[x.svg]]` und `![](x.svg)` gingen schon. Sicherheit S-212.
- **GIFs und andere Bilder aus den `[[`-Vorschlägen werden eingebettet:** Wer `[[` tippt und ein Bild, GIF, Video, eine Audiodatei oder ein PDF wählt, bekommt `![[…]]` und sieht die Datei, nicht nur einen Link. Nach dem Übernehmen steht der Cursor hinter `]]` – vorher lief Weitergetipptes in den Link.
- **Bereich „Lernen“ (B):** Kurse verschwinden von der Startseite und stehen unter „Lernen“ (Knopf oben rechts, mit dem Üben-Zähler) mit den Reitern **Kurse** (Kacheln nach Bereich, „Weitermachen“, Kontextmenü), **Karte** und **Üben**. Suche, Spotlight und Widgets finden Kurse weiter (Abzeichen „Kurs“, öffnen als Kurs). Im Vault-Graphen sind Kurse ausgeblendet; „Kurse zeigen“ in der Galaxie-Leiste blendet sie ein. Beim Speichern einer KI-Antwort in einen Vault stehen Kurse am Ende der Liste.
- **Festgelegter Pfad (C):** Einen Kurs oder ein geplantes Thema „Als Ziel festlegen“ (Karte oder Kachel). Der Server legt einen festen, einlinigen Weg dorthin fest: alle Vorkenntnisse in fester Reihenfolge, Erledigtes abgehakt, fehlende Themen als Schritt „fehlt noch“ mit „Mit KI erstellen“ oder „Überspringen“. Die Leiste über „Lernen“ zeigt „Schritt n von m · Weiter“, die Seite „Dein Pfad“ die ganze Linie, die Karte nummeriert die Kurse des Pfads, und am Ende eines Kurses steht „Weiter im Pfad“. Migration `course_targets`; Sicherheit S-213.
- **Text in Bildern (D):** Die Suche findet Text auf Bildern in den Vaults (Fotos von Zetteln, Screenshots): in der Vault-Suche, auf der Startseite und in Spotlight mit kleinem Vorschaubild und „Text im Bild“; ein Klick öffnet das Bild. Standard ist **Tesseract** auf dem Server (Deutsch und Englisch im Image), wahlweise ein **Vision-Modell** von Ask AI (Administration › Server › „Text in Bildern“, mit Stand „n von m Bildern erkannt“ und „Neu erkennen“). Die Bilder werden im Hintergrund nach und nach gelesen; umbenannte Bilder nicht doppelt. Migration `attachment_text`; Sicherheit S-214.
- **Lernen-Knopf:** nur als Symbol wie die übrigen Knöpfe der Kopfleiste.
- **Galaxie:** Erschienen viele Sterne auf einmal (z. B. „Kurse zeigen“), brach das Zeichnen im ersten Bild mit einem Fehler ab (negativer Radius) – behoben.
- **Kurskarte als Lernpfad mit Abzweigen (C-20):** In jedem Bereich läuft der Hauptweg (die längste Kette) gerade und kräftig nach unten; die übrigen Kurse stehen eingerückt unter dem Kurs, auf dem sie aufbauen, und hängen an einem gemeinsamen Stamm statt an je einer eigenen Bahn. Umwege, die ein längerer Weg schon zeigt, und zweite Vorkenntnisse werden erst bei Auswahl oder Maus über der Karte gezeigt.
- **Fokus „nur am Rand“:** Verbindungen zu Kursen anderer Bereiche erscheinen als ein Pfeil je Nachbarbereich mit Anzahl; die einzelnen Pfeile zeigt die Karte beim Zeigen auf einen Kurs. Im Kursfokus bleibt der eigene Lernweg sichtbar, die Rand-Pfeile treten zurück.

## 2.29.0 – 2026-11-13 – Üben mit Wiederholung, Lernhilfe, XP/Serie/Abzeichen, Code-Übungen; Kurskarte gleitet ruhig

- **Üben (L-1):** neue Seite „Üben“ (Knopf mit Zähler oben auf der Startseite): Quizfragen und Lernkarten aus allen Kursen kommen zur Wiederholung, sobald sie fällig sind (Leitner-Kästen: falsch → bald wieder, richtig → immer seltener). Der Server prüft die Antworten.
- **Lernhilfe (L-2):** „Hilfe“ an jeder Lektion und jeder Code-Übung: erst ein Denkanstoß, dann ein genauerer Hinweis, die Lösung nach zwei Hinweisen. Mit dem eigenen Standardmodell.
- **XP, Serie, Abzeichen (L-3):** XP für Lektionen, bestandene Quizze, Übungen, Wiederholungen und fertige Kurse (je einmal), Stufen, Tagesserie mit Joker (ein Tag Pause je Woche), 11 Abzeichen, Bilanz am Kursende. Abschaltbar („XP und Serie zeigen“).
- **Code-Übungen (L-4):** neuer Baustein `exercise` (Aufgabe, Startcode, Tests, Lösung): Ausführen und Prüfen in der Sandbox des Servers; bestanden hakt die Lektion ab. Die KI legt bei Programmierkursen Übungen an.

- **Alles gleitet (C-15, C-18):** ruhig (0,65 s, weich an- und auslaufend), ohne Sprünge einzelner Karten; Bereiche blenden ein und aus; die Zeile „Längster Lernweg“ liegt über der Karte und verschiebt sie nicht mehr. Beim Wechsel (auch zwischen Bereichen) gleiten Bereichsrahmen, Köpfe, Gruppen und Karten gemeinsam; die Pfeile blenden kurz aus und am Ziel wieder ein; wegfallende Karten blenden aus. Die Kamera fährt im Kursfokus auf den Kurs und seine direkten Nachbarn.
- **Zoomen mit Strg + Mausrad (C-19):** eine Raste zoomt um etwa 12 % statt um fast das Dreifache.
- **Fehler (C-16):** Bereich blieb beim Wechsel von der Fläche auf einen eigenen Kurs nicht hervorgehoben; „Übersicht“ und „Zurück“ ließen die Hervorhebung stehen; Pfeiltasten verschieben jetzt gleitend; Mausrad-Listener nur einmal; lange Bereichsnamen über Gruppen mit „…“; Pfeile im Bögen-Stil in der Farbe des Ausgangsbereichs.
- **Einheitliches Design (C-17):** Radien vereinheitlicht, Umschalter „Bögen | Eckig“ wie die übrigen Umschalter, Bereichsfarben im hellen Design dunkler, geplante Themen deckend (Pfeile scheinen nicht mehr durch), Verknüpfungen im Seitenfeld als Zeilen, Aktionen als Knöpfe, „Umbenennen“ als Stift-Symbol.

## 2.28.0 – 2026-11-13 – Kurskarte, Start-Dialog für Ziele, neue Ziel-Leiste, weniger Tokens

Eine Migration (`course_map`: Kursbereiche, Kurs-Verknüpfungen; die Lernpfade bestehender Kurse werden beim ersten Start übernommen).

**Neu / geändert**
- **Quiz „Reihenfolge“ per Ziehen:** gleiches Ziehen wie in den übrigen Listen (Ghost, Lücke, Gleiten, Touch nach kurzem Halten). Die Pfeile und Alt+↑/↓ gleiten ebenso. Nach dem Auswerten ist die Liste gesperrt.
- **Kurskarte:**
  - Knopf „Kurse“ oben rechts auf der Startseite (nur mit Kursen) öffnet eine Karte aller Kurse, nach Bereichen (IT, Mathematik, Sport …) als Flächen angeordnet.
  - Verknüpfungen über Bereiche hinweg sind gestrichelt.
  - Die Karte lässt sich zoomen und verschieben.
  - Das Seitenfeld bietet „Kurs öffnen“ bzw. „Mit KI erstellen“, Vorkenntnisse und Weiterführendes (hinzufügen, entfernen) und den Bereich.
  - Der Lernpfad im Kurs ist dieselbe Karte, herangezoomt auf den Kurs und seine direkten Vor- und Nachfolger.
  - Die Verknüpfungen liegen zentral in der Datenbank (fest über die Vault-ID).
  - Die KI kennt die vorhandenen Bereiche und ordnet neue Kurse dort ein.
  - Mit `course_map` liest sie die Karte. Mit `course_areas` baut sie die Bereiche in einem Aufruf um: anlegen, umbenennen, Farbe, Reihenfolge, Kurse umhängen, leere Bereiche löschen.
  - Den Umbau gibst du auf einer Karte „Kurskarte umbauen“ frei (vorher → nachher je Kurs).
  - Zu grobe Bereiche (ab 6 Kursen) schlägt sie zum Aufteilen vor, z. B. „IT“ → „Containerisierung“.
  - Eine offene Kurskarte lädt danach von selbst neu.
  - **Die Übersicht ist ein Pfad:**
    - Bereiche stehen in der Reihenfolge, in der sie aufeinander aufbauen, z. B. Computer-Grundlagen → Netzwerk → Container → KI.
    - Zwischen zwei Bereichen läuft ein dicker Pfeil mit der Zahl der Verbindungen.
    - Bereiche ohne Verbindung zueinander (z. B. Informatik und Sport) bilden eigene Pfade.
    - Am Rechner läuft der Pfad nach rechts, auf dem Handy nach unten. Mit der Maus über einem Bereich tritt sein Pfad hervor.
  - **Ein Klick in einen Bereich** zeigt ihn groß: mit allen Kursen in der Mitte, links was hineinführt, rechts wohin er führt, jeweils bis drei Bereiche weit.
  - **Ein Kurs im Fokus:**
    - Der Bereich bleibt mit allen Kursen stehen.
    - Vorgänger und Nachfolger bis drei Schritte weit verblassen mit dem Abstand; der Rest ist nur angedeutet.
    - Darüber steht der längste Lernweg.
  - **Esc** und „Zurück“ gehen genau einen Schritt zurück.
  - Die Karten gleiten an ihren neuen Platz.
  - **Zwei Pfeil-Stile zum Ausprobieren**, umschaltbar oben in der Karte („Bögen | Eckig“, gemerkt je Nutzer):
    - **Bögen** (Standard): Pfeile in der Farbe des Bereichs, aus dem sie kommen, jeder mit eigenem Ein- und Austrittspunkt; Sprünge über eine Stufe als verschachtelte Bögen außen herum; die Pfeile eines Kurses laufen als Ast auf einer gemeinsamen Spur.
    - **Eckig:** graue, eckige Pfeile, gebündelt zum selben Kurs.
    - Fährt die Maus über eine Karte, treten ihre Pfeile hervor.
  - Die **KI verknüpft auch**, z. B. Docker Grundlagen → Podman Praxis und Kubernetes Einstieg. Sie löst Verknüpfungen und legt doppelte Themen mit einem Kurs zusammen, alles auf derselben Freigabe-Karte. `course_map` zeigt ihr dazu Lücken und vermutlich Doppeltes. Auch geplante Themen lassen sich untereinander verknüpfen (z. B. Hardware → Terminal → Python), durch die KI und im Seitenfeld.
  - **Geplante Themen** (aus Lernpfaden) haben einen eigenen Bereich, im Seitenfeld wählbar oder von der KI eingeordnet. Wird daraus ein Kurs, behält er den Bereich.
  - **„Grundlagen: n von m erfüllt“** im Seitenfeld, dazu „n/m“ auf den Karten.
- **Ziel-Modus:**
  - **Start-Dialog** für `/goal` mit Rundenzahl und Werkzeugen ohne Rückfrage (Schnellwahl „Alles fragen / Lesen erlauben / Lesen und Schreiben / Alles erlauben“, gemerkt). `/goal! …` startet sofort damit.
  - **Neue Ziel-Leiste:** Zeitleiste der Schritte, eine Karte „Jetzt“ mit letzter Prüfung und nächstem Schritt, „Alle Schritte“ zum Aufklappen.
  - **Verbrauch** der Runden in Tokens in der Leiste.
  - **Deutlich weniger Tokens:** Unabhängige Werkzeug-Aufrufe werden gebündelt, keine Extra-Schritte für Plan und Fortschritt. Gemessen mit Ollama: 31–41k statt 78–106k Eingabe-Tokens je Runde.
- **Cache-Anteil sichtbar:** Die Antwort-Info nennt, wie viel der Eingabe aus dem Cache des Anbieters kam.

**Behoben**
- Der Kursfortschritt geht beim sofortigen Neuladen oder Verlassen der Seite nicht mehr verloren (`keepalive`).
- Kurskarte: Esc ging nach einem Klick auf den Namen eines Bereichs nicht mehr; nach dem Verschieben der Karte ließ sich der nächste Kurs manchmal nicht anklicken.

## 2.27.0 – 2026-11-11 – Kurs: kreativere Quizze, eigene Mini-Apps, Lernpfad, ruhiges Öffnen; Websuche-Grenzen einstellbar
Enthält die nie veröffentlichte 2.26.1. Register: internes Planungsdokument Keine Migration.

**Neu / geändert**
- **Neue Quiz-Arten** (`vault-ui` `quiz`, Feld `type` je Frage): Antwort **eintippen** (`input`, Groß-/Kleinschreibung, Umlaute und ein Tippfehler in längeren Wörtern zählen nicht, Zahlen mit Toleranz, optional „Tipp anzeigen“), **Wahr/Falsch**, **Lückentext** (`cloze`, `{{Lösung|andere}}`), **Reihenfolge** (`order`, mit ↑/↓, auch per Touch und Tastatur), **Zuordnen** (`match`) und wie bisher Auswahl. Teilpunkte bei Lückentext, Reihenfolge und Zuordnen.
- **Schritt-für-Schritt-Quiz** (`mode: "step"`): eine Frage nach der anderen mit „Prüfen“, Rückmeldung samt richtiger Lösung und Erklärung, dann „Weiter“; am Ende das **Ergebnis** mit Punkten, Prozent, „Bestanden“ (ab `pass`, Standard 60 %), Ergebnis je Frage, „Antworten ansehen“, „Falsche wiederholen“ und „Neu starten“. Auch das bisherige Quiz zeigt das Ergebnis so.
- **Die KI baut abwechslungsreichere Kurse:** `/kurs` und der Kurs-Hinweis verlangen gemischte Fragearten im Schritt-Modus; wo eine eigene Übung besser passt (Simulation, Ausprobieren, Lernspiel), darf sie eine **Mini-App** (`vault-app`) in die Lektion bauen. Im Kurs startet sie mit „Übung starten“ und **merkt sich ihren Stand je Leser** (`vault.state.set({score,total})` zählt wie ein Quiz-Ergebnis).
- **Bestandenes Quiz hakt die Lektion ab** (Vault-Einstellung `course.autoDone`, Standard an), mit Hinweis; „Als nicht erledigt markieren“ bleibt.
- **Lernpfad** (wie roadmap.sh): Umschalter „Lektionen | Lernpfad“ im Kurs-Kopf (`#/lernpfad/<vault>`). Oben die **Vorkenntnisse** mit Begründung und aufklappbarer **Anleitung**, in der Mitte der Kurs mit seinen Kapiteln und Fortschritt, unten verzweigt **„Wie geht es weiter?“** – ein Folgethema zeigt, welche Grundlagen erfüllt sind („Teilweise erfüllt: 1 von 3“). Jedes Thema wird mit den Kursen des Lesers abgeglichen (abgeschlossen, begonnen, vorhanden); fehlt einer, öffnet **„Mit KI erstellen“** den Chat mit `/kurs <Thema>`. Am Kursende führt „Kurs abgeschlossen – wie geht es weiter?“ dorthin. Die KI legt den Lernpfad mit `course_create` gleich mit an (`path`) und ergänzt ihn bei bestehenden Kursen mit dem neuen Werkzeug **`course_path`** (Freigabe nötig; „Lernpfad von der KI ergänzen lassen“). Neue Route `GET /courses`.
- **Websuche: Grenzen einstellbar** (Admin › KI › Websuche, nur bei „Das Modell sucht selbst“): „Suchschritte je Antwort“ (1–20, neu Standard 8 statt fest 4) und „Suchen je Schritt“ (1–10, Standard 3). Recherchen wie `/kurs` oder Ziele brechen nicht mehr nach vier Schritten mit „Keine weitere Suche möglich“ ab. Die Meldung an das Modell sagt jetzt, dass es die Grenze des Admins ist und kein Fehler der Suchmaschine; Suchen, die nur schon bekannte Seiten finden, heißen auch so.

**Behoben**
- Quiz: Der Fragentext hing in der Rahmenlinie der Box (er war eine `<legend>` auf dem Rand des `<fieldset>`); in Notizen und Kursen rückte die Markdown-Liste die Fragen zusätzlich ein. Lernkarten zeigten Leerraum aus dem Quelltext.
- Kurs öffnen ruckelte: Vom Startbildschirm öffnete erst der normale Arbeitsbereich und leitete dann um (Vault zweimal geladen, zwei Übergänge), dazu ein leerer Zwischenrahmen, dreimal „Lädt …“, ein Balken, der von 0 hochlief, und eine hart eingeblendete Lektion. Jetzt öffnen Kurs-Vaults direkt als Kurs (Vault-Liste kennt das Kennzeichen `course`), ein Gerüst im Kurs-Layout steht sofort, Balken und Haken erscheinen erst mit dem geladenen Stand, die Lektion blendet weich ein. Beim erneuten Öffnen wurde die Lektion noch einmal neu aufgebaut.
- Kurs: Fortschritt ging beim Umbenennen oder Verschieben einer Lektion bzw. eines Kapitels verloren (zieht jetzt mit). Quiz-Antworten hingen an der Position des Blocks (ein Block weiter oben verschob sie); jetzt am Inhalt (`h…`-Schlüssel, alte werden weiter gelesen). Nach „Fortschritt zurücksetzen“ zeigten Quizze die alten Antworten. Ein Ladefehler sah aus wie „nichts erledigt“ und sprang auf Lektion 1 (jetzt Fehler mit „Erneut versuchen“); fehlgeschlagenes Speichern wurde nicht zurückgenommen; „Zurücksetzen“ ohne Fehlerbehandlung.
- Kurs, Bedienung: Handy-Schublade schließt mit Escape, ist geschlossen nicht mehr per Tastatur erreichbar und gibt den Fokus zurück; Kapitelliste mit Pfeiltasten, Pos1/Ende und einem Tab-Stopp; Alt+←/→ für vorige/nächste Lektion; Kapitel mit der offenen Lektion lässt sich einklappen; letzte Lektion mit offenen früheren führt „Zur ersten offenen Lektion“ statt in eine Sackgasse; eine Notiz außerhalb des Kurses hat „Zurück zum Kurs“; Leseposition je Lektion wird gemerkt.
- Kurs per KI (Echttest mit Claude): Lernkarten, die das Modell als Frage ins Quiz steckt, machten das ganze Quiz ungültig – sie werden jetzt ein eigener Lernkarten-Block dahinter. Kapitel mit einer Nummer ohne Punkt („1 Stellenwertsysteme“) verlieren sie, wenn sie der Stelle entspricht.
- `course_create`: Schlug das Anlegen mittendrin fehl, blieb ein halber Vault liegen (jetzt wieder entfernt); zwei Aufrufe mit demselben Namen gleichzeitig sind gesperrt.
- Kurs per KI: Kapitel und Lektionen, die das Modell selbst nummeriert („1. Netzwerk“, „Kapitel 2: DNS“), hießen doppelt nummeriert („01 1. Netzwerk-Grundbegriffe“) – die eigene Nummer fällt jetzt weg (Echttest mit Claude Sonnet).

## 2.26.0 – 2026-11-11 – Kurs-Ansicht und Bugfix-Runde

**Neu / geändert**
- **Kurs-Ansicht:** Ein Vault lässt sich wie ein Kurs lesen – links Kapitel (Ordner) und Lektionen (Notizen) mit Haken, oben der Fortschritt, in der Mitte die Lektion als saubere Leseseite ohne Editor-Leisten, unten „Erledigt, weiter zu …“. Quizze und Lernkarten merken sich die Antworten **je Leser** (auf dem Server, nie in der Notiz); jedes Mitglied hat seinen eigenen Fortschritt, „Fortschritt zurücksetzen“ im Menü. Einschalten unter Vault-Einstellungen › Allgemein „Als Kurs anzeigen“ (dann öffnet sich der Vault als Kurs) oder „Als Kurs öffnen“ im Menü der Vault-Karte; „Bearbeiten“ wechselt an derselben Stelle in den Editor, die Werkzeugleiste zurück in die Kurs-Ansicht. Am Handy Kapitel als Schublade.
- **Die KI legt Kurse an:** `/kurs <Thema>` im Chat oder einfach darum bitten – sie recherchiert (Notizen, Dateien, Websuche und neu **Seiten lesen** mit `web_read`) und legt den Kurs mit **einer** Freigabe an (Karte mit der Gliederung): Überblick, Kapitel mit Lektionen, je Kapitel ein Quiz.
- **Temporären Chat dauerhaft behalten:** Knopf „Behalten“ neben „Temporär“ und „Dauerhaft behalten“ im Menü – der Chat bleibt, wo er ist, erscheint in der Liste und wird beim Verlassen nicht mehr gelöscht; seine Dateien kommen in „Dateien“ (im Rahmen des Speicherplatzes). Route `POST /ai/chats/:id/keep`.
- **Geplante Aufgaben mit mehreren Runden laufen wie ein Ziel (/goal):** Die KI plant Runden, hält ihren Fortschritt fest und meldet das Ende; nach jeder Runde prüft ein Prüfer. Bestätigt → erledigt; blockiert, ohne Fortschritt oder Runden verbraucht → „braucht dich“ mit Grund im Verlauf. Der Lauf-Chat zeigt die Ziel-Leiste mit Plan und Prüfungen. Bisher ging je Runde nur „Mach mit der Aufgabe weiter“ raus, solange Werkzeuge benutzt wurden (so weiter bei einer Runde oder ausgeschalteten Zielen).
- **Link-Karten je Plattform:** Reddit mit Subreddit, Autor, Alter, Upvotes, Kommentaren und Bild links; X mit Autor, @Handle, Text, Antworten/Reposts/Likes/Aufrufen (über fxtwitter, abschaltbar unter Administration › Server: dann nur Text, Autor und Datum über X selbst); YouTube mit Länge, Alter und Aufrufen; Artikel, Blogs und Foren mit Autor, Datum, Lesezeit und Kommentaren (aus Meta-Tags und JSON-LD). Gespeicherte Vorschauen werden einmal neu geholt.
- **Links mit Karte bearbeiten:** Im Editor bearbeitet ein Klick auf die Karte oder daneben die Zeile (die Adresse erscheint); geöffnet wird nur über den Titel, ↗ oder Strg/⌘+Klick, das Videobild spielt bzw. öffnet das Video. Pfeil hoch/runter hält in der Zeile einer Karte an, statt sie zu überspringen. In der Leseansicht und in KI-Antworten öffnet die ganze Karte wie bisher.

**Behoben**
- Zurück-Pfeil (z. B. nach Spotlight) und Vault neu öffnen: Die Notiz stand oft ein Stück tiefer als vorher (bis zur Höhe eines Bildes, einer Einbettung, Link-Karte oder Tabelle oben im Bild) und wanderte mit jedem Zurück weiter. Die Stelle wird jetzt genau wie von CodeMirror gemessen gemerkt und gehalten, bis man selbst scrollt; ein Spotlight-Treffer wird nur einmal angesprungen. Wer währenddessen selbst woanders hin scrollt oder springt (Link, Überschrift), wird nicht zurückgeholt.

## 2.25.2 – 2026-11-08 – Nachzügler der Schlussprüfung
Keine Migrationen.

**Behoben**
- Einstellungen › Ask AI › Werkzeuge & Skills: „Freigaben für Werkzeuge“ rutschte beim Laden um die Höhe der MCP-Serverliste nach unten – die Seite baut sich jetzt von oben nach unten auf, auch beim allerersten Öffnen.
- Konto › Geräte: Der Dialog wuchs beim ersten Öffnen mit der Zahl der Sitzungen – die Sitzungen werden schon beim Öffnen des Kontos gelesen.

## 2.25.1 – 2026-11-08 – Bugfix-Runde (Verschieben, Platzhalter, Dialogbreiten, Modell-Freigaben, Chat-Hinweise, /goal mit Prüfer, Tabellen-Undo)
**Migrationen:** `ai_connection_access`, `ai_connection_users`, `ai_connection_groups` (Verbindungen einschränken; ohne Eintrag = alle), `ai_chat_alerts` (Hinweise für Läufe ohne Nutzer), `ai_chat_goal_plan` (Rundenplan von /goal), `group_order` (Reihenfolge der Gruppen) – alle neue Tabellen, wiederholbar. Register: internes Planungsdokument

**Neu / geändert**
- **Verschieben überall wie bei den Vault-Karten** (Geist mit Schatten, Lücke mit Akzentrand, Gleiten, Aufleuchten; Touch nach Halten, Escape): Kategorien der Startseite, Widgets, KI-Ordner, Presets, Warteschlange, Kanban-Spalten und -Karten (auch Touch), Tabellenspalten und Sichten der Bases; Hineinziehen (Dateibaum, Lesezeichen, Chats in Ordner, Ähnliche Notizen) mit neuem Geist statt Browser-Bild. **Gruppen unter Administration verschiebbar** (`PUT /admin/groups/order`, Audit `group.reorder`).
- **Modelle und Verbindungen auf Benutzer/Gruppen beschränken:** Verbindungsdialog mit „Zugriff“, Gruppen › KI mit Verbindungen und Modellen zum Schalten, „Modelle im Einzelnen“ mit Herkunft im Benutzer-Dialog und Konto; wirksam nur, wenn Verbindung UND Modell erlaubt sind. Gesperrtes Modell → 403 `model_unavailable`, bestehende Chats mit Hinweis „Anderes Modell wählen“ (KI-Modus und Vault-Panel). „Modelle abrufen“ behält Einschränkungen.
- **Hinweise in der Chat-Liste:** Symbol bei wartender Freigabe/Rückfrage und bei Fehlern (nicht erreichbar, Kontingent, Rate-Limit, Modell gesperrt, unterbrochen), live, auch für Warteschlange, /goal und geplante Aufgaben; eingeklappte Ordner mit Sammel-Symbol; Mitlesende sehen nur die Art.
- **/goal wie in Claude Code:** Rundenplan (`goal_plan`), Fokus je Runde, Prüfaufruf nach jeder Runde (JSON-Schema bei Ollama, tolerantes Parsen), „erreicht“ erst nach Bestätigung des Prüfers, Pause nach zwei fehlgeschlagenen Prüfungen mit Hinweis in der Liste; Ziel-Leiste mit Plan und Prüfergebnissen. Mit echtem Ollama geprüft (OLLAMA-MODELLE.md).
- **Dialoge in vier Breiten** (460/640/860/1020 px, am Handy volle Breite): Konto, Benutzer bearbeiten, KI-Ordner-Einstellungen u. a. breiter.
- **Platzhalter statt Layout-Sprüngen** beim Nachladen (Admin-Reiter, Benutzer-Dialog, Konto, Einstellungen › Ask AI, Startseite, KI-Seitenleiste und -Eingabe, Notiz öffnen, rechtes Panel, Spotlight, Bibliothek, Graph, Aufgaben), mit Fehlerzustand „Erneut versuchen“.

**Behoben**
- **Tabellen: schnelles Tippen auf langsamen Geräten zerstörte die Zelle.** In langen Notizen (Parser in Schritten) kam die nächste Taste, bevor der Editor die Tabelle neu eingelesen hatte; die Zelle wurde mit alten Positionen geschrieben – Bruchstücke jedes Zwischenstands blieben stehen oder die Nachbarzelle verschwand. Die Tabelle rechnet jetzt mit dem, was sie selbst zuletzt geschrieben hat, solange das Dokument genau das enthält.
- Kanban: Eine Spalte, die man gerade zog, fiel beim Live-Update einer Karte (z. B. jemand anderes ändert eine Notiz) aus der Hand. Gilt für alle Listen mit dem neuen Verschieben.
- Live-Modus: Ein Modell, das man gleich nach dem Start im Blatt wählte, ging verloren (die Antworten kamen vom alten Modell); eine Nachricht während der Begrüßung beendete das Gespräch.
- Einstellungen › Live-Modus: „Probehören“ konnte auf „Spricht …“ hängen bleiben, wenn die Wiedergabe kein Ende meldete.
- Vault verlassen, während er noch lud (z. B. direkt nach „Als Notiz speichern“): Die App sprang zurück in den Vault.
- Abmelden in einem anderen Tab: Der erste Tab zeigte manchmal nur die Anmeldung ohne Hinweis, warum.
- Strg/⌘+Z wirkt auch, wenn nach dem Bearbeiten nichts den Fokus hat (Klick in Tableiste, Kopfzeile oder leeren Dateibaum) – es geht an die offene Notiz.
- Eingebettete Bases (`![[x.base]]`): Zellenänderungen lassen sich rückgängig machen.
- Presets verschieben: Escape bricht nur das Ziehen ab, der Dialog bleibt offen.
- Einstellungen › Ask AI: beim ersten Öffnen keine Platzhalterzeile mehr, die wieder verschwindet (der Server nennt die Zahl der Seiten bei der Anmeldung).
- Ohne Nachrutschen: Skills, CSS-Snippets, Konto › Geräte (Höhe vom letzten Mal), Chat-Eingabe beim Laden, Base-Zähler und Wortzahl erst mit den Daten.
- Modellsperren: Ein Ziel läuft nach Entzug seines Modells mit dem Chat-Modell weiter; Presets nehmen nur erlaubte Modelle; eine Aufgabe mit gesperrtem Preset-Modell hinterlässt keinen leeren Chat; Live-Gespräch fällt auf das Standardmodell zurück; die Seite zeigt den Entzug sofort.
- Ziel-Leiste: „Hinweis des Prüfers“ statt „Nächster Fokus“; ein pausiertes Ziel sagt, dass beim Fortsetzen zuerst geprüft wird.
- Benutzer bearbeiten: Abstand über „Rolle & Status“.
- Neue Notiz sofort im Titel umbenannt: Kam die Dateiliste ohne den alten Namen an, schloss sich der Tab („anderswo gelöscht“) statt dem neuen Namen zu folgen.
- Spotlight: Direkt nach einem Seitenwechsel geöffnet (Strg+Umschalt+K), schloss es sich gleich wieder.
- Safari/WebKit: Nach einem nativen Ziehen (z. B. Notiz in einen Ordner) startete das nächste Verschieben (Kanban, Vault-Karten, KI-Ordner) erst beim zweiten Versuch (ABN-W1).
- Ziel-Leiste: Der Fortschrittsbalken ist bei „erreicht“ voll und folgt dem Rundenplan statt dem Runden-Budget.
- Einstellungen › Ask AI: Teile der Seite erschienen erst nach dem Laden von `/ai/config` und schoben den Rest weg („Lädt …“-Zeile verschwand).
- Strg/Cmd+Z nach einer Tabellenbearbeitung außerhalb der Tabelle (Undo sprang an den alten Cursor); je Zelle ein Schritt; Strg+Y in Bases.
- Tippen in die Leerzeile unter einer Tabelle verschluckte den Cursor.
- Tabellen-Undo: eine Zelle bleibt ein Schritt, auch wenn das automatische Inhaltsverzeichnis während einer Pause aktualisiert (EV-06) und über mehrere Editoren derselben Notiz (EV-05); Tippen am Anfang einer Tabelle ohne Leerzeile darüber (unter Überschrift/Eigenschaften, am Notizanfang) schreibt in eine neue Zeile über der Tabelle statt als Tabellenzeile darunter (EV-07).
- Rechtes Panel: beim Wechsel zwischen Notizen standen kurz die alten Links über der neuen Gliederung und alles sprang (bis 149 px) – jetzt bleibt die alte Ansicht bis zur Antwort und wird auf einmal ersetzt.
- Editor: Höhe nach nachgeladenem Bild/Formel/Mermaid veraltet → Klick/Ablegen in falscher Zeile (`pack2182` A-1).
- Sicherheit: S-194 (Aufgabenmodell ohne Zugriffsprüfung), S-195, S-196, S-197, S-198 (Hinweis Sprach-Server), S-200, S-203–S-205, S-206 (Benutzerwechsel im selben Tab zeigte Daten des Vorgängers).

## 2.25.0 – 2026-11-07 – Gruppen mit Rechten, geteilte KI-Ordner und Chats, Forks, Live-Kanal, Protokoll neu
**Migrationen:** `audit_filters`/`ai_schedule_admin_pause` (Indizes auf `audit_log` und neue Tabelle, wiederholbar, E7), `ai_schedule_run_backlog` (neue Tabelle, wiederholbar), `ai_chat_forks` (neue Tabelle, wiederholbar), `group_policies` + `user_overrides` (neue Tabellen, wiederholbar), `ai_folder_shares` + `ai_chat_shares` (neue Tabellen mit Teilindizes, dazu Index `ai_chats(folder_id)`, wiederholbar, Paket B); `ai_folder_authors` + `ai_chat_folder_consent` (neue Tabellen, wiederholbar; Bestand: Autor der Anweisungen = Besitzer, S-181); beim ersten Start legt der Server die Gruppe „Standard“ an (siehe unten).

**Neu**
- **Anweisungen geteilter Ordner: Autor und Freigabe (S-181, Entscheidung „Kennzeichnen + Freigabe“):** Wer die Anweisungen eines Ordners zuletzt geändert hat, steht auf der Ordner-Seite („Anweisungen von Lena · geändert vor 2 Tagen“). Liegt ein eigener Chat in einem geteilten Ordner, dessen Anweisungen oder Wissen von jemand anderem stammen, zeigt eine dezente Zeile unter dem Kopf „Anweisungen des Ordners „Team“ von Lena gelten“, und bevor die KI eigene Notizen, Dateien oder MCP-Server liest (auch die Vault-Suche vor der Antwort), fragt sie einmal je Chat mit „Für diesen Chat erlauben“. Ändert danach jemand Anweisungen oder Wissen, fragt sie erneut. Geplante Aufgaben können dort nicht fragen und lassen solche Werkzeuge aus. Eigene Ordner bleiben wie bisher. Der Teilen-Dialog sagt das.
- **Geteilte KI-Ordner und Chats in der Web-Oberfläche (Paket B Web, R3-B08, Vorschau 2.25 Abschnitte 4–6 Variante A):** „Teilen …“ im Menü eigener Ordner und Chats öffnet den Dialog mit Suche nach Benutzern und Gruppen, Rollen **Ansehen**/**Bearbeiten** (Ordner) bzw. nur Ansicht (Chat), Entfernen, „Teilen beenden“ und einem Erklärkasten (Rollen, Rechte der Fragenden, alle Mitglieder lesen die Chats des Ordners, Zitate aus Notizen); Änderungen gelten sofort. KI-Seitenleiste mit **„Mit mir geteilt“** oben (geteilte Ordner mit Besitzer und allen Chats darin, einzeln geteilte Chats), Avatar-Stapel an eigenen geteilten Ordnern, kleines Avatar an Chats anderer. Geteilter Chat mit **Lese-Hinweis** („Geteilt von … · nur Ansicht“ bzw. „Chat von … im geteilten Ordner …“, „live“, **„Forken“**), ausgegrauter Eingabe, ohne Modellwahl, Bewerten, Bearbeiten, Neu erzeugen; Antworten des Besitzers laufen live mit; Mini-Apps aus fremden Chats starten erst nach Klick. Entzug → „Nicht mehr geteilt“ und zurück. Ordner-Seite mit Mitgliederzeile; „Bearbeiten“ ändert Wissen und Anweisungen, „Ansehen“ liest sie. Auch im Vault-KI-Panel. Behoben: Das Menü fremder Chats bot „Löschen“ an.
- **Geteilte KI-Ordner und Chats – Server und API (Paket B, R3-B01; Oberfläche folgt):** Ordner mit Nutzern und Gruppen teilen (Rolle „Ansehen“: alle Chats darin lesen und forken, eigene Chats darin anlegen, Wissen und Anweisungen gelten auch für sie; „Bearbeiten“: zusätzlich Wissen und Anweisungen ändern – nicht umbenennen, nicht weiterteilen, nicht löschen), Chats nur zum Ansehen teilen; kein öffentlicher Link. Jede Frage läuft mit den Rechten der fragenden Person (Notizen, Gedächtnis, Skills, MCP, Werkzeuge). Lesende sehen eine **bereinigte Sicht**: keine Bewertungen des Besitzers, Notiz-Kontexte und Quellen nur aus Notizen, die sie selbst lesen dürfen (geprüft beim Lesen), Werkzeug-Aufrufe nur mit Name und Status, keine Anweisungen, Erinnerungen, Karten oder Ansichtswerte, Ziel nur als Status; Forks fremder Chats bekommen genau diese Sicht. Entzug wirkt sofort (auch beim Verlassen einer Gruppe); eigene Chats von Mitgliedern wandern dann nach „ohne Ordner“, Live-Ereignis `share.changed`. Neue Routen `GET /ai/share-targets`, `GET /ai/shared`, `GET/PUT /ai/folders/:id/shares`, `GET/PUT /ai/chats/:id/shares`; Leserouten (Chat, Export, Dateien, Vorschau, Arbeitsordner, Forks, Suche, Vault-Panel) für Lesende; Protokoll-Codes `ai.folder.share/unshare`, `ai.chat.share/unshare`. Sicherheit S-170 bis S-177.
- **Administration › Protokoll neu (E7, R3-E07, Vorschau 2.25 Abschnitt 8 Variante A):** zwei Unterreiter. **Ereignisse:** Filter Bereich (Anmeldung & Sitzungen, Benutzer & Gruppen, Vaults & Teilen, KI, Geplante Aufgaben, Server), Benutzer (auch „System“), Zeitraum (24 h, 7 Tage, 30 Tage, eigener) und Suche über Aktion (auch den deutschen Namen), Ziel und Details – alles auf dem Server; Bereichs-Abzeichen je Zeile, Ziel mit Namen (Vault, Benutzer, Gruppe, Aufgabe), Details zum Aufklappen statt abgeschnittenem JSON, „Ältere laden“ (50 je Seite), **„Als CSV exportieren“** (alle Treffer der Filter, Spalten Zeit (UTC), Benutzer, Bereich, Aktion, Aktions-Code, Ziel, Details-JSON; Formel-Zellen entschärft; höchstens 100 000 Zeilen), leerer Zustand mit „Filter zurücksetzen“, am Handy Karten. **Fehlgeschlagene Anmeldungen** stehen jetzt im Protokoll (`login.failed`, Benutzername, keine Passwörter; je Adresse der erste Versuch sofort, der Rest der Minute als ein Eintrag). **Geplante Aufgaben (P1-11):** Übersicht aller Aufgaben aller Benutzer (Besitzer, Bereich, Auslöser, letzter Lauf, Status inkl. „braucht Besitzer“, Fehler), Filter Alle/Aktiv/Pausiert/Probleme, Suche, Verlauf der letzten 5 Läufe (bis 50 nachladbar; ohne Inhalte, Chat nur bei eigenen Aufgaben), **Pausieren/Fortsetzen durch den Admin** (eigener Zustand – der Besitzer sieht „vom Admin pausiert“ und kann sie nicht selbst einschalten oder ausführen), **Lauf stoppen** mit Dialog (optional danach pausieren); alles im Protokoll. Ask AI › Geplante Aufgaben behält die Einstellungen und zeigt den Kasten „Übersicht im Protokoll“. **Aufbewahrung** neu unter Admin › Server › Datenschutz („Protokoll aufbewahren“, Standard **365 Tage**, 0 = unbegrenzt); `AUDIT_RETENTION_DAYS` ist jetzt eine **Obergrenze** dieser Einstellung und hat keinen Standard mehr (vorher 180 Tage fest). Neue Routen `GET /admin/audit` (erweitert, kompatibel), `/admin/audit.csv`, `/admin/audit/users`, `/admin/audit/retention`, `GET /admin/ai/schedules`, `…/:id/runs`, `POST …/:id/pause|resume|stop`. Neue Aktions-Codes auch für Paket B: `ai.folder.share/unshare`, `ai.chat.share/unshare`. Sicherheit S-160 bis S-165.
- **Live-Kanal: Tabs und Geräte bleiben synchron** (Paket D1, R3-D01, löst R2-F08): Eine Frage, eine laufende Antwort, die Warteschlange, ein Ziel, Umbenennen, Verschieben, neue und gelöschte Chats erscheinen in anderen Tabs und auf anderen Geräten sofort – ohne Fensterwechsel. Technik: ein Ereignis-Strom je Tab (`GET /api/v1/ai/events`, Server-Sent Events, nur IDs, keine Inhalte), höchstens 8 je Nutzer; das bisherige Nachladen beim Zurückkehren und während laufender Antworten bleibt als Rückfall. **Reverse-Proxy:** Puffern für `/api/v1/ai/events` aus (Nginx folgt `X-Accel-Buffering: no`, das der Server sendet), keine Kompression von `text/event-stream`, Lese-Timeout über 25 s (siehe `docker/unraid/README.md`). Sicherheit S-142/S-143.
- **Gruppen mit Rechten (Paket A, R3-A01):** Benutzergruppen tragen jetzt auch **Rechte**, ein **KI-Datei-Kontingent**, **Bilder pro Tag**, die erlaubten **Werkzeuge** (Code, Notizen lesen/schreiben, Websuche, Bilder, Dateien, MCP, Skills, Interaktive Ansichten, Mini-Apps; „Alle erlaubten“ = keine Regel) und die freigegebenen **Modelle**. Admin › Gruppen mit Reitern Mitglieder / Rechte / KI / Vaults, Stern an der **Standardgruppe** („Als Standard“; löschen erst, wenn eine andere Standard ist). Mehrere Gruppen: das Großzügigste gilt; ein persönliches Kontingent am Benutzer geht vor (auch kleiner). Der globale Admin-Schalter bleibt die Obergrenze. „Benutzer verwalten“ und „Gruppen verwalten“ vergibt nur ein Admin je Person. Werkzeuge sind auch im Server gesperrt (Chats, Ziele, geplante Aufgaben, Live, Mini-App-KI). Admin › Server: **Standardgruppe** statt „Standardrechte für neue Benutzer“ (mit Link zur Gruppe); neue Benutzer (Anlegen, Einladung) kommen hinein. Benutzer bearbeiten: Gruppen als Chips („+ Gruppe …“), je Recht der persönliche Schalter und darunter grün „wirksam über „…““, persönliches Datei-Kontingent, Zusammenfassung Werkzeuge/Modelle; das Konto zeigt die wirksamen Rechte. Neue Routen `GET/PATCH /admin/groups/:id/policy`, `GET /admin/users/:id/access`, `PUT /admin/users/:id/quota`, `GET /auth/me/access`, `defaultGroupId` in `/admin/settings`. Sicherheit S-136 bis S-139.
- **Update-Hinweis (Gruppen):** Aus den bisherigen „Standardrechten für neue Benutzer“ wird beim ersten Start die Gruppe **„Standard“** mit denselben Rechten; **alle bisherigen Benutzer werden Mitglied** (bewusst, auch wenn einzelne dadurch Rechte dazubekommen). Persönliche Rechte bleiben. Ein persönlich ausgeschaltetes Recht wirkt weiter, solange eine Gruppe es gibt – dann den Benutzer aus der Gruppe nehmen oder die Gruppe ändern (R3-A02). Gibt es schon eine Gruppe „Standard“ mit Vaults, entsteht „Standard (neu)“. **Neue Installationen** (noch kein Konto beim ersten Start): „Standard“ hat zusätzlich **„Ask AI verwenden“** (nicht „Eigene MCP-Server“, keine Admin-Rechte); beim Update bleiben die Rechte genau die alten.
- **Forks in der Web-Oberfläche (Paket C2, R3-C02, Vorschau 2.25 Abschnitt 6 Variante A):** „Forken“ im Chat-Menü (Seitenleiste und Kopf, auch für temporäre Chats), „Ab hier forken“ im neuen „…“ jeder Frage und fertigen Antwort; danach Toast „Fork erstellt“ und der Fork öffnet sich (im Vault-KI-Panel bleibt er im Panel). Gabel-Symbol vor Forks in der Seitenleiste, **Fork-Leiste** unter dem Kopf (Original, dieser Fork „ab Nachricht n“/„ganz“, eigene Forks, Forks anderer nur mit Name und Datum; Tastatur, am Handy seitlich scrollbar), Linie „Fork ab hier · darüber kopiert aus „Titel““ im Verlauf, „Original gelöscht“ live. Freigabe-Gating für geteilte Chats an einer Stelle vorbereitet (`chatAccess` in `chat-ui.ts`). Nebenbei behoben: nach Umbenennen/Anpinnen verlor der Listeneintrag `forkOf`/`forkCount`.
- **Forks (Server, Paket C1, R3-C01):** `POST /ai/chats/:id/fork {messageId?}` kopiert den sichtbaren Pfad eines Chats („Forken“) oder den Pfad bis zu einer Nachricht („Ab hier forken“) in einen eigenen Chat „… (Fork)“, der sein Original kennt (`forkOf`; Original gelöscht → „Original gelöscht“, der Fork bleibt). Eigene Bibliotheksdateien werden verknüpft, fremde in die eigene Bibliothek kopiert (zählt zum Kontingent), andere Dateien kopiert; Ziel, Warteschlange, Freigaben, Bewertungen und Preset nicht. `GET /ai/chats/:id/forks` liefert Original und Forks für die Fork-Leiste (Forks anderer nur mit Name und Datum); Chat-Liste mit `forkCount`. Zugriff über `canReadChat` (Grundlage für geteilte Chats in Welle 2). Duplizieren bleibt wie bisher; Forken und Duplizieren haben ein Ratenlimit von 60/min je Nutzer. Sicherheit S-140, S-141. Oberfläche folgt (C2).

**Behoben**
- **Live-Kanal-Folgen aus dem E2E-Gesamtlauf (R3-T02, R3-T05, R3-T08):** Wird der gezeigte Chat auf einem anderen Gerät gelöscht, bleibt eine gerade getippte Frage im Eingabefeld (sie wandert in den neuen Chat, auch im Vault-KI-Panel) statt zu verschwinden. Ein neu geladener Chat (Titel, Ereignis eines anderen Tabs) setzt den Wert einer Karte nicht mehr auf den alten Stand zurück, solange er noch gespeichert wird – „Als Notiz speichern“ nahm sonst den alten Wert. Ein offener temporärer Chat bleibt in der Seitenleiste, wenn sich die Liste live neu lädt (vorher verschwand er, solange er offen war).
- **Nutzer-Dialog: Rechte-Schalter reagieren sofort** (R3-T07): Seit Paket A sprang ein Schalter erst mit der Antwort des Servers um.
- **Geplante Aufgaben: Neustart verliert keine Ereignisse mehr** (P1-04, R3-E02): Ein Lauf, den ein Neustart oder das Herunterfahren abschneidet, gibt seine Notiz-Ereignisse bzw. fälligen Aufgaben genau einmal zurück; der nächste Tick holt sie nach („… – n Notiz-Ereignisse werden im nächsten Lauf nachgeholt“ im Verlauf).
- **Geplante Aufgaben: Websuche nur auf Wunsch der Aufgabe** (P1-12, R3-E03, Sicherheit S-150): Läufe suchen nur noch im Netz, wenn die Websuche im Reiter „Zugriff“ der Aufgabe an ist – nicht mehr, weil das Preset sie an hat (der Reiter zeigte sie dann als aus). **Achtung:** Aufgaben, die bisher nur über ihr Preset suchten, im Reiter „Zugriff“ die Websuche einschalten. `list_scheduled_tasks` steht in Läufen nicht mehr zur Verfügung.
- **Chat-Import: große Claude-Chats nicht mehr „kaputt“** (W1-11, R3-E04): Chats aus vielen kurzen Nachrichten (schon 30 Frage-Antwort-Paare nur mit `sender`/`text`) scheiterten an den Zeilenkosten je Nachricht; jetzt 128 KB Spielraum je Chat (Tausende Mini-Nachrichten bleiben abgewiesen). Ungenutzte Teile des Exports (Dateitexte in `extracted_content`, Artefakt-Inhalte in `tool_use.input`, Zitate, Suchmetadaten) werden schon beim Lesen verworfen; ein Chat darf ohne sie bis 32 MB JSON haben (vorher 8 MB mit allem). Zip-Bomben-Grenze (1 GB entpackt) und Nachrichten-Limit unverändert. Testdaten-Generator.
- **Vault-Suche: `tag:` zusammen mit Wörtern, `-tag:`, `OR` und Klammern** (Q1-08, R3-E05, wie Obsidian): `tag:projekt garten` (Tag-Filter und Volltext, mit Fundstellen), mehrere Tags (alle), `-tag:x`, `apfel OR birne` (Leerzeichen bindet stärker: `a b OR c` = „a und b“ oder „c“), Gruppen `tag:projekt (apfel OR birne)` (höchstens 8 Alternativen). Gilt im Vault, auf der Startseite, in Spotlight und für die KI-Suchwerkzeuge (alle über `indexer.search`); `path:`, `file:`, Phrasen und `-wort` unverändert, gesperrte Notizen bleiben draußen. Vorher suchte `tag:x wort` nur nach dem Tag „x wort“ und die globale Suche kannte `tag:` gar nicht. Hinweiszeile und Platzhalter der Suche nennen die neue Syntax. Kein Index-Neuaufbau nötig.
- **Ollama-Echttest (R3-O01, R3-O03, R3-O06):** `show_files` nimmt auch `files`/`path`/`file` statt `paths` (ministral-3:8b schickte `files` → Fehler, leere Antwort, alle Dateien angehängt). Chat-Titel: die erste Nachricht geht als Material in `<nachricht>`-Marken an das Aufgabenmodell mit „Beantworte sie nicht“ (ministral-3:3b machte aus „Nenne eine Primzahl … Nur die Zahl.“ den Titel „13“). `files_search` mit Typ-Filter ohne Treffer zeigt die Treffer anderer Typen mit Hinweis statt „nichts gefunden“ (ministral-3:8b suchte eine CSV als „document“).
- **Aufgabenmodell verdrängt das Hauptmodell nicht mehr unnötig aus dem Grafikspeicher** (R3-O04, Entscheidung des Nutzers): Kurze Aufgaben (Titel, Folgefragen, Gedächtnis, Suchanfragen, Zielprüfung, Vorschläge) senden an Ollama eine kleine Kontextlänge – neue Einstellung KI › Allgemein › „Kontextlänge für Aufgaben“ (Standard 8 192, 0 = Ollama entscheidet), nur solange das Modell keine eigene Kontextlänge hat; zu lange Eingaben werden vorher gekürzt. ministral-3:3b belegt damit 3,25 statt 9,76 GB. Neuer Hinweis unter „Aufgabenmodell“, wenn Aufgaben- und Standardmodell auf derselben Ollama-Verbindung nicht zusammen in den Grafikspeicher passen („verdrängen sich gegenseitig, die nächste Antwort startet langsamer“, mit Tipp); `GET /admin/ai/task-model-status` liefert dazu `vram`. Keine automatische Modelländerung; Folgefragen bleiben.
- **Ziel fortsetzen mit wartender Freigabe** (R3-O02): Wurde ein Ziel pausiert, während seine Runde eine Freigabe-Karte zeigte, gibt „Fortsetzen“ die Karte jetzt selbst frei, wenn das Ziel das Werkzeug vorab erlaubt; sonst bleibt sie stehen („wartet auf Freigabe“).
- **Geplante Aufgaben: erstes Notiz-Ereignis nach dem Start** (R3-E02a): Die erste Änderung in einem Vault, dessen Dateibaum seit dem Start noch nicht geladen war (neuer Vault, Sync/API direkt nach einem Neustart), löst jetzt genau ein Ereignis aus.
- **Meldung bei leerer Antwort** (R3-O05): nennt die Websuche nur noch, wenn sie im Spiel war; sonst allgemeiner Rat (größeres Modell, Werkzeuge ausschalten).
- **Gegenprüfung Welle 1 (Forks, Live, Reste):** Suche mit sehr tiefen Klammern oder sehr langen Anfragen hält den Server nicht mehr an (höchstens 8 Klammerebenen und 256 Begriffe, S-147); Import verwirft Chats aus Millionen winziger Werte vor dem Parsen (S-148); Forken/Duplizieren eines temporären Chats beachtet das Speicherlimit (S-149); der Live-Kanal meldet nur noch Änderungen an eigenen Chats/Ordnern (R3-DV01).
- **375 px:** Admin › Benutzer bearbeiten – „Löschen“ als Symbol-Knopf, die Fußleiste passt in eine Zeile (R2-U10); Aufgabe › Zugriff – die Bereichs-Segmente passen in eine Zeile, unter 360 px als 2 × 2-Raster (R2-U11) (R3-E06).

- **Admin › Server › Standardgruppe** zeigt „Standard (4 Mitglieder)“ statt „Standard (4)“ (R3-U07). **Protokoll › Ereignisse:** aufgeklappte Details zeigen verschachtelte Werte als eingerückte Schlüssel/Wert-Liste statt JSON-Text, lange Werte brechen um; in der Zeile „scope: (kind: all)“ (R3-U08). **Vault-KI-Panel:** Forks tragen in „Frühere Chats“ (Liste und Menü) das Gabel-Symbol wie in der Seitenleiste.

**Performance**
- **Englische Texte nur bei Bedarf (R3-P06):** Das Wörterbuch `i18n-en` (~340 KB, ~90 KB Brotli) ist ein eigener Chunk; deutschsprachige Nutzer laden es nie. Bei englischer Oberfläche wartet der Start darauf (kein Flackern), beim Umschalten in den Einstellungen wird es nachgeladen. Start-JS 3 184 → 2 854 KB, Brotli 867 → 778 KB.
- **Protokoll-Aufbewahrung in Stapeln (R3-P05):** Große Löschungen (Aufbewahrung gesenkt, Zeilen über `AUDIT_MAX_ROWS`) laufen in Stapeln zu 5 000 Zeilen mit einer Pause für den Server dazwischen (stündlich und beim Start) – vorher blockierten 60 000 Zeilen den Server ~0,4 s.

## 2.24.0 – 2026-11-07 – Gesamtprüfung, Testserver, Wissen je Chat, Tabellen, Link-Karten, /goal-Harness, kleinere Images
**Migrationen:** `ai_memory_categories`, `ai_chat_knowledge`, `ai_schedule_extras`, `ai_file_derived`, `ai_chat_goal_state`, `link_previews` + `link_preview_images` (neue Tabellen, wiederholbar), Index `note_tasks_due`; die Bibliothek als Werkzeug nutzt `ai_files.text_content`, `ai_library`, `ai_file_uses`.

**Neu**
- **Link-Vorschau als Karte** (Vorschau Abschnitt 1, Variante A „kompakte Karte“): Ein Web-Link allein in einer Zeile (`https://…` oder `[Titel](https://…)`) wird im Editor (Block-Widget wie Tabellen; Cursor in der Zeile zeigt die Adresse), in der Leseansicht und in KI-Antworten (Link allein in einem Absatz; Listen bleiben Links) zur Karte mit Titel, Beschreibung, Bild und Seite. YouTube mit Kanal und Abspiel-Symbol, GitHub mit eigenem Zeichen, Bild-Adressen als Bild mit Quelle, Ladeplatzhalter, misslungene Abrufe bleiben ein normaler Link. Werkzeuge beim Überfahren (am Handy per Lang-Drücken): „Link bearbeiten“, „Als normalen Link anzeigen“ (schreibt `<url>` bzw. `[Titel](<url>)`, bleibt ein Link) und „Vorschau neu laden“. 375 px: ohne Beschreibung, schmaleres Bild. Die Metadaten holt der **Server** (Open Graph/Twitter, `<title>`, Favicon; YouTube über oEmbed), Bilder laufen über den Server (neu kodiert als WebP), 7 Tage zwischengespeichert – der Browser kontaktiert keine fremde Seite. Neue Einstellungen (Einstellungen › Editor): **„Links als Vorschau anzeigen“** (Standard an) und **„Videos direkt abspielen“** (youtube-nocookie.com in der Notiz, Standard aus: Klick öffnet das Video). Je Notiz abschaltbar mit der Eigenschaft `linkvorschau: false`. **Admin:** „Link-Vorschau erlauben“ (Allgemein › Datenschutz, Standard an; aus: keine Karten, der Server ruft nichts ab). Geteilte Notizen zeigen Karten nach der Einstellung des jeweiligen Nutzers. In KI-Antworten nur Adressen aus dem Cache, Quellen der Antwort und YouTube (Sicherheit S-134). Neue Routen `GET /link-preview`, `GET /link-preview/image`; CSP `frame-src` um `https://www.youtube-nocookie.com` erweitert. **Migration** `link_previews`, `link_preview_images`.
- **`/goal` wie ein Agent-Harness**:
  - Neuer Zielblock: in einer Antwort so weit wie möglich arbeiten, nicht nach einem Teilschritt berichten, am Ende ohne `goal_complete` „Erledigt / Offen / Nächster Schritt“. Fortsetzung ab Runde 2 statt „Mach am Ziel weiter.“: „[Automatische Fortsetzung – Runde n von N]“ mit dem Ziel und dem Stand der vorigen Runde.
  - Neues Ziel-Werkzeug **`goal_progress`** (Fortschrittsnotiz: erledigt, offen, nächster Schritt); die Ziel-Leiste zeigt sie („2 erledigt · 1 offen“, aufklappbar), das Modell bekommt sie jede Runde.
    Listen und der nächste Schritt, die ein Modell als JSON-Array im Text schickt (Claude Haiku), werden ausgepackt statt mit Klammern gezeigt (R2-03).
  - Die nächste Runde bekommt die **Werkzeug-Aufrufe der vorigen Runde mit gekürzten Ergebnissen** und ihren Abschluss als Datenblock `<ziel-stand>` (≤ 6000 Zeichen, als Daten markiert) – auch mit Claude-Abo.
  - **Abschlussprüfung:** Eine Runde ohne jeden Werkzeug-Aufruf prüft das Aufgaben-Modell (sonst dasselbe): erreicht → „Ziel erreicht (vom Prüfer erkannt)“, Rückfrage → blockiert, sonst weiter. **Zwei Runden in Folge ohne Fortschritt** pausieren mit „Kein Fortschritt …“.
  - **Verbindungsfehler, Zeitüberschreitung, Limit, leere Antwort** pausieren nicht mehr sofort: dieselbe Runde wird nach 5/20/60 s neu beantwortet, erst nach 3 Versuchen pausiert das Ziel mit Grund; die Leiste zeigt den Versuch.
  - Werkzeug-Grenze in Zielrunden: „kein Fehler, geht in der nächsten Runde weiter“ statt „der Nutzer kann mit ‚Weiter‘ fortsetzen“.
  - Ziel-Leiste: „wartet auf Freigabe“, wenn eine Runde auf eine Freigabe-Karte wartet; **„Werkzeuge vorab erlauben …“** für dieses Ziel (gleicher Katalog wie bei geplanten Aufgaben, endet mit dem Ziel; Sicherheit S-133). Neue Route `GET /ai/goal-tools`, `allowedTools` in `PUT`/`PATCH /ai/chats/:id/goal`. Statistik: Verbrauchsart „Ziel-Prüfungen“ (`goal`).
- **Geplante Aufgaben: Bereich und Werkzeuge** (Vorschau Abschnitt 5, Variante A): neuer Reiter „Zugriff“ im Aufgaben-Editor. **Bereich** „Alle meine Vaults“, „Ein Vault“, „Ein Ordner“ (mit Unterordnern) oder „Eine Notiz“ – außerhalb ist für Läufe nichts sichtbar (Vault-Werkzeuge lesen/suchen/schreiben/verschieben/kopieren/löschen, Ordner- und Chat-Wissen, Vault-Suche, Kontextnotizen, Bilder aus Vaults, Notiz-Ereignisse und Fälligkeiten), vom Server bei jedem Aufruf geprüft und bei jedem Lauf neu (Zugriff entzogen → Lauf übersprungen mit Grund). **Werkzeuge** als Schalter (Vault lesen, Vault schreiben – neuer Schalter `tools.vaultWrite` –, Code, Websuche, Bilder, Dateien), **Skills** als Chips (gehen wie `/name` mit), **MCP-Server** mit Schalter; je Zeile „Werkzeuge vorab erlauben …“ mit „n von m“ (die frühere Liste „Ohne Nachfrage erlaubt“). Liste zeigt „Bereich: …“. `schedule_task` kann den Bereich setzen, die Karte zeigt ihn. Bestehende Aufgaben behalten „Alle meine Vaults“ und ihre Freigaben. **Migration** `ai_schedule_extras` (neue Tabelle), Index `note_tasks_due`.
- **„Lauf stoppen“** im Verlauf einer Aufgabe.
- **Die KI durchsucht und liest die Bibliothek „Dateien“:** Werkzeuge `files_search` (Name, Inhalt und Bild-Prompt; Typfilter; ohne Suchbegriff die neuesten Dateien; Treffer mit Typ, Größe, Datum, Herkunft, Zahl der Chats und Ausschnitt) und `files_read` (Text seitenweise mit `offset`; Bilder mit Angaben und – bei Modellen mit Bildverständnis – dem Bild selbst). Laufen ohne Rückfrage, nur lesend, nur auf eigene Bibliotheksdateien, bei allen Anbietern und beim Claude-Abo. Schalter je Frage `tools.files`, Vorgabe `ai.toolsFiles` (Standard an), aus, wenn der Admin Datei-Anhänge abschaltet.
- **Text von Word, Excel und PowerPoint:** Beim Upload (wenn Code laufen kann) wird der Text von docx/xlsx/pptx gespeichert (Excel-Blätter Tab-getrennt, Folien mit Nummer); ältere Dateien und Dateien aus Code-Läufen werden beim ersten Lesen bzw. Suchen nachgelesen. Ordner-Wissen sieht damit auch diese Dateien.

- **Eigene Kategorien im Gedächtnis** (Vorschau Abschnitt 3): „Kategorie anlegen“ mit Name und optionaler Beschreibung („Hilft der KI beim Einsortieren“); eigene Kategorien stehen zwischen „Vorlieben“ und „Sonstiges“, auch leer, mit der Beschreibung grau im Kopf (am Handy ausgeblendet). „…“-Menü an eigenen Kategorien: Umbenennen, Beschreibung, Löschen (Einträge wandern nach „Sonstiges“). Wählbar beim Hinzufügen, in „Verschieben“, beim automatischen Lernen und bei „Einsortieren“ (die KI bekommt Name und Beschreibung). Höchstens 50 je Nutzer. Routen `/ai/memory-categories`. **Migration** `ai_memory_categories` (neue Tabelle).

- **Wissen für diesen Chat** (Vorschau Abschnitt 2, Variante A): „+“-Menü → „Wissen für diesen Chat …“ öffnet einen Dialog mit „Ganzer Vault …“ und „Ordner oder Notiz …“ (dieselben Auswahl-Dialoge wie beim Ordner-Wissen), Liste, Budget-Balken und Hinweis auf das Wissen des KI-Ordners. Das Wissen steht als kompakte Chips über dem Eingabefeld (Klick öffnet den Dialog, „×“ entfernt), auch im Vault-KI-Panel. Bei jeder Frage mit den aktuellen Rechten gelesen, geschützte Notizen nie, im selben Budget und `<wissen>`-Block wie das Ordner-Wissen (`extra.knowledge.from`); an den Admin-Schalter der Vault-Werkzeuge gebunden; Kopieren eines Chats übernimmt es, temporäre Chats dürfen es haben. Routen `/ai/chats/:id/knowledge`. **Migration** `ai_chat_knowledge`.
- **Wissen für diesen Chat schon im neuen Chat** (R2-F07): Der Menüpunkt steht auch im „+“-Menü eines neuen, leeren Chats (KI-Modus, Ordner-Seite, Vault-KI-Panel). Die Auswahl wartet als Chips im Eingabefeld und geht mit der ersten Nachricht mit: Der Chat wird angelegt, das Wissen eingetragen (mit den üblichen Rechte-Prüfungen), dann die Frage gesendet. Neue Route `GET /ai/knowledge/vaults` (Vault-Auswahl ohne Chat).
- **Hinweiszeile unter Tabellen** (R2-U08, wie in der Vorschau): Unter der Tabelle, in der gerade eine Zelle bearbeitet wird, steht „Tab nächste Zelle · Shift+Tab vorige · Enter Zelle darunter, am Ende neue Zeile · Rechtsklick: Zeilen und Spalten“, auf Touch-Geräten „Lang drücken: Zeilen und Spalten“.
- **Statistik und zu große Notizen** (R2-U09): Notizen über 10 MB („Zu groß zum Bearbeiten“) zählen in der Vault-Statistik nicht mehr mit; ein Hinweis nennt ihre Zahl. Die Statusleiste zeigt bei so einer Notiz „Zu groß für die Statistik“. `VaultStatsDTO.tooLarge`.
- **Schalter „Dateien durchsuchen“** im Werkzeug-Popover und in den KI-Einstellungen (Vorgabe `ai.toolsFiles`), nur wenn Datei-Anhänge erlaubt sind.
- **Chat löschen fragt:** Hat ein Chat Bibliotheksdateien, die nur er nutzt, bietet der Dialog „Dateien behalten“ (Standard) oder „Dateien mit löschen“ (löscht sie wie die Bibliothek aus allen Nachrichten und von der Platte; Dateien anderer Chats oder des Ordner-Wissens bleiben). `DELETE /ai/chats/:id?files=delete`, `GET /ai/chats/:id/files-count`.

**Leistung (Prüfung Runde 2 – Performance, R2-P01…P09, Register)**
- Sehr lange Absätze (Notiz ohne Leerzeilen, z. B. eingefügtes Log) wurden quadratisch geparst: HTML-Export einer 5-MB-Notiz blockierte den Server 144 s, die Leseansicht 141 s. Jetzt linear (3,9 s bzw. 4,3 s); Absätze über 400 Zeilen werden an sicheren Stellen geteilt (sichtbar nur ein Absatzabstand alle 400 Zeilen).
- Aufgabenmodell nicht erreichbar (R2-01): kurzer Verbindungstest (2,5 s, Ergebnis gemerkt) statt ~10 s Warten je Titel/Gedächtnis/Folgefrage; Hinweis unter KI › Allgemein › „Aufgabenmodell“ mit „Erneut prüfen“; kein Wechsel auf ein anderes Modell. Neue Route `GET /admin/ai/task-model-status`.
- Kleinerer Start: der ganze Icon-Satz lag im Start-Bundle; Editor, KI-Chat und Admin laden erst bei Bedarf (im Leerlauf vorgeladen). Start-JS 4,8 → 3,1 MB (komprimiert 1,18 → 0,87 MB).
- Suche in Vaults mit lesegeschützten Notizen rankt nur noch im eigenen Vault (Q1-09).
- **Export großer Notizen im Worker** (R2-P02): HTML/PDF/ZIP-HTML rendern Notizen ab 100 000 Zeichen (mit eingebetteten) in einem eigenen Worker (`dist/export-worker.js`, 1 GB, 60 s) – eine 5-MB-Notiz blockiert den Server nicht mehr ~4 s, sondern < 50 ms; das Ergebnis ist byte-gleich. Zu lange oder zu groß: klare Meldung (504/413), im ZIP eine Fehlerseite und die Markdown-Datei.
- **Leseansicht rendert große Notizen nicht bei jeder Änderung im Vault neu** (R2-P03): Das HTML wird wiederverwendet, solange Links, Sperren, Bilder und Einbettungen gleich auflösen. Eine offene 5-MB-Notiz fror vorher bei jeder Änderung anderswo 3,6–6,3 s ein.
- **Graph, `base-data` und Base-Ansichten** (R2-P07): Eigenschaften, Tags und aufgelöste Links je Vault zwischengespeichert (bis zur nächsten Änderung); bei 20 000 Notizen Graph 0,4–0,8 → 0,12–0,2 s, `base-data` 0,5 → 0,12 s, Base-Ansicht blockiert 70–90 ms statt bis 0,8 s. Gesperrte Notizen werden weiter je Anfrage herausgefiltert.

**Neu (Tabellen direkt bearbeiten, Variante A der.24-vorschau.html Abschnitt 4)**
- Tabellen bleiben im Live-Preview gerendert, Zellen werden direkt bearbeitet (wie Obsidian): Klick setzt den Cursor an die Klickstelle, die aktive Zelle zeigt ihren Markdown (Fett, Links, Code, `[[Wikilinks]]` sonst gerendert) und ist hervorgehoben. Jede Taste schreibt nur die Spanne dieser Zelle in den Quelltext (CodeMirror-Änderung `input.table`) – Rückgängig/Wiederholen, Verlauf und Zusammenarbeit (Yjs) laufen über den Quelltext. `|` wird als `\|` gespeichert, Zeilenumbrüche werden Leerzeichen.
- Tasten in der Zelle: `Tab`/`Shift+Tab` nächste/vorige Zelle (in der letzten Zelle neue Zeile), `Enter` nächste Zeile gleiche Spalte (am Ende neue Zeile), `Shift+Enter` Zeile darüber, Pfeiltasten wechseln an den Textenden die Zelle und verlassen die Tabelle oben/unten, `Esc` setzt den Cursor unter die Tabelle (am Notizende entsteht eine Leerzeile), `⌘/Strg+A` markiert die Zelle, `⌘/Strg+Z` nimmt über den Editor-Verlauf zurück. Aus den Nachbarzeilen führen ↑/↓/←/→ (und Entf/Rücktaste auf nicht leeren Zeilen) in die Tabelle statt in den versteckten Quelltext.
- „+“-Leisten rechts (Spalte) und unten (Zeile) beim Überfahren, Griffe an Zeilen- und Spaltenrand, Kontextmenü der Zelle: Zeile oberhalb/unterhalb einfügen, Spalte links/rechts einfügen, Zeile/Spalte löschen (Kopfzeile und letzte Spalte bleiben), Ausrichten (links/zentriert/rechts, setzt `:---`, `:---:`, `---:`), „Tabelle als Markdown bearbeiten“ (Quelltext, bis der Cursor die Tabelle verlässt; dort setzt `Enter` am Zeilenende die Zeilen fort, `Enter` in einer leeren letzten Zeile beendet die Tabelle, `Tab`/`Shift+Tab` springen zwischen den Zellen). Auf Touch-Geräten sind die Leisten und die Griffe der aktiven Zeile/Spalte immer sichtbar; schreibgeschützt gibt es weder Bearbeiten noch Griffe.

**Behoben (Tabellen)**
- Die Tabelle sprang beim Cursor am Rand (Pfeiltasten, Klick daneben) ganz in den Quelltext; ein Klick setzte den Cursor immer an den Tabellenanfang.
- *Einfügen → Tabelle* verschluckte das erste `|` (Cursor-Marker von `insertBlock`): jetzt eigene Funktion, Leerzeile vor der Tabelle, Cursor in der ersten Kopfzelle (Text markiert).
- Während man eine Tabelle von Hand tippt, springt sie nicht mehr unter dem Cursor zwischen Widget und Quelltext hin und her (eine gerade entstandene Tabelle bleibt Quelltext, bis der Cursor sie verlässt).
- Hängender Einzug von Listen: Die Breite wird nur noch in der Mess-Phase gelesen (`clientWidth` im `update` erzwang bei jeder Taste ein Layout des ganzen Editors).

**Geändert (Ziehen zum Sortieren, Variante A der.24-vorschau-links-tabs.html Abschnitt 2)**
- Ein gemeinsamer Baustein `apps/web/src/lib/reorder.ts` (`useReorder`, `flipReorder`) für **Tabs**, **Vault-Karten der Startseite** (alle drei Layouts) und **„Meine Apps“**: Das gezogene Element hebt sich mit Schatten an und folgt dem Zeiger (Tabs nur waagerecht), sein Platz bleibt als Lücke mit Akzent-Rand und wandert mit, die anderen rutschen in 0,2 s zur Seite (Reihe und Raster, FLIP mit gemessenen Rechtecken). Beim Loslassen gleitet es in die Lücke und leuchtet kurz auf. Auch „Tab nach links/rechts verschieben“, „Nach oben/unten“ bei Vaults und Alt+↑/↓ in „Meine Apps“ rutschen so.
- Unverändert: angeheftete Tabs (und angeheftete Apps) bleiben vorn, Touch erst nach 250 ms Halten, langes Halten ohne Bewegen öffnet das Menü; Vaults in eine andere Gruppe ziehen (vor die Karte unter dem Zeiger, sonst ans Ende), Apps auf einen Kategorie-Chip, eine andere Kategorie oder eine Kachel dort. Neu: Am Rand der Tab-Leiste bzw. Seite scrollt sie beim Ziehen mit, `Esc` bricht ab. Mit „Animationen reduzieren“ (System oder Einstellung) keine Bewegung, nur die Lücke. Ziehen aus der Leiste heraus macht nichts (keine geteilten Ansichten).
- Die Vault-Karten und Apps nutzen dafür kein HTML5-Drag mehr (Zeiger-Ereignisse); Gruppenköpfe bleiben HTML5-Drag. Speichern über die bisherigen APIs.

**Geändert (kleinere Images, Wunsch des Nutzers)**
- `vault-server` 1,64 GB → 1,30 GB (zu ziehen gzip 432 → 363 MB), `vault-sandbox` 861 → 723 MB (190 → 165 MB); Funktionen unverändert. Server: Laufzeit auf `debian:bookworm-slim` mit Node und npm aus dem Node-Image (ohne yarn, corepack, C-Header); von Chromium mitgezogene, headless ungenutzte Pakete im selben Schritt entfernt (Mesa-GPU-Treiber mit LLVM/Z3, Adwaita-Icons, systemd, Vulkan-Debug-Schichten); Schichten so geordnet, dass App-Updates nur die letzten MB neu bauen; npm-Cache beim Bauen. Sandbox: Testsuiten der Python-Pakete entfernt, apt und pip als eigene Schichten, alter Benutzer `sandbox` weg. `.dockerignore` hält Testserver-Daten, Release-Bundles, native App, Doku, Tests und `*.env` aus dem Build-Kontext (10 MB statt >1,5 GB). Details: DEVELOPMENT.md „Image-Größe“.

**Geändert (Office ohne Sandbox, Entscheidung des Nutzers)**
- Word, Excel und PowerPoint (docx/xlsx/pptx) werden auch ohne Sandbox angenommen; ihr Text geht wie der eines PDFs mit der Frage (`<datei>`, im Kontextbudget). Andere Binärdateien ohne Sandbox weiter abgelehnt.

**Geändert (Dateibaum-Kopf, Variante A der.24-vorschau.html Abschnitt 1)**
- „Alle einklappen/aufklappen“ und „Sortieren nach“ stehen im normalen Fluss rechts neben dem Vault-Namen mit fest reserviertem Platz (kein negativer Rand mehr, der Name wird nicht mehr überdeckt, sondern endet sauber mit „…“). Mit der Maus erscheinen sie bei Hover/Fokus, auf Touch-Geräten und schmalen Fenstern (≤ 820 px, Handy) sind sie immer sichtbar.
- „Neuer Ordner“, „Neue Base“ und „Dateien hochladen …“ liegen in einem Menü „+“ („Neu: Ordner, Base, Hochladen“); „Neue Notiz“ bleibt ein eigener Knopf.

**Behoben**
- **„Alle aufklappen“ funktioniert:** Der Knopf im Dateibaum-Kopf schaltet um (ChevronsDownUp „Alle einklappen“, solange ein Ordner offen ist, sonst ChevronsUpDown „Alle aufklappen“) und öffnet alle Ordner samt Unterordnern; der Zustand wird gespeichert. Auch im Kontextmenü des Kopfs und als Befehl „Dateibaum: Alle aufklappen“ (`tree.expand`).
- **Geplante Aufgaben:** Löschen oder Abschalten beendet einen laufenden Lauf, entzogene Werkzeuge gelten sofort nicht mehr (P1-01); Notiz-Aufgaben lesen nur noch im Bereich, neue Notiz-/Fälligkeits-Aufgaben schlagen den Vault des Auslösers vor (P1-02); Fälligkeiten lösen nach Aus/Ein oder Auslöser-Änderung nicht erneut aus (P1-03); das Stundenlimit verwirft keine Ereignisse mehr (P1-05); Wartezeit mindestens 1 min (P1-06); die Karte von `schedule_task` zeigt den ganzen Prompt (P1-07); Höchstdauer je Lauf 30 min (P1-08); erlaubte Werkzeuge nur bekannter MCP-Server und lesbarer Vaults (P1-09); Index auf Fälligkeiten (P1-10).
- **KI-Seitenleiste ruhig (Abschnitt 6 der Vorschau):** „Geplante Aufgaben“ blinkte beim Laden kurz auf und verschwand wieder – der Zähler startet jetzt mit „unbekannt“ statt „an“. Solange die KI-Einstellungen laden, halten „Dateien“, „Meine Apps“ und „Geplante Aufgaben“ ihren Platz als ruhige Platzhalter (`.ai-nav-skeleton`), nichts springt. Die eingeklappte Leiste hat dieselbe Reihenfolge wie die Spalte (Archiv vor Dateien/Apps/Aufgaben); der aktive Zustand folgt der Route statt `location.hash` beim Rendern.
- **Suche, Bases, Graph:** Base-Formeln mit Rechenbudget, Größengrenzen und Regex-Prüfung, auf dem Server im Worker (Q1-01/Q1-02, S-98). Index je Notiz begrenzt: Volltext 2 MB, 5 000 Link-Zeilen (jedes Ziel zuerst), 2 000 Tags; Fundstellen je Treffer 1 MB, je Anfrage 8 MB; Rückverweise ohne Vollscan, `baseData` ohne quadratische Dedupe, Universum liest nur Vault-Links (Q1-03/Q1-04 = V1-04, S-99; 60-MB-Notiz: Suche 1,2 s → 49 ms, Rückverweise 3,3 s → 4 ms, Base-Daten 8,1 s → 33 ms). **`INDEX_FORMAT` 3: Der Index wird beim ersten Start neu aufgebaut.** Ordner nur in Groß-/Kleinschreibung umbenennen geht über einen Zwischennamen (Q1-06). Wörter nur aus Satzzeichen („Rezept - Kuchen“, „apfel -“) werden ignoriert statt 0 Treffer (Q1-07). Tags ohne Groß-/Kleinschreibung wie Obsidian: `tag:Projekt` findet `#projekt`, die Tag-Liste fasst Schreibweisen unter der ersten zusammen (Q1-08). Export-Formeln: höchstens 2 Worker über alle Exporte (Q1-10). Wetter: gleichzeitige Anfragen teilen sich eine, Fehler 30 s gemerkt (Q1-11).

- **KI-Dateien:** Vorschau, Vorschaubilder und Textauslesen von Word/Excel/PowerPoint/CSV/PDF laufen in einem Worker-Thread mit Zeitlimit (hartes Beenden nach 20 s), Speichergrenze und höchstens zwei gleichzeitig – eine präparierte 68-KB-docx hielt vorher den ganzen Server 34 s an (F1-01). Kleinere Entpack-Grenzen (Word-Text ≤ 8 MB XML, XML-Teile ≤ 20 MB, Summe 80 MB). Word-Vorschau nach 2 MB HTML gekürzt mit Hinweis (F1-02). Speicherlimit gilt jetzt auch für noch nicht gesendete Uploads (höchstens 100 Dateien/500 MB je Nutzer) und beim Senden; Uploads für temporäre Chats sind davon ausgenommen (F1-03, F1-12). ZIP-Download wird gestreamt statt im Speicher gebaut (F1-04). Gelöschte Nutzer hinterlassen keine Dateien mehr, das Aufräumen entfernt verwaiste Dateien (F1-05). PDFs ohne Textschicht (Scans) lassen sich hochladen, die KI erfährt, dass sie den Inhalt nicht lesen kann (F1-06). Namen „.“/„..“ werden zu „Datei“, ZIP-Namen ohne verbotene Zeichen (F1-07). Speicherplatz aus der Datenbank statt `stat` je Datei (F1-08), Löschen vieler Dateien in einem Durchgang (F1-09), Vorschau/Vorschaubild aus dem Cache ohne die Datei zu lesen (F1-10), Anhänge wartender Nachrichten bleiben beim Aufräumen (F1-11). Office-Vorschau beim Upload nur einmal gebaut, Zeitüberschreitungen eine Stunde gemerkt, `files_search` durchsucht Inhalte der neuesten 1 000 Dateien (F1-13). Ähnliche Notizen nur mit Ask-AI-Recht (F1-15). Kopie eines temporären Chats behält ihre Dateien in „Dateien“ (F1-16). Vorschaubild nach Umbenennen sofort neu (ETag statt einem Tag Cache, F1-17). **Migration** `ai_file_derived` (neue Tabelle, wiederholbar).

**Behoben (E2E-Gesamtlauf 2026-11-06)**
- **Rückverweise auf Notizen mit NFD-Namen** (Finder, SMB: „Käse.md“ als „Ka\u0308se“): Seit dem Vorfilter der Rückverweise (S-99, „ohne Vollscan“) fehlten Links wie `[[Käse]]` – der Filter suchte den ASCII-Teil des NFD-Namens („Ka“), den ein in NFC geschriebener Link nicht enthält. Er nimmt jetzt die NFC-Form (`indexer.ts`, Unit `search-bases-2240`, E2E `pack2182-w3a` Q-70).
- **„Neue Base“ öffnete manchmal nicht:** Kam ein Baum-Update zwischen Anlegen und Öffnen, wurde der Tab der neuen Base wieder geschlossen (die Notiz war schon geschützt, die Base nicht). Die Base wird jetzt wie eine neue Notiz sofort im Baum vermerkt (`adoptCreated`; E2E `fixes111`).

**Behoben (Nutzer-Befunde N-01, N-02)**
- **N-01 – „×“ an der Notiz im KI-Panel:** Der Klick schaltete die offene Notiz nur auf „gestrichelt“, der Chip blieb mit Titel stehen – sah aus, als passiere nichts, und nach Schließen/Öffnen des Panels war die Notiz wieder an. Jetzt ist „×“ ein eigener Knopf („„Notiz“ nicht mitschicken“): der Chip verschwindet, die nächsten Fragen gehen ohne die Notiz; an seiner Stelle steht gestrichelt „+ Notiz“ („wieder mitschicken“). Regel: gilt für diese Notiz, solange sie offen bleibt (auch über Schließen/Öffnen des Panels, Strg/⌘+J); wer eine andere Notiz öffnet, hat deren Kontext wieder – und beim Zurückwechseln auch den der ersten. Die Notiz-Chips im KI-Modus (`@`/`[`) entfernt ihr „×“ wie bisher (per E2E abgesichert).
- **N-02 – Tastatur in der Startseiten-Suche, im Archiv und in Spotlight:** Bisher hatte die Startseite gar keine Pfeiltasten, Spotlight fokussierte Treffer einzeln (Tab lief durch jede Fundstelle, „+ N weitere“ ließ den Fokus ins Leere fallen, bei Spotlight unten lief ↓ nach oben). Jetzt ein Combobox-Muster (`lib/result-nav.ts`): der Fokus bleibt im Feld, ↑/↓ markieren alle Treffer in sichtbarer Reihenfolge (Ask-AI-Zeile, Vaults, Vault-Köpfe, Notizen, Fundstellen, „+ N weitere“, KI-Chats), das Feld gehört zum Ring (↓ am Ende bzw. ↑ am Anfang führt zurück ins Feld, ↑ aus dem Feld nimmt den letzten), Pos1/Ende springen zum ersten/letzten Treffer, Enter öffnet den markierten (sonst wie bisher KI fragen bzw. ersten Treffer). Treffer sind keine Tab-Stopps (Tab: Feld → „Suche leeren“ → weiter). `role="listbox"`/`option`, `aria-activedescendant`, `aria-selected`; Markierung mit Akzent-Rahmen (hell/dunkel); die Maus markiert nur, wenn sie sich wirklich bewegt, Hover allein färbt nichts mehr – keine zwei hervorgehobenen Zeilen.

**Behoben (Nutzer-Befund N-05: KI sah gelöschte Notizen, S-131)**
- Eine als Kontext angehängte Notiz (oder die offene Notiz des KI-Panels) ging nach dem Löschen – Papierkorb, endgültig oder außerhalb des Servers – mit jeder weiteren Frage desselben Chats wieder an das Modell. Jetzt gehen gespeicherte Kontexte nur mit, solange die Notiz existiert (und lesbar ist); aus dem Papierkorb wiederhergestellt wieder. Der Kontext-Ring zählt sie ebenso nicht mehr.
- `vault_search` und die Vault-Suche vor der Antwort (auch ganzer Vault als Ordner-Wissen, semantische Treffer) werten nur Notizen, die im Baum stehen; Indexzeilen gelöschter Notizen zeigen keinen Text mehr.
- Konsistenz-Sweep: kurz nach dem Start werden verwaiste Volltext-Zeilen ohne Notiz in Stapeln entfernt (höchstens 50 000 je Start); der Baum-Aufbau räumt alle Indexzeilen von Notizen, die bei ausgeschaltetem Server gelöscht wurden (nicht nur die mit Eigenschaften).

**Behoben (Prüfung Runde 1, Bereich 4 KI-Kern)**
- **Lange Chats ohne eingestellte Kontextlänge** (K1-01): Der Verlauf wird jetzt immer gekürzt – auf das vom Anbieter gemeldete Fenster, ein bekanntes (Claude) oder 32 768 Tokens; die Antwort sagt wie gewohnt, wie viele ältere Nachrichten nicht mitgingen, der Kontext-Ring zeigt dasselbe Fenster. Vorher hing ein Chat mit 3000 Nachrichten minutenlang.
- **Kontextlänge und max. Tokens begrenzt** (K1-05): Eigene Werte bleiben unter dem Admin-Wert bzw. dem Modell-Maximum (Ollama), sonst 131 072; die Antwort bekommt höchstens das Fenster.
- **Angehängter Text als Daten markiert** (K1-02), auch Webseiten aus „Link anhängen“ und Office-/PDF-Text; Verlauf beim Claude-Abo maskiert (K1-03).
- **Kein Lernen aus Zielrunden und geplanten Läufen** (K1-04).
- **Weniger Last beim Mitlesen** (K1-06): Läuft eine Antwort ohne eigenen Stream, fragt der Client mit `since` nach und bekommt „unverändert“ statt des ganzen Chats.
- **Ältere Chats laden** (K1-07): Die Seitenleiste zeigt die neuesten 2000 Chats und lädt ältere auf Knopfdruck nach.
- **Einsortieren beim Anlegen** zählt ins Minutenlimit (K1-08); **„Neu erzeugen“** wartet wie eine Frage, solange eine Antwort läuft (K1-09, 409); eine abgelehnte Korrektur pausiert das Ziel statt es hängen zu lassen (K1-10); ein abgelehntes Ziel wird nicht gespeichert (K1-11).

**Behoben**
- **Export liest nur, was er braucht** (V1-02): Eine Seite liest sich selbst, die eingebetteten Notizen und die gezeigten Bilder – nicht mehr alle Notizen und alle Bilder des Vaults (vorher 2,4 GB bei sechs Exporten). ZIPs (Markdown, Website) und Einzeldateien kommen als Datenstrom; höchstens zwei Exporte je Person und vier auf dem Server (sonst 429 „Gerade laufen zu viele Exporte“). Bilder in HTML/PDF zusammen bis 50 MB eingebettet.
- **Textlimit 10 MB auf jedem Weg** (V1-03): `PUT /content`, Hochladen, Version wiederherstellen und KI-Werkzeuge nehmen als Notiz höchstens 10 MB Text. Größere Textdateien werden als einfache Datei gespeichert („Zu groß zum Bearbeiten“, nur Herunterladen, kein Echtzeit-Dokument, Suche über den ersten MB). Eine im Editor über 10 MB gewachsene Notiz wird nicht gespeichert, die Bearbeiter sehen „Die Notiz ist zu groß zum Speichern“.
- **Downloads mit Range** (V1-05): `GET /raw` streamt und beantwortet `Range` (206/416) – Videos und Audio lassen sich in Safari/iOS spulen, große Anhänge liegen nicht mehr ganz im Speicher.
- **Version wiederherstellen**, deren Ordner jetzt eine Datei ist: 409 mit Hinweis statt 500 (V1-06).
- **Lesezeichen** höchstens 1 000 (V1-07, 413); unveränderte Ergebnisse schreiben die Datei nicht neu.
- **Import meldet Übersprungenes** (V1-08): Namen, die sich nur in Groß-/Kleinschreibung unterscheiden (bisher je nach Dateisystem still verloren), ungültige Namen, Verknüpfungen und Windows-Gerätenamen – als Hinweis nach dem Import (`skipped` in der Antwort).
- **Windows-Gerätenamen** (`CON`, `PRN`, `AUX`, `NUL`, `COM0–9`, `LPT0–9`, auch `con.md`) für neue Namen abgelehnt – anlegen, umbenennen, hochladen, im Dateibaum mit Hinweis (V1-09). Bestehende Dateien bleiben lesbar und umbenennbar.
- **Vault löschen** (V1-10): sofort für alle weg, die Datenbankzeilen in Stapeln ohne lange Blockade (vorher 8–11 s in einer Transaktion), ein Neustart mittendrin beendet das Löschen.
- **PDF-Export** nutzt einen warmgehaltenen Chromium (V1-11; Leerlauf 60 s) statt eines Starts je Export (16,7 s).
- **SIGBUS auf dem Testserver** (V1-01): Ursache unbestätigt (vermutlich SQLite-`-shm` auf dem virtiofs-Bind-Mount unter Speicherdruck); die Last-Auslöser oben sind entfernt, der SQLite-Modus bleibt. Hinweis für Testserver in DEVELOPMENT.md.

**Sicherheit**
- **Passwortwechsel gedrosselt (A1-01):** Falsche aktuelle Passwörter zählen in dasselbe Budget wie das Entsperren des Archivs und das Ändern des Archivschutzes (5 Fehlversuche → 15 min Sperre), dazu 10 Versuche/10 min je Nutzer; `currentPassword` höchstens 256 Zeichen.
- **Anmelde-Flut legt den Server nicht mehr lahm (A1-02):** Alle argon2-Prüfungen laufen durch ein Tor (2 gleichzeitig, Warteschlange, sonst 429 „Server ausgelastet“); fehlgeschlagene Anmeldungen je IP über alle Namen höchstens 30 in 5 min (`LOGIN_IP_FAILURE_LIMIT`). Gemessen: Lesen einer kleinen Datei während 200 paralleler Fantasie-Anmeldungen 0,26 s statt 5,3 s.
- **Nutzer löschen (A1-03/A1-04):** Alle Prüfungen laufen vor der Abmeldung des Claude-Abos. Neu: Admins übertragen alle Vaults eines Kontos an ein anderes aktives Konto (Benutzer-Dialog → Abschnitt „Vaults“, `POST /admin/users/:id/transfer-vaults`, oder `DELETE /admin/users/:id?transferTo=…` in einem Schritt); der Admin bekommt dadurch keinen Zugriff.
- **Gruppen (A1-05):** Eigene Vaults mit einer Gruppe verknüpfen verlangt das Recht „Vaults teilen“; wer Einladungen abgelehnt hat, kann nicht in Gruppen aufgenommen werden.
- **Audit-Log (A1-06/A1-13):** Abgewiesene Entsperrversuche erscheinen höchstens einmal je 15 min („… gesperrt (zu viele Fehlversuche)“, mit Zahl der Wiederholungen); Aufbewahrung 180 Tage/200 000 Einträge (`AUDIT_RETENTION_DAYS`, `AUDIT_MAX_ROWS`); `limit` 1…1000.
- **Wettläufe (A1-07…A1-09):** gleichzeitiges Anlegen desselben Namens → 409 statt 500; zwei gleichzeitige Einrichtungen legen nur einen Admin an; „letzter aktiver Admin“ hält auch bei gleichzeitigen Änderungen mit Passwort.
- **Sitzungen (A1-10):** Das Cookie bekommt den verlängerten Ablauf (höchstens täglich neu gesetzt); jede Sitzung endet spätestens 180 Tage nach der Anmeldung (auch die der Apps).
- **Rechteentzug (A1-11/A1-12):** Einladungslinks gelten nur, solange ihr Ersteller aktiv ist und Benutzer verwalten darf (sonst „deaktiviert“); Freigabecodes nur, solange ihr Aussteller Besitzer ist und teilen darf.
- **Download-Tickets und Listen (A1-14/A1-15):** höchstens 20 offene Tickets je Nutzer, 30 s gültig; Einladungs- und Gruppenlisten ohne Abfrage je Eintrag.
- **Archiv-PIN (A1-16):** neue PINs 6–8 Ziffern (alte 4-stellige gelten weiter, bis sie geändert werden); jede weitere Runde von 5 Fehlversuchen verdoppelt die Sperre (bis 24 h).
- **Sandbox (T1-01):** Jeder Code-/Skript-Lauf läuft unter einer eigenen uid (je parallelem Platz eine, 20001…) in einem privaten Ordner; den Socket-Ordner `/sandbox` besitzt der Runner (root mit nur `CHOWN`, `SETUID`, `SETGID`). Fremder Code kann den Socket nicht mehr löschen oder ersetzen und gleichzeitige Läufe anderer Nutzer nicht lesen. **Compose-Datei ändert sich** (`cap_add` im Dienst `sandbox`).

**Behoben**
- **Mini-Apps senden nicht mehr von selbst (W1-01):** Schickt eine Mini-App `vault.send` ohne Klick in ihrem Rahmen (z. B. direkt per `postMessage` beim Öffnen des Chats), erscheint ein Chip „Die Mini-App möchte senden: …“ mit „Senden“/„Verwerfen“; direkt geht es nur mit Fokus im Rahmen und frischer Nutzeraktivierung, höchstens einmal je 5 s.
- **Mermaid lädt nichts von außen (W1-02):** Bild-Knoten zeigen nur ihr Label, `themeCSS`/`themeVariables`/Schriften aus `%%{init}%%` und Front Matter gelten nicht mehr, `url()` in `classDef`/`style` und im SVG wird entschärft, Labels ohne Bilder und Inline-Styles – in Notizen und KI-Antworten.
- **Klassen aus Inhalten (W1-03):** Notizen und KI-Antworten behalten nur die eigenen Klassen des Renderers (Callouts, Links, Tags, Einbettungen, Hervorhebungen, Formeln, Aufgaben, Fußnoten, `language-*`) und eigene mit Präfix `user-`; `class="modal-backdrop"` u. ä. kann die App nicht mehr überdecken. Inhalt ist eine eigene Stapel-Ebene (`isolation: isolate`). **Hinweis:** eigene CSS-Snippets mit HTML-Klassen brauchen jetzt das Präfix `user-`.
- **Schnellerer Start über Internet/Handy (W1-05):** Der Build legt `.br`/`.gz` neben jede Textdatei, der Server liefert sie je nach `Accept-Encoding` (4,8 MB JS → ~1,2 MB); gehashte Assets `Cache-Control: public, max-age=31536000, immutable`, `index.html` und andere Dateien `no-cache`.
- **Keine Source Maps mehr (W1-08):** Der Build erzeugt sie nur mit `VAULT_SOURCEMAP=1`, der Server liefert `.map` nie aus (kleineres Image).
- **Links in Text- und Notiz-Widgets (W1-09)** öffnen Web-Adressen in einem neuen Tab (`openExternal`, `noopener`) statt die App zu verlassen; das Text-Widget rendert nur noch bei geändertem Text.
- **Keine CSP-Meldung von zod mehr (W1-10):** zod läuft im Web ohne seine `eval`-Probe (`config({ jitless: true })` vor allen Schemas).

**Sicherheit:** S-97 (Web-Client: Mini-Apps senden nur mit dem Nutzer, Mermaid lädt nichts von außen, nur eigene bzw. `user-`-Klassen aus Inhalten, keine Source Maps). S-102 (Anhang-Text und CLI-Verlauf als Daten), S-103 (kein Lernen aus unbeaufsichtigten Läufen), S-104 (Kontextfenster, Grenzen, `regenerate`/Einsortieren im Limit). S-93 (Bibliothek als Werkzeug: nur eigene Dateien, Platzhalter maskiert, Grenzen, Inhalte als Daten markiert). S-94 (Wissen eines Chats und „Dateien mit löschen“: nur Besitzer, Rechte je Frage, geteilte Dateien bleiben). S-95 (eigene Gedächtnis-Kategorien: nur eigene, fremde Schlüssel → „sonstiges“, Grenzen, Name/Beschreibung als Daten im Prompt). S-98 (Base-Formeln: Rechenbudget, Text-/Listen-Grenzen, Regex-Prüfung, Auswertung im Worker mit 256 MB/5 s, `/ai/ui-data` 120/min; Lesen weiter nur mit Vault-Rechten). S-96 (Geplante Aufgaben: Bereich serverseitig erzwungen, außerhalb unsichtbar, Rechte je Lauf, Werkzeuge/MCP/Skills nur eigene; Prüfung Runde 1 P1-01/02/09). S-99 (präparierte Riesen-Notizen: Volltext, Links und Tags je Notiz begrenzt, Fundstellen-Budget, Rückverweise ohne Vollscan). S-100 (Umwandlung fremder Dateien im Worker mit Zeit-/Speichergrenze, kleinere Entpack-Grenzen, Word-HTML ≤ 2 MB, Zeitüberschreitungen gemerkt). S-101 (Bibliothek: Speicherlimit bei Upload und Senden, ZIP gestreamt, Dateien gelöschter Nutzer, Namen, `similar` nur mit `ai.use`). S-120 … S-129 (Anmeldung, Re-Auth, Admin, Teilen, Sitzungen, Audit-Log, PIN; Bereich 1). S-130 (Sandbox: eigene uid je Lauf, Socket-Ordner gehört root; Bereich 5). S-131 (gelöschte Notizen für die KI unsichtbar: Kontext-Notizen aus dem Chat-Verlauf, veraltete Indexzeilen; Nutzer-Befund N-05).

## 2.23.0 – 2026-11-05 · KI-Modus: Fixes, Datei-Vorschau, Bibliothek „Dateien“, Meine Apps
Baut auf 2.22.0 auf (beide noch nicht committet; getrennte Einträge).
**Migrationen** (am Ende angehängt, wiederholbar, nur neue Tabellen): `ai_apps_extras` (`ai_app_categories`, `ai_apps_extras`), `ai_file_library` (`ai_library`, `ai_file_uses`; übernimmt den Altbestand).
**Neue Abhängigkeiten:** `mammoth` (Server, BSD-2-Clause), `pdfjs-dist` 6 (Web, Apache-2.0, lazy), `lowlight` (Web, MIT, war transitiv vorhanden).

**Neu**
- **Datei-Vorschau im Chat:** Klick auf eine Datei öffnet sie rechts neben dem Chat (unter 800 px und im Vault-KI-Panel als Vollbild): Excel/CSV als Tabelle mit Blatt-Reitern, Word als Dokument (folgt dem Thema), PowerPoint als Folien untereinander, PDF über pdf.js mit Zoom, Code mit Hervorhebung, Markdown gerendert, Bilder in der Lightbox; alte Formate (.doc/.xls/.ppt) nur zum Herunterladen. Herunterladen über den Pfeil am Chip oder den Kopf der Vorschau. Datei-Chips zweizeilig mit Typ und Größe.
- **Bibliothek „Dateien“** (ersetzt „Bilder“, `#/ai/bilder` leitet um): alle eigenen Uploads, KI-Bilder und von der KI gezeigten Dateien an einem Ort – Raster/Liste, Suche, Typ-Chips, Quelle, Sortieren, Auswählen (Herunterladen als ZIP, Löschen), Vorschau, In Vault speichern (jetzt für alle Dateiarten), Umbenennen, In neuem Chat verwenden, „Verwendet in“ mit Sprung in den Chat, Speicheranzeige. **Dateien bleiben, wenn ihr Chat gelöscht wird** (auch bei der Aufbewahrungsfrist; nicht bei temporären Chats). Löschen entfernt eine Datei aus allen Chats („Datei gelöscht: Name“).
- **„Aus Dateien …“** im „+“-Menü des Eingabefelds (auch im Vault-KI-Panel): Dateien aus der Bibliothek als Kontext in einen anderen Chat holen, auch für Code-Läufe. „Entfernen“ im Chat löst nur die Verwendung.
- **Ganzer Vault als Ordner-Wissen:** „Hinzufügen → Ganzer Vault …“; der Vault wird bei jeder Frage durchsucht (Volltext, mit Embeddings auch semantisch), die passenden Notizen gehen mit; geschützte Notizen nie.
- **„Dateien zeigen“ (`show_files`):** Die KI legt fest, welche Dateien aus Code-Läufen unter der Antwort stehen; Prüf- und Zwischenbilder bleiben im Arbeitsordner („N weitere Dateien im Arbeitsordner“). Ohne Auswahl ersetzt eine überschriebene Datei ihre ältere Fassung. Die KI sieht erzeugte Bilder selbst (bis zu 3, bei Modellen mit Bildverständnis).
- **Meine Apps:** eigene Kategorien (Chips und Abschnitte), Filter Alle/Karten/Mini-Apps, Sortieren (Eigene Reihenfolge, Zuletzt geändert, Name, Erstellt; gemerkt), Ziehen und Alt+↑/↓, Menü mit Bearbeiten lassen, Als HTML exportieren, Als Notiz speichern, Code anzeigen/kopieren, Duplizieren, In Kategorie verschieben; **„Bearbeiten lassen“ direkt in Meine Apps** mit Versionen („‹ Version x von y ›“, Zurücksetzen auf Original) – dieselbe Versionsanzeige auch im Chat; Vollbild-Knopf; auf dem Handy zweispaltig. Abzeichen heißt einheitlich „Karte“. „…“ an jedem Kategorie-Chip (beim Überfahren/Fokus, auf Touch immer); leere Kategorien erscheinen bei „Eigene Reihenfolge“ als Abschnitt mit Ablagefläche „Hierher ziehen“; Angeheftete stehen nur bei „Eigene Reihenfolge“ oben (je Abschnitt), nicht beim Sortieren nach Datum oder Name.
- **Mini-Seiten in der Bibliothek:** Kacheln von Word, PDF, Excel, PowerPoint, CSV, Markdown und Code zeigen die erste Seite im Kleinformat (Server-Vorschaubild WebP, beim ersten Abruf erzeugt und neben der Datei gecacht; PDF mit dem Text der ersten Seite). Ohne Vorschaubild bleibt das Typ-Symbol.
- **Speicherplatz für Dateien je Benutzer** (Administration → KI → Allgemein, `files.libraryMaxMb`, Standard 0 = unbegrenzt): Ist er voll, werden Uploads und KI-Bilder mit Hinweis abgelehnt, Dateien aus Code-Läufen nicht angehängt (die KI erfährt es). Die Bibliothek zeigt dann „1,2 GB von 2 GB“ mit Balken.
- **Ordner-Wissen folgt dem Admin-Schalter der Vault-Werkzeuge:** Ist er aus, gehen Notizen, Ordner und ganze Vaults aus dem Ordner-Wissen nicht an die KI (hochgeladene Dateien schon); der Ordner zeigt „Vom Admin abgeschaltet – Notizen gehen nicht an die KI“ und bietet nur „Datei hochladen …“ an.

**Geändert**
- Code-Läufe: höchstens 1.000.000 statt 100.000 Zeichen Code, Fehlertext mit Tipp; die Freigabe-Karte sagt, wenn der Code gekürzt dargestellt ist.

**Behoben**
- Ordner-Seite: „Chats in diesem Ordner“ stand weit unten hinter einem großen Leerraum; jetzt direkt unter dem Eingabefeld (leerer Ordner bleibt mittig).
- Dialog „Notiz oder Ordner hinzufügen“ ohne Innenabstand, Lupe am Rand; ohne Suchbegriff jetzt auch Ordner, bereits hinzugefügte ausgegraut; Anteil „<1 %“ statt „0 %“.
- Aufgeklappte Schritte mit langer Zusammenfassung machten die Zeitleiste auf dem Handy breiter als die Antwort.
- Geöffnete App in Meine Apps verdeckte „← Meine Apps“, Dialoge öffneten sich unsichtbar dahinter; „Aus Meine Apps entfernen“ ließ das Startseiten-Widget stehen; ungespeicherter Stand ging beim Versionswechsel verloren.
- Menüs (überall in der App): Ein Klick auf einen Eintrag mit Untermenü klappte das schon per Überfahren geöffnete Untermenü wieder zu – jetzt öffnet der Klick nur; Enter/→ öffnen mit Fokus im Untermenü, ← schließt es, Esc das ganze Menü. Anheften einer App in Meine Apps zählt nicht mehr als Änderung („Zuletzt geändert“).
- Dateien-Dialog: Abstand vor „Arbeitsordner“; zu viele Anhänge wurden still verworfen (jetzt Hinweis); 404 in der Konsole beim Öffnen hochgeladener Bilder.

**Sicherheit**
- S-88…S-92 (siehe [security/FINDINGS.md](security/FINDINGS.md)): `show_files` nur innerhalb des Arbeitsordners; Vorschau mit Zip-Bomben-Schutz, XML ohne DTD, HTML-Allowlist, nur für den Besitzer; Bibliothek nur eigene Dateien, Löschen überall; ganzer Vault nur bei Leserecht, geschützte Notizen nie; Apps/Kategorien nur eigene.

---

## 2.22.0 – 2026-11-05 · Ziele, Warteschlange, Unterbrechen, Geplante Aufgaben
**Migrationen** (am Ende angehängt, wiederholbar): `ai_chat_goals`, `ai_chat_queue`, `ai_schedules`, `ai_schedule_runs`; `ai_chat_goal_options`, `ai_chat_queue_held`; Index `ai_schedule_runs(user_id, started_at)`.

**Neu**
- **Nachrichten einreihen:** Während einer Antwort weiterschreiben; Enter reiht ein (einstellbar: „Sofort unterbrechen“). Die Einträge stehen als Zeilen im Eingabe-Kasten (bearbeiten, entfernen, ziehen bzw. Alt+↑/↓) und gehen nacheinander raus, sobald die Antwort fertig ist – auch wenn der Browser zu ist. Nach Stopp oder Fehler hält die Warteschlange an („Fortsetzen“).
- **Unterbrechen mit Korrektur:** „Jetzt senden“ bzw. Strg/⌘+Enter stoppt die laufende Antwort und schickt die Nachricht als Korrektur; das Modell sieht den Teiltext. Vermerk „Korrektur“, die gestoppte Antwort zeigt „Unterbrochen“. Geht mit allen Anbietern, auch mit dem Claude-Abo.
- **Ziele (`/goal`):** Das Modell arbeitet selbstständig Runde um Runde weiter, bis es das Ziel erreicht (`goal_complete`), nicht weiterkommt (`goal_blocked`) oder das Rundenbudget aufgebraucht ist. Ziel-Leiste mit Status, „Runde x von N“, Pausieren, Fortsetzen, Beenden, „+5 Runden“; Rundenzeilen im Verlauf, Kasten „Ziel erreicht“. Eingereihte Nachrichten gehen vor. Stopp pausiert das Ziel.
- **Geplante Aufgaben** (KI-Modus, Seitenleiste unter „Meine Apps“): Aufträge, die die KI ohne dich ausführt – zu Zeiten (einmalig, täglich, wöchentlich, alle N Minuten; mit Zeitzone und Sommerzeit), wenn Notizen in einem Ordner bzw. mit einem Tag neu sind, sich ändern oder gelöscht werden (mit Wartezeit), oder wenn eine Aufgabe mit Datum fällig wird. Editor mit Modell/Preset, Ordner, neuem oder festem Chat, Runden und **vorab erlaubten Werkzeugen**; Laufverlauf mit „Chat öffnen“. Ruft ein Lauf ein nicht erlaubtes Werkzeug auf, wird es abgelehnt und die Aufgabe „braucht dich“ (gelber Zähler); „Für diese Aufgabe erlauben“ rüstet nach.
- **Die KI legt selbst Aufgaben an** (`schedule_task`, immer mit Freigabe-Karte; ohne erlaubte Werkzeuge – erlauben kann nur der Nutzer), dazu `list_scheduled_tasks` und `cancel_scheduled_task`.
- **Einstellungen:** Ask AI → Antworten: „Enter während einer Antwort“, „Ziele: höchstens Runden“. **Administration → KI → Geplante Aufgaben:** Ziele und Aufgaben an/aus, höchstens Runden, Aufgaben je Nutzer, Läufe je Stunde.

**Sicherheit**
- S-81…S-87 (siehe [security/FINDINGS.md](security/FINDINGS.md)): unbeaufsichtigte Läufe nur mit vorab erlaubten Werkzeugen, Notizinhalte aus Ereignissen nur als markierte Daten, keine Rechteausweitung (Rechte werden vor jeder Runde neu geprüft), Schleifenschutz für eigene Schreibvorgänge (auch Link-Umschreibungen), keine Selbstvermehrung, Limits; ein Chat hat nie zwei Antworten gleichzeitig (Senden bei laufender Antwort: 409 `chat_busy`, die Oberfläche reiht dann ein).

**Behoben**
- Ein Entwurf verlor sein Zitat beim Chatwechsel.

## 2.21.0 – 2026-11-04 · Index, Gedächtnis mit Kategorien, Presets
**Migrationen** (am Ende angehängt, wiederholbar): `ai_memory_places`, `ai_preset_extras`, `ai_chat_presets`.

**Neu**
- **Index-Ansicht:** Ein Ribbon-Knopf unter dem Graph öffnet den Tab „Index“, die Gliederung des ganzen Vaults in der Reihenfolge des Dateibaums. Nummerierung und Überschriften lassen sich zuschalten (lazy), dazu Filter mit Hervorhebung und Tastatur. Der Zustand bleibt pro Vault erhalten, Befehl „Index öffnen“.
- **Zitat aus einer KI-Antwort:** Text markieren, „Fragen“. Das Zitat steht über dem Eingabefeld, geht als `quote` mit und steht über der gesendeten Frage; das Modell bekommt es als `<zitat>`-Block.
- **KI-Ordner verschieben:** ziehen am Griff, im Kontextmenü „Nach oben/unten“ oder mit Alt+↑/↓. Die Reihenfolge wird auf dem Server gespeichert (`PUT /ai/folders/order`).
- **Gedächtnis in Kategorien:**
  - Antwortstil, Person, Arbeit & Projekte, Vorlieben, Sonstiges, jeweils mit freiem Thema.
  - Beim Lernen ordnet die KI ein und ersetzt veraltete Fakten, statt Dubletten anzulegen.
  - „Einsortieren“ (`POST /ai/memories/sort`) ordnet vorhandene Einträge ein und führt Doppelte zusammen.
  - In den Einstellungen sind die Einträge gruppiert und lassen sich verschieben; unter der Antwort steht „Person › Name“.
  - Im Prompt steht das Gedächtnis gruppiert, der Antwortstil zuerst.
- **Kontext-Ring mit echten Werten:**
  - Je Antwort wird `extra.usage` gespeichert: Kontext des letzten Aufrufs, Cache, Werkzeugrunden und Overhead.
  - Der Ring addiert, was die Schätzung übersieht (Werkzeuge, Anbieter-Prompt der Claude-CLI, Wissen), als eigenen Teil.
  - Das „i“ einer Antwort zeigt Kontext, Cache, Ausgabe, Werkzeugrunden und Eingabe über alle Aufrufe getrennt.
- **Chat-Einstellungen neu:**
  - Reiter Allgemein, Parameter und Werkzeuge & Freigaben.
  - Modell, Nachdenken, Gründlichkeit und Websuche wie bei den Ordnern.
  - Temperatur und Top P als Schieberegler mit „Standard“.
  - Oben eine Preset-Leiste mit „geändert“ und „Aktualisieren“.
- **Presets:**
  - Menü mit Symbol, Kurzbeschreibung, Haken am aktiven Preset, Stift und Stern für den Standard; dazu „Kein Preset“.
  - „Presets verwalten“ in zwei Spalten: umbenennen, Symbol, Beschreibung, Modell, Nachdenken, Gründlichkeit, Websuche, Prompt und Parameter nachträglich ändern; sortieren (ziehen oder Alt+↑/↓), duplizieren, mit aktuellem Chat überschreiben, löschen mit Rückgängig.
  - Ein Standard-Preset gilt für neue Chats, jeder Chat merkt sich sein Preset (`presetId`).

**Behoben**
- Karten (Leaflet) im KI-Modus, in Notizen und in „Meine Apps“ lagen über Dialogen und Menüs, z. B. über „Chat löschen“.
- Die hängende Einrückung in Listen war zu weit und sprang erst beim Klick richtig; beim Ausklappen der Seitenleiste ruckelte der Text. Ursache war eine Messung, die alte und neue Polsterung addierte.
- Das Regler-Symbol an einem KI-Ordner erschien auch ohne Voreinstellung: Ein aus- und wieder ausgeschalteter Vault-Wissen-Schalter blieb gespeichert. Das Symbol nennt jetzt die Voreinstellungen und öffnet sie.
- Ein Preset zu ändern (z. B. nur umbenennen) setzte die übrigen Felder auf ihren Standard zurück (`aiPresetSchema.partial()` füllte die Vorgaben ein).

**Tests:** Unit 3155 in 285 Dateien (neu `ai-2210.test.ts`, `index-view-2210.test.ts`). E2E 477, neu `pack2210-index` (4) und `pack2210-ai` (5). Gesamtlauf: 472 grün; die 2 Fehlschläge (`pack2183-a` Q-188, `pack2200-edit` HTML-Export) sind einzeln grün, Wackler unter Last.

**Nebenbei behoben:** Ein Karussell sprang beim Pfeil direkt nach einem Klick eine Seite zu kurz: Scroll-Ereignisse des weichen Scrollens setzten die Seite zurück.

### Nachgezogen (Optik-Prüfung vor dem Release)
- Chat-Einstellungen ohne große leere Fläche; „Gespeichert“ verschiebt in keinem Dialog mehr etwas (steht über dem Feld bzw. in der Zeile des Namens, auf dem Handy daneben).
- Zitat-Knopf auf Touch-Geräten unter der Markierung, damit er nicht unter dem Kopieren-Menü des Systems liegt.
- Reihenfolge in Chat-Einstellungen wie in Ordner-Einstellungen und Preset-Editor: Modell, Nachdenken, Gründlichkeit, Websuche, dann System-Prompt.
- Handy: Preset-Menü bleibt im Bildschirm, Reiter der Chat-Einstellungen blenden am Rand aus statt abzuschneiden, zugeklappte Seitenleisten sind nicht mehr per Tab erreichbar.
- Preset-Editor: Abstände der Überschriften wie in den anderen KI-Dialogen.
- Alle Schieberegler, Häkchen und Optionsfelder in der Akzentfarbe (einige waren browser-blau).
- Gedächtnis auf dem Handy: Das Eingabefeld für neue Einträge hat eine eigene Zeile statt gequetscht neben der Kategorie zu stehen.

## 2.20.0 – 2026-11-04 · Interaktive Ansichten („Intelligent UI“) (Branch `feature-2.20`.md.20-vorschau.html)
**Migration** (am Ende angehängt): Tabellen `ai_apps`, `ai_app_consent`. Sicherheit: S-72 bis S-80.

**Neu**
- **Interaktive Ansichten im KI-Modus:** Das Modell setzt Rechner, Diagramme (Linie, Fläche, Balken, Kreis, Punkte), Tabellen, Formulare, Checklisten, Karten und Mermaid als Karte in die Antwort (` ```vault-ui `, JSON). Werte rechnen sofort im Browser neu (eigene Formelsprache ohne `eval`), der Stand bleibt nach dem Neuladen. „Senden“ schickt die Eingaben als Chip an die KI. Fehlerhafte Blöcke erklären den Fehler und bieten „Reparieren lassen“.
- **Mini-Apps:** Spiele, Simulationen, Lernkarten als HTML/JS (` ```vault-app `) in einer Sandbox ohne Netz und ohne Zugriff auf die App (`/api/v1/ai/app-sandbox`); `vault.send` (nur nach einem Klick) und `vault.state`.
- **Rückfrage `ask_user`:** Die KI fragt mit einem kurzen Formular nach und macht mit der Antwort weiter (nur neben anderen Werkzeugen, nicht im Sprachgespräch).
- **Schalter:** „Interaktive Ansichten“ und „Mini-Apps mit Code“ im Werkzeug-Menü, in den Einstellungen und im Admin (Standard an; vom Admin abgeschaltet beim Nutzer unsichtbar). Kleine Kontextfenster bekommen eine knappe Anleitung.
- **Bearbeiten lassen:** gezielter Änderungswunsch je Ansicht, Versionen v1, v2 … umschaltbar, Werte gleich benannter Eingaben bleiben.
- **Als HTML exportieren:** eine Datei, die ohne Server läuft (Karten interaktiv, Mini-Apps in einem Sandbox-Rahmen).
- **Blöcke in Notizen:** Ansichten rendern im Live-Preview und in der Leseansicht; ihr Stand wird als `"state"` in den Block zurückgeschrieben (Yjs, nicht im Rückgängig-Verlauf). Mini-Apps in Notizen starten erst auf Klick. „Als Notiz speichern“ legt `KI/<Titel>.md` an.
- **Daten aus dem Vault:** Ansichten und Mini-Apps lesen Base-Ansichten und Suchen mit den Rechten des Betrachters (`"data"`, Route `POST /ai/ui-data`); geschützte Notizen nie, auch entsperrt nicht.
- **Galerie „Meine Apps“:** angeheftete Ansichten und Mini-Apps mit eigenem Stand, Umbenennen, Anheften, Startseiten-Widget „KI-App“.
- **Live-Modus:** Karten der Antwort im Live-Blatt; Blöcke werden nie vorgelesen; geänderte Werte gehen still mit der nächsten Frage mit.
- Mermaid-Diagramme erscheinen jetzt auch im Chat.
- **Bild- und Lern-Bausteine:** `image` (nur Bilder aus Vault, Chat oder eingebettet, nie fremde Adressen), `quiz` mit Auswertung und Erklärungen, `flashcard` (Lernkarten mit „Gewusst“/„Noch nicht“), `timer` (Countdown, Stoppuhr, Pomodoro; läuft nach dem Neuladen weiter), bearbeitbare `list` (auch mit Spalten) und `carousel` – auch im HTML-Export.
- **Werte der Karten gehen still mit der nächsten Frage mit** (ohne Chip): „und bei 7 %?“ bezieht sich auf die eingestellten Regler. **Karten als PNG oder SVG speichern**, „Bild kopieren“. Diagramme und Karten haben eine **Textfassung für Screenreader** (auch im HTML-Export).
- **MCP Apps:** Werkzeuge von MCP-Servern zeigen ihre eigene Oberfläche als interaktive Karte im Chat (Spezifikation 2026-01-26) – abgeschottet ohne Netz, Netz-Domains nur über eine Admin-Allowlist, Werkzeugaufrufe aus der App nur mit Freigabe.
- **Straßenrouten auf Karten:** Mit einem OSRM-Server in den KI-Einstellungen folgen Strecken den Straßen, mit Länge und Fahrzeit; sonst Luftlinie (`"line"` erzwingt sie, z. B. für Flüge).
- **Mini-Apps können die KI fragen (`vault.ai.ask`):** Stufen schnell/standard/stark, Antwort als Text oder geprüftes JSON, Zustimmung je App mit Protokoll unter der Karte, Grenzen 10/min und 200/Tag, Vault-Daten nur deklariert; Schalter für Admin und Nutzer, Statistik-Art „KI-Fragen von Mini-Apps“.
- **Kontext-Ring für Ollama und OpenAI-kompatible Server** (vLLM, LM Studio, OpenRouter, Groq): zeigt ohne eingestellte Kontextlänge das wirklich genutzte Fenster (Ollama: Modelfile-`num_ctx` bzw. geladenes Modell). Claude-Modelle mit eigenem 1M-Fenster starten mit 1 000 000 statt 200 000.
- **Claude-Abo:** ältere Modelle (z. B. `claude-opus-4-6`) und `[1m]`-Varianten lassen sich über „Modell hinzufügen“ anlegen (ID geprüft, kann keine CLI-Option sein).

- **Graph-Ansicht neu (wie Obsidian):** öffnet als Tab statt Dialog, Werkzeuge oben links (Global/Lokal mit Tiefe, Zoom, Einpassen, Zeitraffer), schwebende Einstellungskarte mit Filter (`path:`, `file:`, `tag:`, Ausschließen), Gruppen mit Farben, Darstellung und Kräften, Legende, Hover-Karte, Kontextmenü, Tastatursteuerung, als Bild speichern; Anhänge und nicht existierende Notizen als Knoten; schnell auch bei 5 000 Knoten. Der lokale Graph in der rechten Seitenleiste entfällt (Befehl „Lokalen Graph öffnen“).

**Leistung:** Die Graph-Ansicht lädt erst beim Öffnen (Start-Bundle nur +36 kB gegenüber vor den Erweiterungen); gemessen mit (Tippen in langen Listen ohne Mehrkosten, Graph mit 1500 Notizen 60 fps).

**Behoben nach der Prüfung mit echten Modellen:** Listen mit `items: "=var"` (Haiku) laufen; Mini-App-Fragen der Stufe „schnell“/„stark“ fallen auf das Standardmodell zurück, wenn deren Modell nicht antwortet (z. B. lokales Aufgabenmodell offline); Karten in Notizen laden die KI-Einstellungen für Straßenrouten selbst nach.

**Tests:** Unit 3135 in 283 Dateien, E2E 468 (Gesamtlauf 466 grün, ein bekannter Wackler `pack2100` einzeln grün).

**Behoben (Feedback-Runde vom Testserver)**
- **Editor:** Umbrochene Listenpunkte laufen unter ihrem Text weiter statt am linken Rand (hängende Einrückung wie in Obsidian, auch mit Tabs, Checkbox und Nummer).
- **Mini-Apps:** `localStorage`, `alert` und Spiele funktionieren in der Sandbox und nehmen dem Chat weder Fokus noch Scrollen weg; lange Apps bis 1200 px hoch; ```html-Seiten lassen sich per Knopf als Mini-App öffnen.
- **Karte mit Strecke:** Linie zwischen den Stopps und nummerierte Marker. **Diagramme** mit echter Zahlenachse, deutschen Zahlen und sichtbaren doppelten Reihen. Schmale Karten mit einspaltigem Raster.
- **Sicherheit:** Beschriftungen auf Karten wurden als HTML gesetzt (S-76).
- **Ansichten verzeihen typische Modellfehler:** Formeln in Beschriftungen und Einheiten, JavaScript-Schreibweisen (`toFixed`, `map`, `find`, `Math.`, `state.`), Konstanten in `computed`, ausblendbare Tabellenzeilen, Codeblock-Ende am Zeilenende. Neues Format `ratio` (Anteil als Prozent), Karte als Route (`route: true`). Prompt präzisiert (Mini-Apps nie als ```html, kein localStorage/alert, `vault.state.get()` synchron).
- **Schreibvorschläge:** keine an den Text geklebten Wörter mehr, keine Wiederholungen, höchstens ein Satz, keine neuen Listenpunkte; lokale Ollama-Modelle setzen den Text direkt fort (rohe Vervollständigung, schneller und natürlicher, qwen3.8 liefert wieder Vorschläge); Claude-Modelle halten das Format zuverlässig (englischer Prompt, Anfang vorgegeben).
- Karten in Ansichten **und Bases-Karten mit Vektorstil** blieben weiß: MapLibre 6 fand seinen Worker nicht.
- Regler in einer Zeile wurden auf fast null Breite gequetscht (Klicks landeten am Minimum); bei wenig Platz stehen Beschriftung und Wert jetzt über dem Regler.
- „Größer“ ist echtes Vollbild für Ansichten und Mini-Apps (Escape beendet).
- Das Drei-Punkte-Menü einer Karte öffnet rechtsbündig unter dem Knopf, ohne Springen.
- Anheften in „Meine Apps“ ist umschaltbar („Aus „Meine Apps“ entfernen“), derselbe Block wird nie doppelt angeheftet.
- Mini-Apps ohne `<title>` heißen nach dem Chat statt „Mini-App“; der Prompt verlangt einen Titel.

## 2.19.1 – 2026-10-30 · Bugfixes aus der Tester-Runde 2.19 (Branch `bugfix-2.19.1`.19.1.md)
**Migration** (am Ende angehängt): Tabelle `ai_review_created`. Geprüft: zwei Tester im Browser (T6-A Obsidian-Funktionen, T6-B KI K1–K12; 1280/375 px, hell/dunkel, de/en), 14 Befunde B-1…B-14 und Leistungspaket P7 je mit Umsetzer + unabhängigem Prüfer (R1–R3, 2–3 Runden); Tests siehe unten.

**Behoben**
- **Werkzeuge:** Mehr parallele Aufrufe als die Grenze je Runde beendeten die Arbeit des Modells, obwohl noch Runden frei waren. Es wiederholt sie jetzt im nächsten Schritt, auch die vierte Suche im Zug; „Weiter“ erscheint auch, wenn die letzte Runde bei Claude Code voll ist (B-21; dass das die Meldung des Nutzers auslöste, ist eine begründete Annahme, am echten Konto nicht nachgestellt).
- **Kontext-Ring:** Erscheint auch ohne eingestellte Kontextlänge für Claude-Modelle: mit dem vom Modell gemeldeten Fenster, bis dahin geschätzt (200 000, mit `[1m]` 1 000 000). Das Kürzen beim Senden ist unverändert (B-22). Bei 0–4 % kräftiger sichtbar (V-2).
- **Schreibvorschläge:**
  - Eigene Unterseite unter Einstellungen → Ask AI (B-17).
  - Der Admin kann jedes aktivierte Chat-Modell wählen, auch Cloud und Abo. Vorschläge gibt es nur für Nutzer, die das Modell verwenden dürfen; ein Claude-Abo nur für seinen Besitzer (B-19).
  - **Zustimmung:** Bei nicht-lokalen Modellen reicht der Schalter nicht. Jeder Nutzer stimmt dem genannten Empfänger zu, kann das zurücknehmen, und ein anderes Modell oder eine andere Verbindung fragt erneut. Ohne Zustimmung geht nichts an den Dienst, auch nicht bei schon eingeschaltetem Schalter.
  - **Abo-Warnung:** Bei Abo-Modellen nennen die Einstellungen den automatischen Aufruf je Tipp-Pause und den Verbrauch des Kontingents; der Admin prüft die Nutzungsbedingungen des Anbieters selbst.
  - **Rate:** Nicht-lokale Modelle höchstens 10 Vorschläge je Minute und Benutzer. Der Lauf endet nach der ersten Zeile.
  - Der Vorschlag antwortet nicht mehr wie ein Chat, sondern setzt den Text fort; Fehlermeldungen des Dienstes erscheinen nie als Vorschlag (B-18).
- **Tagesrückblick:** „In Tagesnotiz“ meldet bei mehr als 200 geänderten Notizen nicht mehr fälschlich „seitdem geändert“ (B-23).
- **Lesezeichen:** Die Reiterzeile fehlt, solange der Vault keine Lesezeichen hat (B-15).
- **Ask AI:** Der Knopf „Vault-Wissen“ wandert als Schalter „Vor jeder Antwort suchen“ ins Werkzeug-Menü, direkt unter „Notizen der Vaults“ (B-16). Der Modellname wird auf dem Handy nicht mehr links abgeschnitten, der Pfeil bleibt sichtbar (V-1).
- **Rechtes Panel:** Text neben den Reitern rechtsbündig (B-20).
- **Administration → KI:** „Ähnliche Notizen“ und „Schreibvorschläge“ sind getrennte Reiter (B-24).
- **Überläufe in Dialogen:** Rollenauswahl überdeckte Namen und „Entfernen“ ragte heraus in Gruppen, Einladungen und den Vault-Einstellungen (Mitglieder, Gruppen); lange Wörter machten Startseite und Gruppen seitlich scrollbar; die Modelltabelle sprengte am Handy die Seite (B-25…B-28).
- **Tagesrückblick (K6):** Ein zweites „In Tagesnotiz“ löschte Text, der unter dem Abschnitt stand (Altbestand aus 2.19.0; über den Versionsverlauf wiederherstellbar). Der Rückblick fasste außerdem seine eigene Einfügung als Änderung zusammen. Der Abschnitt endet jetzt an seinem eigenen Format; CRLF-Notizen und Überschriften in Codeblöcken werden richtig behandelt.
- **Ähnliche Notizen (K4):** „Verlinken“ setzte den Link in einer frisch geöffneten Notiz vor die Überschrift („[[Team]] # Ziele“). Jetzt am Notizende, wenn keine Schreibmarke gesetzt ist oder sie im Frontmatter bzw. in einer Zeilenmarkierung (`#`, `- [ ]`, `>`) steht; mitten im Wort hinter das Wort; eine Markierung wird nie ersetzt. Verlinkte Notiz verschwindet sofort, Treffer ohne echte Ähnlichkeit (≤ 0,05) werden nicht gezeigt.
- **Lokaler Graph und Backlinks** aktualisieren sich live, wenn eine andere Notiz einen Link bekommt (vorher erst beim Notizwechsel); Zähler „Verbindungen“ zählt wie gezeichnet.
- **Link-Vorschläge:** Enter übernimmt einen sichtbaren Vorschlag zuverlässig (vorher gelegentlich Zeilenumbruch); nach einer Tag-Liste geht kein Enter verloren.
- **Aufgabenübersicht:** Nach dem Abhaken zeigt ein Filterwechsel nicht mehr kurz den alten Stand.
- **Ask AI:** Schnelles Weitertippen nach der `@`-Auswahl verwürfelt den Text nicht mehr (K1); Kontext-Ring bei gekürztem Verlauf voll statt „0 %“, kein Spinner-Look bei kleinen Werten (K7); Suchbegriffe und Ausschnitte mit Anführungszeichen der Sprache und in Originalschreibweise (K2/K4); Import-Ordner wird in beiden Sprachen wiedererkannt (K10); „Tagesrückblick“ nur mit Ask AI im Startseiten-Menü.
- **Live-Preview:** Einbettung in der Fortsetzungszeile eines Listenpunkts eingerückt; `[[Ziel#Abschnitt]]` als „Ziel > Abschnitt“ wie in der Leseansicht; Einklapp-Knopf von Callouts mit lesbarem Namen für Screenreader.
- **Rechtes Panel:** Kopfzeile „Unverlinkte Erwähnungen“ wieder einzeilig, „Alle verlinken“ in eigener Zeile (ab zwei Fundstellen).

**Leistung**
- Leseansicht und Export langer Notizen etwa 3,3–3,5× schneller (0,89 MB / 20 000 Blöcke), Ergebnis byte-gleich. Grenze: ein einzelner riesiger Absatz bleibt langsam.

**Tests:** Unit 2883 in 259 Dateien (2 übersprungen), E2E 423/423 im Gesamtlauf. Am echten Claude-Konto nicht geprüft: B-21 (begründete Annahme zur Ursache), B-18 und Schreibvorschläge über das Abo nur gegen Mock und Fake-CLI.

## 2.19.0 – 2026-10-29 · Funktionsstufe (Branch `feature-2.19`.19.md.19-vorschau.html)
**Migrationen** (am Ende angehängt): `note_tasks`, `ai_feedback`, `ai_folder_knowledge`, Bereinigung kopierter Ordner-Anweisungen, `ai_chat_tags`/`ai_chat_imports`, `ai_daily_reviews`, `ai_embed_notes`/`ai_embed_chunks`. **`INDEX_FORMAT` 2:** Beim ersten Start nach dem Update wird jeder Vault einmal neu indexiert (Aufgaben). Geprüft: je Paket Umsetzer + unabhängiger Prüfer (2–4 Runden, Befunde mit Rot-Nachweis behoben); `npm run typecheck`; Unit 2511 in 240 Dateien grün; E2E 387 in 50 Dateien – Gesamtlauf 1 mit 11 Fehlschlägen (Selektoren durch neue Reiter/Einbettungen mehrdeutig, gewollte Änderungen, ein echter Fehler: Werkzeug-Popover im schmalen KI-Panel abgeschnitten → `useFitInView` beachtet abschneidende Vorfahren, Chip „Vault-Wissen“ schmal als Symbol), Gesamtlauf 2: 383 grün, 1 bekannter Wackler (`fixes111` „Neue Base“) einzeln 6/6 grün. Eine Tester-Runde im Browser für die neuen Funktionen steht noch aus (siehe Übergabe).

**Obsidian-Funktionen**
- **Seitenvorschau** beim Überfahren von Links (Leseansicht direkt, Editor mit Strg/⌘, Handy langes Tippen → Blatt); Abschnitt/Block/Bild, geschützte Notizen nur als Hinweis; abschaltbar.
- **Einbettungen im Live-Preview:** `![[Notiz]]`, `#Überschrift`, `#^block` als gerenderte Notiz (Tiefe 3, Zyklen erkannt, gesperrt → Hinweis), auch in Listenpunkten; PDF, Audio und Video eingebettet (Live-Preview und Leseansicht).
- **Mathe (KaTeX) und Mermaid-Diagramme** in Leseansicht, Live-Preview und Einbettungen; Formeln auch im Export (Mermaid dort als Code-Block). Grenzen gegen präparierte Riesenformeln und Makros.
- **Link-Vorschläge:** `[[Ziel#` Überschriften, `[[Ziel^` Blöcke (vergibt `^id` wie Obsidian), `[[#` in der eigenen Notiz, Aliase; Links in Eigenschaften anklickbar.
- **Rechtes Panel mit Reitern:** lokaler Graph (Tiefe 1–3), ähnliche Notizen; **unverlinkte Erwähnungen** unter den Backlinks mit „Verlinken“.
- **Aufgabenübersicht** als eigener Tab (alle `- [ ]` im Vault, Filter, nach Notiz/Fälligkeit, Abhaken).
- **Lesezeichen** (`.obsidian/bookmarks.json`, mit Obsidian kompatibel) als Reiter in der linken Seitenleiste, `⇧⌘D`.
- **Dateibaum:** Mehrfachauswahl (Alt/Opt-Klick, Shift-Bereich) mit Verschieben/Löschen/Kopieren, persönliche Sortierung, „Zufällige Notiz“; **Tabs** ziehen und anheften.
- Callouts im Live-Preview einklappen, `%%Kommentare%%` ausgeblendet, Referenzlinks klickbar (Q-165), Fußnoten springen wieder (doppelter ID-Präfix, schon 2.18.3).

**KI (Ask AI)**
- **Notizen als Kontext** per `@`/`[[` oder Ziehen aus dem Dateibaum; **Vault-Wissen** sucht vor der Antwort in deinen Notizen und zitiert sie anklickbar; **Ordner als Projekte** mit festem Wissen und live geltenden Anweisungen.
- **Ähnliche Notizen** über Embeddings (Ollama u. a., Standard aus); **Schreibvorschläge** (Ghost-Text) im Editor nur mit lokalem Modell (Standard aus).
- **Tags und Titel vorschlagen**, **Vorlesen** mit den Stimmen des Live-Modus, **Tagesrückblick** als Startseiten-Widget (auch in die Tagesnotiz).
- **Kontext-Ring** am Eingabefeld, **Daumen** mit Gründen (Statistik je Modell), **Modelle vergleichen** (zwei Antworten nebeneinander).
- **ChatGPT-/Claude-Export importieren**, **Chat-Tags** mit Filter und `tag:`-Suche.
- Geschützte Notizen gehen nie an ein Modell; Notizinhalte gelten als Daten, nicht als Anweisungen (S-71).

**Leistung und Robustheit**
- Umbenennen eines Ziels mit 150 000 Links 19,5 s → 2,7 s (Yjs unter frischer Client-ID), `extractMetadata` 2–3× schneller, Link-Resolver nur noch bei geänderten Pfaden neu (lokaler Graph nach Speichern 1 ms statt bis 0,5 s), Dateibaum mit großer Auswahl schnell.
- Suche: `Garten -c#` schließt nur wörtlich „c#“ aus (Q-200), Hinweis wenn eine Suche gekürzt wurde. Hinweis auf Dateien mit ungültigen Namen (Q-205) in den Vault-Einstellungen. Versionsverlauf bei 320 px (Q-209).

**Sicherheit** (Register [security/FINDINGS.md](security/FINDINGS.md))
- **S-69:** PDFs wurden in Chrome nie angezeigt (Sandbox-Attribut sperrt den PDF-Betrachter) – jetzt Isolation über die Antwort der `raw`-Route; Rahmen nur für echte PDFs (kein Drive-by-Download).
- **S-70:** KaTeX/Mermaid-Render-Pfad, Grenzen gegen DoS durch Riesenformeln und Makros.
- **S-71:** KI-Funktionen: kein Zähler-Orakel für geschützte Notizen, Prompt-Injection-Kennzeichnung, Import-Grenzen (Zip-Bomben, Speicherverstärkung).
- ReDoS in der Aufgaben-Erkennung vor der Auslieferung gefunden und behoben.

## 2.18.3 – 2026-10-23 · Bugfixes (Branch `bugfix-2.18.3`.18.2.md, Abschnitt „Suchrunde 4“)
**Migration 27** (`note_stamps`: merkt sich je Notiz Größe und Änderungszeit, damit ein Neustart nur Geändertes neu indexiert; beim ersten Start nach dem Update wird jeder Vault einmal neu indexiert). Befunde Q-167…Q-210 aus Suchrunde 4 (Sucher für Leistung großer Vaults, Design/Mobil, Obsidian-Kompatibilität der Links), je Paket umgesetzt, unabhängig geprüft und im Browser getestet. Geprüft: `npm run typecheck`, Unit 1963 in 198 Dateien grün; E2E 379 in 49 Dateien in zwei Gesamtläufen (1: eine durch Q-175 veraltete Erwartung angepasst, ein Last-Wackler; 2: ein Last-Wackler beim KI-Streaming) – betroffene Specs einzeln je 3× grün; je Paket unabhängige Prüfer (Text-Diff in fünf Runden mit Merge-Fuzz gegen 2.18.2), zwei Tester im Browser (1280/375/320 px, hell/dunkel, de/en), neue Specs `pack2183-a`/`pack2183-b` je 3× grün.

**Nach dem Update:** Beim ersten Start läuft Migration 27 und jeder Vault wird einmal neu indexiert. Offene Browser-Tabs neu laden.

**Entscheidungen des Nutzers (nach.18.3-vorschau.html)**
- **Einstellungen (Q-167):** „Speicherort für neue Notizen/Anhänge“ und „Statusleiste“ als Umschalter mit Kurztexten, lange Fassung als Tooltip.
- **Datum (Q-168):** `MMM`/`ddd` auf Deutsch mit Punkt wie Obsidian („Do.“, „Okt.“); Tagesnotizen in der alten Schreibweise werden weiter gefunden (Heute öffnet die bestehende, vor/zurück über beide); Ordnerteile bleiben ohne Punkt.
- **Einfügen (Q-169):** Schalter „Eingefügtes HTML in Markdown umwandeln“ (Editor-Einstellungen); Strg/Cmd+Shift+V bleibt reiner Text.
- **App-Kurzbefehle (Q-170):** „Heutige Notiz“ und „Neue Notiz“ im zuletzt geöffneten Vault (installierte Web-App).

**Obsidian-Kompatibilität der Links**
- **Umbenennen machte das Frontmatter verlinkender Notizen ungültig (Q-171, hoch):** Namen mit `'` oder `[ ]` zerstörten das YAML – alle Eigenschaften und Tags gingen verloren. Links im Frontmatter werden jetzt YAML-gerecht geschrieben, Markdown-Links mitten in Eigenschaftstexten zählen und werden nachgezogen (Q-176, Q-202).
- Markdown-Links mit `& + , ; = @ $` im Namen funktionieren in Obsidian (Q-172); Umbenennen auf einen anderswo vorhandenen Namen biegt fremde Kurzlinks nicht mehr um (Q-173); Links in `%%Kommentaren%%` werden nachgezogen und zählen (Q-175); Überschriften `Teil 1.2`/`Teil 12` werden unterschieden (Q-177); Inhaltsverzeichnis mit `#` in Überschriften (Q-178); `![300](x.png)` skaliert wie Obsidian (Q-179); Links mit `./` und `/` sind klickbar und zählen.
- Ordner nur in der Schreibweise umbenennen (macOS/Windows) hinterlässt keine Geister mehr (Q-174).

**Leistung großer Vaults und Notizen**
- Suche mit `path:`/`file:`/`-wort` blockierte den Server bis 74 s (Q-192, jetzt ms); Wiederherstellen aus dem Papierkorb (Q-193), Ordner verschieben (Q-194).
- **Text-Abgleich (Q-195, hoch):** Viele geänderte Zeilen in großen Notizen hängten den Server minutenlang (5 MB > 5 min, Merge einer 4,4-MB-Notiz 608 s) – jetzt eigener Diff mit Arbeitsbudget (0,03–0,6 s auch bei gezielt bösartigen Eingaben); der Drei-Wege-Merge bleibt mindestens so genau wie in 2.18.2.
- **Datei-Watcher (Q-196, hoch):** Ab ~10 000 Dateien nahm der Server auf macOS keine Verbindungen mehr an – jetzt ein Watcher je Vault (macOS/Windows), bei Erschöpfung abgeschaltet mit Warnung. Dateizugriffe auf Dateisystemen ohne Groß/Klein deutlich schneller (Q-197).
- **Neustart (Q-198):** indexiert nur Geändertes (Migration 27), Erstaufbau in Stapeln ohne Blockade; Umbenennen während des Aufbaus zieht alle Links nach (Q-201).
- **Große Notizen (Q-199, Q-206, Q-207):** Tippen in einer 4-MB-Notiz 15–40 ms statt bis 1,3 s je Taste; Indexieren gedrosselt und in Schritten; Server-Pausen beim gemeinsamen Bearbeiten von bis 12 s auf < 0,7 s (bei einer externen Änderung von 20 000 Zeilen bleiben 1,5–2,7 s); eigene Speichervorgänge erscheinen nicht mehr als „Externe Änderung“.
- **Dateien mit in der App ungültigen Namen (Q-205):** `A: Termin.md` von außen ließ Baum und globale Suche nach jedem Neustart scheitern – solche Dateien fehlen jetzt im Baum (bleiben auf der Platte, das Serverlog nennt sie).

**Oberfläche**
- „Nicht gespeichert“ im Notizkopf statt verdrängtem Namen, ein Hinweis statt drei (Q-180, Q-189); Vault-Name im Baum-Kopf lesbar, Tooltip mit vollem Namen (Q-181, Q-208); Hinweise höchstens drei (Handy zwei), „Rückgängig“-Hinweise warten (Q-188); Papierkorb und Versionsverlauf am Handy als Liste/Detail 1:1 mit Pfeiltasten (Q-187, Q-209); englische Texte bei Suche, Versionen, Großansicht (Q-182, Q-183, Q-190); roter Rahmen bei ungültigem Namen (Q-184); Kontrast (Q-186); Eigenschafts-Chips mit langem Wert (Q-203); langes Drücken auf dem Handy öffnet das Menü ohne Klick darunter (Q-204); Wortzählung ohne Bildgrößen (Q-191, Q-210).

**Bewusst offen:** Q-200 (`-c#` schließt zu viel aus), Q-40 b (Notiz aus einem einzigen sehr langen Absatz), Hinweis in der Oberfläche auf ausgelassene ungültige Dateinamen (2.19).

## 2.18.2 – 2026-10-21 · Bugfixes (Branch `bugfix-2.18.2`.18.2.md)
Keine Migration. Fünf Aufträge des Nutzers (A-1…A-5) und über 150 Befunde aus drei Suchrunden (Q-1…Q-154), je Paket umgesetzt, unabhängig geprüft und im Browser getestet. Geprüft: `npm run check` (Unit 1753 in 168 Dateien; E2E 345 in 47 Dateien, drei Gesamtläufe – dabei sechs veraltete Erwartungen an gewollte Änderungen angepasst, ein echter Fehler beim Umschalten Quelltext/Live-Preview und die verdeckte Ziehleiste der Chatliste behoben, Wackler einzeln wiederholt und grün); je Paket Prüfer und Tester im Browser (1280/375 px, hell/dunkel).

**Aufträge**
- **Bilder als interner Link (A-1):** Importierte und abgelegte Bilder landen im Link-Format des Vaults (Wikilink oder Markdown, kürzester/relativer/absoluter Pfad), auch beim Ziehen aus dem Dateibaum.
- **Bilder per Ziehen skalieren (A-2):** Griff am Bild im Live-Preview, ein Undo-Schritt, Breite wie Obsidian `![[bild.png|300]]` bzw. `![alt|300](bild.png)`; Doppelklick auf den Griff setzt zurück, Pfeiltasten am fokussierten Bild.
- **Doppelklick im Dateibaum benennt um (A-3),** F2 auch für die geöffnete Datei.
- **Strg/Cmd+V (A-4):** Bilder, Dateien und HTML aus der Zwischenablage direkt in Notiz oder Dateibaum („Eingefügtes Bild 2026-10-21 14.03.12.png“), Strg/Cmd+Shift+V als reiner Text; Kopieren/Einfügen von Einträgen im Dateibaum.
- **Zeiten im KI-Chat (A-5):** Uhrzeit an jeder Nachricht, Trenner „Heute/Gestern/Datum“, in Sprache und Zeitzone der Einstellungen.

**Neu bzw. deutlich besser**
- Papierkorb mit „Gelöschte Dateien wiederherstellen“ und „Rückgängig“ nach dem Löschen; Schreibschutz kommt mit zurück, lesegeschützte Teile bleiben versiegelt.
- Bild-Großansicht und Bild-Kontextmenü (Link kopieren, Bild kopieren, Herunterladen); Backlinks mit Fundstellen; Suche mit `path:`, `file:`, `-wort` und gemerktem Begriff; Versionsvergleich; Zurück/Vor je Tab, Tab wiederherstellen, Tastatur im Dateibaum, „Alle einklappen“, „Im Dateibaum zeigen“; Link/Pfad/App-Link kopieren; KI-Antwort am Cursor, am Ende oder statt der Auswahl einfügen; Hinweis bei gekürztem KI-Kontext; „Unterbrochen“ mit „Weitermachen“ nach einem Server-Neustart.
- Robuster: Drei-Wege-Zusammenführung bei Änderungen von außen, eigenes Verschieben während des Tippens, Speicherfehler sichtbar mit Sicherungs-Version, lange Namen mit Meldung, Neustart des Servers ohne Rauswurf, Offline-Cache je Benutzer, Undo im schreibgeschützten Editor gesperrt, Link bleibt beim Notizwechsel während eines Uploads erhalten, Server beendet sich auf SIGTERM auch bei offenem Vault.
- Links: interne Markdown-Links, Referenzlinks, relative Wikilinks beim Verschieben, Namen mit `#`/`[`/`]` als Markdown-Link, Setext-Überschriften, Abschnitts- und Block-Einbettungen, Tabellen mit Links.
- **Zeilenenden (Q-156):** In Notizen mit Windows-Zeilenenden (CRLF) landete jede Eingabe im Editor versetzt. Das gemeinsame Dokument hat jetzt nur noch `\n`, die Datei behält ihre Zeilenenden (unverändert bleibt sie byte-gleich).
- Leser: Nach dem Neuladen kam zeitweise „Änderungen ohne Schreibrecht wurden verworfen“ und die Ansicht blieb stehen (Q-155). Ein neu geöffneter Editor nimmt der Befehlspalette nicht mehr den Fokus (Q-159). Lange Leerzeichenfolgen frieren den Editor nicht mehr ein (Q-157); die Vault-Suche blockiert den Server nicht mehr bei vielen Treffern in einer Notiz (Q-161).

**Verhaltensänderungen**
- **Q-56:** `[[Ziel]]` löst in Ordnern mit Großbuchstaben jetzt wie Obsidian zuerst im Ordner der Notiz auf (vorher ggf. eine gleichnamige Notiz anderswo).
- **Datumsformate (Q-145):** Tagesnotiz, Vorlagen und Widgets kennen zusätzlich die Moment-Platzhalter `Do`, `Mo`, `DDD(D/o)`, `dd`, `d`, `e`, `E`, `Q`, `W`/`WW`, `GGGG`, `w`/`ww`, `gggg`. Diese neuen Platzhalter gelten nur, wenn sie nicht an einen Buchstaben grenzen – „Tagebuch YYYY-MM-DD“ bleibt so. Text in `[Klammern]` bleibt immer erhalten.
- **Überschriften (S-68):** `# C#` heißt jetzt „C#“ (CommonMark), vorher „C“.
- **KI-Chats:** „Letzte Nachricht“ und die Löschfrist zählen nur Nachrichten, nicht Umbenennen oder Verschieben (siehe [AI.md](AI.md)); nur Anpinnen schützt vor dem Löschen.
- `/ai/transform` verlangt `vaultId` und `path` (API).
- **Nach dem Update offene Browser-Tabs neu laden** (alte Tabs kennen die neue Behandlung der Zeilenenden nicht).

**Sicherheit** (Register [security/FINDINGS.md](security/FINDINGS.md))
- **S-60/S-61:** Geschützte Notizen ließen sich aus ihrem Schutz kopieren bzw. verschieben. **S-62:** Papierkorb und Wiederherstellen respektieren Schutzregeln. **S-63:** Schreibweisen wie ß/ss, σ/ς umgingen den Leseschutz auf APFS/NTFS und Linux-Mounts ohne Groß/Klein.
- **S-64:** Offline-Cache je Benutzer und Server; fremde Kopien werden nie hochgeladen. **S-65/S-68:** quadratische bzw. kubische Muster bei Links und Überschriften konnten den Server blockieren – jetzt linear.
- **S-66:** Klartext einer wieder gesperrten Notiz erschien beim Laden kurz aus dem Offline-Cache; Sperren löscht die Offline-Kopien. **S-67:** KI-Textaktionen schickten Text geschützter Notizen ans Modell; Server und Client lehnen das ab.

**Bewusst offen** steht im Register (u. a. Seitenvorschau, Notizen als KI-Kontext, Mathe/Medien im Live-Preview, übersetzbare Server-Texte).

## 2.18.1 – 2026-10-18 · Überarbeitung (Branch `ueberarbeitung-2.18.1`.md)
Migrationen 24 bis 26. Geprüft: `npm run check` (Unit 868 in 85 Dateien, E2E 251/251 im zweiten Gesamtlauf; im ersten fiel `pack230` einmal unter Last aus und war einzeln sowie in Reihenfolge grün), Browser hell/dunkel/375 px; Docker-Smoke aus dem Release-Archiv (Health, Version 2.18.1, Anmeldung, Vault, Universe, Startseite, Asset, Migration 26). Commit `cbc0238`, Bundle `release/vault-server-2.18.1-source.tar.gz` (3,3 MB). Runde 2 (Gesamtprüfung mit frischem Blick, R-/W-/X-Befunde im Register) ist eingearbeitet.

**Live-Modus ruhiger und einfacher**
- Die Stimme klingt ruhig mit leichter Färbung: Das Modell wählt nur noch aus einer ruhigen Auswahl (ruhig, warm, sachlich, freundlich, nachdenklich, gelassen), spiegelt deine Stimmung nicht mehr und kann im Gespräch wieder zu „ruhig“ zurückkehren (vorher blieb ein fröhlicher Anfang das ganze Gespräch). Kein Flüstern, Lachen oder Überraschtsein mehr in der eingebauten Stimme; „!“ wird als Punkt gesprochen; kein „Gute Frage“ und kein „Na ja“. Der eigene Qwen-Server (`docker/qwen-tts/`) spricht gleichmäßiger (Temperatur 0,6); Qwen3-TTS über vLLM-Omni behält die Vorgabe des Modells, weil dort kein Sampling-Feld dokumentiert ist. Probehören klingt wie im Gespräch.
- Der Hinweis, wie du klingst, kommt nur noch bei deutlichem Unterschied und nur zur neuesten Frage.
- Eine Einstellung **„Ton der Stimme“** („Leicht gefärbt“ oder „Neutral“) statt „Gefühl in der Stimme“ und „Wie lange ein Ton gilt“; bisherige Werte werden übernommen. Sie erscheint nur bei Stimmen, die Anweisungen folgen (Qwen3-TTS, gpt-4o-mini-tts), und nur dann bekommt das Modell die Ton-Regel – Piper und andere Stimmen sprechen immer gleich ruhig. Die „Überbrückung“ ist entfernt.
- Ruhiger im Verlauf: Frühere gesprochene Antworten gehen ohne „!“ und Emojis an das Modell; Emojis und Ausrufe wie „Wow,“ oder „Haha“ werden nicht vorgelesen; der Prompt erlaubt nur noch „hm“ und „also“.
- Weniger Füllwörter: höchstens eines pro Runde und erst nach 1,3 s, „Lass mich kurz überlegen“ nur bei schweren Fragen, kein „Okay.“ mehr; bei langer Arbeit eine Zwischenansage nach 10 s statt bis zu drei.
- **Freigaben per Stimme sicherer:** Das Echo der eigenen Stimme zählt nie als Antwort; ein Ja gilt nur, wenn es nach Beginn der Frage gesagt wurde, und nur ein kurzes, klares Ja („Bitte?“ oder „Okay, warte mal“ nicht); Löschen, Verschieben, Umbenennen, Überschreiben und Code gehen nur über die Karte („Bitte bestätige das auf der Karte.“). Ist eine Freigabe abgelaufen, sagt das Gespräch es, statt hängen zu bleiben.
- **Sprechen stoppen:** Pille „Stoppen“ bzw. Tipp auf die Galaxie, während die KI spricht. Der Bildschirm bleibt während des Gesprächs an (Wake Lock); fällt das Mikrofon weg, wird es neu verbunden; unter iOS läuft der Ton nach dem Zurückkehren wieder an.
- Die KI spricht nicht mehr in einen Satz hinein: Eine Antwort, die beginnt, während du noch sprichst, wartet. Die Details zeigen jede Antwort unter ihrer Frage.
- Einstellungen aufgeräumt: „Schnelles Modell nutzt Werkzeuge“ nur noch beim Admin und im Gespräch; die Wartezeit aus dem Gespräch wird gespeichert; „Standard (Aus)“ und „Aus“ nicht mehr doppelt; „Sprechtempo“ als Umschalter 0,9/1,0/1,1 mit Hinweis zu Qwen; „Stimme: …“ in der Statuszeile standardmäßig aus; die Admin-Seite mit „Weitere Einstellungen“ gekürzt; „(Beta)“ entfernt.
- Überall dieselben Begriffe: „Schnelles Modell“, „Ausführliches Modell“, „Aus“. Das Blatt im Gespräch heißt „Einstellungen des Gesprächs“ und hat dieselben Zeilen wie die Einstellungen; die Details zeigen, ob das schnelle Modell zu spät war oder ausgefallen ist.
- Escape beendet das Gespräch nicht mehr, solange Details, Einstellungen oder eine Freigabe offen sind; die Blätter sind zugängliche Dialoge.
- Fixes: Ein Fehler beim Start versteckte eine neu gestartete Sitzung (mit offenem Mikrofon); eine vorgemerkte Frage verlor Stimmlage und Kamerabilder; ein unfertiges `<ton>` konnte vorgelesen werden; ein „Ja“, das während der Antwort fiel, galt als Freigabe. Sprechen, während Titel oder Gedächtnis einer fertigen Antwort noch liefen, kürzte die gespeicherte Antwort auf „…“; das Kürzen beim Unterbrechen verglich Markdown mit dem Gesprochenen; ein ungültiges Modell verwarf den Rest einer Umstellung im Gespräch; Stummschalten ließ eine geduckte Stimme leise; Probehören und Admin-Test hatten keine Zeitgrenze.

**Einheitliche Oberfläche**
- Ein Speichermodell: Alles speichert sofort (Schalter statt Häkchen, Textfelder beim Verlassen mit kurzem „Gespeichert“), unten immer „Fertig“; nur echte Eingaben wie „Passwort ändern“ haben einen eigenen Knopf. Fußzeilen der Dialoge bleiben sichtbar.
- Besser lesbar: Hilfetexte mit mindestens 4,5:1 Kontrast in hell und dunkel, Text auf eigener Akzentfarbe nach Helligkeit; alles Löschende einheitlich rot gefüllt.
- Ein Umschalter für alle Wahlmöglichkeiten, einheitliche leere Zustände, Chips und Popover; lucide-Symbole statt Kopien.
- Tastatur: Fokus bleibt in Dialogen und kehrt zurück, Kontextmenüs und Markier-Leiste per Pfeiltasten, Meldungen mit Schließen-Knopf, die beim Überfahren stehen bleiben, sichtbarer Fokusrahmen.
- *Einstellungen → Ask AI* in Unterseiten wie im Admin (Antworten, Werkzeuge & Skills, Live-Modus, Bilder, Gedächtnis); „Ask AI in der Suche“ nur noch an einer Stelle; verständlichere Bezeichnungen („Werkzeugrunden pro Antwort“, „Gründlichkeit“). Rechte und Protokoll lesbar statt als Codes.
- Runde 2: Formulare mit „Speichern“ und offene CSS-Entwürfe fragen vor dem Schließen „Änderungen verwerfen?“; ein gemeinsamer CSS-Editor für Skins und Snippets; restliche Häkchen sind Schalter, kurze Auswahllisten Umschalter (auch das Farbschema); leere Listen mit leerem Zustand; „Gespeichert“ nur nach echtem Speichern; Zahlenfelder springen beim Tippen nicht mehr; Knöpfe zeigen, dass sie arbeiten; MCP-Werkzeugregeln nur noch im Werkzeug-Dialog; „Alle zurücknehmen“ fragt nach; Bildformat 3:2/2:3 wählbar; einheitlich „Benutzer“ und „Prompt verbessern“.
- Sprache: englische Reste übersetzt, ganze Sätze statt Bruchstücke, Datum und Zahlen in der eingestellten Sprache; einheitlich „Startseite“, „Standard“, „API-Schlüssel“, „Lädt …“. Das Kontextmenü der Bases-Karte bleibt wie im Maps-Plugin englisch.

**Fehlerbehebungen**
- Der Prompt-Helfer der Bildgenerierung verbrauchte das Tageslimit für Bilder; er zählt jetzt als eigene Art in der Statistik (Migration 24 bucht alte Einträge um).
- Chat löschen, während eine Antwort läuft, führt nicht mehr zu einem Fehler; Bilder eines so gelöschten temporären Chats bleiben nicht in der Galerie.
- Ein einziges ungültiges KI-Einstellungsfeld setzte alle KI-Einstellungen zurück; jetzt nur dieses Feld.
- Werkzeug-Freigaben: Karten zeigen die tatsächlich gemeinten Pfade, mehrdeutige Namen werden abgelehnt; „Immer erlauben“ gilt je Aktion und Vault (Verschieben teilte sich die Freigabe mit Schreiben; ältere Freigaben nach Vault-Namen gelten nicht mehr); Kopieren mit Verschieben in einen Unterordner der Quelle löschte die Kopie; die Freigabelisten zeigen lesbare Namen.
- Ein Modell, das bis zur Grenze nur Werkzeuge aufruft, gibt keine leere „fertige“ Antwort mehr, sondern einen Hinweis mit „Weiter“. Bilder von MCP-Werkzeugen gehen an Modelle, die sehen können.
- Runde 2: Der Skill-Dialog konnte die Anweisungen eines Skills leeren; schnelle Änderungen im Modell-Dialog (Zugriff, Schalter) gingen verloren, und zwei Standardmodelle waren möglich; späte Antworten überschrieben neuere Schalter im Benutzer-Dialog.
- Runde 2 (Server): Eine extern gelöschte oder umbenannte Notiz legte der Server wieder an; Umbenennen nur in Groß-/Kleinschreibung konnte unter Linux eine andere Datei überschreiben; der Suchindex scannte bei jeder Aktualisierung die ganze Volltexttabelle (Migration 26); lange MCP-Werkzeugaufrufe wurden nach 10 min Leerlauf getrennt; Chat löschen ist eine Transaktion; das Ratenlimit zählt erst angenommene Anfragen; Fehlertexte von Sprachdiensten und Werkzeugen gehen bereinigt an Benutzer; eine kaputte Einstellungszeile legt nicht mehr alle Servereinstellungen lahm; Vault-Namen aus Importen werden bereinigt; der Baum eines gelöschten Vaults kommt nicht zurück.
- Ein neuer API-Schlüssel ging beim Wechsel von einem Abo-Typ verloren; Werkzeuge blieben nach einer Ablehnung bis zum Neustart gesperrt; temporäre Chats blieben nach dem Verlassen in der Liste; ein Chat konnte beim Öffnen hängen bleiben; weitere kleine Fehler (u. a. „Duplizieren“ bei Binärdateien, Tagesnotiz in der eingestellten Sprache).

**Sicherheit**
- **S-57:** Weiterleitungen eigener MCP-Server gaben `Authorization` und andere Zugangsdaten an fremde Adressen weiter, und POST-Weiterleitungen hingen. Jetzt wie im Fetch-Standard (Register [security/FINDINGS.md](security/FINDINGS.md)).
- **S-58:** Ein Live-Gespräch lief nach Abmelden, Widerruf der Sitzung, neuem Passwort, Deaktivieren oder Löschen des Benutzers und nach Entzug des Rechts für Ask AI weiter. Jetzt endet es sofort (Schließcodes 4401/4403), geprüft auch vor jeder Frage.

**Intern**
- `ai-service.ts` ohne Verhaltensänderung in Module aufgeteilt (3607 → 1802 Zeilen; neu `chat-store`, `connections`, `model-store`, `file-store`, `search-context`, `prompt-builder`, `settings-store`, `grants`, `usage`, `text-actions`, `ai-util`); ein SSE-Schreiber `writeSse` für alle Stream-Routen.
- Migrationen 24 (`ai_usage`: Art `prompt`), 25 (Indizes für Dateien, Bilder und Antwortzweige eines Chats) und 26 (`note_fts_ids`: FTS-Zeile je Notiz); offene Live-Gespräche enden beim Herunterfahren sofort, der Server wartet auf MCP; KI-Einstellungen eingefroren statt bei jedem Aufruf geklont; toter Code des Live-Modus entfernt, neue Tests `fixes2181-*` sowie Web-Tests für Bausteine, Sätze, Protokoll und Live-Client.

## 2.18.0 – 2026-10-17 · Live-Modus
Fasst die Betas 2.18.0-beta.1 bis beta.5 zusammen (Einzelheiten darunter). Keine Migration; die Daten bleiben mit 2.17.1 verträglich.
- **Live-Modus:** mit der KI sprechen, auf Wunsch komplett lokal. Spracherkennung Parakeet und Stimme Piper „Thorsten“ laufen eingebaut auf dem Prozessor. Eine natürlichere Stimme kommt optional über Qwen3-TTS auf der GPU (`docker/qwen-tts`), Sprachdienste von Anbietern (OpenAI, OpenRouter) gehen auch. Erkennung des Gesprächsendes mit Smart Turn, Kamera auf Wunsch.
- **Im Vault-Panel** neben der Notiz, mit Notiz und Markierung als Kontext; in der KI-Ansicht im Vollbild; mitlaufender Text.
- **Zwei Modelle:** Eine Weiche schickt Einfaches samt einzelner Werkzeugschritte an das schnelle Modell und Schweres an das ausführliche. Beide sind im Gespräch umstellbar.
- **Gespräch wie mit einem Menschen:** Dazwischenreden ohne Abbruch durch „Mhm“ oder Echo; Atempausen beenden die Frage nicht; Zwischenansagen bei langer Arbeit; ein gesprochenes Ja gilt als Freigabe für das Angebotene. Wenn ein Dienst hängt, sagt das Gespräch es.
- **Admin → KI** mit Registern; eigene Seite *Live-Modus* mit Prüfung der Verbindungen, Stimmen-Empfehlung für Deutsch und „Wartezeit nach dem Sprechen“.
- Geprüft: `npm run check` grün (Unit 705, E2E 244/244), Docker-Smoke aus dem Release-Archiv. Echte Läufe mit Ollama und Qwen sind in den Plänen dokumentiert.

## 2.18.0-beta.5 – fertig (unveröffentlicht) · Live-Modus im Alltag (Branch `beta`, Plan 2.18.0-live-alltag)
- **Live-Modus im Vault-Panel:** Im Ask-AI-Panel eines Vaults läuft das Gespräch jetzt im Panel neben der Notiz (vorher sprang es in die KI-Ansicht bzw. blieb ohne Oberfläche). Die offene Notiz geht mit jeder Frage mit, eine Markierung im Editor einmal. Knopf für Vollbild und zurück.
- **Ein „Ja“ reicht:** Fragt das Modell „Soll ich den Vault Urlaub anlegen?“ und du sagst Ja, kommt keine zweite Freigabefrage mehr (nur für das Anlegen genau des Angebotenen).
- **Weniger Stocken bei geteilter GPU:** Ist die Sprachausgabe langsamer als Echtzeit, wird nach dem ersten Satz erst weitergesprochen, wenn das Modell fertig ist; Sätze, bei denen die Stimme davonläuft, werden abgeschnitten.
- **Das große Modell springt ein:** Kündigt das schnelle Modell eine Aktion nur an, erledigt sie das ausführliche Modell als zweite Antwort (echt geprüft: Notiz angelegt). Beim Start wird zuerst das schnelle Modell geladen (erstes Wort nach Kaltstart 12 statt 16 s).
- **Atempausen beenden die Frage nicht mehr:** Die KI wartet nach dem Sprechen länger (mindestens 0,65 s, ohne Turn-Modell 1,2 s) und bei Sätzen, die auf „und“, „äh“, „nach“ … enden, noch einen Moment mehr. Spricht man kurz nach dem Ende weiter, wird daraus eine Frage statt zwei. Neue Einstellung „Wartezeit nach dem Sprechen“ (kurz, normal, lang).
- **Dazwischenreden ohne Abbruch:** Ein „Mhm“, ein „Ja, genau“ oder das Echo der eigenen Stimme bricht die Antwort nicht mehr ab (vorher reichten 320 ms Geräusch). Echte Wörter wie „Stopp, was ist mit Köln?“ beenden sie an der gehörten Stelle und werden zur Frage.
- **Lange Werkzeug-Arbeit:** Kurze Zwischenansagen in der Stille; was du währenddessen sagst, wird danach beantwortet statt die Arbeit abzubrechen („Stopp“ bricht weiter ab). Hängt das Modell, sagt das Gespräch es und hängt nicht stumm.
- **Tonlage:** Der Hinweis „spricht tiefer … wirkt müde“ kommt nur noch bei deutlichem Unterschied; die Basislinie folgt der Stimme.
- Fix: Die vorgelesene Freigabefrage landet nicht mehr im gespeicherten Antworttext.
- **„Vault“ wird verstanden:** Die Spracherkennung machte aus „Vault“ „Volt“, „Wald“ oder „Wort“. Vor „namens“ oder dem Namen eines deiner Vaults korrigiert Vault das jetzt („im Volt Linux“ → „im Vault Linux“).
- **Ruhigere Stimme:** Ein Ton gilt jetzt für das ganze Gespräch (wechselt nur bei deutlich anderer Stimmung; einstellbar), es gibt immer eine deutsche Sprechanweisung, und bei schneller Sprachausgabe gehen mehrere Sätze auf einmal an sie – weniger Sprünge in Stimmung und Tonhöhe. Der Admin sieht, welche Qwen-Stimmen am besten Deutsch sprechen (gemessen).
- **Sprachausgabe hängt nicht mehr 30 s:** Kommt für einen Satz 10 s lang kein Ton, spricht die eingebaute Stimme ihn; danach versucht das Gespräch den Sprachdienst wieder (vorher blieb es bis zum Ende bei der eingebauten Stimme).
- **Kürzere gesprochene Antworten:** Größere Modelle redeten auf eine Frage bis zu drei Minuten mit Überschriften und Listen; jetzt höchstens ein paar Sätze (gemessen: 40 s statt 3 min).
- Das Modell fragt nicht mehr selbst „Soll ich die Notiz anlegen?“ – die Freigabe der App ist die eine Bestätigung.
- **Weiche neu:** Das schnelle Modell erledigt jetzt auch einzelne Werkzeugschritte selbst (Wetter, Nachrichten nachschauen, eine Notiz lesen oder anlegen); nur Schweres und Aufträge mit mehreren Schritten gehen an das ausführliche Modell. Smalltalk und Dank entscheidet Vault ohne Modell, ein „Ja“ auf ein Angebot geht an das Modell, das gefragt hat. Nach einer schweren Antwort ist das schnelle Modell wieder dran; ist die Weiche zu langsam, ruht sie nur drei Fragen. Gemessen: Trefferquote 98 % (gemma4) statt 63 %. Neue Einstellung „Einfache Werkzeuge im schnellen Modell“ (Admin, Nutzer, im Gespräch).
- **Wetter & Co. ohne Rückfrage:** Fragen nach aktuellen Informationen beantwortet das Modell mit einer Suche, statt „Soll ich suchen?“ zu fragen (gemma4: 5 von 5 statt 0 von 5).
- Fix: Nach einem erfolgreichen Werkzeugaufruf kam kein falscher Anstoß mehr („Entschuldigung, ich habe das Werkzeug nicht aufgerufen“); Hinweisblöcke wie `<stimme>`, die ein Modell wiederholt, werden weder angezeigt noch vorgelesen.
- **Mitlesen:** Der Text der KI wird nicht mehr nach vier Zeilen abgeschnitten. Ein mitlaufender Ausschnitt zeigt das gesprochene Stück hell, das nächste blass, Ungehörtes durchgestrichen; zurückscrollen hält ihn an.
- Geprüft: `npm run check` (Unit 700, E2E 244/244), Docker-Smoke mit alten Daten, echter Gesamtlauf mit Ollama und Qwen (Tabelle im Plan). Nacharbeit (Ja als Freigabe, Zurückhalten, Davonläufer): Unit 705 grün, voller E2E-Lauf abgebrochen.
- Auf Wunsch des Nutzers nach main übernommen (2026-10-17), noch ohne Tag und Release-Bundle.

## 2.18.0-beta.4 – fertig (unveröffentlicht) · Live-Modus steuern, Stottern beheben, Admin-Register (Branch `beta`, Plan 2.18.0-live-steuerung)
- **Kein Stottern mehr zu Beginn eines Gesprächs:** Teilen sich Ollama und die Sprachausgabe eine GPU, lief die Stimme beim Laden eines großen Modells langsamer als Echtzeit und riss ab (gemessen: 34 Aussetzer in der ersten Antwort). Jetzt:
  - Modelle im Gespräch bekommen eine kleinere Kontextlänge (Standard 8192, einstellbar unter „Weitere Einstellungen“; ministral 3b braucht so 3,2 statt 9,5 GB) und bleiben 15 Minuten geladen.
  - Alle Anfragen an ein Modell nutzen dieselbe Kontextlänge, so lädt Ollama es nicht ständig neu.
  - Der nächste Satz wird schon erzeugt, während der vorige läuft.
  - Der Browser puffert kurz, wenn die Stimme nicht nachkommt, statt in Häppchen zu spielen.
  - Zwischen zwei Sätzen springt die Anzeige nicht mehr auf „denkt nach“, und der Echo-Schutz bleibt an.
  - Füllwörter werden erst erzeugt, wenn gerade keine Antwort spricht.
  - Die Details zeigen je Runde, wie schnell die Sprachausgabe war, und die Zahl der Aussetzer; ist sie dauerhaft zu langsam, kommt ein Hinweis.
- **Keine erfundenen Aktionen mehr:** Kleine Modelle sagten im Gespräch „Ich habe die Notiz angelegt“, ohne etwas zu tun.
  - Das Modell erfährt bei jeder gesprochenen Frage, was es mit seinen Werkzeugen gerade kann (oder dass es keine hat und wo man sie einschaltet).
  - Aufträge („Leg eine Notiz an …“, „Such mal nach …“, ein „Ja“ auf „Soll ich …?“) gehen ohne Umweg über die Weiche an das gewählte Modell, ohne die Ton-Vorgabe, die kleine Modelle am Aufruf hinderte.
  - Kündigt ein Modell nur an, wird es einmal angestoßen, das Werkzeug wirklich aufzurufen.
  - Bleibt es dabei, sagt das Overlay „Dabei wurde nichts ausgeführt“.
  - Ist die Weiche dasselbe Modell wie das gewählte, sagt das Gespräch das, statt still nichts zu tun.
- **Modelle für Gespräche:** Der Admin legt ein ausführliches und ein schnelles Modell als Standard fest; jeder Nutzer kann in seinen Einstellungen eigene wählen („Schnelles Modell“ statt des Schalters „Schnelle Antworten“). Im Gespräch lassen sich beide sowie das Nachdenken und die Werkzeuge umstellen (ab der nächsten Frage). Nach einer schnellen Antwort läuft der Chat nicht mehr mit dem kleinen Modell weiter.
- **Falsch erkannte Sprache:** Hält die eingebaute Erkennung einen kurzen deutschen Satz für Englisch, weiß das Modell, dass es vermutlich falsch verstanden hat, und fragt nach.
- **Administration → KI mit Register:** Statt einer langen Seite gibt es links ein Register mit Gruppen und Symbolen: Allgemein, Verbindungen & Modelle, Websuche, Werkzeuge & Erweiterungen, Bildgenerierung, Live-Modus, Statistik. Jede Seite hat eine eigene Adresse (`#/admin/ki/live` …); auf dem Handy zuerst die Seite, „Alle Bereiche“ zeigt die Liste.
- **Überbrückung (optional, Standard aus):** Bei schweren Fragen kann das schnelle Modell sofort einen eigenen Satz sagen („Ich schau mal nach dem Wetter in Köln.“) statt eines festen Füllworts. Auf einer gemeinsamen GPU bremst das das ausführliche Modell um etwa eine Sekunde, deshalb aus.
- **Modelle, Nachdenken und Werkzeuge im Gespräch:** Ein Knopf öffnet ein Blatt, in dem du das ausführliche und das schnelle Modell, das Nachdenken und die Werkzeuge (Websuche, Notizen, Code, MCP …) umstellst.
- **Freigaben im Gespräch** zeigen wie im Chat, was das Werkzeug tun will, und bieten „In diesem Chat immer“ und „In allen Chats immer“. Die Stimme fragt nach („Darf ich den Vault „Einkauf“ anlegen? Sag einfach ja oder nein.“), und ein gesprochenes Ja oder Nein entscheidet.

## 2.18.0-beta.3 – fertig · Live-Modus schneller und einfacher (Branch `beta`, Plan 2.18.0-live-optimierung)
- **Zeiten je Runde:** Erkennung, erstes Token, Denken, erster Ton, gesamt; gespeichert an der Antwort (`extra.live.timing`) und als Ereignis `timing`.
- **Sprachdienst testen:** Getrennte Tests für Erkennung und Ausgabe stehen im jeweiligen Block. Die Ausgabe ist zu hören, angezeigt werden Zeiten, Adresse, Modell und Stimme. Bisher lief ein stummer Test ganz unten.
- **Sprachdienste bei Anbietern:** OpenRouter (seit Mai 2026 mit `/audio/speech`) und OpenAI lassen sich als Sprachausgabe nutzen. Vault sendet die passenden Felder, liest auch WAV und andere Abtastraten und meldet MP3 sowie Schlüssel- oder Modellfehler verständlich.
- **Abrufen statt abtippen:** Die Admin-Seite fragt den Sprachdienst nach Modellen, Stimmen und Sprachen (OpenRouter, speaches, Qwen, sonst bekannte Listen). Stimmen werden angehakt, eine davon ist die Standardstimme.
- **Schnellere Antworten:**
  - Im Live-Modus ist Nachdenken standardmäßig aus (einstellbar: aus, nur bei schweren Fragen, wie in der Eingabe).
  - Ollama-Modelle werden beim Start vorgewärmt; ministral kam so nach 2,4 s statt 11,7 s.
  - Gesprochene Antworten sind auf wenige Sätze begrenzt (einstellbar), ohne Markdown.
  - Statt Stille gibt es eine Meldung, wenn ein Modell nur nachdenkt und nichts sagt.
- **Einfacher einzurichten:** Die Admin-Seite des Live-Modus ist gegliedert, Seltenes ist eingeklappt. In den eigenen Einstellungen wählt jeder sein „Modell für Gespräche“ und kann „Schnelle Antworten“ (die Weiche) ausschalten.
- **Details im Live-Modus:** Das kleine Symbol neben dem Status ist weg. Die Statuszeile oder der neue Knopf öffnet ein Blatt mit allen Runden: Denkprozess und Werkzeuge wie im Chat, Antwort, Quellen, Tokens, Tokens/s und Zeiten (Erkennung, Weiche, Denken, erstes Wort, erster Ton).
- **Weiche:** Ein kleines, schnelles Modell entscheidet je Frage in höchstens 2 s. Einfache Fragen beantwortet es selbst. Schwere übernimmt das gewählte Modell, nach Wunsch mit Nachdenken, dazu sofort „Moment, da denk ich kurz nach.“ Die Statuszeile zeigt, wer antwortet. Ist die Weiche kaputt oder zweimal zu langsam, schaltet sie sich für das Gespräch ab.
- **Fix:** Hängt die Sprachausgabe (z. B. GPU belegt), übernimmt nach 30 s ohne Daten die eingebaute Stimme. Vorher hing die Antwort mit einer englischen Fehlermeldung.
- **Fix:** Konnte eine gesprochene Frage nicht gesendet werden, blieb der Live-Modus auf „Versteht …“ stehen.

## 2.18.0-beta.2 – unveröffentlicht · Live-Modus mit echter Sprache (Branch `beta`)
- **Sprache eingebaut, ohne Zusatzdienst:** Spracherkennung mit Parakeet TDT 0.6B v3 (NVIDIA, 25 europäische Sprachen mit Satzzeichen) und Sprachausgabe mit Piper (Thorsten, Thorsten mit Gefühl) laufen über `sherpa-onnx-node` direkt im Server auf dem Prozessor. Die Modelle lädt der Admin per Knopf mit Fortschrittsanzeige von GitHub, geprüft per SHA-256.
- **Natürliche Stimme auf der GPU:** Die Sprachausgabe kann einen eigenen Dienst haben. Empfohlen ist Qwen3-TTS (1.7B CustomVoice) auf vLLM-Omni als neuer Dienst `voice-tts` der Compose-Datei, `voice` (speaches) macht nur noch die Erkennung. Qwen3-TTS bekommt Sprache, Stimme und Ton und streamt rohes PCM.
- **Gefühl in der Stimme wie im Original:** Das Modell gibt jeder Antwort einen Ton mit („warm, ruhig“, „fröhlich, lebhaft“ …), passend zum Gespräch und zur Stimme des Nutzers. Qwen3-TTS und gpt-4o-mini-tts setzen ihn als `instructions` um, eingebaut wählt „Thorsten (mit Gefühl)“ den passenden Sprecher. Der Ton erscheint weder im Text noch in den Untertiteln.
- **Rückfall:** Fällt der Sprachdienst während des Gesprächs aus, spricht bzw. hört die eingebaute Engine weiter (mit Hinweis).
- **Fix: Störgeräusch statt Füllwörtern.** Gesprochene Füllwörter merkt sich Vault jetzt pro Sprachdienst (Adresse und Modell). Vorher kamen Clips eines kaputten Dienstes auch nach dem Wechsel der Adresse wieder. Nach einem Rückfall auf die eingebaute Stimme kommen auch die Füllwörter in ihr. Antwortsätze, die zeitgleich am ausgefallenen Dienst warteten, sprechen jetzt ebenfalls in der eingebauten Stimme weiter, statt mit Fehler abzubrechen.
- **Eigener Qwen3-TTS-Server** `docker/qwen-tts/`: faster-qwen3-tts mit Streaming in einem Prozess, als Ersatz für vLLM-Omni, das unter Docker Desktop/Windows nur Rauschen lieferte.
- **Probehören:** In den Einstellungen unter Ask AI die Stimme wählen und anhören.
- **Fix: Werkzeuge im Live-Modus.** Gesprochene Fragen nutzen jetzt die Schalter der Eingabe: Websuche, Nachdenken, MCP-Server und Werkzeuge. Vorher gingen sie ohne diese Schalter raus; das Modell sagte, es habe keinen Internetzugriff. Nach dem Gespräch war die Websuche im Chat außerdem aus.
- **Admin:** „Spracherkennung“ und „Sprachausgabe“ jeweils eingebaut oder als Sprachdienst, Modelle laden und entfernen, „Sprachdienst testen“ nennt, was wo lief.
- **Docker:** `sherpa-onnx-node` 1.13.8 im Image (glibc, linux-x64/arm64); `voice-tts` (vLLM-Omni 0.30.0) im Profil `voice`.
- **Keine Migration.** Bestehende Live-Einstellungen bekommen „eingebaut“ als Standard.

## 2.18.0-beta.1 – unveröffentlicht · Live-Modus (Branch `beta`)
- **Live-Modus** wie der Sprachmodus von ChatGPT, lokal:
  - Ein Knopf „Live“ im Eingabefeld öffnet ein Gespräch in gesprochener Sprache mit dem gewählten Chat-Modell. Das geht mit jedem Modell, auch Ollama und den Abos.
  - Die Mitte ist die Status-Galaxie des Chats in groß, mit neuen Figuren „Hört zu“, „Spricht“ und „Stumm“. Darunter stehen die Statuszeile mit der Tonlage, Untertitel und vier Knöpfe: Kamera, Stumm, Untertitel, Beenden.
- **Unterbrechen jederzeit:** Die KI wird sofort leiser und hört nach einem Drittel einer Sekunde Sprache auf. Gespeichert bleibt, was gehört wurde, und das Modell erfährt davon. Ein „mhm“ unterbricht nicht.
- **Natürlich:**
  - Füllwörter, während das Modell nachdenkt oder ein Werkzeug läuft; ein leises „Mhm“ in Pausen langer Äußerungen.
  - Ein Gesprächs-Prompt für kurze, gesprochene Sätze.
  - Das erste Stück der Antwort wird schon beim Komma gesprochen.
- **Tonlage:** Tonhöhe, Tempo, Lautstärke, Pausen und Zittern werden im Browser gegenüber dem Anfang des Gesprächs gemessen. Das geht als vorsichtiger Hinweis an das Modell; die Aufnahme wird nicht gespeichert.
- **Kamera:** Bilder des Turns, und solche, auf denen sich etwas geändert hat, gehen an Modelle, die sehen können. Für die anderen beschreibt ein Bild-Helfer, was zu sehen ist. Front- und Rückkamera.
- **Gedächtnis und Verlauf:** Das Gespräch ist ein normaler Chat; Gedächtnis, Werkzeuge, Websuche und Freigaben funktionieren wie sonst.
- **Admin:**
  - Neuer Abschnitt „Live-Modus (Beta)“: Sprachdienst (OpenAI-kompatibel, z. B. speaches), Modelle, Stimmen, Tempo, Bild-Helfer, Füller, Zuhör-Signale, Tonlage, Höchstdauer, „Sprachdienst testen“.
  - Smart Turn v3.2 für die Erkennung des Gesprächsendes, auf Knopfdruck geladen.
- **Docker:** optionaler Dienst `voice` (speaches mit faster-whisper und Piper, Profil `voice`; auf Unraid als Kommentar).
- **App:** Rechte für Mikrofon und Kamera (Info.plist, Entitlements).
- **Sicherheit:** S-56. Header `Permissions-Policy` (Kamera und Mikrofon nur für die eigene Seite) und `'wasm-unsafe-eval'` für WebAssembly.
- **Keine Migration.**

## 2.17.1 – 2026-10-16 · Gesamtprüfung

Fehlerbehebungen aus der Gesamtprüfung von 2.17.0, ausgeliefert auf „ship it“. Migration 23. Register: internes Planungsdokument

- **Sicherheit:**
  - S-54: Der Kennwortschutz galt nicht für ungenormte Pfade (`/Geheim/x`, `A//B`, `A\B`); betroffen waren Bild aus Vault, Bild-Werkzeug und Bild speichern.
  - S-55: Die KI-Werkzeuge `note_delete`/`note_move` löschten bzw. verschoben Ordner mit geschützten Notizen.
- **Bilder:**
  - Das Tageslimit zählt aus der Nutzungsstatistik: Löschen gibt keine Bilder zurück, parallele Aufträge zählen mit, Tagesgrenze in der Zeitzone des Servers.
  - Bildaufträge und Text-Aktionen zählen bei „parallel“ mit.
  - Gelöschte Chats behalten ihre Bilder in der Galerie (außer bei temporären Chats).
  - Das Bild-Werkzeug wählt ein passendes Modell zum Bearbeiten.
  - Die Galerie überspringt beim Blättern keine Bilder mehr und behält nachgeladene Seiten.
  - Duplizierte Chats verweisen auf ihre eigenen Bilder.
  - Erst prüfen, dann speichern.
  - Bild speichern prüft die gesperrte Notiz vor dem Schreiben.
- **Notiz-Werkzeuge:** `note_copy` mit Verschieben in einen anderen Vault lässt Ordner mit versteckten Inhalten (z. B. `.sync`) in der Quelle stehen, statt sie mit in den Papierkorb zu legen.
- **Datenbank:** Migration 23 entfernt die nie benutzte Spalte `ai_connections.options_json`.
- **Claude-Abo:** Ein Stopp in der Warteschlange startet das CLI nicht mehr.
- **Oberfläche:**
  - Großansicht: Tasten wirken nicht mehr in Dialogen darüber.
  - Masken-Editor:
    - ⌘Z im Prompt-Feld nimmt den Text zurück;
    - der Rahmen hält auf dem Handy das Seitenverhältnis, die Maske liegt jetzt auf dem Bild;
    - Pinsel in der Akzentfarbe;
    - Stärke mit Prozentanzeige, Standard 60 %.
  - „Bild erzeugen …“ funktioniert auch vor dem Laden der KI-Einstellungen.
  - Kein React-Fehler 185 im Ordner-Kopf und bei den Presets.
  - Dialoge:
    - Trennlinie der Großansicht im hellen Modus;
    - gefüllte Löschen-Knöpfe in Rot `#dc2626`, auch in Auswahl-Dialogen;
    - „Fertig“ in allen Dialogen, die sofort speichern.
  - Galerie ohne Chat-Knöpfe.
  - Servername mobil einzeilig.
  - Admin- und Konto-Reiter blenden am Rand aus, wenn es weitergeht.
- **Texte:**
  - Übersetzungen nachgetragen (Ribbon, Dateibaum, Platzhalter, „OK“), Menünamen in Hinweisen angeglichen.
  - „Standard“ statt „Vorgabe“, Qualitätsnamen im Admin, Datumsformat in der Großansicht.
  - 171 tote Übersetzungen entfernt.
  - Bases-Menüs mit „ …“ statt „...“ wie alle übrigen Texte.
- **Doku und Konfiguration:**
  - API, ROADMAP, AI.md (Datenmodell bis Migration 23), ARCHITECTURE und DEVELOPMENT aktualisiert.
  - `.env.example` um `AI_SECRET_KEY` und `AI_CLAUDE_SHARE_ALL` ergänzt.
  - `docker/docker-compose.yml` mit `VERSION`-Arg.

---

## 2.17.0 – 2026-10-15 · Bildgenerierung

Commit `f7da37a`, Tag `v2.17.0`, Bundle `release/vault-server-2.17.0-source.tar.gz`; Docker-Smoke aus dem Archiv bestanden.

**Bilder erzeugen und bearbeiten** (Wunsch des Nutzers: „vollständig, über die LLMs und weitere Schnittstellen, mit allen Einstellungen“)
- **Zehn Dienste:**
  - OpenAI und kompatible Dienste: gpt-image-1/1.5/2/2.5, dall-e, xAI, Together, LocalAI, Gemini über den OpenAI-Endpunkt;
  - ChatGPT-Abo (Werkzeug `image_generation` der Responses API);
  - Ollama-Bildmodelle (bisher nur macOS);
  - Google Gemini mit Nano Banana, als neuer Verbindungstyp, der auch chattet;
  - Black Forest Labs (FLUX.2, Kontext, Ultra, Fill), Stability AI (Ultra, Core, SD 3.5), fal.ai, Replicate;
  - lokal ComfyUI (Checkpoints und eigene Workflows mit Platzhaltern) und AUTOMATIC1111/Forge/SD.Next.
  - Jeder Adapter ist nach der offiziellen API-Referenz gebaut ([IMAGE-APIS.md](IMAGE-APIS.md)) und **nicht live geprüft**, weil der Nutzer keinen Dienst zur Hand hatte.
- **Drei Wege:**
  1. **Bildmodell im Chat:** eigene Gruppe „Bildmodelle“ in der Modellauswahl. Der Chip „Bild“ zeigt nur, was das Modell kann: Format oder Größe, Auflösung, Anzahl, Qualität, transparenter Hintergrund, Stil, Negativ-Prompt, Seed, Schritte, CFG, Sampler, Scheduler, Stärke, Dateiformat, Filter-Toleranz, Moderation, Prompt-Erweiterung des Dienstes. Folgefragen bearbeiten automatisch das letzte Bild („Bearbeitet dieses Bild“, mit × abwählbar).
  2. **Werkzeug „Bilder“ für alle Chat-Modelle**, auch Claude, das Claude-Abo, ChatGPT und Ollama: `image_generate` und `image_edit` (Bilder aus dem Chat oder `vault:Vault/Pfad`). Freigabe einstellbar, Standard ist „Fragen“; Schalter im Werkzeuge-Chip.
  3. **Ohne Chat:** „Bild erzeugen …“ im Editor (Auswahl als Beschreibung, Bild in den Anhang-Ordner und an die Cursor-Stelle), in der Befehlspalette und in der Galerie.
- **Masken-Editor:** Pinsel, Radierer, Größe, Rückgängig/Wiederholen, Umkehren, Leeren; Maus, Stift und Finger. Er steht an Bildern im Chat, in der Großansicht, in der Galerie und per Rechtsklick auf Bilder im Vault („Mit KI bearbeiten …“). Das Ergebnis eines Vault-Bildes wird eine neue Datei daneben (`… (KI).png`).
- **Antworten mit Bildern:**
  - Raster mit Aktionen am Bild (Bearbeiten, In Vault speichern bzw. im KI-Panel „In Notiz einfügen“, Herunterladen);
  - darunter Modell, Einstellungen, „Prompt anzeigen“, „Neu erzeugen“, „Varianten“;
  - während des Malens das entstehende Bild mit Fortschritt (wo der Dienst Zwischenbilder schickt).
- **Großansicht** statt Download beim Klick: Prompt, überarbeiteter Prompt, Modell, Größe, Einstellungen, Seed; Pfeiltasten und Esc.
- **Galerie „Bilder“** im KI-Bereich: Suche in Prompts, Filter nach Modell, „Neues Bild“, Löschen.
- **Prompt-Helfer:** Das Aufgabenmodell formuliert die Beschreibung aus, auf Englisch und mit dem Verlauf. Einstellbar: aus, wählbar, immer.
- **Vision-Rückgabe** (Einstellung): Chat-Modelle, die sehen können, bekommen ihr Bild zu sehen. Dafür reichen alle Adapter Bilder aus Werkzeug-Ergebnissen weiter, auch die Claude-Brücke als MCP-Bildinhalt.
- **Einstellungen:**
  - Admin: an/aus, Standard-Bildmodell, Werkzeug und Freigabe, Prompt-Helfer, Bilder pro Anfrage, Tageskontingent pro Nutzer, Zeitlimit, maximale Größe, Vision-Rückgabe, Masken-Editor.
  - Pro Bildmodell: Standardwerte, Fähigkeiten korrigieren (JSON), Zusatzfelder (JSON).
  - fal.ai und Replicate: Modell per Name hinzufügen; das Eingabeschema bestimmt Fähigkeiten und Felder.
  - ComfyUI: Workflows (API-Format) hochladen.
  - Nutzer: Werkzeug-Schalter, Bildmodell, Format.
- Bilder werden **unverändert** gespeichert (keine Umkodierung, Transparenz bleibt). Nur PNG, JPEG und WebP werden angenommen.
- Ergebnis-Adressen fremder Hosts lädt der Server nur über öffentliche Adressen (S-53).

**Technik**
- Migration 22: `ai_models.kind` und `image_json`, `ai_connections.options_json`, neue Tabellen `ai_image_workflows` und `ai_images`.
- Neue Routen:
  - `POST /ai/images` (SSE), `GET /ai/images`, `GET/DELETE /ai/images/:id`, `POST /ai/files/:id/save`;
  - Admin: `POST /admin/ai/connections/:id/models`, `GET/POST/DELETE /admin/ai/connections/:id/workflows`.
- Neue Verbindungstypen: `google`, `bfl`, `stability`, `fal`, `replicate`, `comfyui`, `sdwebui`.
- Code: `services/ai/images/` (Adapter, `ImageService`, Werkzeuge), `packages/shared/src/ai-images.ts` (Katalog, `fitImageParams`, `capsFromSchema`), Testattrappen `routes/ai-mock-images.ts`.
- Tests: `pack2170.test.ts` (27) und `e2e/pack2170.spec.ts` (8).

## 2.16.0 – 2026-10-15 · Claude-Abo mit allen Werkzeugen

**Claude-Abo wie ein Ollama-Modell** (Wunsch des Nutzers)
- Das Claude-Abo (Claude Code) nutzt jetzt dieselben Werkzeuge wie die anderen Modelle:
  - Notizen suchen, lesen und mit Freigabe ändern;
  - Websuche als Werkzeug, auch mitten im Nachdenken, mit Quellen und Belegen;
  - Code in der Sandbox (`run_code`);
  - Skills mit ihren Dateien und Skripten;
  - MCP-Server;
  - Freigabe-Karten, „Immer erlauben“, Grenzen und „Weiter“.
- So funktioniert es: Claude Code behält **keine eigenen Werkzeuge**. Es bekommt nur einen MCP-Server `vault` im Server-Prozess, über das Control-Protokoll auf stdin/stdout, ohne Port und ohne Zusatzprogramm. Jeder Aufruf läuft durch denselben Code wie bei Ollama, mit den Rechten des Nutzers. Am echten CLI 2.1.300 nachgewiesen: Auch mit `--safe-mode` und `--restricted` meldet Claude Code nur diese Werkzeuge (Sicherheitsbefund S-52).
- Der Werkzeuge-Chip zeigt beim Claude-Abo Werkzeuge und MCP-Server wie bei jedem Modell. Den Hinweis „Mit dem Claude-Abo gibt es keine Werkzeuge“ gibt es nicht mehr.
- Mitgezogen:
  - Bilder früherer Fragen gehen mit (höchstens 20, die neuesten);
  - die maximale Antwortlänge wird übergeben (`CLAUDE_CODE_MAX_OUTPUT_TOKENS`);
  - Temperatur, Top-P und Kontextlänge kann das CLI nicht einstellen.

**Gefunden und behoben im Live-Test mit dem Abo des Nutzers**
- **Gedanken des Claude-Abos fehlten:** Ab Claude Code 2.1.300 reicht die Einstellung `showThinkingSummaries` nicht mehr, die Gedankenblöcke kamen leer an. Der Server setzt jetzt zusätzlich `--thinking-display summarized`; die Option ist in der Hilfe versteckt und wird deshalb an der Version erkannt.
- **„Hat 1 s gearbeitet“ bei längerer Arbeit:** Die Zeit des Modells vor einem Werkzeug-Aufruf und die Dauer der Suchen zählten nicht mit. Jetzt stimmt die Angabe ungefähr mit der Wartezeit überein (alle Modelle).
- **Schrittnamen:** Die Notiz-Werkzeuge heißen in den Arbeitsschritten „Notiz lesen“, „Notizen durchsuchen“, „Notizen auflisten“ usw. statt `vault_read`. Dauern stehen mit Komma („0,4 s“, sehr kurze als „< 0,1 s“).
- **Freigabe-Karte:** Der Text einer Notiz, die geschrieben werden soll, bricht um, statt am Kartenrand abgeschnitten zu werden.
- **Stopp während einer Freigabe** beim Claude-Abo endete als „fertig“ statt „gestoppt“.
- **Websuche aus, aber eingerichtet:** Das Modell sagte, es könne nicht im Web suchen. Jetzt nennt es den Schalter („Werkzeuge“ → „Websuche“), alle Modelle.
- **KI-Panel verdeckte den Editor:** Ist genug Platz (Bereich ab 640 px), rückt der Editor neben das Panel, statt darunter zu verschwinden; schmaler liegt das Panel wie bisher darüber.

**Weicher Chat und ziehbares Panel** (Wunsch des Nutzers, Varianten nach Vorschau gewählt)
- **Antwortaufbau „Weich“:** Vorher sprang der Chat an mehreren Stellen (per Bild-für-Bild-Aufzeichnung gemessen). Jetzt:
  - Die Arbeitsschritte klappen weich zu, sobald die eigentliche Antwort beginnt (mehr als eine kurze Zeile Text nach den Schritten), nicht erst schlagartig am Ende.
  - Freigabe-Karte, Statuszeile, Folgefragen und aufgeklappte Gedanken blenden mit Höhe und Deckkraft ein und aus (`Reveal`, 280 ms); ein Zwischentext, der in die Schritte wandert, blendet dort ein.
  - Die Statuszeile zeigt nicht mehr „Nutzt …“, wenn schon die Antwort geschrieben wird.
  - Mitscrollen gleitet, statt zeilenweise zu springen. Beim Öffnen eines Chats und bei großen Sprüngen steht es sofort unten.
  - Mit „Bewegung reduzieren“ des Systems ohne Animation.
- **KI-Panel im Vault:**
  - **Ziehbar** am linken Rand wie die Seitenleisten, 300–720 px, Standard 380. Die Breite merkt sich jedes Gerät; Doppelklick setzt zurück, ganz schmal gezogen klappt es zu.
  - **Schieben beim Ein- und Ausklappen** (240 ms, ~60 fps): Das Panel fährt herein und hinaus, der Text des Editors rückt im gleichen Takt mit. Es endet am Rand des Editorbereichs (nicht mehr über der rechten Seitenleiste); Umschalten der Seitenleisten animiert nichts.

**Tests:** `apps/server/test/pack2160.test.ts` (10), `e2e/pack2160.spec.ts` (4). Das Fake-CLI spricht die Brücke wie das echte.

## 2.15.0 – 2026-10-14 · KI im Vault

**Ask AI im Vault**
- **KI-Panel** (Variante C, Wahl des Nutzers nach Vorschau):
  - Der Knopf ✦ in der Kopfzeile einer Datei oder **Strg/⌘+J** öffnet eine schmale Spalte über dem Editor; auf dem Handy wird sie zum Vollbild.
  - Das Panel bleibt beim Wechsel der Notiz offen.
  - Die offene Notiz geht als Kontext mit; der Chip lässt sich abschalten.
  - Vorschläge: „Fasse diese Notiz zusammen“ u. a.
  - Es ist ein normaler Chat mit Werkzeugen, Freigaben und Status. *Im KI-Modus öffnen* führt ihn dort weiter.
  - Geschützte Notizen gehen nie mit.
- **Markierten Text bearbeiten** (Variante 1+2): *Ask AI* in der Auswahl-Leiste und im Kontextmenü.
  - Aktionen:
    - Übersetzen (5 Sprachen oder eine eigene);
    - Umformulieren (klarer, förmlicher, lockerer, kürzer, ausführlicher);
    - Korrigieren;
    - Als Stichpunkte;
    - Zusammenfassen;
    - Weiterschreiben.
  - Das Ergebnis streamt in eine Karte unter der Auswahl: *Ersetzen*, *Darunter einfügen*, *Kopieren*, *Nochmal*, *Im Chat weiter*; Esc schließt.
  - **Korrigieren und Umformulieren** zeigen die Änderungen direkt im Text, gestrichen und neu wie „Änderungen nachverfolgen“, mit *Annehmen*, *Verwerfen* und *Nochmal*.
  - Erst *Annehmen* bzw. *Ersetzen* ändert die Notiz, als ein Schritt, den Strg+Z zurücknimmt. Hat sich die markierte Stelle inzwischen geändert (auch durch andere), geht Ersetzen nicht mehr.
  - *Erklären* und *Frage stellen …* öffnen das Panel mit der Auswahl. In der Leseansicht führt alles ins Panel.
  - Abschaltbar unter *Einstellungen → Editor*.

**Werkzeuge**
- **Sammel-Werkzeuge** für Notizen und Vaults, jeweils mit Freigabe, die Karte listet die Einträge:
  - `note_copy`: Notizen, Ordner oder einen ganzen Vault samt Anhängen in einen anderen Vault kopieren oder verschieben, in einem Aufruf;
  - `note_move`: verschieben oder umbenennen, Links passen sich an;
  - `note_delete`: löschen, wiederherstellbar;
  - `vault_rename`: Vault umbenennen, nur für Eigentümer.
  - Beim Verschieben zwischen Vaults bleibt die Quelle, wenn nicht alles ankam.
- **Werkzeuggrenze:**
  - Standard 20 statt 8 Züge, einstellbar bis 50; ein gespeicherter alter Standardwert 8 wird zu 20 (Migration 21).
  - An der Grenze antwortet die KI ein letztes Mal ohne Werkzeuge und sagt, was erledigt ist und was fehlt; der Knopf **„Weiter“** setzt fort, statt still abzubrechen.
  - Ältere Werkzeug-Ergebnisse werden gekürzt, wenn das Kontextfenster knapp wird.
- **Websuche unter „Werkzeuge“** (Variante III): Sie ist die erste Zeile im Popover, der eigene Chip entfällt. Der Werkzeuge-Chip zeigt die Symbole aller aktiven Werkzeuge.

**Behoben**
- Dialoge „Werkzeuge von …“ und „Dateien in diesem Chat“:
  - Inhalt ohne Rand;
  - doppelte Scrollleiste;
  - eingerückte Beschreibungen;
  - verschieden breite Auswahlfelder.
- Knöpfe oben rechts im KI-Modus sprangen:
  - „Chat-Einstellungen“ erschien erst nach dem Laden der Konfiguration (seit 2.14.0 wartet sie auf die Sandbox).
  - Beim Öffnen eines Chats stand kurz der Geist-Knopf da.
  - Die Einblend-Animation verschob die Kopfzeile um 9 px.
- Das Werkzeuge-Popover (jetzt mit Websuche eine Zeile länger) ragte im leeren Chat bei niedrigen Fenstern oben hinaus. Es öffnet sich dann nach unten bzw. scrollt.
- Neue Notiz: Wer losschreibt, schreibt jetzt zuerst in den Titel, „Unbenannt“ ist markiert. **Tab** bzw. **Enter** im Titel führen in den Text, statt auf die Knöpfe des Browsers.

**Nachbesserungen nach dem ersten Test** (Varianten per Vorschau gewählt)
- **Antworten wie bei ChatGPT** (Variante A):
  - Text, den das Modell vor Werkzeug-Aufrufen schreibt („Ich verschiebe jetzt …“), steht zunächst als Antwort da.
  - Sobald neuer Text kommt, wandert er grau in die Arbeitsschritte. Am Ende steht nur die finale Antwort da, darüber eine Zeile „Hat 7 s gearbeitet · 2 Werkzeuge“ zum Aufklappen.
  - Kopieren und Vorlesen nehmen nur die sichtbare Antwort.
- **Statuszeile ganz unten:** „Werkelt …“ bzw. „Wartet auf deine Freigabe …“ steht immer am Ende der Antwort, die Werkzeug-Schritte darüber. Die Schritte sind offen, solange die KI arbeitet.
- **Mitscrollen repariert:**
  - Wuchs der Inhalt ohne neues Rendern der Chat-Ansicht um mehr als 80 px, etwa durch die Statuszeile, ein Bild oder einen Codeblock, galt das als „hochgescrollt“, und der Chat blieb stehen.
  - Jetzt folgt er per `ResizeObserver` und lässt nur los, wenn man wirklich nach oben scrollt.
  - Neu ist ein runder **Pfeil nach unten** (Variante B), wenn man hochgescrollt hat.
- **KI-Panel: frühere Chats** (Variante B): Nach dem Neuladen startet das Panel leer.
  - Darunter stehen die letzten drei Chats zu dieser Notiz.
  - Die **Uhr** im Kopf zeigt alle Chats des Vaults, getrennt nach „Zu dieser Notiz“ und „Andere Notizen“. Ein Klick öffnet den Chat und gegebenenfalls die Notiz.
- **Schmale Eingabe** (Variante B): Im Panel und in kleinen Fenstern werden „Werkzeuge“ und „Nachdenken“ zu Einzelsymbolen, der Schraubenschlüssel mit der Zahl der aktiven Werkzeuge. Alles bleibt in einer Zeile.

## 2.14.0 – 2026-10-14 · Skills und MCP im KI-Modus

**Skills** (Agent-Skills-Format, agentskills.io)
- **Importieren und schreiben:** `.zip`/`.skill`/`SKILL.md` hochladen, von einer Adresse laden (auch ein Ordner auf GitHub) oder im Dialog schreiben; ansehen samt Dateien, als Zip exportieren, für sich abschalten. Der Admin legt Skills für alle bzw. gewählte Benutzer und Gruppen an und erlaubt oder verbietet eigene Skills. Sicherer Import (Zip-Slip, Zip-Bomben, Größen, nur öffentliche Adressen), höchstens 200 eigene Skills je Benutzer (Migration 19).
- **Aufruf mit `/`:** Menü im Eingabefeld, gruppiert nach Skills und MCP-Servern (Wahl des Nutzers nach Vorschau), Tastatur wie gewohnt; der Skill steht als Chip vor der Frage und an der gesendeten Frage, `$ARGUMENTS` wird ersetzt. Er gilt auch für die folgenden Fragen im Chat; Ordner können Skills dauerhaft aktiv halten. Funktioniert mit allen Anbietern, auch dem Claude-Abo.
- **Die KI lädt passende Skills selbst** (`load_skill`, `read_skill_file`; abschaltbar).
- **Skripte in einer Sandbox:** neuer Container `vault-sandbox` neben dem Server – ohne Netz, schreibgeschützt, ohne Rechte, mit Grenzen für Zeit, Speicher und Prozesse, angesprochen über einen Unix-Socket. Jeder Lauf braucht eine Freigabe („Immer erlauben“ je Skill); erzeugte Dateien hängen unter der Antwort (Bilder direkt, sonst zum Herunterladen). Python 3.12 mit pypdf, python-docx, openpyxl, python-pptx, pandas, Pillow, matplotlib u. a.; bash, jq, Node.

**MCP-Server** (Model Context Protocol)
- **Admin:** Server per Streamable HTTP, SSE oder als Programm im Container (stdio, z. B. `npx`/`uvx`; `uv` ist jetzt im Image), mit Token oder OAuth 2.1 (eine Anmeldung für alle oder jeder selbst; Discovery, dynamische Registrierung, PKCE, automatische Erneuerung), Zugriff für alle oder Gruppen, Zeitlimit; *Testen* zeigt Werkzeuge, Prompts und Ressourcen, je Werkzeug „ohne Rückfrage / fragen / nie / ausgeblendet“; Protokoll lokaler Server; *Aus JSON einfügen* im `mcpServers`-Format von Claude Desktop und Cursor.
- **Benutzer:** neues Recht „Eigene MCP-Server verbinden“ für eigene Remote-Server (nur öffentliche Adressen, höchstens 20); Anmelden per Popup.
- **Im Chat:** Chip **„Werkzeuge · n“** im Eingabefeld schaltet Server je Frage (Wahl des Nutzers nach Vorschau), Ordner können Server vorgeben; **Prompts** im `/`-Menü (Argumente im Dialog, Text kommt ins Eingabefeld); **Ressourcen** über *+ → Aus MCP anhängen …*; Bilder aus Werkzeug-Ergebnissen erscheinen unter der Antwort; Fortschrittsmeldungen langer Aufrufe verlängern das Zeitlimit. Nicht mit dem Claude-Abo (keine Werkzeuge, S-19).

**Code ausführen** (Nachtrag, Fund und Wünsche des Nutzers)
- **Die KI führt Python oder Bash in der Sandbox aus** (Werkzeug `run_code`), z. B. zum Rechnen, für Datenanalyse und Diagramme. Die Freigabe-Karte zeigt den Code (Variante A); aufgeklappt zeigt der Schritt Code und Ausgabe. Bilder erscheinen direkt in der Antwort, andere Dateien zum Herunterladen.
- **Dateien aus dem Chat** liegen dem Code unter `dateien/` vor, im Original. Excel, Word und andere Dateien lassen sich jetzt anhängen, sobald Code laufen kann.
- **Arbeitsordner je Chat:** Dateien aus früheren Läufen bleiben im Chat erhalten; nur neue oder geänderte hängen an der Antwort.
- Admin: an/aus, „Fragen“ oder „Ohne Rückfrage“, Sandbox-Status jetzt unter *Werkzeuge*. Benutzer: Vorgabe in den Einstellungen. Sandbox-Image mit sympy.

**Notizen und Werkzeug-Schalter** (Nachtrag)
- **Die KI durchsucht und liest deine Notizen** (`vault_search`, `vault_read`, `vault_list`), nur lesend und mit deinen Rechten. Geschützte Notizen und archivierte Vaults bleiben außen vor. Gefundene Notizen stehen als Chips am Schritt und öffnen sich per Klick; verlinkte Notizen kann die KI weiterverfolgen.
- **Popover „Werkzeuge“** (Variante A): Code ausführen, Notizen und Skills automatisch je Frage schalten, darunter die MCP-Server.
- **Kurzer Netzfehler zum Modell** mitten in einer Antwort mit Werkzeugen: Der Zug wird bis zu zweimal wiederholt, statt die Antwort zu verlieren.

**Nach dem Test des Nutzers (Runde 2)**
- **Chat-Einstellungen bleiben:** Ein Chat öffnet mit Nachdenken, Stufe, Websuche und Werkzeug-Schaltern wie bei seiner letzten Frage (auch nach dem Neuladen), statt mit den Standardwerten; ein neuer Chat beginnt mit den Standardwerten.
- **Dateinamen in Antworten sind Download-Links** (wie bei ChatGPT): Links, `Code` oder Text, der genau eine Datei des Chats nennt.
- **Dateien eines Chats** (*Weitere Aktionen → Dateien …* im Chat-Kopf bzw. am Chat in der Seitenleiste, Variante 3A; kein eigener Knopf, damit die Knöpfe oben rechts an ihrem Platz bleiben): hochgeladen, von der KI erstellt, Arbeitsordner – herunterladen und löschen. Hochgeladene Text- und PDF-Dateien lassen sich jetzt im Original herunterladen.
- **Notizen schreiben und Vaults anlegen** (`note_write`, `vault_create`): mit den Rechten des Benutzers, jedes Mal nach Freigabe; die Karte zeigt den Inhalt. Vorher konnte die KI das nicht.
- **„Erlauben“ mit Auswahl** (Variante 1B): *Nur dieses Mal*, *In diesem Chat immer*, *In allen Chats immer*. Freigaben eines Chats stehen in seinen Einstellungen (Migration 20).
- **Werkzeuge eines MCP-Servers in einem eigenen Dialog:** an/aus und Freigabe je Werkzeug, für den Admin, für eigene Server und – als eigene, nur strengere Regeln – für gemeinsame Server in den persönlichen Einstellungen.
- Dialoge tragen ihren Titel als zugänglichen Namen (Screenreader).

**Werkzeuge und Freigaben**
- **Freigabe-Karte in der Antwort** (Wahl des Nutzers): Werkzeug, Server und Argumente mit *Erlauben*, *Immer erlauben*, *Ablehnen*; bleibt beim Neuladen erhalten. Nur lesende Werkzeuge laufen direkt. Gemerkte Freigaben unter *Einstellungen → Ask AI → Freigaben für Werkzeuge* zurücknehmen.
- **Zeitleiste im Denk-Block** (Wahl des Nutzers): Gedanken, Suchen und Werkzeug-Aufrufe als Schritte an einer Linie – läuft pulsierend, fertig grün, Fehler rot, abgelehnt gestrichelt; ein Klick zeigt Argumente und Ergebnis. Statuszeile „Nutzt …“, „Führt … aus“, „Wartet auf deine Freigabe“ mit den Galaxie-Figuren *Sternbild* und *Pulsar*.
- **Grenzen** unter *Administration → KI → Werkzeuge*: Züge mit Werkzeugen, Aufrufe pro Zug, Zeitlimit, Wartezeit auf die Freigabe.

**Fixes**
- Eine Antwort, die ein Neustart des Servers unterbrochen hat, blieb für immer „laufend“; jetzt wird sie zum Fehler mit *Erneut versuchen*.
- Unbekannte Adressen unter `/.well-known/` liefern 404 statt der App-Seite (störte OAuth-Erkennung anderer Clients).
- Statuszeile zeigt eine Phase (Suche, Werkzeug, Freigabe) zuverlässig, auch wenn kurz davor Gedanken kamen.
- **Code war direkt nach einem Neustart „nicht verfügbar“**, bis die Sandbox einmal geprüft war; `/ai/config` fragt sie jetzt vorher (gemerkt 30 s).
- Test `pack2131` (Lesemodus hält die Stelle) scheiterte unter Last selten, weil das erste Mausrad nach dem Umschalten verloren ging.
- **Stopp während eines Werkzeug-Aufrufs** bzw. ein Neustart ließ den Schritt für immer „laufen“; jetzt endet er als „Abgebrochen“.
- **Gemerkte Freigaben** nennen die Quelle von Code bzw. Notizen („Sandbox“, „Notizen“).
- **Einzeilige Begrüßung im KI-Modus** verbreiterte auf dem Handy die Seite; Werkzeug- und Denk-Popover ragten rechts hinaus.
- **Folgefrage nach einem Skript mit Bild scheiterte** mit Vision-Modellen bei OpenAI bzw. Anthropic: Dateien einer Antwort gingen als Bilder in der Rolle `assistant` mit. Jetzt stehen sie nur als Name im Text.
- **Animation bei Werkzeug-Aufrufen war nie zu sehen** (Nachtrag, Fund des Nutzers): MCP-Werkzeuge antworten in Millisekunden, die Statuszeile ließ die Phase sofort wieder fallen. Jetzt bleibt die Figur *Sternbild* bzw. *Pulsar* mindestens 1,2 s stehen; beim Warten auf die Freigabe die Wartefigur. Im schlichten Stil bewegt sich das Werkzeug-Symbol, laufende Aufrufe zählen die Sekunden.
- Test `ai25` scheiterte selten zufällig (Teilstring im Chiffrat).

**Sicherheit:** Befunde S-44 bis S-49 im Register, Bedrohungsmodell [security/MCP.md](security/MCP.md). Geheimnisse von MCP-Servern verschlüsselt und nie ausgegeben, SSRF-Schutz für Server von Benutzern bei jeder Verbindung, stdio nur für den Admin mit gefilterter Umgebung.

**Betrieb:** Compose-Datei mit dem zweiten Dienst `sandbox` und dem Volume `sandbox-sock`; neue Variablen `SANDBOX_SOCKET` und `PUBLIC_URL`. Plan: internes Planungsdokument

## 2.13.1 – 2026-10-13 · Status-Galaxie, KI-Spalte wie die Claude-App, Lesemodus bleibt an der Stelle, ziehbare Seitenleisten

**Vault-Graph**
- **Wächst mit vielen Notizen langsamer:** Etwa 200 statt 50 Notizen zählen so viel wie ein Vault. 16 Vaults mit 3000 Notizen: Größe 1,46 statt 2,52; mit wenigen Notizen bleibt alles wie in 2.13.0.
- Die zwischenzeitlich gebaute Anordnung nach Ordnern samt Regler „Abstand“ ist **verworfen** (Nutzer-Feedback: folgt der Form der Galaxie nicht); Anordnung wie in 2.13.0.

**Ask AI**
- **Verlauf der höchsten Reasoning-Stufe ohne Sprung** (Regler und Knopf *Nachdenken*): Das Bild war 250 % breit und wanderte um 250 %, also um anderthalb Kacheln; am Ende der Schleife sprang es um eine halbe. Jetzt genau eine Kachel pro Durchlauf mit gleichmäßigen Farbstopps.
- **Kein Ruckeln beim Öffnen:** Nach dem Seitenübergang startete die eigene Einblend-Animation der KI-Seite neu, die Seite blendete ein zweites Mal ein. Sie läuft jetzt nur noch ohne Übergang (Neuladen, reduzierte Bewegung). Der Sternen-Burst im Knopf *Nachdenken* feiert nur noch das Umschalten auf die höchste Stufe, nicht das Öffnen der Seite.
- **Ordner-Seite:** Das Eingabefeld sitzt auf derselben Höhe wie bei einem neuen Chat (gemessen: gleiche Position auf Desktop und Handy, mit und ohne Chats); die Chat-Liste ragt unten ins Bild. Ein Ordner, der nach dem Laden der Liste angelegt wurde (anderer Tab), wird gefunden statt „Ordner nicht gefunden“.
- **KI-Spalte wie in der Claude-App, jedes Symbol fest:** Einklappen oben links, darunter die Zeilen *Startseite*, *Neuer Chat*, *Chats durchsuchen*, *Archiv*; unten *Einstellungen* und darunter das **Profil** mit Bild und Namen (öffnet das Konto: Profil, Passwort, Geräte, Archiv, Abmelden). Eingeklappt bleiben alle sieben Symbole pixelgenau an ihrer Stelle – Ein- und Ausklappen ist derselbe Knopf am selben Ort, auch *Archiv* gibt es jetzt in der schmalen Leiste.
- **Kontodialog über dem Chat:** Vorher malte das Symbol der Begrüßung darüber (die Spalte ist `sticky`); der Dialog wird jetzt nach `<body>` portiert.
- **Status-Galaxie statt Claude-Code-Zeichen** (`screens/ai/StatusGalaxy.tsx`, `status-galaxy.ts`): Vor „Werkelt …“ läuft eine kleine Galaxie (26 px), je Phase eine eigene Figur – Spiralgalaxie beim Warten, umlaufende Sterne beim Nachdenken, Teleskop-Strahl bei der Websuche, einströmende Sterne beim Lesen der Seiten; Komet mit Sternbild (Werkzeuge) und Pulsar (Ausführen) liegen für später bereit. Beim Phasenwechsel fliegen die Sterne in die neue Figur.
- **Knöpfe oben rechts stehen fest:** Presets, Chat-Einstellungen, dann im neuen Chat der Geist (temporär), im Chat das ⋯-Menü. Vorher rückten alle eine Stelle, sobald aus dem neuen Chat ein Chat wurde. „Temporär“ steht als Etikett links davon.
- **Begrüßung immer in einer Zeile mit Symbol:** Lange Sätze („Noch ein paar Gedanken festhalten, admin?“) werden etwas kleiner gesetzt, statt umzubrechen (`lib/fit-text.ts`); vorher stand das Symbol allein darüber. Gilt auch auf der Startseite.
- **Gedächtnis merkt sich nicht mehr jede Frage** (`services/ai/memory-rules.ts`): Mit *Automatisch dazulernen* wertet der Server nur Nachrichten aus, in denen du etwas über dich sagst (Ich-Bezug, nicht bloß „erklär mir …“). Der Prompt verbietet Fragen und Themen als Fakten, mit Beispielen; „Fakten“ wie „Der Nutzer interessiert sich für …“ oder „möchte wissen …“ verwirft der Server. „Remember“ zählt nur als Aufforderung („remember that …“), nicht in „Do you remember …?“.

**Oberfläche**
- **Lesemodus bleibt an der Stelle:** Umschalten zwischen Bearbeiten und Lesen hielt die Position nicht, die Leseansicht sprang nach oben. Jetzt merken sich beide die oberste Quellzeile (`data-line` an jedem Block, `packages/markdown`), in beide Richtungen.
- **Archiv und Administration ohne Zoom:** Übersicht, Archiv und Administration blenden nur noch kurz über, die Kopfleiste bleibt an ihrem Platz (vorher zoomte der ganze Bildschirm heraus und wieder hinein). Erneut geöffnet zeigt das Archiv sofort seinen letzten Stand.
- **Seitenleisten in der Breite ziehen** (`components/ResizeHandle.tsx`, `lib/sidebar-width.ts`): im Vault links (Dateibaum) und rechts (Panel), im KI-Modus die Chat-Spalte. Ziehen an der Innenkante, Doppelklick setzt zurück, Pfeiltasten in 16-px-Schritten; sehr schmal gezogen klappt die Leiste ein wie in Obsidian. Pro Gerät gespeichert; auf dem Handy bleiben es Schubladen.

**Entfallen:** „Ausgeklappte Ordner im Vault beibehalten“ – wird schon pro Vault gespeichert (`vault.expanded.<id>`).

## 2.13.0 – 2026-10-12 · Ordner im KI-Modus, alle Fundstellen, weiche Übergänge

**Ask AI – Ordner wie Projekte in ChatGPT**
- **Ordner-Seite:** Ein Klick auf einen Ordner öffnet `#/ai/folder/<id>` mit Name, Eingabefeld und den Chats des Ordners. Die erste Nachricht legt den Chat direkt im Ordner an. Der Pfeil klappt den Ordner nur noch auf und zu; Rechtsklick bietet *Neuer Chat im Ordner* und *Ordner-Einstellungen …*.
- **Voreinstellungen pro Ordner** (Migration 18, `ai_folders.settings_json`): Modell, Nachdenken, Stufe, Websuche, System-Prompt und Parameter (Temperatur, Top P, Max. Tokens, Kontextlänge). Sie sind eine **Vorlage für neue Chats**: Der Server kopiert Modell, System-Prompt und Parameter beim Anlegen, die Eingabe übernimmt Nachdenken, Stufe und Websuche auf der Ordner-Seite. Bestehende Chats bleiben unverändert, auch beim Verschieben in den Ordner; außerhalb des Ordners bekommt die Eingabe ihre eigenen Werte zurück.
- **Höchste Reasoning-Stufe wie eine kleine Galaxie:** Im Regler läuft ein langsam fließender Verlauf in den Galaxie-Tönen (aus der Akzentfarbe), Sterne mit Vierstrahl-Glitzern erscheinen nacheinander und funkeln ruhig, ein Sternen-Burst begrüßt die Stufe, und alles blendet in rund einer Sekunde ein und wieder aus. Der Knopf *Nachdenken* zeigt es ebenfalls: fließender Verlaufsrand, sanfte Tönung, Leuchten und ein paar Sterne. Hell und dunkel gleichwertig.
- **Regler gleitet:** Füllung und Daumen wandern zwischen den Stufen weich (registrierte CSS-Eigenschaft `--fill-n`, gezeichneter Daumen), statt zu springen.
- **Hover vereinheitlicht:** *Nachdenken* und *Websuche* tönen sich eingeschaltet beim Hover gleich stark, innerhalb ihrer Pille. Vorher ragte der Hover von *Nachdenken* über den Rand (geteilte CSS-Klasse mit dem Denkblock), und *Websuche* hatte eingeschaltet keinen.

**Suche**
- **Jede Fundstelle einer Notiz:** Kommt ein Wort oder eine Phrase mehrfach vor, listen Startseite, Spotlight und die Vault-Suche jede Stelle mit eigenem Ausschnitt (nahe Stellen eines Absatzes teilen sich einen), und der Klick springt genau dorthin. Der Server scannt dafür den Text der Notizen, die FTS5 gefunden hat (`packages/shared/src/search-text.ts`, dieselbe Zählung im Client). Mehrere Wörter zählen, wo sie zusammenstehen; `"Phrasen"` in Anführungszeichen sucht genau diese.
- **Die Startseiten-Suche durchsucht auch die KI-Chats** (wie Spotlight, gleiche Einstellung).
- **Einfach lostippen** öffnet auf der Startseite die Suche mit dem getippten Text (neue Einstellung *Tippen öffnet die Suche*, an).

**Oberfläche**
- **Weiche Übergänge** zwischen Startseite, KI-Modus, Vault und Administration (View Transitions API: der alte Screen blendet aus, der neue ein; ohne API oder mit reduzierter Bewegung wie bisher).
- **Vault wieder öffnen = dieselbe Stelle:** Pro Notiz merkt sich das Gerät Scrollposition, Cursor und Lese- bzw. Bearbeitungsansicht (`vault.view.<vaultId>`, die letzten 50 Notizen).
- **Startseite ruckelt nicht mehr** beim Zurückkehren: Platz für den Scrollbalken ist reserviert (vorher verschob er die Seite um einige Pixel, sobald die Vault-Liste kam), Vault-Liste, Notiz-Widget und die Höhe eigener Widgets kommen aus dem Speicher.
- **Rechtsklick auf eine Gruppe** der Startseite öffnet dasselbe Menü wie ihre drei Punkte (auch Long-Press).
- **Spotlight liegt über dem Vault-Graphen** (vorher öffnete es sich unsichtbar darunter); ⌘/Strg+F öffnet über dem Graphen Spotlight statt der Browsersuche.

**Vault-Graph**
- **Verlinkte Vaults liegen beieinander, in jeder Form und auch bei wenigen Vaults:** Die Anordnung geht jetzt nach echtem Abstand (jede Gruppe probiert jeden Startplatz, danach Tausch-Verbesserung) und bietet verlinkten Vaults zusätzliche, dichtere Plätze an. Vorher lag eine Kette auf einem Arm der Spirale; mit wenigen Vaults lagen Nachbarn dort weiter auseinander als zwei beliebige Vaults. Notizen mit Link in einen anderen Vault neigen sich zu ihm hin, sodass die Wolken eine Brücke bilden.
- **Leistungsmodus aus = wieder schnell:** Das Umschalten verlor den WebGL-Kontext des weiterverwendeten Canvas, danach zeichnete der Prozessor alle Sterne samt Schein. Der Kontext bleibt jetzt erhalten; ein vom Browser entzogener wird wiederhergestellt. Betraf auch die Galaxie der Anmeldeseite und (unter StrictMode) jeden Dev-Build.

**Fixes**
- **Y und Z in Tastenkürzeln** auf deutschen Tastaturen: Die Aufnahme speicherte die Taste nach US-Position (`e.code`), Editor-Kürzel lösten dadurch auf der jeweils anderen Taste aus. Jetzt zählt der Buchstabe auf der Taste (`e.key`; mit Alt über die Tastaturbelegung). Mit Y oder Z aufgenommene Kürzel bitte einmal neu aufnehmen.
- **Kein Aufblitzen der Serverfarbe beim Neuladen**, wenn die eigene Akzentfarbe „Standard“ ist: Der Cache merkt sich, dass er von einem angemeldeten Konto stammt.
- **Getippter Text ging verloren,** wenn man in einen gerade geöffneten, noch ladenden Chat tippte: Die Ansicht tauschte danach das Eingabefeld (unten → leerer Chat in der Mitte). Das neue Feld übernimmt den Text jetzt.
- **Frisch freigegebenes Modell:** Kannte die geladene Modellliste das Modell eines Chats noch nicht (gerade vom Admin freigegeben), antwortete das Standardmodell. Die Liste wird dann vor dem Senden neu geladen.
- Seitenwechsel: Ein zweiter schneller Wechsel brach den ersten Übergang ab und warf dabei einen Seitenfehler („Transition was skipped“), und der Zwischen-Screen wurde übersprungen (ein temporärer Chat blieb so bestehen). Beides behoben.

**Administration**
- **Claude Code deinstallieren** (*Administration → KI*, `DELETE /admin/ai/claude-code`, Audit `ai.claudecode.uninstall`): bricht laufende Antworten und Anmeldungen ab, meldet alle Claude-Abo-Verbindungen ab und löscht `DATA_DIR/claude-code`. Die Verbindungen und ihre Modelle bleiben (abgemeldet).

## 2.12.0 – 2026-10-11 · Websuche als Werkzeug

**Ask AI – Websuche**
- **Das Modell sucht selbst:** Mit eingeschalteter Websuche bekommt das Modell das Werkzeug `web_search` (natives Function Calling). Es sucht, wenn es unsicher ist oder mehr Informationen braucht, auch mitten im Nachdenken und mehrmals mit genaueren Begriffen, wie bei ChatGPT und Open WebUI.
  - Gilt für OpenAI-kompatible Server, Ollama, Anthropic und das ChatGPT-Abo.
  - Die Quellen aller Suchen sind fortlaufend nummeriert, die Statuszeile zeigt jede Suche.
  - Höchstens 4 Runden mit je 3 Suchen.
  - Modelle ohne Werkzeuge und das Claude-Abo suchen wie bisher einmal vor der Antwort.
  - Neue Admin-Einstellung *Art der Websuche*: „Das Modell sucht selbst (Werkzeug)“ (Standard) oder „Einmal vor der Antwort suchen“.
- **Mehrere Denkrunden:** Denkt ein Modell nach Text oder einer Suche erneut nach, erscheint auch diese Runde an ihrer Stelle, live und danach aufklappbar („Hat N s nachgedacht · M Suchen“, darin Gedanken und Suchen in ihrer Reihenfolge). Text davor und danach steht als eigener Absatz, vorher klebte er zusammen.
- **Kontextlänge beachtet:** Die Werkzeug-Suche kürzt Seitentexte auf den freien Platz im Kontextfenster und lehnt weitere Suchen ab, wenn es voll ist.
- **Abgeschnittene und leere Antworten erklärt:** Erreicht eine Antwort die Token-Grenze, steht darunter „Abgeschnitten“ mit Abhilfe. Das gilt auch für die Vorgabe der Ollama-Modelfile, z. B. `num_predict 2048`. Endet ein Modell ganz ohne Antwort, kommt ein Fehler mit Hinweis statt Stille. Bei Ollama passiert das, wenn die Vorlage eines Modells Werkzeug-Aufrufe verschluckt.
- **Keine Suche mehr nach „Warum“ oder „Wer“:** Die erzeugten Suchanfragen enthalten die inhaltlichen Begriffe der Frage. Anfragen nur aus Frage- und Füllwörtern werden verworfen. Vorher lieferten kleine Aufgaben-Modelle teils nur das Fragewort, und die Suche landete bei Duden.

**Claude-Abo**
- Das Modell bekommt die E-Mail-Adresse des angemeldeten Claude-Kontos nicht mehr als Kontext (S-41). Claude Code legte sie aus seiner Konfiguration neben den System-Prompt. Die Administration zeigt die Adresse weiter an.

## 2.11.1 – 2026-10-11 · Sicherheitsupdate

Ergebnis einer Sicherheitsprüfung in drei Runden (Code-Analyse, Scanner, frische Durchsicht) samt Test der Claude-Code-Integration mit einem echten Abo. Jeder Befund hat einen Regressionstest; Register, Ursachen und Restrisiken: `docs/security/FINDINGS.md`.

**Kritisch**
- **Vault-Import las Dateien vom Server** (S-05): libarchive erkennt auch Formate, deren Einträge auf Dateien des Servers verweisen. Ein so präpariertes „Archiv“ übernahm Server-Dateien in den neuen Vault. Jetzt werden nur ZIP, 7z und RAR angenommen; TAR (auch komprimiert) ist vorübergehend aus, bis der Server es mit dem eigenen Parser liest (S-30, S-36).
- **maplibre-gl** auf 6.13 (XSS-Lücke im eigenen Sanitizer der Kartenbibliothek, S-22).

**Rechte und Daten**
- Versteckte Ordner (`.vault`, `.obsidian`, `.trash`) sind über die Dateirouten nicht mehr erreichbar: Editoren konnten die Owner-Einstellungen und Snippets überschreiben, Viewer gelöschte **kennwortgeschützte** Notizen im Papierkorb lesen (S-01, S-02).
- Kennwortschutz unabhängig von Groß-/Kleinschreibung und Unicode-Schreibweise (S-03); Symlinks führen nicht mehr aus dem Vault heraus (S-04).
- Einladungen geben nur noch Vaults frei, die dem Ersteller gehören; Nutzerverwalter sehen und ändern keine Einladungen mit Vault-Freigaben (S-08) und können Konten mit Admin-Rechten wie „Gruppen verwalten“ nicht mehr übernehmen (S-26).
- Abmelden, Sitzung widerrufen, Passwort ändern und Sitzungsablauf trennen offene Echtzeit-Verbindungen; Download-Tickets enden mit der Sitzung (S-09).
- Fehlversuchsgrenze beim Entsperren (Kennwortschutz, Archiv-PIN) hält auch bei parallelen Anfragen (S-25); Login-Drosselung gilt für alle Schreibweisen eines Namens (S-07).
- Echtzeit-Verbindungen von fremden Seiten erhalten kein Anmelde-Cookie (S-10); vor der Anmeldung nur kleine Anfragen (S-11).

**Ask AI und Claude Code**
- Bilder in KI-Antworten werden nie geladen, auch nicht kurz (Datenabfluss per Prompt-Injection, S-13); Webseiten der Websuche stehen nicht mehr im System-Prompt und können ihren Block nicht verlassen (S-14).
- Claude Code läuft zusätzlich mit `--safe-mode` und `--restricted` (keine lokalen Anpassungen, keine Code-Werkzeuge), den System-Prompt bekommt es als private Datei statt über die Kommandozeile, jedes Konto hat ein eigenes `TMPDIR`; jede Antwort läuft in einem frischen, leeren Ordner außerhalb des Daten-Volumes, und Anweisungsdateien im Konto-Ordner werden vorher entfernt (S-18, S-19; am echten Abo mit Claude Code 2.1.296 geprüft).
- Eine Claude-Verbindung hing nach einem Startfehler bis zum Neustart (S-18); Installation prüft die Versionsnummer, Login-Code nur einzeilig, Anmeldeadresse nur von Anthropic (S-20, S-21). Wird der Inhaber eines Claude-Abos gelöscht, wird das Abo abgemeldet.
- PDF-Anhänge mit Seiten- und Zeitgrenze (S-23); SSRF-Schutz kennt IPv6-Tunnel- und Übergangsadressen (S-16); gespeicherte Schlüssel verlangen das volle GCM-Tag (S-24).

**Sonstiges**
- CSS-Snippets: Sanitizer gegen Escapes und `image-set()` gefestigt; `url("data:…")` bleibt jetzt erhalten (S-12). Links aus Notizen/KI öffnen nur `http(s)`/`mailto` (S-15). PDF-Export höchstens 2 gleichzeitig, 60 s; Einbettungen höchstens 200 je Darstellung (S-06). Eigene Reihenfolge nur für vorhandene Ordner, beim Import zählen Ordner zur Dateigrenze (S-28).
- Warnung beim Start, wenn `AI_MOCK` oder `AI_CLAUDE_SHARE_ALL` gesetzt ist (S-17).
- Weitere Härtungen aus den Gegenprüfungsrunden: anonyme Body-Grenze unabhängig von Schreibweise und Chunked-Übertragung, PDF-Zähler bei Startfehlern, CSS-Filter gegen doppelte Escapes und offenes `url(`, Schutzoptionen von Claude Code werden nach einem Fehlschlag erneut erkannt (S-31–S-38).
- **Vorübergehend:** Vault-Import nur ZIP, 7z und RAR (TAR aus, S-36).

**Update-Hinweis:** Hinter einem Reverse Proxy muss der `Host`-Header ankommen (NPM, SWAG: ja), sonst fehlt der Web-Oberfläche die Echtzeit; alternativ `TRUST_PROXY=true` mit `X-Forwarded-Host`. Claude Code unter *Administration → KI* aktualisieren.

## 2.11.0 – 2026-10-11 · Bases verhalten sich wie in Obsidian

Bases wurden anhand von Obsidian 1.14.4 (lokal installierte App) und dem offiziellen Maps-Plugin nachgebaut. Details und bewusste Grenzen stehen in `docs/BASES.md`.

**Ask AI: Websuche**
- **Suchmaschinen wählbar:** Unter *Administration → KI* lassen sich die SearXNG-Suchmaschinen eintragen oder per „Verfügbare laden“ anklicken, dazu optional eine Suchsprache. Hintergrund: Was in der SearXNG-Oberfläche eingeschaltet ist, steht nur im Browser-Cookie und gilt nicht für die API-Abfragen des Servers.
- **Gesperrte Suchmaschinen werden genannt** („brave: too many requests“, „duckduckgo: CAPTCHA“) – beim Testen und in der Antwort, wenn die Suche nichts findet.
- **Kein Füllwort-Fallback mehr:** Findet die Suche nichts, kürzt sie nur noch auf Schlüsselwörter. „Was ist Linux?“ sucht „Linux“, nicht mehr „Was“ (das lieferte den Wikipedia-Artikel „Was“).

**Stabilität**
- **Keine verlorenen Änderungen mehr durch verspätete Datei-Ereignisse:** Kam das Watcher-Ereignis eines älteren Speichervorgangs an, während eine neuere Änderung gerade gespeichert wurde, konnte der alte Inhalt als „externe Änderung“ zurückgespielt werden – die neue Änderung (z. B. eine Zelle in einer Base, aber auch normales Tippen) war weg. Der Server wartet jetzt auf laufende Speichervorgänge und entscheidet erst dann.

**Formeln und Filter**
- **Werte wie in Obsidian:** Links, URLs und Datumsangaben im Frontmatter werden erkannt, `tags` sind Tags (`#buch` passt auch auf `#buch/kinder`). `file.name` zeigt Notizen ohne „.md“, neu sind `file.fullname` und `file.file`.
- **Vergleiche:** `==` vergleicht locker (`5 == "5"`, Link == Datei, Datum == „2025-05-01“); `<`, `>` mit leeren Werten bleiben leer; Datum ± „1d“/„2 weeks“, Datum − Datum = Dauer mit `.days` usw.
- **Funktionen:** genau Obsidians Satz mit denselben Regeln: falscher Typ → verständlicher Typfehler, Methoden auf leeren Werten → leer, `random()`, `date("20250102")`, `list.containsAll([…])`, `object.filter()/map()`, `tag.matches()`. Formeln, die sich gegenseitig aufrufen, melden Endlosschleifen.
- **Filter-Editor:** alle Operatoren von Obsidian, jeweils auch verneint („beginnt nicht mit“, „hat Tag nicht“ …), „enthält eines/alle von“, „hat Eigenschaft“; Werte wie `[[Notiz]]` werden zu `link("Notiz")`.
- **Formel-Editor mit Vorschlägen** wie in Obsidian: Funktionen, Eigenschaften, `file.`/`formula.`/`note.`/`this.`-Felder und Methoden; Syntaxfehler erscheinen sofort. Gilt für Formeln, eigene Zusammenfassungen (jetzt auch im Eigenschaften-Panel bearbeitbar), freie Filter und den Kartenmittelpunkt.
- **Ausdrücke streng wie Obsidian:** `a ? b : c`, `{…}`, `===` und unäres `+` sind (wie dort) Syntaxfehler.
- **Gegen das echte Obsidian geprüft:** Obsidian 1.14.4 hat isoliert denselben Test-Vault ausgewertet; 3.003 Formelwerte, 12 Ansichten, 168 Zusammenfassungen, Suche und „Neu“ stimmen exakt überein (dauerhafter Regressionstest). Dabei angeglichen: Reihenfolge von `file.links`, `file.tags`, `file.backlinks`, `unique()`, ungültige Datumswerte, Markdown-Links in `<…>`, Suche.
- **Auch das Schreiben gegen Obsidian geprüft:** 33 Änderungen an der .base, 14 Frontmatter-Änderungen (Zelle, Kanban), Kartenkonfiguration samt Markern und der Filter-Editor ergeben dieselbe Datei wie Obsidian. Dabei angeglichen: Reihenfolge neuer Schlüssel einer Ansicht, geleerte Zellen bleiben als leere Eigenschaft (`land:`), Listen als `[x]`, im Filter-Editor nur die Operatoren des Eigenschaftstyps, neue Bedingungen werden erst mit Wert gespeichert.
- **Bedienung wie in Obsidian:** Klick auf den Spaltenkopf sortiert (A→Z, Z→A, aus), das Spaltenmenü liegt auf dem Rechtsklick und hat Obsidians Reihenfolge und Texte; „Zusammenfassen...“ zeigt die Werte gleich mit; ein Klick in eine Zelle bearbeitet sie, Pfeiltasten wandern zwischen Zellen; Rechtsklick auf Karten, Kanban-Karten und Dateilinks öffnet das Dateimenü (Umbenennen, Verschieben, Pfad kopieren, Löschen). Typnamen „Kontrollkästchen“ und „Datum und Uhrzeit“ wie in Obsidian.
- **Texte und Abläufe wie Obsidian:** Begriffe aus Obsidians deutscher Übersetzung („Sicht“, „Galerie“, Fehlermeldungen wörtlich), Maps-Optionen englisch wie im Plugin. „Neue Base“ legt sofort eine leere „Unbenannt.base“ an und markiert den Titel; „Sicht hinzufügen“ legt eine Tabelle „Sicht“ an und öffnet die Einstellungen mit Layout-Auswahl; neue Formeln/Zusammenfassungen ohne Namensdialog („Unbenannt“, „new summary“); Filter-Menü mit „Alle Sichten“ und „Diese Sicht“.
- **Filter-Editor exakt wie Obsidian:** angebotene Operatoren, Reihenfolge und Beschriftungen je Eigenschafts- bzw. Formeltyp (gegen das laufende Obsidian für 25 Eigenschaften und 233 Formeln gemessen), Typerkennung wie Obsidian, nicht darstellbare Bedingungen als Ausdruck.
- **Kanban-Spalten ziehen** schreibt die Reihenfolge wie Obsidian (an derselben Stelle der Sicht, „Keine“ als leerer Eintrag) – gegen das laufende Obsidian gemessen.
- **Karte:** Rechtsklick auf einen Marker zeigt wie das Maps-Plugin das Dateimenü, „Copy coordinates“ und „Delete file“. **Eigenschaftstypen** werden wie in Obsidian mit den eingebauten Typen (`aliases`, `cssclasses`, `tags`) in `types.json` geschrieben.
- **Zellen und Kanban schreiben das Frontmatter wie Obsidian** (byte-gleich zu `processFrontMatter` gemessen).
- **Ansicht umbenennen** passt Links und Einbettungen `![[x.base#Ansicht]]` in anderen Notizen an.
- **Fehler in der .base-Datei** werden wie in Obsidian gemeldet (z. B. „„name“ fehlt oder ist ungültig in Ansicht 1“).

**Ansichten**
- **Gespeichert wie in Obsidian:** Eigenschaften ohne `note.` (`property: status`), Sortieren aus dem Spaltenkopf setzt die Eigenschaft an die erste Stelle, ohne Sortierung nach Dateiname, leere Werte immer zuletzt.
- **Werkzeugleiste:** Ergebnis-Menü mit Limit, „Alle anzeigen“, Kopieren (Tabelle) und CSV-Export; Suche in den angezeigten Eigenschaften; Gruppieren mit A→Z, Z→A und **Manuell** (Gruppen ein-/ausblenden, ordnen, hinzufügen); Ansicht als Standard festlegen; Name der Ansicht wird geprüft.
- **Tabelle:** Zeilenhöhe, Spaltenmenü mit Sortieren, Gruppieren, Zusammenfassen, Eigenschaftstyp, Anzeigename/Formel, Spaltengröße; Zusammenfassungen je Typ (Summe, Durchschnitt, Median, Frühestes, Abgehakt, Leer …) und eigene; Entf leert eine Zelle; ⌘/Strg+Z macht Änderungen rückgängig.
- **Karten:** erste Eigenschaft als Titel, alle anderen mit Namen; Bild aus Link, Datei, URL oder `#rrggbb`-Farbe; Kartengröße 50–800, Bildformat 0,25–2,5.
- **Liste:** Nummern/Aufzählung/keine, Eigenschaften einrücken, eigenes Trennzeichen.
- **Kanban:** Spalte „Keine“ zuerst; bei manueller Reihenfolge nur die gewählten Spalten (auch leere); Spalte per Rechtsklick ausblenden oder „Gruppen bearbeiten …“; Listen-Eigenschaften bekommen beim Verschieben eine Liste; nach Formel oder Datei-Eigenschaft gruppiert nur lesbar.
- **Karte (wie das Maps-Plugin):** Marker in Farbe (`markerColor`) mit Symbol (`markerIcon`), Popup beim Überfahren, Klick öffnet die Notiz; Rechtsklick: neue Notiz an dieser Stelle, Koordinaten kopieren, Mittelpunkt/Zoom festlegen; `center` als Formel, Zoomgrenzen, Höhe im eingebetteten Zustand, eigene Kacheln (auch mehrere übereinander und Vektor-Stile) – hell und dunkel getrennt. Standard-Hintergrund wie im Plugin: OpenFreeMap (hell „bright“, dunkel „dark“); `MAP_TILE_URL` setzt einen anderen.
- **„Neu“ wie in Obsidian:** legt sofort „Unbenannt“ an und öffnet die Notiz in einem schwebenden Editor an der Base (Titel markiert, Hinweis „herausgefiltert“ live; auf dem Handy in einem Tab); Ordner und Eigenschaften der neuen Notiz kommen aus den Filtern (`newItemFolder`, `newItemTemplate` möglich), angezeigte Eigenschaften werden leer angelegt; passt die Notiz nicht zu den Filtern, gibt es einen Hinweis.
- **Befehle:** „Neue Base einfügen“ (legt eine Base an und bettet sie an der Cursorposition ein), „Base: Tabelle in Zwischenablage kopieren“, „Ansicht wechseln …“, „Ansicht hinzufügen“, „Element hinzufügen“.
- `![[x.base#Ansicht]]` zeigt die genannte Ansicht (fehlt sie, kommt „Ansicht … nicht gefunden“); `base`-Codeblöcke mit Tabs werden gelesen.

---

## 2.10.5 – 2026-10-10 · Vault-Graph wächst nach und nach, ohne Obergrenze

**Vault-Graph**
- **Wächst langsamer und ohne Ende:** Jeder Vault macht die Galaxie nur ein kleines Stück größer und voller, etwa alle 50 Notizen kommt noch einmal so viel dazu. Das Wachstum wird mit der Zeit langsamer, hört aber nie auf; die feste Grenze „ab 8 Vaults voll“ aus 2.10.4 entfällt. Rund 16 Vaults sind so groß wie die Galaxie der Anmeldeseite.
- **Nicht gequetscht:** Ist die Galaxie größer als der Bildschirm, zeigt die Startansicht sie etwas weiter von außen, und man kann weiter herauszoomen, bis sie ganz zu sehen ist.
- **Partikel wie auf der Anmeldeseite:** Im direkten Vergleich (gleiche Form, Farbe und Fenstergröße) lagen die Sterne im Graphen dichter, die Arme wirkten wie leuchtende Bänder. Die Sternzahl richtet sich jetzt nach der Fläche, die die Galaxie auf dem Bildschirm einnimmt, damit sie genauso locker aussieht wie auf der Anmeldeseite; eine größere Galaxie hat entsprechend mehr Sterne, höchstens doppelt so viele wie die Anmeldeseite.
- **Langsameres Gleiten:** Eine neue Größe stellt sich in gut 3 Sekunden ein statt in knapp einer.

---

## 2.10.4 – 2026-10-10 · „Zurück zu …“ nach einem Ortswechsel, Vault-Graph so voll wie die Anmeldeseite (nicht ausgeliefert, in 2.10.5 enthalten)

**Navigation**
- **„Zurück zu …“:** Führt ein Link in einen anderen Vault (`[[Vault:…]]`, `obsidian://`) oder ein Klick im Vault-Graphen an einen anderen Ort, erscheint oben mittig eine Meldung „Zurück zu {Name}“. Ein Klick führt zurück zur Notiz, zum Vault oder zur Übersicht, von der man kam. Ein Balken in der Akzentfarbe läuft in 8 Sekunden ab, danach verschwindet die Meldung; mit der Maus darauf hält der Balken an. Links zu Notizen im selben Vault zeigen keine Meldung.

**Vault-Graph**
- **So voll wie die Anmeldeseite:** Sterne, Nebelwolken und Größe richten sich nur noch nach der Zahl der Vaults, nicht nach der Zahl der Notizen. Ohne Vaults ist nur der Kern zu sehen, mit jedem Vault wird es voller, ab 8 Vaults sieht der Graph aus wie die Galaxie der Anmeldeseite.
- **Akzentleuchten:** Der Graph hat jetzt dasselbe Leuchten in der Akzentfarbe oben links wie die Anmeldeseite.

---

## 2.10.3 – 2026-10-10 · Verbundene Vaults liegen beieinander, Rotation per Leertaste, Kanten nur bei Referenz, lesbare Vault-Links

**Vault-Graph**
- **Anordnung:** Vaults, die sich verlinken, liegen beieinander. Eine Kette (A → B → C) läuft in der Spirale und der Balkenspirale als Strang auf einem Arm von innen nach außen. Im Ring liegen sie nebeneinander, in der irregulären Galaxie im selben Klumpen, in der elliptischen dicht beieinander. Unverbundene Vaults füllen die übrigen Plätze.
- **Kanten nur bei Referenz:** Ein Link verbindet nur die verlinkende Notiz mit der Zielnotiz (bei `[[Vault:]]` mit dem Ziel-Vault). Die Vaults selbst werden nicht mehr miteinander verbunden, und die Hilfslinien entlang der Arme entfallen. Es bleiben die Linien vom Kern zu jedem Vault und von Ordnern zu ihrem Inhalt.
- **Rotation anhalten:** Die Leertaste oder ein neuer Knopf in der Leiste hält die Drehung an und setzt sie fort. Das Kürzel lässt sich in den Einstellungen unter „Tastenkürzel“ ändern, auch auf eine einzelne Taste.

**Editor und Lesen**
- **Vorschläge beim Zurückklicken:** Wer in einen angefangenen Link (`[[…]]`) zurückklickt, bekommt die Vorschläge wieder. Ein leeres `[[]]` bleibt in der Live-Vorschau sichtbar, damit man hineinklicken kann.
- **Lesbare Vault-Links:** `[[Gaming:]]` liest sich in der Leseansicht und der Live-Vorschau als „Gaming“, `[[Gaming:Listen/Meine Spiele]]` als „Meine Spiele“. Ein Alias hat weiter Vorrang.
- Links in einen gerade erst angelegten Vault werden ohne Neuladen erkannt.

---

## 2.10.2 – 2026-10-10 · Vault-Graph live mit Animation, weniger Sterne, Link-Vorschläge im App-Design

**Vault-Graph**
- **Live:** Der offene Graph zeigt neue, gelöschte und neu verlinkte Vaults, Ordner und Notizen innerhalb weniger Sekunden, ohne Ansicht oder Zoom zurückzusetzen.
- **Animation:**
  - Neue Knoten ploppen mit einem Ring in der Akzentfarbe auf und zeigen kurz ihren Namen.
  - Entfernte Knoten schrumpfen und verblassen samt ihren Verbindungen.
  - Neue Links wachsen vom Quellknoten aus und leuchten kurz auf.
  - Verschobene Vaults gleiten an ihren neuen Platz, die Galaxie wächst und schrumpft weich.
- **Änderungen seit dem letzten Öffnen** werden beim nächsten Öffnen ebenso animiert.
- **Stabile Positionen:** Eine neue Notiz verschiebt keine anderen Knoten und keinen Staub mehr.
- **Weniger Sterne:** Ohne Vaults sind nur der gelbe Kern und wenige Partikel in der Akzentfarbe zu sehen. Bei wenigen Vaults sind es deutlich weniger Sterne und Nebelwolken.

**Editor**
- Die Vorschläge für interne Links (`[[`) sehen aus wie die Menüs der App:
  - Abschnitte „Notizen“, „Anhänge“ und „Vaults“.
  - Icons pro Art.
  - Ordner klein unter dem Namen.
  - Sanfte Auswahl statt vollflächiger Akzentfarbe.
  - Treffer-Zeichen in der Akzentfarbe.

---

## 2.10.1 – 2026-10-10 · Vault-Graph überall per Tastenkürzel, wächst mit dem Inhalt, KI-Chats in Spotlight, Vorschläge für interne Links

**Vault-Graph**
- **Tastenkürzel ⌘/Strg+Shift+G** öffnet und schließt den Graphen überall: Übersicht, Vault, Ask AI, Administration. Es ist unter *Einstellungen → Tastenkürzel* änderbar, und im Vault steht der Befehl auch in der Befehlspalette.
- **Weicher Übergang:** Der Graph blendet beim Schließen aus (auch nach einem Klick auf einen Knoten), statt abrupt zu verschwinden.
- **Wächst mit dem Inhalt:** Wenige Vaults und Notizen ergeben eine kleine, lockere Galaxie. Ab etwa 700 Knoten füllt sie den Raum, und auch die Zahl der Sterne wächst mit.
- **Zahnrad in der Leiste** öffnet *Einstellungen → Galaxie* über dem Graphen. Eine Formänderung gilt sofort, und Esc schließt zuerst die Einstellungen.

**Spotlight**
- Sucht standardmäßig auch in den eigenen KI-Chats (Titel und Nachrichten, ohne archivierte und temporäre). Die Treffer zeigen einen Textausschnitt, ein Klick öffnet den Chat.
- Abschaltbar unter *Einstellungen → Spotlight → KI-Chats durchsuchen*.

**Editor**
- *Rechtsklick → Einfügen … → Interner Link* schlägt wie in Obsidian sofort die vorhandenen Notizen und Dateien vor.
- Beim Tippen von `[[` erscheinen auch die anderen Vaults. Die Auswahl eines Vaults fügt `Vault:` ein und schlägt danach dessen Notizen vor (`[[Vault:Notiz]]`). `[[Vault:]]` allein verweist auf den Vault.

**Geprüft und behoben beim Testen**
- Das neue Kürzel löste im Vault zweimal aus: Der Workspace-Listener hängt am selben `window` und öffnete den Graphen gleich wieder. Globale Befehle markiert jetzt `global: true`.
- Globale Kürzel (Einstellungen, Ask AI, Spotlight, Vault-Graph) griffen auch während der Kürzel-Aufnahme in den Einstellungen und überstimmten eigene Belegungen. Jetzt schweigen sie während der Aufnahme, und hat der Nutzer dieselben Tasten einem anderen Befehl gegeben, gewinnt seine Wahl (`globalHotkeyPressed`).
- „Interner Link“ aus dem Menü: CodeMirror schloss die Vorschläge wieder, weil der Menüklick dem Editor kurz den Fokus genommen hatte. Sie starten jetzt kurz verzögert.
- Chat-Ausschnitte zeigten rohes Markdown (`**Paris**`). Sie zeigen jetzt reinen Text.
- Last mit 1800 Knoten und 1500 Vault-Links:
  - `/vaults/universe` rund 10 ms.
  - Zeichnen rund 1,6 ms pro Frame im Leerlauf und unter 9 ms beim Zoomen.
  - Kein WebGL-Leck nach 20-mal Öffnen und Schließen.

---

## 2.10.0 – 2026-10-10 · Galaxie-Formen und Leistungsmodus, Vault-Graph, Links zwischen Vaults, KI-Modus ohne Sprung

**Galaxie**
- **Fünf Formen:** Spiralgalaxie (Standard, unverändert), Balkenspiralgalaxie (zwei Arme an einem Balken durch den Kern), irreguläre Galaxie (Klumpen ohne Arme), elliptische Galaxie (weiche ovale Wolke) und Ringgalaxie (heller Kern, Lücke, Sternenring).
- **Leistungsmodus:** etwa 700 statt 3000 Sterne, kein WebGL-Leuchten und keine Wolken, keine Drehung und kein Schimmer, keine Himmels-Verläufe, Pixeldichte 1.
- Der Admin legt beides unter *Administration → Server* als Standard fest. Benutzer überschreiben es im neuen Tab *Einstellungen → Galaxie*; auf der Anmeldeseite gilt das für Geräte, auf denen sie schon angemeldet waren.

**Vault-Graph**
- Neues Orbit-Symbol in der Kopfzeile der Übersicht: alle eigenen Vaults als eine Galaxie, mit dem Servernamen im Kern, den Vaults als Hubs und ihren Ordnern und Notizen.
- Links zwischen Vaults verbinden die Vaults und, falls bekannt, die beiden Notizen.
- Ein Klick öffnet Vault, Notiz oder Ordner (der Ordner wird im Dateibaum aufgeklappt und kurz markiert).
- Archivierte und aus der Suche ausgeblendete Vaults sowie gesperrte Notizen fehlen. Pro Vault werden höchstens 3000 Einträge gezeigt.

**Links in andere Vaults**
- `[[Vault:Ordner/Notiz]]` bzw. `[[Vault:]]` und `obsidian://open?vault=…&file=…` öffnen den anderen Vault an der Notiz.
- Solche Links legen keine Notiz an und erscheinen in der Leseansicht nicht als unaufgelöst.

**Fix**
- **KI-Modus:** Beim ersten Öffnen in einer Session sprang das Eingabefeld nach oben, weil Banner und Vorschläge erst nach dem Laden der Konfiguration erschienen. Der Bildschirm erscheint jetzt erst vollständig, und die Übersicht lädt die Konfiguration vorab.

---

## 2.9.0 – 2026-10-10 · Claude-Abo zeigt Gedanken und Tokens, eine Denkanzeige mit zwei Stilen, KI-Seitenleiste wie in Chat-Apps, hellere Sterne im Login

**KI-Modus**
- **Claude-Abo: Gedanken und Tokens sind zurück.**
  - Claude Code fordert im Hintergrundmodus keine Gedanken an, und neuere Modelle lassen sie dann weg. Der Server fordert die Zusammenfassungen jetzt an (`showThinkingSummaries`).
  - Die Gedanken laufen dadurch wieder mit, und der Status zählt Tokens.
  - Die Ausgabe-Tokens werden robuster ermittelt (auch aus `modelUsage` bzw. der Usage der Nachrichten).
- **Eine Denkanzeige statt zwei Zeilen:**
  - Neue Auswahl *Ask AI → Statusanzeige während der Antwort*: „Denke nach …“ oder Claude-Code-Stil („✻ Grübelt … (4 s · ↓ 120 Tokens)“).
  - Beide schimmern.
  - Ein Pfeil daneben klappt den Denkprozess live auf. Der Zustand bleibt für „Hat 12 s nachgedacht“ danach erhalten (Startwert: *Gedanken ausgeklappt zeigen*).
  - Die Einstellung *Denkprozess live zeigen* entfällt.
- **Seitenleiste wie in gängigen Chat-Apps:**
  - Oben stehen Home und Einklappen. Darunter die Zeilen „Neuer Chat“, „Chats durchsuchen“ und „Archiv“, dann Ordner (mit `+`) und der Verlauf nach Datum; unten links das Zahnrad.
  - Eingeklappt bleibt eine schmale Leiste (Home, Ausklappen, Neuer Chat, Suchen, Zahnrad). Home und Zahnrad bleiben dabei exakt an ihrer Stelle.
  - Der Kopf beginnt mit der Modellwahl. Auf dem Handy bleibt alles wie bisher.

**Galaxie (Anmeldeseite)**
- **Heller Look:** Die kleinen Sterne heben sich jetzt wie im Dunkeln ab: satterer, etwas tieferer Punkt, heller Kern und ein engerer, dichterer Schein statt breiter, blasser Höfe. Der dunkle Look ist unverändert.

---

## 2.8.2 – 2026-10-10 · Fixes: ⌘/Strg+F, Home-Knopf im KI-Modus, Galaxie-Namen übersetzt, Hover, „Temporär“, Statuszeile beim Nachdenken

**Startseite**
- **⌘/Strg+F öffnet die Suche robuster:** Das Kürzel lauscht jetzt auf Seitenebene in der Capture-Phase (Startseite und Archiv). Es fängt die Taste ab, bevor andere Teile der Seite sie sehen, und fokussiert das Feld auch dann wieder, wenn es schon offen ist.
- Im eigenen Widget (Sandbox) gibt die Sandbox das Kürzel an die Seite weiter.

**Galaxie (Anmeldeseite)**
- Die Namen der Notizen erscheinen auf Englisch, wenn das System nicht auf Deutsch steht, z. B. „Second Breakfast“, „You shall not pass!“.
- **Hover-Fix:** Dreht sich ein markierter Knoten unter der ruhenden Maus weg, verliert er die Markierung. Knoten, die unter die Maus wandern, werden markiert.

**KI-Modus**
- **Home-Knopf ganz oben links** wie in den Vaults: bei offener Seitenleiste vor „Neuer Chat“, sonst als erster Knopf im Kopf.
- **„Temporär“** steht nicht mehr mitten im Kopf. Der Geister-Knopf rechts wird zur Pille „Temporär“, solange der Modus an ist.
- **Nachdenken:**
  - Die Statuszeile („✻ Grübelt … (6 s · ↓ 120 Tokens)“) bleibt auch beim Nachdenken stehen.
  - Darunter laufen die Gedanken live mit, als letzte Zeilen.
  - Neue Einstellung *Ask AI → Denkprozess live zeigen*. Ist sie aus, steht dort nur ein schimmerndes „Denke nach …“ wie bei ChatGPT.
  - Danach klappt alles zu „Hat 12 s nachgedacht“ zusammen.

---

## 2.8.1 – 2026-10-10 · Vault-Name lesbar, Vault hält alles zusammen, Nachdenken als Knopf mit Stufenwahl

**Galaxie**
- Der Name „Vault“ im leuchtenden Kern ist im Dunkeln gut lesbar: Namen auf dem Kern und von Hubs haben einen dunklen bzw. im Hellen weißen Hof.
- **Hover über „Vault“:** Alle Verbindungen der Galaxie leuchten in der Akzentfarbe auf, und die Namen der Hubs erscheinen. Das Symbol dafür, dass der Vault alles zusammenhält. Sie werden sanft ein- und ausgeblendet.

**KI-Modus**
- **Nachdenken wie bei ChatGPT:** Der Knopf „Nachdenken · Mittel“ schaltet an und aus. Der Pfeil daneben öffnet darüber ein kleines Fenster mit dem Stufen-Regler (Pille mit Punkten, weißer Griff) und den Stufennamen. Ersetzt den Regler aus 2.8.0.
- Die Begrüßung hat mehr Abstand zur Eingabe.

---

## 2.8.0 – 2026-10-09 · Galaxie Voll/Zoom und in der Akzentfarbe, hellerer heller Look, Reasoning-Regler, Claude-Limits und alle Claude-Modelle (Migration 16)

**Galaxie auf Login und Einrichtung**
- **Ansicht Voll oder Zoom:** *Administration → Server → Galaxie-Ansicht*.
  - Zoom zeigt einen Ausschnitt mit dem Kern oben rechts und den Namen der Hubs.
  - Oben links wechseln Besucher in die andere Ansicht; die Wahl gilt für den Tab.
  - Hovern, Knoten ziehen, Schwenken und Zoomen gehen in beiden Ansichten. Doppelklick führt zurück zur Startansicht.
- **Alle Farben folgen der Akzent- bzw. Serverfarbe:** Statt festem Blau, Rosa und Grau nimmt die Galaxie den Farbton der Akzentfarbe und seine Nachbarn auf dem Farbkreis, z. B. bei Grün Gelbgrün und Türkis, bei Rot Orange und Pink. Das betrifft auch Linien, Disk, Kernkranz und Himmel. Beim Standard-Violett bleibt der Look fast gleich.
- **Heller Modus:** kräftigere Farben statt gedämpfter Mitteltöne. Die Mitte leuchtet weiß-gold statt dunkel zu wirken; die Sterne im Kern bleiben sichtbar.
- Der dunkle Look ist mit Standardfarbe praktisch unverändert (Helligkeit 44,31 statt 44,20); die Leistung liegt auf dem Stand von 2.6.2.

**KI-Modus**
- **Reasoning-Regler im Eingabefeld:** Statt des An/Aus-Chips „Nachdenken“ gibt es einen Regler mit den Stufen Aus, Niedrig, Mittel, Hoch und, wo das Modell es anbietet, Maximal.
  - Er gilt pro Frage; die Stufe steht unter der Frage.
  - Den Standard legst du unter *Einstellungen → Ask AI → Wie gründlich* fest.
  - Abbildung je Anbieter: `reasoning_effort` (OpenAI-kompatibel), `reasoning.effort` (ChatGPT-Abo), Denk-Budget (Anthropic), `think` (Ollama, bei gpt-oss die Stufe), `--effort` (Claude-Abo).

**Fixes Claude-Abo**
- **Nutzungslimit wird richtig angezeigt:** Gelesen werden jetzt beide Fenster aus `unifiedWindows`, die das echte Claude Code mit jeder Antwort schickt. Bisher fehlte meist der Prozentwert, die Wochenzeile fehlte ganz.
  - Neu: *Aktualisieren* holt die Werte direkt von claude.ai (über Claude Code, ohne eine Antwort zu verbrauchen); beim Öffnen des KI-Tabs passiert das automatisch, wenn der Stand älter als 10 Minuten ist.
  - Dazu Wochenlimits einzelner Modelle (z. B. Opus). Abgelaufene Fenster zeigen 0 %; Werte über 100 % sind möglich.
- **Alle verfügbaren Claude-Modelle:** *Modelle abrufen* fragt Claude Code nach den Modellen des Abos (Aliasse wie „Opus“ plus konkrete Versionen wie Opus 5.5 oder Opus 4.8) samt ihren Denk-Stufen. Ohne Anmeldung kommt eine bekannte Liste.

**Technik**
- Migration 16: `ai_models.efforts`.
- Neue Route `POST /admin/ai/connections/:id/claude/usage`.
- `effort` beim Senden; Einstellung `galaxyView`, auch in `/info`.

---

## 2.7.0 – 2026-10-09 · Serverfarbe, Claude-Testmodus „Gehört zu: Alle“ (Migration 15)

**Serverfarbe**
- *Administration → Server → Serverfarbe*: dieselbe Farbauswahl wie in den Einstellungen (Vorgaben und eigene Farbe).
- **Neue Benutzer** bekommen sie als Akzentfarbe, egal ob angelegt durch den Admin, per Einladung oder beim ersten Start. Sie können sie in ihren Einstellungen ändern.
- **Bestehende Benutzer** behalten ihre Farbe.
- Die **Anmeldeseite** zeigt sie Besuchern, die noch nicht angemeldet waren: Schaltflächen, Logo, Favicon und die Galaxie samt hellem Himmel. Wer schon angemeldet war, sieht weiter seine eigene Farbe.

**Claude-Abo: Testmodus**
- Mit `AI_CLAUDE_SHARE_ALL=1` in der Compose-Datei bietet *Gehört zu* zusätzlich „Alle (nur Test)“. Dann gilt der normale Zugriff am Modell.
- Deutliche Warnungen im Dialog, am Modell und als Badge „Testmodus: für alle“ an der Verbindung; im Audit-Log vermerkt.
- **Nur für Tests, nicht für den Echtbetrieb:** Anthropic erlaubt die Weitergabe eines Abos nicht.
- Ohne die Variable greift sofort wieder die Eigentümer-Regel: Eine freigegebene Verbindung nutzt dann niemand mehr, bis ein Inhaber gewählt ist.
- Der Wechsel zwischen „Alle“ und einem Inhaber meldet ab.

---

## 2.6.2 – 2026-10-09 · Heller Galaxie-Look an den dunklen angeglichen

**Login- und Setup-Screen, heller Modus** (Feedback zu 2.6.1: „Stränge zu dunkel“, wirkte „wie eine undetaillierte Leinwand mit mehreren Klecksern“)
- Der helle Look spiegelt jetzt den dunklen:
  - Die Arme bestehen aus feinen Sternen mit eigenem Schein statt aus kräftigen Farbwolken.
  - Die Nebelwolken sind nur noch ein Hauch.
  - Die Farben sind Mitteltöne statt tiefer Töne.
- Die Verbindungslinien sind deutlich zarter.
- Die Hubs sehen aus wie im Dunkeln (gefüllter Punkt mit Schein) statt als Ringe mit weißer Mitte.
- Die gläserne Karte, der getönte Himmel und das Funkeln bleiben.
- Dunkler Modus unverändert (Helligkeitsmessung gleich). Leistung: hell im Leerlauf 7 %, beim Hovern 11 % Hauptthread (CPU 4×).

---

## 2.6.1 – 2026-10-09 · Galaxie im hellen Modus mit Glow

**Login- und Setup-Screen, heller Modus** (Feedback: „unfassbar unspektakulär“, „Effekte und Glow fehlt völlig“)
- **Himmel:** Getönter Hintergrund mit Lavendel um die Galaxie, Pfirsich oben links und Himmelblau unten rechts. Darauf leuchtet der Kern weiß mit goldenem und rosa Kranz.
- **Nebelwolken:** Pastellfarbene Wolken entlang der Arme, eine Farbe pro Arm (violett, blau, pink), per WebGL mit dem Staub gedreht.
- **Funkeln:** Ein Teil der hellen Sterne funkelt mit vier Lichtstrahlen und pulsiert langsam.
- **Sterne:** Die Sterne sind kräftiger und farbiger, und jeder hat wie im Dunkeln einen eigenen Schein.
- **Hubs:** weicher Schein und weiße Mitte statt flacher Scheiben.
- **Kanten:** in Akzentfarbe statt Grau.
- **Namen der Knoten** werden hinter der Karte nicht mehr gezeichnet, sonst schimmerten sie durch das Glas ins Formular (hell und dunkel).
- **Login-Karte:** im Hellen jetzt auch durchscheinend wie im Dunkeln (Glas mit weißem Rand und Akzent-Schein), die Galaxie ist dahinter zu sehen.
- Der dunkle Modus und die Leistung bleiben wie in 2.6.0. Im hellen Modus liegt der Hauptthread im Leerlauf bei 8 % und 1,3 ms pro Frame, beim Hovern bei 20 % (1440×900, DPR 2, CPU 4×).

**Fix**
- E2E „Claude plan“ schlug im vollen Lauf fehl: Die vorherigen Specs schicken als Admin über 20 Nachrichten pro Minute, daher 429 durch das KI-Limit pro Minute. Die Spec hebt das Limit jetzt an, wartet auf die Anfrage und gibt der Antwort des (unter Last langsam startenden) Fake-CLI 30 s.
- Die WebGL-Schicht prüft ein E2E-Test jetzt auf Sichtbarkeit. Während der Entwicklung war eine Shader-Änderung still auf den langsameren 2D-Fallback gefallen (Stolperfalle in DEVELOPMENT.md).

---

## 2.6.0 – 2026-10-09 · Claude-Abo über Claude Code, schnellere Galaxie mit mehr Strängen (Migration 14)

**Ask AI: Claude-Abo**
- Neuer Verbindungstyp **Claude-Abo (über Claude Code)**: nutzt ein Claude-Pro- oder Max-Abo über das offizielle, unveränderte Claude-Code-CLI.
- Claude Code ist nicht im Image. „Claude Code installieren“ lädt es per npm nach `/data/claude-code` (rund 250 MB).
  - Derselbe Bereich zeigt die Version, sucht nach Updates („Update auf X verfügbar“) und aktualisiert.
- Anmeldung im Browser: Der Server startet `claude auth login`, der Admin öffnet Anthropics Seite und fügt den angezeigten Code ein. Die Anmeldung behält Claude Code selbst; der Code wird nicht gespeichert.
- Eine Claude-Verbindung gehört genau einem Nutzer („Gehört zu“, `ai_connections.owner_id`, Migration 14).
  - Nur er sieht und nutzt ihre Modelle; das Aufgaben-Modell nimmt kein fremdes Abo.
  - Ein Wechsel des Eigentümers meldet ab.
- Auslastung des 5-Stunden- und des Wochenlimits als Balken an der Verbindung und in der Statistik, aus den `rate_limit_event`s von Claude Code. „Limit erreicht“ und „Neu anmelden nötig“ wie beim ChatGPT-Abo.
- Das CLI läuft ohne Tools, Sessions, lokale Einstellungen und MCP, mit einer Whitelist an Umgebungsvariablen.

**Login- und Setup-Screen**
- **Galaxie performanter:**
  - Der Sternenstaub wird per WebGL gezeichnet (ein Zeichenaufruf, Rotation auf der GPU).
  - Der Kern-Glow liegt auf einer eigenen Schicht.
  - Kanten und Knoten werden gebündelt gezeichnet; im Leerlauf 30 fps.
  - Der Backdrop-Blur der Karte entfällt.
  - Unter 4-facher CPU-Drosselung braucht ein Frame 1,5 ms statt 11 ms.
- **Mehr Stränge:**
  - 5 statt 3 Spiralarme, Nebenarme, 3000 statt 1600 Sterne.
  - Mehr Verbindungen in den Themen, Brücken zu benachbarten Themen und Hub-Ketten entlang der Arme.
- **Neue Easter Eggs:** K-Pop (ENHYPEN, ILLIT, TWICE, NewJeans, aespa, LE SSERAFIM, IVE, Stray Kids …), League of Legends / Arcane (Runeterra), Resident Evil, Rusty Lake.

---

## 2.5.0 – 2026-10-09 · Widget-Gruppen, Suche mit Sprung und KI, ChatGPT-Abo, KI-Statistik, Galaxie (Migration 13)

**Startseite**
- Widget-Gruppen: „Mit vorherigem Widget gruppieren“ stellt Widgets nebeneinander und macht sie zu einem Element.
  - Gruppen funktionieren eigenständig und als Folie einer Rotation, z. B. Begrüßung ↔ zwei mittlere Widgets.
  - Die Rotation ist so breit wie ihr größtes Element; kleinere Folien stehen vertikal mittig.
- Die Suche der Startseite ist immer die Standard-Suche. Entfernt wurden:
  - die Auswahl „Suche auf der Startseite“,
  - „Spotlight als Suche der Startseite“,
  - „Auf der Startseite dauerhaft anzeigen“.
- Spotlight bleibt per Tastenkürzel überall erreichbar.

**Suche**
- Ein Klick auf eine Textstelle (Startseite, Spotlight, Volltextsuche im Vault) öffnet die Notiz an der Fundstelle.
  - Im Editor ist der Treffer markiert, in der Leseansicht kurz hervorgehoben.
  - Der Editor wartet dafür, bis der Inhalt synchronisiert ist.
- Ask AI auch in der Standard-Suche: Zeile „Ask AI: …“ über den Ergebnissen; Enter übergibt die Frage, das Suchfeld gleitet in den Chat.
- Neue Einstellung „Ask AI in der Suche“ (`ai.inSearch`) für Spotlight und Startseite.

**Ask AI**
- Neuer Verbindungstyp **ChatGPT-Abo** über OpenAIs offizielles „Sign in with ChatGPT“.
  - Anmeldung mit PKCE; die Callback-Adresse wird eingefügt.
  - Tokens liegen verschlüsselt; Erneuerung automatisch.
  - Anfragen über die Responses API.
  - Status „Verbunden / Neu anmelden / Limit erreicht seit …“ und Link zur Nutzungsseite.
- Claude, Gemini und Mistral sind bewusst nicht per OAuth eingebunden: die Anbieter verbieten es bzw. haben kein Abo-API.
- **Statistik** im KI-Tab:
  - Kennzahlen: Anfragen, Tokens, aktive Nutzer, Antwortzeit, Fehler.
  - Anfragen pro Tag.
  - Aufschlüsselung nach Nutzer, Modell, Verbindung und Art sowie Nutzer × Modell.
  - Zeitraum von 7 Tagen bis gesamt.
  - Neue Tabelle `ai_usage` ohne Inhalte; Migration 13 übernimmt die bisherigen Antworten.
- Zahnrad (Einstellungen) unten links in der Chat-Seitenleiste wie im Vault, bei geschlossener Seitenleiste im Header.

**Login und Einrichtung**
- Eine langsam rotierende Galaxie aus Graph-Knoten mit leuchtendem Kern und Spiralarmen.
  - Knoten ziehen (sie federn zurück), Ansicht verschieben und zoomen.
  - Beim Hineinzoomen erscheinen Namen – Easter Eggs aus Filmen, Serien, Spielen, Studium, Schule und IT.
  - Hell, dunkel und mobil; mit `prefers-reduced-motion` ruhig.

**Fixes**
- Kontextmenüs und die Markier-Toolbar des Editors lagen über Spotlight. CodeMirror-Tooltips haben jetzt z-index 30, und Spotlight schließt beim Öffnen ein offenes Kontextmenü.

**Tests**
- Unit-Tests:
  - `apps/server/test/ai25.test.ts` (OAuth, Refresh, Limit, Statistik, Migration),
  - `apps/web/test/search-jump.test.ts`,
  - `apps/web/test/galaxy.test.ts`,
  - Widget-Gruppen.
- E2E-Tests: `e2e/pack250.spec.ts`; `pack220` und `pack221` angepasst.

## 2.4.0 – 2026-10-08 · Ask AI im Stil von Open WebUI (Migration 12)

**Websuche über SearXNG**
- Admin-Einstellungen: URL, Anzahl der Ergebnisse, Seiten abrufen, Anfragen generieren, „Testen“.
- Das Aufgaben-Modell erzeugt Suchanfragen.
- Rückfall auf die Frage selbst bzw. kürzere Anfragen.
- Seitenabruf mit SSRF-Schutz und Textextraktion über parse5.
- In der Antwort erscheinen Quellen-Chips und verlinkte Zitate [n].

**Gedächtnis**
- Tabelle `ai_memories`.
- Manuell bearbeitbar unter Einstellungen → Ask AI → Gedächtnis.
- Automatisches Lernen (optional); „merk dir …“ wird immer gelernt.
- Hinweis „Gemerkt“ mit „Rückgängig“.
- Der Admin kann das Gedächtnis serverweit abschalten.

**Gedanken von Reasoning-Modellen**
- Quellen: Ollama `thinking`, OpenAI `reasoning_content`, Anthropic extended thinking, `<think>`-Tags.
- Werden mit Dauer gespeichert und als einklappbarer Block angezeigt.
- Schalter „Nachdenken“ im Composer.

**Weitere Chat-Funktionen**
- Folgefragen nach Antworten, Vorschläge im leeren Chat (vom Admin festgelegt).
- Temporärer Chat: Geist-Symbol, wird nicht gespeichert, Aufräumen nach 6 h.
- „Webseite hinzufügen“ als Anhang.
- Vorlesen (speechSynthesis) und Diktieren (SpeechRecognition).
- Antworten und Fragen bearbeiten, Chat duplizieren.
- Variablen im System-Prompt: `{{CURRENT_DATE}}`, `{{CURRENT_TIME}}`, `{{CURRENT_DATETIME}}`, `{{CURRENT_WEEKDAY}}`, `{{USER_NAME}}`, `{{USER_LANGUAGE}}`.

**Layout**
- Alle KI-Dialoge mit `modal-body` und `modal-footer`.
- Chat-Einstellungen schon vor der ersten Nachricht (als Entwurf).
- Breite URL-Felder.
- Verlauf über dem Composer.

**Ollama**
- Fähigkeiten (`vision`, `thinking`) aus `/api/tags` → `capabilities`, auch für bestehende Modelle beim Sync.

**Fixes**
- Einstellungen gehen beim Schließen mit Esc nicht mehr verloren (`useCommitOnUnmount`).
- Ask-AI-Tab erscheint sofort, wenn AI eingeschaltet wird (`refreshInfo`).
- Spotlight beachtet den Websuche-Standard.
- Native App: Drag & Drop in der WebView geht wieder (Tauri `dragDropEnabled: false`).

**Technik**
- Neue Abhängigkeit `parse5`.
- `Cargo.lock` eingecheckt.
- Tests: `apps/server/test/ai24.test.ts` und `e2e/pack240.spec.ts`.

## 2.3.0 – 2026-10-08 · Ask AI (Migration 11)

- LLM-Chat über Spotlight (Enter → FLIP-Animation in die Chat-Ansicht) und über `#/ai`.
- **Provider:**
  - OpenAI-kompatibel: OpenAI, llama.cpp, vLLM, LM Studio, OpenRouter.
  - Anthropic.
  - Ollama.
  - Alle über eigene `fetch`-Adapter ohne SDK, mit SSE- bzw. NDJSON-Parsern.
- **Administration → KI:**
  - Verbindungen mit verschlüsseltem Key, „Testen“, „Modelle abrufen“.
  - Modelle: an/aus, Anzeigename, Standard, Vision, Parameter, Zugriff nach Nutzern bzw. Gruppen.
  - Server-Einstellungen: Standard- und Titel-Modell, globaler System-Prompt, Datei-Limits, Aufbewahrung, Rate-Limit, Banner, Statusmeldungen.
- **Recht `ai.use`** („Ask AI verwenden“), nicht in den Standardrechten.
- **Chats:**
  - Nachrichtenbaum mit Varianten (Neu generieren, Bearbeiten, ‹ 1/3 ›).
  - Ordner, Anpinnen, Archiv, Suche.
  - Export als Markdown, „Als Notiz speichern“.
  - Presets.
- **Anhänge:**
  - Bilder per `sharp` neu kodiert.
  - Text und Code, PDF-Text über `unpdf`.
  - Dateien liegen unter `DATA_DIR/ai-files/`.
- Statusmeldungen im Stil von Claude Code („Grübelt …“ mit Zeit und Tokens), stehen in `status-words.ts`.
- Nutzer-Einstellungen in der Sektion `ai` und Tab „Ask AI“.
- Mock-LLM für Tests (`AI_MOCK=1`, `routes/ai-mock.ts`).

## 2.2.1 – 2026-10-08
- Suche der Startseite: Standard oder Spotlight.
- Eigener Spotlight-Tab in den Einstellungen.
- Widget-Rotation in der Größe des größten Widgets, Pfeiltasten, Rotation bleibt bei der Suche.
- Spotlight-Animation.
- Symbolauswahl für eigene Tage.

## 2.2.0 – 2026-10-08 (Migration 10)
- **Begrüßung:**
  - Besondere Tage: Neujahr, Ostern, Halloween, Weihnachten, Silvester, Geburtstag, eigene Tage.
  - Rotierende Varianten und Sprüche, animiertes Symbol.
- **Widgets:**
  - Widget-Rotation (stapeln oder rotieren).
  - Neue Widgets „Weitermachen“ und „Zuletzt bearbeitet“.
- **Eigenes Widget** mit HTML/CSS/JS in einer Sandbox (opaker Ursprung, `routes/widget-sandbox.ts`), mit Presets.
- **Suche:**
  - Position oben, Mitte oder unten, mit Spotlight-Overlay.
  - Globale Suche per Tastenkürzel.
- **Rechtsklick:**
  - „Vault verwalten“ (umbenennen, Beschreibung).
  - Auf der Seite: neuer Vault, neue Gruppe.
- **Neue Tastenkürzel:** neuer Vault, neue Gruppe, neue Base, Suche. Die Beschriftungen folgen der eigenen Belegung.
- **Sprache und Zeitzone:**
  - Komplette englische Übersetzung (`packages/shared/src/i18n-en.ts`).
  - Der deutsche Text ist der Schlüssel; ein Test erzwingt die Abdeckung.

## 2.1.2 – 2026-10-06
- Startseite: Widgets durch die Suche ersetzen bzw. bei der Suche ausblenden.
- Kopfzeile „Meine Vaults“ ausblendbar.

## 2.1.1 – 2026-10-06
- Begrüßung im Claude-Stil: zentriert, Tageszeit-Symbol in Akzentfarbe, Infozeile.
- Abstands-Widget.
- Widgets stehen über der Suche.
- Klick auf einen Nutzer im Einladungs-Popup öffnet die Benutzerverwaltung.

## 2.1.0 – 2026-10-06 (Migration 9)
- Einladungen bearbeiten: Gültigkeit, Limit, Vaults, aktiv.
- **Startseiten-Widgets:** Begrüßung, Uhrzeit, Wetter über Open-Meteo (vom Server abgefragt), Text, zuletzt geöffnet, Notiz. Anpassen-Modus mit Drag & Drop.
- Logo und Favicon in Akzentfarbe.
- Migration 9: `invites.disabled`, `recent_files`.

## 2.0.0 – 2026-10-06 (Migration 8)
- **Extension-System entfernt.** Fest eingebaut sind jetzt Inhaltsverzeichnis, Wortstatistik und eigene Reihenfolge.
- **Persönliche Einstellungen pro Konto** (`user_prefs.settings`, `packages/shared/src/user-settings.ts`):
  - Theme, Akzentfarbe, Schriften, CSS-Skins.
  - Editor: Live-Vorschau oder Quelltext, Zeilennummern, Faltung, Vim.
  - Tastenkürzel.
- **Vault-Konfiguration in `.vault/`** (`settings.json`, `order.json`, `snippets/*.css`). Live über das Baum-Dokument, auch bei Änderungen per SMB.
- Links werden beim Umbenennen angepasst; gelöschte Dateien lassen sich wiederherstellen; Versionsaufbewahrung pro Vault.

## 1.3.0 – 2026-10-06 (Migration 7)
- Einladungslinks (Ablauf, Limit, Vault-Zugang) und Registrierungsseite.
- Vault in der Übersichtssuche ausblenden.
- Farbige Hervorhebungen `==🔴…==` (wie Obsidian 1.14).
- Kanban in Bases.
- Cmd/Ctrl+F öffnet die eigene Suche.

## 1.2.1 – 2026-10-05
- Button zum Neuladen der Vaults.
- Einklappbare Suche.
- Plattformgerechte Kürzel (⌘ bzw. Strg).
- Fix in der Icon-Suche.

## 1.2.0 – 2026-10-05 (Migration 6)
- Extension-Einstellungen pro Vault.
- Wortstatistik respektiert den Kennwortschutz.
- Teilweises und mehrzeiliges Einfärben.
- Icon-Suche über alle lucide-Icons.

## 1.1.1 – 2026-10-05 (Migration 5)
- Vault-Icon.
- Gruppen in der Übersicht per Drag & Drop.
- Fixes in der Bases-Karte (OSM-Referrer) und bei den Farbmarkierungen.
- `LOGIN_RATE_LIMIT` ist konfigurierbar.

## 1.1.0 – 2026-10-05 · Feature-Paket 5 (Migration 4)
- **Bases** (`.base`, Obsidian-kompatibel, Paket `packages/bases`):
  - Ansichten: Tabelle, Karten, Liste, Karte (Leaflet).
  - Formeln, Filter-GUI, Gruppen, Zusammenfassungen.
- Eigenschaften-Panel und Tags per GUI.
- Vault-Übersicht mit Gruppen und Layouts, Archiv mit PIN.
- Lesemodus als Vault-Standard.

## 1.0.0 – 2026-10-04 · Prod v1
- Unraid-Deployment (`docker/unraid/`).
- PUID/PGID über den Entrypoint mit `setpriv`.
- `scripts/release.sh`.

## Vor 1.0 – 2026-10-04 (Migrationen 1–3)
- **Server:**
  - Auth (argon2id, Sessions/Bearer, CSRF-Header `X-Requested-With: vault`).
  - Rechte über `can()`.
  - Vaults.
  - Echtzeit-Sync über Yjs/Hocuspocus.
  - Index mit FTS5, Backlinks und Tags.
  - Versionen, Export (HTML, PDF über Chromium, ZIP).
- **Web-Client** (React, CodeMirror 6, Yjs): Live-Preview, Dateibaum, Tabs, Graph, Suche.
- Docker, Tauri-2-Projekt, CLI (`import`, `reset-password`), Download-Tickets für native Apps.
- Privatsphäre: Admins lesen keine fremden Vaults.
- **Paket 2:**
  - Kennwortschutz.
  - Gruppen und Freigabecodes.
  - Profile: Avatar, Unsichtbar, Einladungs-Opt-out.
  - Besitzübertragung.
  - Kontextmenüs.
- **Paket 3:**
  - Server-Icon.
  - Benutzer-Popup.
  - Recht `group.manage`.
- **Paket 4:** Vault-Import aus ZIP, 7z, RAR und TAR (bsdtar/libarchive).
