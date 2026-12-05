# Sicherheitsprüfung – Einstieg

Wiederholbares Verfahren, um den Vault Server auf Sicherheitslücken zu prüfen: Rechteausweitung, fremde Daten lesen oder ändern, Codeausführung, SSRF, XSS, DoS und die Claude-Code-Integration. Der Ordner dient auch als **Gedächtnis**: Welche Lücken gab es, wie wurden sie gefunden und geschlossen, und wo könnten neue entstehen?

## Leseliste
| Datei | Inhalt |
|---|---|
| [FINDINGS.md](FINDINGS.md) | Befundregister (ID, Schwere, Status, Nachweis, Fix, Regressionstest) – **zuerst lesen** |
| [CLAUDE-CODE.md](CLAUDE-CODE.md) | Bedrohungsmodell und Prüfungen der Claude-Code-Integration |
| [ANTIGRAVITY.md](ANTIGRAVITY.md) | Bedrohungsmodell der Antigravity-CLI-Integration (Gemini-Abo, 2.32) |
| [MODULES.md](MODULES.md) | Bedrohungsmodell installierbarer Module: Sandbox-Frame, CSP, Host-API, Abflusswege, Restrisiken (2.36) |
| [MCP.md](MCP.md) | Bedrohungsmodell für Werkzeuge, Skills, Sandbox und MCP (2.14) |
| [TOOLS.md](TOOLS.md) | Scanner (npm audit, trivy, semgrep, ZAP), Aufrufe, bekannte Fehlalarme |

## Ablauf in Kurzform
1. `FINDINGS.md` lesen: Was ist bekannt, was ist offen?
2. Lokale Testumgebung mit `ADMIN_USERNAME`/`ADMIN_PASSWORD` und frischem `DATA_DIR` starten.
3. Automatische Scans nach `TOOLS.md`.
4. Prüfliste = Befundregister + Tests: `npx vitest run apps/server/test/security.test.ts` (jeder Block nennt seine S-ID) und die übrigen Unit-/E2E-Tests. Jeder Eintrag in `FINDINGS.md` nennt Ursache, Fix und Restrisiko – dort ansetzen, wenn Code in diesen Bereichen geändert wird.
5. Neue Verdachtspunkte als `S-xx` in `FINDINGS.md` aufnehmen, mit einem Test bestätigen oder verwerfen, beheben, Regressionstest grün.

## Sandbox-Modell (ab 2.24, S-130)
Der Container `vault-sandbox` hat kein Netz, ein schreibgeschütztes Root und nur `CAP_CHOWN`, `CAP_SETUID`, `CAP_SETGID` (Rest `cap_drop: ALL`, `no-new-privileges`). Der Runner (root) besitzt `/sandbox` und den Socket; fremder Code läuft je parallelem Platz unter einer eigenen uid (20001…) ohne Capabilities in einem privaten Ordner (`/tmp/vsb/run-*`, 0700). Er kann den Socket weder löschen noch ersetzen, `/tmp` nicht beschreiben und gleichzeitige Läufe nicht lesen. Prüfen: `SANDBOX_DOCKER_TEST=1 npx vitest run apps/server/test/sandbox-isolation-2240.test.ts` (braucht das Image `vault-sandbox:test`) bzw. live wie in FINDINGS S-130 beschrieben. Details [MCP.md](MCP.md), [../AI.md](../AI.md#skripte-in-der-sandbox-214).

## Grundregeln beim Prüfen
- Nur gegen lokale Testserver (127.0.0.1) bzw. lokale Container. Nie gegen Unraid oder andere Homelab-Dienste.
- Keine System- oder Sicherheitseinstellungen des Macs ändern.
- Das echte Claude-Code-CLI nur im Docker-Container starten (Linux, Zugangsdaten im Volume). Auf dem Mac landet der Login sonst im Schlüsselbund und kann die eigene Claude-Code-Anmeldung des Nutzers stören.
- Die Anmeldung bei Anthropic macht ausschließlich der Nutzer.
- Für Dateizugriffs-Prüfungen harmlose **Kanarien** (Dateien mit Zufallsmarker) verwenden, nie echte Geheimnisse.
- Jeder Befund bekommt einen automatischen Test, damit er nicht zurückkehrt.

## Stand
- Erster Durchlauf: 2026-10-11, Version 2.11.0 (Befunde in [FINDINGS.md](FINDINGS.md)).
