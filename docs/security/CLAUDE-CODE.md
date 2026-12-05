# Claude-Code-Integration – Bedrohungsmodell und Prüfung

## Was die Integration tut
Der Server startet für jede Antwort das unveränderte Claude-Code-CLI (`claude -p`, stream-json) mit dem Konto-Ordner der Verbindung als `HOME`/`CLAUDE_CONFIG_DIR` (`DATA_DIR/claude-code/accounts/<id>/`) und – seit 2.11.1 – einem frischen, leeren Arbeitsordner unter dem System-Temp je Lauf. Code: `apps/server/src/services/ai/claude-code.ts`. Details zum Ablauf: [../AI.md](../AI.md).

## Bedrohungen
| Bedrohung | Schutz |
|---|---|
| Fremder Nutzer nutzt das Abo eines anderen | Eigentümer-Regel in `userModelRows`/`usableModel`/`taskModel` (nur Inhaber bzw. Testmodus `AI_CLAUDE_SHARE_ALL`); Inhaberwechsel und Löschen des Inhabers melden ab (S-21) |
| Chat-Text bringt das CLI dazu, Werkzeuge zu nutzen (Shell, Dateien, Web) | `--tools ""` (keine eingebauten Werkzeuge), `--strict-mcp-config` (nur MCP-Server aus `--mcp-config`), ab CLI 2.1.296 zusätzlich `--restricted` (keine Code-Werkzeuge, Dateiwerkzeuge nur im Arbeitsverzeichnis) |
| Werkzeuge des Servers über die MCP-Brücke (ab 2.16.0, S-52) | Einziger MCP-Server ist `vault` als SDK-Server **im Server-Prozess** (Control-Protokoll auf stdin/stdout). Jeder Aufruf läuft durch `runTool`/`toolSearch` wie bei allen Modellen: Rechte des Nutzers, Freigabe-Karten, Grenzen, Sandbox, MCP-Server nur über `McpService`. Unbekannte Namen lehnt die Brücke ab, `can_use_tool` erlaubt nur `mcp__vault__*`. Ohne angebotene Werkzeuge keine `--mcp-config` |
| Lokale Konfiguration wirkt (CLAUDE.md, Hooks, Skills, eigene Befehle, Plugins) | `--setting-sources ""`, `--disable-slash-commands`, ab 2.1.296 `--safe-mode` (alle Anpassungen aus; Anmeldung und Modellwahl bleiben). **Unabhängig von den Flags:** Arbeitsordner je Lauf frisch und leer unter `/tmp` (Elternordner nur `/tmp` und `/`, nicht im Daten-Volume); Anweisungsdateien der Benutzerebene im Konto-Ordner entfernt der Server vor jedem Lauf (`prepareRun`) |
| Server-Geheimnisse in der Umgebung des CLI | Umgebungs-Whitelist `ClaudeCode.env()` (PATH, LANG, HOME, CLAUDE_CONFIG_DIR, TMPDIR je Konto, Schalter); nie `process.env` |
| System-Prompt in der Prozessliste / zu lang für argv | ab 2.1.296 `--system-prompt-file` (private Datei 0600 im Konto-Ordner, danach gelöscht); sonst argv mit 100 000-Byte-Grenze (S-18) |
| Modell nennt die E-Mail des Kontos (Claude Code legt `userEmail` aus `.claude.json` in den Kontext) | `hideAccountEmail` entfernt `oauthAccount.emailAddress` vor jedem Lauf (`prepareRun`); die Admin-Seite nutzt die bei der Anmeldung gespeicherte Adresse (S-41) |
| Argument-Injection | `spawn` ohne Shell; Modell-ID nur aus der DB (Admin-Sync), `effort` aus fester Liste, Versionsstring geprüft (S-20) |
| Hängende Verbindung durch Spawn-Fehler | Slot-Freigabe auch bei synchronem Fehler (S-18) |
| Login-Code schleust weitere Eingaben ein | Code nur einzeilig (S-20); Anmeldeadresse nur von Anthropic-Hosts (S-21) |

Die Schutzoptionen erkennt der Server aus `claude --help` der installierten Version (`hardeningFlags`), damit ältere Versionen nicht an einer unbekannten Option scheitern.

## Restrisiko (akzeptiert)
- **Keine Betriebssystem-Isolation:** Das CLI läuft als Server-Benutzer und könnte `DATA_DIR` lesen (Datenbank, `secret.key`, Zugangsdaten anderer Verbindungen), wenn es Werkzeuge hätte. Der Schutz beruht auf den CLI-Optionen oben. Stärker wäre ein eigener Benutzer bzw. eine Sandbox (bubblewrap) je Konto – erst nötig, wenn das CLI *eigene* Werkzeuge bekommen soll. Die Werkzeuge ab 2.16.0 laufen im Server, nicht im CLI (S-52).
- **Prompt-Injection** über Webseiten/Anhänge bleibt Modellverhalten; ohne Werkzeuge und ohne Bildladen in Antworten (S-13) begrenzt auf den Antworttext.

