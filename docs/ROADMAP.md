# Vault Server – Roadmap & Stand

> Versionsdetails: [CHANGELOG.md](CHANGELOG.md).

Architektur: siehe [ARCHITECTURE.md](ARCHITECTURE.md).

> Stand: 2.18.0 ausgeliefert, 2.18.1 in Arbeit (2026-10-18).

Legende: ✅ umgesetzt und getestet · 🟡 umgesetzt, hier nicht baubar/testbar · ⏳ offen

## Phasen
| Phase | Inhalt | Stand |
|---|---|---|
| 0 | Monorepo, Docker-Grundgerüst, Setup-Wizard | ✅ Monorepo (npm-Workspaces), Setup-Wizard · ✅ Docker-Image (seit 2.5 per Smoke-Test mit Docker Desktop geprüft) · ⏳ CI-Pipeline |
| 1 | Auth, Benutzer- und Admin-Verwaltung, Capabilities, Vault-CRUD, Import | ✅ inkl. CLI `import` und `reset-password` |
| 2 | Dateibaum, CodeMirror-Editor, Yjs-Sync, Flush auf die Platte, Datei-Watcher | ✅ |
| 3 | Freigaben, Vault-Rollen, Presence, Einstellungstab | ✅ Rollenänderungen wirken sofort auf offene Verbindungen |
| 4 | Wikilinks, Backlinks, Suche, Tags, Quick Switcher, Versionsverlauf | ✅ dazu Graph-Ansicht, Daily Notes, Befehlspalette |
| 5 | Native Apps, Offline-Modus | ✅ Offline-Cache (IndexedDB), nativer Verbindungsmodus (IP eingeben, Bearer-Token) · ✅ Tauri-Debug-Build für macOS (Rust seit Oktober 2026 installiert, vom Nutzer getestet) · 🟡 Windows/Linux/iOS/Android nicht gebaut · ✅ installierbare PWA für iOS/Android |
| 6 | Export | ✅ PDF, HTML, Markdown, HTML-Website (ZIP), Markdown-ZIP · ⏳ DOCX |
| 7 | Extension-SDK, Sandbox, Beispiel-Extensions | ⛔ in 2.0 entfernt – Inhaltsverzeichnis, Wortstatistik und eigene Reihenfolge sind fest eingebaut |
| 8 | Ausbau | ✅ Benutzergruppen + Freigabecodes, Kennwortschutz, Profile (Bild, Unsichtbar, Einladungen), Besitzübertragung per Rolle, Rechtsklick-Menüs, Server-Icon + Namensanzeige, Recht „Gruppen verwalten“, Benutzer-Popup, Umbenennen per Titel, Schnellaktionen für Online-Benutzer, Vault-Import aus ZIP/7z/RAR (TAR seit 2.11.1 aus, S-36), Bases (Tabelle/Karten/Liste/Karte, Formeln, Filter-GUI, eingebettet), Eigenschaften-Panel & Tags per GUI, Vault-Übersicht mit Gruppen/Layouts/Sortierung/Suche, Archiv mit PIN/Passwort, Lesemodus als Vault-Standard, integrierte Extensions Organize MD/Textmarker/Colorful, Vault-Icons (Schnellauswahl + Suche über alle Symbole), Gruppen per Drag & Drop sortieren, Extension-Einstellungen pro Vault (TOC-Format/Auto-Update, Wortstatistik, Textmarker/Colorful, Organize MD), teilweises und mehrzeiliges Einfärben · ⏳ Canvas, TOTP, Postgres, Mehrinstanzen (Redis), Token im Schlüsselbund der Apps |
| 9 | 2.0: Einstellungen & .vault | ✅ persönliche Einstellungen (Darstellung, Akzentfarbe, Schriften, CSS-Skins, Editor mit Quelltextmodus/Zeilennummern/Faltung/Vim, Wortstatistik, Tastenkürzel), Vault-Konfiguration in `.vault/` (Struktur, Dateien & Links, Inhaltsverzeichnis, tägliche Notizen, Vorlagen, Versionsaufbewahrung, CSS-Snippets), Links beim Umbenennen anpassen, gelöschte Dateien wiederherstellen, Extension-System entfernt, DB aufgeräumt |
| 10 | 2.1: Startseite | ✅ Widgets (Begrüßung, Uhrzeit, Wetter über Open-Meteo, eigener Text, zuletzt geöffnet, Notiz), Anpassen-Modus mit Drag & Drop, Einladungen nachträglich bearbeiten/deaktivieren, Logo in Akzentfarbe |
| 11 | 2.2: Begrüßung, Spotlight, Sprache | ✅ besondere Tage, Widget-Rotation, eigenes Widget (Sandbox), Spotlight-Suche, Deutsch/English, Zeitzone |
| 12 | 2.3: Ask AI | ✅ LLM-Chat (OpenAI-kompatibel, Anthropic, Ollama), Admin-Verbindungen/Modelle, Recht `ai.use`, Chat-Verlauf, Presets, Varianten, Anhänge |
| 13 | 2.4: Ask AI wie Open WebUI | ✅ Websuche (SearXNG), Gedächtnis, Gedanken, Folgefragen, temporärer Chat, Webseiten, Vorlesen/Diktieren · ⏳ Vault-Wissen (RAG) |
| 14 | 2.5: Suche, Widget-Gruppen, ChatGPT-Abo | ✅ Sprung zur Fundstelle, Ask AI in der Suche, Widget-Gruppen, „Sign in with ChatGPT“, KI-Statistik, Galaxie auf Login/Setup · 🟡 echter ChatGPT-Login nicht live geprüft |
| 15 | 2.6–2.7: Claude-Abo, Galaxie, Serverfarbe | ✅ Claude-Abo über das Claude-Code-CLI (Installation ins Volume, Login, Limits), Galaxie per WebGL mit hellem Look, Serverfarbe, Claude-Testmodus · 🟡 echte Claude-Anmeldung nicht live geprüft |
| 16 | 2.8–2.9: Reasoning und Denkanzeige | ✅ Galaxie Voll/Zoom und Farben aus dem Akzent, Reasoning-Stufen, Claude-Limits/-Modelle, Denkanzeige, KI-Seitenleiste mit Icon-Leiste |
| 17 | 2.10: Galaxie-Formen und Vault-Graph | ✅ fünf Galaxie-Formen, Leistungsmodus, vault-übergreifender Vault-Graph (live, angeordnet nach Verknüpfung, wächst mit dem Inhalt), Links in andere Vaults (`[[Vault:Pfad]]`, `obsidian://open`), Chats in Spotlight, „Zurück zu …“ |
| 18 | 2.11: Bases wie Obsidian 1.14.4 | ✅ Engine `packages/bases`, alle Layouts (Tabelle, Karten, Liste, Kanban, Karte), Bedienung und Schreiben byte-gleich, Nachweis per Orakel gegen das echte Obsidian (0 Abweichungen); Websuche mit wählbaren SearXNG-Engines |
| 19 | 2.12: Websuche als Werkzeug | ✅ Natives Function Calling (OpenAI-kompatibel, Ollama, Anthropic, ChatGPT-Abo), mehrere Suchen auch im Nachdenken, Kontextbudget, mehrere Denkrunden wie bei ChatGPT, Suchanfragen ohne Fragewörter, Konto-E-Mail vor Claude Code verborgen (S-41); Checkliste für Ollama-Modelle |
| 20 | 2.13: KI-Ordner und Feinschliff | ✅ Ordner-Seite wie ChatGPT-Projekte mit Voreinstellungen als Vorlage (Migration 18), jede Fundstelle in der Suche, Lostippen öffnet die Suche, weiche Seitenübergänge, Stelle in der Notiz gemerkt, Graph-Anordnung nach Abstand, Leistungsmodus-Fix, Y/Z-Kürzel, Claude Code deinstallieren |
| 21 | 2.14: Skills, Sandbox, MCP | ✅ Skills im Agent-Skills-Format mit `/name`, Skripte und Code in einer Sandbox (`run_code`, Arbeitsordner je Chat), MCP-Server (HTTP, SSE, stdio, OAuth), Notizen als Werkzeug, Freigaben je Chat |
| 22 | 2.15: KI im Vault | ✅ KI-Panel rechts im Vault, Text-Aktionen auf Auswahl, Sammel-Werkzeuge (kopieren, verschieben, löschen, Vault umbenennen), Werkzeuggrenze mit „Weiter“ |
| 23 | 2.16: Claude-Abo mit Werkzeugen | ✅ interne MCP-Brücke (alle Werkzeuge wie bei Ollama), Websuche im Denken, weicher Antwortaufbau, KI-Panel ziehbar · live mit dem Max-Abo geprüft |
| 24 | 2.17: Bildgenerierung | ✅ zehn Bilddienste, Bildmodelle im Chat, Werkzeug „Bilder“, Masken-Editor, Galerie, Bilder im Vault · 🟡 nur gegen Attrappen geprüft (fal.ai-Schema live) |
| 25 | 2.17.1: Gesamtprüfung | ✅ Kennwortschutz (S-54, S-55), Bild-Limit, Galerie, Großansicht, Masken-Editor, Texte, Doku; Migration 23 |
| 26 | 2.18: Live-Modus | ✅ Sprechen mit der KI (Parakeet, Piper eingebaut, Qwen3-TTS auf der GPU, Smart Turn), im Vault-Panel, schnelles und ausführliches Modell, Dazwischenreden, Freigabe per Sprache, Admin-Register · echte Läufe mit Ollama und Qwen in den Plänen |
| 27 | 2.18.1: Überarbeitung | ⏳ in Arbeit: ruhigere Live-Stimme und einfachere Einstellungen, einheitliche Oberfläche (sofort speichern, Kontrast, Tastatur), Fehlerbehebungen, S-57, Aufteilung von `ai-service.ts`; Migration 24 |

