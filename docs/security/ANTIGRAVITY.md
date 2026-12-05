# Antigravity-CLI-Integration (Gemini-Abo) – Bedrohungsmodell und Prüfung

Stand: 2026-11-27, 2.32 Paket G. Gebaut, mit dem Mock-CLI geprüft und mit einem echten Konto (AI Pro) auf dem Testserver getestet (Register G-14 bis G-19).

## Was die Integration tut
- **Start:** Der Server startet für jede Antwort das unveränderte `agy` von Google als ACP-Server (`agy acp --disable-telemetry --include-default-customizations=false`). Dazu bekommt es:
  - `HOME` = `DATA_DIR/antigravity/accounts/<connectionId>/` mit Anmeldung, Einstellungen und Gesprächen;
  - einen frischen, leeren Arbeitsordner im System-Temp.
- **Protokoll:** Es ist JSON-RPC auf stdin/stdout, in dieser Reihenfolge:
  1. `initialize`;
  2. `session/new` mit unserem System-Prompt (`_meta.antigravity.systemPrompt.append`) und dem MCP-Server `vault`;
  3. die Modellwahl über eine Config-Option;
  4. `session/prompt`.
- **Werkzeuge:** Sie laufen über die Brücke `vault-mcp-bridge.cjs`. Das ist ein Node-Skript, das `agy` als stdio-MCP-Server startet. Es verbindet sich mit einem Unix-Socket des Server-Prozesses: privater Ordner (0700), Einmal-Token je Antwort, danach gelöscht.