## Prüfung (2026-10-11, Claude Code 2.1.296, Max-Abo des Nutzers, Docker-Container)
- Fake-CLI (Unit): argv inkl. `--safe-mode`, `--restricted`, `--system-prompt-file`; Prompt-Datei danach gelöscht; `TMPDIR` je Konto; Eigentümer-Regel; Slot bei Spawn-Fehler; Abmelden bei Inhaber-Löschung (`ai26.test.ts`, `security.test.ts`).
- Echtes CLI, nicht angemeldet: Optionen werden angenommen; `--help` listet `--safe-mode`, `--restricted`, `--system-prompt[-file]`.
- Echtes CLI, angemeldet (Nutzer meldete sich selbst an):
  - Antwort, Modellliste (`list_models`: opus, sonnet, haiku, fable u. a.), Limits (`unifiedWindows`) funktionieren mit den Schutzoptionen.
  - System-Prompt über `--system-prompt-file` wirkt (Antwort folgt der Vorgabe), Datei danach weg.
  - Zweiter Nutzer sieht das Modell nicht (`/ai/config`) und bekommt beim Senden 403.
  - **Beobachtung (kein Sicherheitsthema):** Gedanken-Zusammenfassungen kommen mit 2.1.296 weder mit noch ohne Schutzoptionen (direkt am CLI verglichen); `--thinking-display` gibt es in dieser Version nicht.
- Danach: Abo im Container abgemeldet, Container und Daten gelöscht.
- **Nachweis über die `init`-Nachricht (ohne Anmeldung, finales Image 2.11.1):** Im Arbeits- und Konto-Ordner lagen harmlose Dateien (CLAUDE.md, eigener Befehl, Skill auf Projekt- und Benutzerebene, `.mcp.json` mit einem Server, der nur `true` startet). Das CLI meldet beim Start, was es geladen hat:
  - **ohne** Schutzoptionen: alle Werkzeuge (Bash, Read, Write, WebFetch …), MCP-Server `hallo`, Befehle/Skills `hallo` und `hallo-user`;
  - **mit** den Optionen des Servers: `tools: []`, `mcp_servers: []`, `slash_commands: []`, `skills: []`. Übrig bleiben nur eingebaute Agenten (ohne Werkzeuge nicht aufrufbar) und fest eingebaute Plugins.
  - Ob CLAUDE.md gelesen wird, zeigt weder `init` noch `--debug` (auch ohne Schutz nicht). Deshalb seit dem Nachtrag zu 2.11.1 **konstruktiv ausgeschlossen:** An den Orten, an denen das CLI nach Anweisungsdateien sucht (Arbeitsordner und Elternordner, Konto-Ordner), liegt keine – der Arbeitsordner ist je Lauf neu und leer unter `/tmp`, und der Server entfernt sie aus dem Konto-Ordner (Test `ai26` „security: user-level instruction files …“).

## Wiederholen
1. Image bauen: `docker build -f docker/Dockerfile -t vault-server:sec .`
2. Container mit isoliertem Volume auf Port 5273 starten (z. B. `docker run --rm -p 127.0.0.1:5273:5141 ...`).
3. Der Nutzer meldet sich unter http://localhost:5273 als `secadmin` an und verbindet das Abo (*Administration → KI → Bei Claude anmelden*).
4. Funktion prüfen (Antwort, Limits, System-Prompt, zweiter Nutzer) über die API mit wenigen kurzen Anfragen.
4a. Ohne Anmeldung: harmlose Konfigurationsdateien in einen Probe-Ordner im Container legen und die `init`-Zeile (`"subtype":"init"`) des CLI mit und ohne die Server-Optionen vergleichen (Werkzeuge, MCP-Server, Befehle, Skills müssen mit Optionen leer sein).
5. `claude/logout` der Verbindung, dann `… stop` (löscht Container und Daten).

## Prüfung 2.16.0 (2026-10-15, Claude Code 2.1.300): MCP-Brücke
- **Ohne Anmeldung (Scratchpad, `probe.mjs`):** Server-Optionen inkl. `--safe-mode`/`--restricted` plus `--mcp-config '{"mcpServers":{"vault":{"type":"sdk","name":"vault"}}}' --allowedTools mcp__vault --max-turns 3`, `initialize` mit `sdkMcpServers: ["vault"]`. Das CLI fragt per `control_request` `mcp_message` erst `initialize`, dann `notifications/initialized`, dann `tools/list`; `init` meldet danach nur `mcp__vault__note_read` und `mcp_servers: [{name: "vault", status: "connected", source: "sdk"}]`. `initialize` und die Frage dürfen direkt hintereinander kommen.
- **Mit dem Max-Abo des Nutzers** (Compose-Stack `vsec2160` mit Sandbox, 127.0.0.1:5273, der Nutzer meldete sich selbst an): Websuche im Nachdenken (Opus: Suche → Gedanke → Suche → Gedanke → Antwort), Notiz lesen, Notiz schreiben mit Freigabe, Löschen abgelehnt, `run_code`, MCP stdio Zeit und Everything, Skill mit `read_skill_file`, Stopp während der Freigabe (danach kein `claude -p` mehr im Container). Danach Abo abgemeldet, Stack, Images und Daten gelöscht.
- **Befund dabei:** Mit 2.1.300 kamen Gedankenblöcke leer an (`thinking` mit 0 Zeichen), obwohl `showThinkingSummaries` gesetzt war. Die versteckte Option `--thinking-display summarized` bringt sie zurück; der Server setzt sie ab 2.1.300 (Erkennung über die Version, weil `--help` sie nicht nennt).