## Verifikation (automatisiert)
`npm run check` führt alles aus: Typecheck → Unit-/Integrationstests → Build → E2E.

- **Unit-Tests (Vitest)**: `can()`, Pfad-Validierung, Text-Diff, Markdown-Pipeline (Wikilinks, Embeds, Callouts, Tags, XSS-Sanitizing), URL-Normalisierung.
- **API-Integrationstests**: Setup, Login, CSRF, Rate-Limit, Rechte (Viewer/Editor/Owner, Capabilities, Rechteausweitung), Vault-CRUD, Teilen, Eigentum übertragen, Dateien/Ordner, Pfad-Traversal, Papierkorb, Index/Backlinks/Tags/Suche, Versionen, Export (HTML/PDF/ZIP), Download-Tickets, Audit-Log, CLI-Import.
- **Echtzeit-Tests**: zwei Clients konvergieren, Flush auf die Platte, Awareness, Viewer read-only, Entzug trennt sofort, Herabstufung wirkt beim Reconnect, Re-Auth ohne Schleife, Baum-Dokument read-only, Umbenennen hält offene Dokumente, externe Änderungen (SMB) werden gemergt, Offline-Bearbeitung auf der Platte, Neustart-Persistenz, keine Duplikate mit Offline-Cache.
- **Feature-Paket 2 (Integration)**: Kennwortschutz (Schreib-/Lesesperre, pro Sitzung, Ablauf, Ordner-Vererbung, Umbenennen, Rate-Limit, Suche/Export/Backlinks gefiltert, Echtzeit read-only/abgelehnt), Gruppen (Code einmalig/abgelaufen/widerrufen, nur Admin, Rate-Limit, höchste Rolle gewinnt, Aufheben trennt live, Admin ohne Lesezugriff), Profilbilder (Polyglot/SVG/GIF/Übergröße, Neukodierung, Header), Unsichtbar, Einladungs-Opt-out, Awareness-Bereinigung gegen Identitätsfälschung und CSS-Injection, Besitzübertragung.
- **Feature-Paket 3 (Integration)**: Server-Icon (nur Admin, Neukodierung, Seitenverhältnis, Höhenbegrenzung, öffentlicher gehärteter Endpoint), Namensschalter, Profilbild-Versionen werden nie wiederverwendet, Admin-Avatare mit Rechteprüfung, `group.manage` (nur von Admins vergebbar, Grenzen beim Hochstufen/fremde Vaults), Umbenennen als ein einziges Baum-Update.
- **Feature-Paket 4 (Integration)**: Archiv-Import (zip mit Wurzelordner, 7z, tar.gz, NFC-Umlaute, Zip-Slip, Symlinks, Zip-Bombe, Dateiflut, Müll, Upload-Limit, Recht, Rate-Limit, kein Rest bei Fehlern).
- **Feature-Paket 5**: Bases-Engine (Parser, Präzedenz, alle Funktionsgruppen, Datums-/Dauerrechnung, Filter/Gruppen/Summaries, YAML-Roundtrip, Filter-Bedingungen); Frontmatter-Bearbeitung erhält Kommentare; Style-Filter gegen CSS-Injection; Server: Eigenschaften-Index und `base-data` (gesperrte Notizen ohne Inhalt), `PATCH /properties` live über Yjs, `types.json`, Lesemodus-Standard, Dateireihenfolge bei Umbenennen/Verschieben/Löschen, integrierte Extensions geschützt, Übersicht (Gruppen, Status, letzte Öffnung, pro Benutzer), vault-übergreifende Suche, Archiv-Sperre für REST/Suche/Echtzeit pro Sitzung, Drosselung + Audit.
- **Ab 2.3 (Integration + E2E)**: Ask AI mit Mock-LLM, Mock-SearXNG, Fake-ChatGPT und Fake-Claude-Code-CLI (`pack230`–`pack280`, `ai*.test.ts`); Galaxie und Vault-Graph (`pack2100`–`pack2104`); Bases gegen Obsidian-Messwerte (`packages/bases/test`, `pack2110`). Websuche als Werkzeug und Denkrunden (`pack2120`), KI-Ordner und Fundstellen (`pack2130`). Aktuelle Zahlen: 478 Unit-/Integrationstests, 176 E2E-Tests (2.13.0).
- **E2E (Playwright, echter Browser, zwei Benutzer)**: Setup-Wizard → Benutzer anlegen → Vault → Notiz → teilen → Live-Sync in beide Richtungen → Link erzeugt Notiz → Nur-Lesen wirkt sofort → Entzug → PDF/ZIP-Export (der Extension-Teil entfiel mit 2.0). Zusätzlich (drei Benutzer): Rechtsklick-Formatierung und „In neuem Tab öffnen“, Tab-Menü, Kennwortschutz (Besitzer und Mitglied entsperren, Lesesperre), Profilbild bei anderen sichtbar, Freigabecode → Admin löst ein → Gruppenmitglied sieht Vault → Besitzer hebt auf, Besitzübertragung über die Rollenauswahl. Paket 3: Icon auf Login/Kopfzeile ohne Überlauf, Benutzer-Popup vergibt Gruppenrecht, Umbenennen per Titelklick, Suchpanel (deutsch, Theme), Schnellaktionen „Nur lesen“/„Entfernen“ wirken live. Paket 4: Zip-Import über den Dialog, Einladungs-Opt-out in der Auswahl, Tab-Umbenennung per Doppelklick, ein Seitenleisten-Umschalter. Paket 5: Tags/Eigenschaften im Panel, in der Seitenleiste und per Kopfzeilen-Button; Base mit Formel, Zellbearbeitung, Filter-GUI und Karte; eingebettete Base, Lesemodus-Standard, Checkbox in der Leseansicht; Textmarker/Colorful über Auswahl-Leiste und Kontextmenü; Organize MD per Drag & Drop (für zweiten Benutzer sichtbar); Gruppen mit Layout/Sortierung, Suche in Inhalten; Archiv mit PIN und gesperrtem Direktlink. Markdown-Audit: Listenabstände (Live/Lesen), Checkboxen per Klick/`Mod+L`/Enter (auch nummeriert), Listen-Umwandlung, Callouts und Tabellen.

