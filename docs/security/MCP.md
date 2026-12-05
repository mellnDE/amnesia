# Werkzeuge, Skills, Sandbox und MCP – Bedrohungsmodell (2.14)

Seit 2.14 ruft das Modell Werkzeuge auf: Skills laden und lesen, Skripte von Skills ausführen und Werkzeuge von MCP-Servern. Diese Datei beschreibt, was dabei schiefgehen kann und was dagegen steht. Die Befunde stehen im [Register](FINDINGS.md) (S-44 bis S-50), die Technik in [AI.md](../AI.md).

## Beteiligte und Vertrauen
| Wer | Vertrauen |
|---|---|
| Admin | richtet globale Skills und MCP-Server ein, auch lokale Programme (stdio) – vertrauenswürdig wie beim Rest der Administration |
| Nutzer | eigene Skills (wenn erlaubt), eigene Remote-Server (nur mit `ai.mcp`), entscheidet über Freigaben im Chat |
| Modell | folgt Anweisungen aus Prompt, Skill und **Werkzeug-Ergebnissen** – nicht vertrauenswürdig, sobald fremde Inhalte im Spiel sind |
| MCP-Server | fremder Code bzw. fremder Dienst; Werkzeugbeschreibungen und Ergebnisse können Anweisungen enthalten |
| Skill-Dateien | fremde Texte und Skripte (Import aus dem Netz) |

## Angriffswege und Gegenmittel
1. **Prompt-Injection über Werkzeug-Ergebnisse oder Beschreibungen** (S-44): Ein Ergebnis fordert das Modell auf, mit einem anderen Werkzeug Daten weiterzugeben („lethal trifecta“: private Daten + fremde Inhalte + ein Weg nach außen).
   - Werkzeuge, die etwas verändern können, laufen nur nach **Freigabe im Chat** (Karte mit Werkzeug, Server und Argumenten). Ohne Rückfrage laufen nur Werkzeuge, die der Server als nur lesend markiert (`readOnlyHint`), oder die der Admin ausdrücklich freigibt. Der Admin kann jedes Werkzeug sperren oder ausblenden.
   - Der System-Prompt sagt, dass Ergebnisse Daten sind und Anweisungen darin nicht befolgt werden; ein abgelehnter Aufruf wird nicht wiederholt.
   - Bilder aus Ergebnissen werden als Datei gespeichert, nicht von fremden Adressen geladen (S-13 gilt weiter: keine externen Bilder in Antworten).
   - Grenzen: Züge, Aufrufe je Zug, Zeitlimit, Ergebnislänge (`settings.tools`, 40 000 Zeichen je MCP-Ergebnis, Platz im Kontextfenster).
   - **Restrisiko:** Lesende Werkzeuge mit Wirkung nach außen (z. B. ein „nur lesender“ Abruf einer URL mit Daten im Pfad) – der Admin entscheidet, welche Server er einbindet; die Regel je Werkzeug kann sie auf „Fragen“ stellen.
2. **Lokale Programme (stdio)** (S-45): laufen im Server-Container mit den Rechten des Servers.
   - Nur der Admin richtet sie ein (Nutzer-Server sind auf HTTP/SSE beschränkt, 403).
   - Start ohne Shell (argv), eigener Arbeitsordner `DATA_DIR/mcp/<id>/` mit eigenem `HOME` und Caches (`TMPDIR` und npm-Cache je Server im Temp-Ordner des Containers), Umgebung aus einer Positivliste plus den Variablen des Servers – **keine** Geheimnisse des Vault Servers (`AI_SECRET_KEY` usw.). Test prüft die Variablen.
   - **Restrisiko:** Das Programm kann im Container alles lesen, was der Server-Benutzer lesen darf (auch `/data`). Wie bei Claude Code steht eine Isolation auf Betriebssystemebene in der [ROADMAP](../ROADMAP.md).
3. **Skripte von Skills** (S-46): fremder Code.
   - Nie im Server-Container: nur im Container `vault-sandbox` ohne Netz (`network_mode: none`), schreibgeschütztes Root, `cap_drop: ALL`, `no-new-privileges`, Benutzer 10001 (ab 2.24: Runner als root mit nur `CHOWN`/`SETUID`/`SETGID`, jeder Lauf unter eigener uid 20001… in einem privaten Ordner; Socket-Ordner gehört root – S-130), 1 GB Speicher, 128 Prozesse, 1 CPU. Verbindung nur über einen Unix-Socket in einem Volume, das allein die beiden Container teilen.
   - Je Lauf ein frischer Ordner, Skill-Dateien schreibgeschützt, Zeitlimit mit Abbruch der ganzen Prozessgruppe, `tini` räumt Waisen ab, Größen- und Anzahlgrenzen für Ausgaben.
   - Jeder Lauf braucht eine Freigabe; „Immer erlauben“ gilt nur für den einen Skill.
   - Ausgabedateien werden nur zum Herunterladen angeboten (`Content-Disposition: attachment`, Sandbox-CSP, `nosniff`); Bilder werden neu kodiert.
   - Im Container geprüft: kein Netz, kein Schreiben außerhalb des Arbeitsordners, Fork-Bombe begrenzt, keine Reste.