## Bedrohungen
| Bedrohung | Schutz |
|---|---|
| Fremder Nutzer nutzt das Abo eines anderen | Eigentümer-Regel wie bei Claude: `userRows` mit `c.type NOT IN ('claude-code','antigravity') OR owner OR (shared_all AND Testmodus der jeweiligen Variable)`. Gruppen-Listen schließen die Verbindung aus. Mini-Apps aus Notizen nutzen kein fremdes Abo. Inhaberwechsel und Löschen des Inhabers melden ab. „Alle“ gibt es nur mit `AI_ANTIGRAVITY_SHARE_ALL=1`, und der Server warnt beim Start. |
| Chat-Text bringt die CLI dazu, ihre eigenen Werkzeuge zu nutzen (Shell, Dateien schreiben, Web) | Drei Ebenen: (1) `settings.json` vor jedem Lauf mit `deny` für `run_command`, Schreibwerkzeuge, `read_url`, `search_web`, Browser und `mcp(*)`; erlaubt ist nur `mcp(vault/*)`. (2) Jede `session/request_permission` lehnt der Server ab, außer für die Brücke (`isBridgeCall`: nur `toolCall.name` = `mcp_vault_<werkzeug>`, nie Titel oder Argumente, `kind` `execute`/`edit`/… immer abgelehnt). (3) Leerer Arbeitsordner und `allowNonWorkspaceAccess: false`. Die Client-Fähigkeiten `fs` und `terminal` bietet der Server nicht an. **Echttest 2026-11-27:** `write_file` und `read_file` außerhalb scheitern schon an Ebene 1/3. `run_command` fragt trotz `deny` nach, und sein Titel ist die Befehlszeile, also Text des Modells. Deshalb trägt Ebene 2 hier allein, und sie prüft nur den Namen (G-18). Jeder MCP-Aufruf fragt nach (trotz `allow`). |
| Werkzeuge des Servers über die Brücke | Der Server führt jeden Aufruf **im eigenen Prozess** aus, durch denselben Code wie bei jedem Modell: Rechte, Freigabe-Karten, Grenzen, Gruppen-Policy, Helfer. Unbekannte Namen lehnt er ab. Der Socket nimmt nur Verbindungen mit dem Token der Antwort an (Vergleich in konstanter Zeit). |
| Lokale Anpassungen wirken (GEMINI.md, AGENTS.md, Regeln, Skills, Plugins, Hooks, MCP) | `prepareRun` entfernt sie im Konto-Ordner (`.gemini/config/…`, `~/GEMINI.md`, `~/.agents`). Der Arbeitsordner ist leer, und `--include-default-customizations=false` schaltet die mitgelieferten Skills ab (z. B. „swarm“). |
| Server-Geheimnisse in der Umgebung der CLI | Whitelist `Antigravity.env()`: PATH, LANG, HOME, TMPDIR, `AGY_CLI_DISABLE_AUTO_UPDATE`, `AGY_CLI_HIDE_ACCOUNT_INFO`, `NO_COLOR`, `BROWSER=true`. Dazu kommen Socket und Token nur für das Brücken-Skript. |
| Manipulierter Download | Manifest von Googles Release-Server; erlaubt sind nur Adressen auf `storage.googleapis.com`, eine reine Versionsnummer und eine SHA-512 aus 128 Hex-Zeichen. Der Server lädt höchstens 400 MB, vergleicht die Prüfsumme und entpackt nur `antigravity`. Kein `curl \| bash`. |
| Selbst-Update tauscht das geprüfte Programm unbemerkt aus | `AGY_CLI_DISABLE_AUTO_UPDATE=1` |
| Gespräche bleiben beim Konto liegen | `prepareRun` löscht vor jedem Lauf `conversations/`, `brain/` und `implicit/`. Bei Google selbst werden die Gespräche nach den Bedingungen (§3, §5) gespeichert und dürfen ausgewertet werden; darauf weist der Verbindungsdialog hin. |
| Eigene Unteragenten der CLI (`invoke_subagent`, z. B. `image-generator`) | Sie laufen ohne Rückfrage (Echttest). Ihre Werkzeuge gehen durch dieselben Rechte: Shell, Schreiben und Web werden abgelehnt (z. B. `cp` des Bildes, `file`/`which`). Nur ihre Bilder unter `brain/<Sitzung>/` übernimmt der Server, und nur echte PNG/JPEG/WebP (Magic Bytes, ≤ 20 MB, ≤ 8, keine Links, Neucodierung als WebP). `AGY_TOOLS_NOTE` nennt andere Unteragenten gesperrt. |
| Interne Pfade im Text (die CLI verlinkt Bilder als `file:///data/antigravity/accounts/<id>/…/brain/<Sitzung>/…`) | `path-scrub.ts` (G-24): In Antworten von CLI-Modellen und Helfertexten werden `file://`-Adressen und Konto-Pfade zum Dateinamen; der Zeitstempel des Bildgenerators fällt weg, Bilder heißen wie gespeichert (`.webp`, G-23). |
| Slash-Befehle aus dem Chat (z. B. `/swarm`, verbraucht viel Kontingent) | `disableSlashCommands: true` in `settings.json`. Nur die Limit-Abfrage `-p /usage` schaltet sie für diesen einen Aufruf mit `--settings` ein (nicht gespeichert). Eine Antwort mit `num_turns` > 0 wird verworfen. |
| Login-Code schleust weitere Eingaben ein | Code ohne Leerzeichen und Zeilenumbrüche (wie S-20); Anmeldeadresse nur von `accounts.google.com`. |
| Argument-Injection | `spawn` ohne Shell. Die Modell-ID geht nicht als Argument mit, sondern als Wert einer Config-Option; von Hand hinzugefügte IDs prüft `AGY_MODEL_ID`. |
| Hängende Antwort | Stopp sendet `session/cancel`, danach SIGTERM und SIGKILL. Gleichzeitig höchstens 2 Läufe je Verbindung. Die Slots werden auch bei Fehlern frei. |

## Restrisiko
- **Bedingungen (§6):** Google nennt den Zugriff „über Software von Dritten“ einen Vertragsbruch. Der Nutzer hat entschieden, das Risiko zu tragen (2026-11-27, Register G-3). Der Server verschleiert nichts.
- **Keine OS-Isolation** der CLI (wie S-19 bei Claude): Sie läuft als Server-Benutzer. Relevant wird das erst, wenn die Ablehnung der eigenen Werkzeuge versagt. Deshalb gibt es drei Ebenen; mit echtem Konto noch zu prüfen.
- **E-Mail des Kontos im Prompt (wie S-41):** Echttest: Das Modell sieht keine E-Mail (`AGY_CLI_HIDE_ACCOUNT_INFO=1`). Die Logs der CLI im Konto-Ordner (`…/antigravity-cli/log/`) enthalten sie; sie liegen nur unter `DATA_DIR`.
- **Zugangsdaten:** Ohne D-Bus speichert die CLI das OAuth-Token als Datei `antigravity-oauth-token` (0600) im Konto-Ordner; es ist im Backup von `DATA_DIR` enthalten.