## Ausbau aus der Sicherheitsprüfung 2.11.1 (keine offene Lücke)
- **TAR-Import wieder anbieten** (Folge von S-36): TAR, .tar.gz, .tbz2, .txz nur noch mit dem eigenen Tar-Parser lesen (Dekompression in Node bzw. per `bsdcat`, nie `bsdtar @datei`); ZIP idealerweise ebenfalls ohne libarchive (`fflate`). Erst dann `assertSupportedArchive` und `ARCHIVE_ACCEPT` erweitern. Hinweis: Der Umbau wurde in der Sitzung vom 2026-10-11 durch einen Sicherheitsfilter der Arbeitsumgebung unterbrochen.
- **Zusätzliche Isolation** (Zusatzschicht zu S-19/S-05/S-45): Claude Code, bsdtar und lokale MCP-Server (stdio, 2.14) unter eigenem Benutzer oder in einer Sandbox ausführen (z. B. ein kleiner Helfer, den der Entrypoint vor dem Rechteabgeben startet). Heute begrenzen CLI-Optionen, leere Arbeitsordner und die Formatprüfung die Wirkung.

## Multi-Theme-System, AppShell & vollmodulare Startseite (umgesetzt auf `beta` 2026-11-28)
- ✅ **Built-in Theme-Engine (`data-app-theme` + `data-color-scheme` + `ThemeGraphCanvas`):** Auswahl zwischen **Space/Galaxy** (unveränderte KI-Animationen; der Schalter `alwaysGalaxyAnimations` entfällt in 2.34), **Natur** (Honigwaben Standard & Wissensbaum wählbar, warmes Gelb/Grün) und **Classic** (schlank, modern, minimalistisch à la Obsidian).
- ✅ **Vollmodulare Startseite, Custom Spaces & Muscle-Memory-AppShell:** Einheitliche 48-px-Topbar über alle Module, Custom Bereiche (`#/space/<id>`), Drag-&-Drop-Widgets (`vaults`, `aiQuick`, `bookmarks`), anpassbarer Ecken-Radius (`0–24 px`), konfigurierbares `navigateHome()`-Ziel und sicherer Profil-Export/-Import (`vault-profile.v1.json`) mit CSS-Sanitizer (`sanitizeImportedThemeCss`).
- ⏳ **Separater Theme-Builder (`apps/theme-builder`):** Eigenständiges visuelles Werkzeug zum Erstellen/Teilen von Themes (Zukunftsplan).