4. **Skill-Import** (S-47): Zip-Slip (`..`, absolute Pfade, Laufwerke, `__MACOSX` verworfen; Schreiben nur unterhalb des Skill-Ordners, doppelt geprüft), Zip-Bombe (Größen aus dem Kopf vor dem Entpacken, danach die echten), Grenzen (30 MB Upload, 50 MB entpackt, 10 MB und 200 Dateien je Skill, 200 eigene Skills je Nutzer), Laden aus dem Netz nur über `fetchPublic` (keine Adressen im lokalen Netz, Zeit- und Größenlimit, 10/min).
5. **SSRF und OAuth bei MCP** (S-48):
   - Server von Nutzern erreichen nur öffentliche Adressen (`guardedFetch`: DNS-Prüfung bei jeder Verbindung, auch nach Weiterleitungen und für OAuth-Discovery und Token-Abruf), außer der Admin erlaubt das LAN.
   - OAuth mit PKCE (S256) über das SDK; `state` 24 Byte, 15 min gültig, einmal verwendbar, an Server und Nutzer gebunden – die öffentliche Rückkehr-Route braucht deshalb keine Sitzung.
   - Tokens, Client-Secrets, Header und Umgebungsvariablen verschlüsselt (`secrets.ts`), nie in Antworten oder im Audit-Log (nur Namen). Wechsel von Adresse oder Client-ID verwirft die Anmeldung.
   - Die Rückkehrseite meldet nur `{type, ok}` an das öffnende Fenster; der Client prüft den Ursprung. Sie schließt sich nur als Popup.
   - **Hinweis für Admins:** „OAuth – eine Anmeldung für alle“ heißt, dass alle Nutzer mit Zugriff mit dem Konto des Admins beim Anbieter handeln. Für persönliche Daten „jeder meldet sich selbst an“ wählen.
6. **Missbrauch von Speicher und Verbindungen** (S-49): Grenzen je Nutzer (200 eigene Skills, 20 eigene MCP-Server), Leerlauf-Trennung nach 10 min, Ratenlimits für Importe und Anmeldestarts.

7. **Code und Notizen als Werkzeuge** (S-50, Nachtrag 2.14.0; ab Runde 2 auch Schreiben von Notizen und Anlegen von Vaults, jedes Mal mit Freigabe und sichtbarem Inhalt): `run_code` läuft nur in der Sandbox (Punkt 3), mit Freigabe und sichtbarem Code. Chat-Dateien liegen schreibgeschützt bei, der Arbeitsordner gehört zum Chat. Die Notiz-Werkzeuge lesen nur Vaults mit Leserecht, nie archivierte, ausgeblendete, kennwortgeschützte oder versteckte Notizen. Notizinhalte sind wie Werkzeug-Ergebnisse fremde Daten (Punkt 1).

## Prüfungen (Tests)
- `apps/server/test/pack2140.test.ts`: Freigabe (erlauben, ablehnen, immer, Stopp, Zeitlimit), Rechte (fremde Skills, Server, Entscheidungen 404), Zip-Slip und Zip-Bombe, private Adressen beim Import und bei Nutzer-Servern, stdio-Umgebung, Geheimnisse nie im Klartext (DTO, Audit, Datenbank), OAuth-State nur einmal, Grenzen je Nutzer, Sandbox (Pfad außerhalb, Zeitlimit, Hintergrundprozesse).
- `e2e/pack2140.spec.ts`: Freigabe-Karte im Browser, auch nach dem Neuladen; Ablehnen.
- `apps/server/test/pack2140-tools.test.ts` und `e2e/pack2140-tools.spec.ts` (Nachtrag): `run_code` mit Freigabe, Chat-Dateien und Arbeitsordner; Tresor-Werkzeuge mit Rechten, Sperren und archivierten Vaults.
- Container-Test der Sandbox mit den Optionen der Compose-Datei verifiziert.