## Manuell zu prüfen
- `docker compose up -d` auf dem Homelab, `http://<server-ip>:5141` aufrufen.
- Vault-Ordner (`data/vaults/<id>`) parallel in Obsidian Desktop öffnen: Änderungen kommen in beide Richtungen an.
- Native Builds auf einem Rechner mit Rust (siehe README).
- ~~**MCP mit dem Claude-Abo**~~ – umgesetzt in 2.16.0 als interne MCP-Brücke (SDK-Server im Server-Prozess, alle Werkzeuge mit Freigaben über die App), Sicherheitsprüfung S-52.
- **Bildgenerierung live prüfen** (2.17.0, nach Doku gebaut): sobald ein Dienst oder Key da ist, die Prüfliste in [IMAGE-APIS.md](IMAGE-APIS.md) je Dienst abarbeiten. Offen ist vor allem, ob das ChatGPT-Abo das Werkzeug `image_generation` erlaubt und welche Felder ComfyUI-Versionen beim Upload erwarten.
- **Weitere Bild-Werkzeuge** (2.17.0 nicht enthalten): Outpaint, Hintergrund entfernen und Hochskalieren (Stability, BFL-Tools), Fortschritt per Websocket auch mit Zugangsdaten bei ComfyUI, Videos.
- **MCP-Fähigkeiten `sampling` und `elicitation`** (2.14 nicht gemeldet): Server dürften dann das Modell bzw. den Nutzer selbst befragen; braucht eigene Freigabe-Karten.
