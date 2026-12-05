# Vault Server 2.37.0 auf Unraid (Compose Manager)

Das Image wird direkt auf Unraid aus dem Quellcode gebaut. Daten liegen in `appdata` und sind normale Markdown-Ordner.

```
/mnt/user/appdata/vault-server/
├── source/   ← entpacktes Quellcode-Archiv (Build-Kontext)
└── data/     ← Datenbank + Vaults (wird beim ersten Start angelegt)
    ├── vault-server.db
    └── vaults/<vault-id>/…   (Markdown, Bilder, .obsidian)
```

## 1. Quellcode auf Unraid kopieren

Das Quellcode-Archiv der gewünschten Version, `vault-server-<version>-source.tar.gz` (die Version aus dem Titel dieser Anleitung, z. B. `vault-server-2.18.1-source.tar.gz`), z. B. über den SMB-Share `appdata` kopieren und im Unraid-Terminal entpacken (`<version>` ersetzen):

```bash
mkdir -p /mnt/user/appdata/vault-server/source
tar -xzf /mnt/user/appdata/vault-server-<version>-source.tar.gz -C /mnt/user/appdata/vault-server/source
```

Danach muss `/mnt/user/appdata/vault-server/source/docker/Dockerfile` existieren.

## 2. Stack im Compose Manager anlegen

1. *Docker* → ganz unten **Add New Stack** → Name `vault-server`.
2. Am Stack **Edit Stack → Compose File**: den Inhalt von `docker-compose.yml` einfügen und speichern.
3. Optional **Edit Stack → ENV File**: Inhalt von `.env.example` einfügen und anpassen (Pfade, Port, PUID/PGID, Admin).
4. **Compose Up**. Der erste Build lädt Node.js und Chromium und dauert einige Minuten. Den Fortschritt zeigt das Log-Fenster.

Der Container erscheint danach als `vault-server` in der Docker-Übersicht. **WebUI** öffnet `http://<unraid-ip>:5141`.

## 3. Einrichten

Beim ersten Aufruf startet der Einrichtungsassistent und legt das Administrator-Konto an. Wer das nicht im Browser machen will, setzt vor dem ersten Start `ADMIN_USERNAME` und `ADMIN_PASSWORD` im ENV-File.

> Richte den Server direkt nach dem ersten Start ein: Bis dahin könnte jeder, der die Seite erreicht, das Admin-Konto anlegen.

Unter *Administration → Server* legst du Servername, Server-Icon, Serverfarbe (Akzentfarbe neuer Benutzer und der Anmeldeseite) und die Galaxie fest (Ansicht Voll oder Zoom, Form und Leistungsmodus als Standard für Anmeldeseite und Vault-Graph), unter *Administration → Benutzer* die Konten und Rechte.

**Ask AI** richtest du unter *Administration → Ask AI* ein: Verbindung hinzufügen (OpenAI, Anthropic, Ollama oder ein OpenAI-kompatibler Server wie llama.cpp), Modelle aktivieren und den Benutzern das Recht „Ask AI verwenden“ geben. Läuft Ollama oder llama.cpp direkt auf dem Unraid-Host, ist er aus dem Container unter `http://host.docker.internal:<port>` erreichbar (der Stack setzt dafür `extra_hosts`). Für die **Websuche** trägst du dort deine SearXNG-Instanz ein (z. B. `http://192.168.1.10:8390/search?q=<query>&format=json`; in der `settings.yml` von SearXNG muss `json` unter `search: formats:` stehen). Die in der SearXNG-Oberfläche gewählten Suchmaschinen gelten nur im Browser; für den Server entweder in der `settings.yml` aktivieren (`engines:` → `- name: bing` / `disabled: false`) oder unter *Suchmaschinen* eintragen. Ein SearXNG im lokalen Netz ist erlaubt – die gefundenen Seiten selbst lädt der Server aber nur von öffentlichen Adressen. Ab 2.5 geht auch ein **ChatGPT-Abo** (Plus/Pro) statt eines API-Keys: Verbindungstyp „ChatGPT-Abo“, dann *Anmeldeseite öffnen*, bei ChatGPT anmelden und die Adresse, auf der der Browser landet (`http://127.0.0.1:1455/auth/callback?…`, die Seite lädt nicht), in den Dialog einfügen. Der Container braucht dafür Internetzugang zu `auth.openai.com` und `api.openai.com`. Ab 2.6 geht auch dein **Claude-Abo** (Pro/Max): Verbindungstyp „Claude-Abo (über Claude Code)“, dann *Claude Code installieren*. Der Server lädt rund 250 MB nach `/data/claude-code`; das Image bleibt gleich groß, die Installation übersteht Updates. Danach *Bei Claude anmelden*, den Code von Anthropic einfügen, fertig. Das Abo gehört genau einer Person, nur sie sieht die Modelle. Nur zum Testen schaltet `AI_CLAUDE_SHARE_ALL=1` in der Compose-Datei „Gehört zu: Alle“ frei (nicht für den Echtbetrieb). Der Container braucht dafür Internetzugang zu `registry.npmjs.org`, `claude.com`, `claude.ai`, `platform.claude.com` und `api.anthropic.com`. Die Nutzung aller Modelle zeigt *Administration → Ask AI → Statistik*.

**Skills und Skripte (ab 2.14):** Skills im Agent-Skills-Format importierst du unter *Einstellungen → Ask AI → Werkzeuge & Skills* bzw. für alle unter *Administration → Ask AI → Werkzeuge & Erweiterungen* (Datei `.zip`/`.skill`/`SKILL.md` oder Adresse, auch ein Ordner auf GitHub). Im Chat rufst du sie mit `/name` auf. Skripte aus Skills laufen im zweiten Container **`vault-sandbox`**, den der Stack mitbaut (beim ersten *Compose Up* einige Minuten länger): ohne Netz, schreibgeschützt, ohne Rechte, mit Grenzen für Speicher und Prozesse. Er spricht nur über ein gemeinsames Volume (`sandbox-sock`) mit dem Server. Jeder Skriptlauf muss im Chat erlaubt werden. Ob die Sandbox läuft, zeigt *Administration → Ask AI → Werkzeuge & Erweiterungen → Sandbox für Skripte*. Wer keine Skripte will, entfernt den Dienst `sandbox` aus der Compose-Datei und setzt `SANDBOX_SOCKET=` leer.

## 4. Reverse Proxy (HTTPS)

Der Server braucht:
- **WebSockets** auf `/sync` (Echtzeit-Bearbeitung).
- **Große Uploads** (Vault-Import bis 500 MB, Bilder).
- Längere Timeouts für offene Verbindungen.
- **Gestreamte Antworten** von Ask AI (Server-Sent Events): Der Server schickt `X-Accel-Buffering: no`, damit nginx (NPM, SWAG) nicht puffert. Andere Proxys ggf. Response-Buffering für `/api/v1/ai/` abschalten.
- **Live-Kanal** (ab 2.25, `GET /api/v1/ai/events`, Server-Sent Events): ein dauerhaft offener Strom je Browser-Tab, damit Tabs und Geräte sofort synchron sind. Er braucht dasselbe wie die gestreamten Antworten: kein Puffern (nginx folgt `X-Accel-Buffering: no`; Traefik puffert nicht, eine *Compress*-Middleware darf `text/event-stream` nicht komprimieren – der Server sendet `Cache-Control: no-transform`), Lese-Timeout über 25 s (alle 25 s kommt eine Herzschlag-Zeile; die `proxy_read_timeout 1h` unten reichen). Ohne das sehen andere Tabs Änderungen erst beim Zurückkehren ins Fenster.

**Keine eigenen Sicherheits-Header** (`X-Frame-Options`, `Content-Security-Policy`, `Referrer-Policy`) im Proxy setzen: Der Server liefert passende selbst. Fremde Header können z. B. die Kartenansicht blockieren.

`TRUST_PROXY=true` (Standard im Stack) übernimmt Client-IP und `https` vom Proxy. Das Anmelde-Cookie ist dann automatisch „Secure“. Im LAN funktioniert `http://<unraid-ip>:5141` trotzdem.

### Nginx Proxy Manager
- *Proxy Host*:
  - Forward Hostname/IP = Unraid-IP
  - Port `5141`
  - Scheme `http`
  - **Websockets Support** an
  - Block Common Exploits an
- *SSL*: Let's-Encrypt-Zertifikat, **Force SSL** und **HTTP/2** an.
- *Advanced* → Custom Nginx Configuration:

```nginx
client_max_body_size 500m;
proxy_read_timeout 1h;
proxy_send_timeout 1h;
proxy_request_buffering off;
```

### SWAG
`/mnt/user/appdata/swag/nginx/proxy-confs/vault.subdomain.conf`:

```nginx
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name vault.*;
    include /config/nginx/ssl.conf;
    client_max_body_size 500m;

    location / {
        include /config/nginx/proxy.conf;
        include /config/nginx/resolver.conf;
        set $upstream_app 192.168.1.10;   # Unraid-IP
        set $upstream_port 5141;
        set $upstream_proto http;
        proxy_pass $upstream_proto://$upstream_app:$upstream_port;
        proxy_read_timeout 1h;
    }
}
```

`proxy.conf` von SWAG setzt bereits die Header für WebSockets und `X-Forwarded-*`.

### Native Apps
In den Apps die öffentliche Adresse eintragen (`https://vault.example.com`) oder im LAN `http://<unraid-ip>:5141`.

## 5. Update

1. Neues Quellcode-Archiv nach `source/` entpacken (alten Inhalt vorher löschen):
   ```bash
   rm -rf /mnt/user/appdata/vault-server/source && mkdir -p /mnt/user/appdata/vault-server/source
   tar -xzf vault-server-<version>-source.tar.gz -C /mnt/user/appdata/vault-server/source
   ```
2. Im Compose File die Versionsnummer bei `image:` und `VERSION` anpassen.
3. Im Compose Manager **Update Stack** bzw. **Compose Down** und dann **Compose Up**. Im Terminal geht auch:
   ```bash
   cd /boot/config/plugins/compose.manager/projects/vault-server && docker compose up -d --build
   ```

Die Daten bleiben erhalten, Datenbank-Migrationen laufen beim Start automatisch. Vor größeren Updates `data/` sichern.

**Auf 2.37.0 (von 2.34.0/2.36):** automatische Migrationen (`modules`, `module_trusted_keys`, `ai_chat_forks`). In der Compose-Datei den neuen Dienst `module-runner` (ohne Netz, eigenes Socket-Volume `module-runner-sock:/module-runner`) sowie `MODULE_RUNNER_SOCKET` und `MODULE_PROXY_SOCKET` am Dienst `vault` ergänzen und alle drei `VERSION:`/`image:`-Angaben auf `2.37.0` setzen. Neu: Modul-System mit isolierten Backends, Schreibrechten, ed25519-Signaturschlüsseln, Start-Widgets & Befehlen sowie gehärteter ChatGPT-Anmeldung.

**Von 2.33.0 auf 2.34.0:** keine Datenbank-Migrationen, nur die Versionsnummern in der Compose-Datei ändern. Das Theme „Natur“ wird beim ersten Laden zu „Honig“ (hell) bzw. „Laub“ (dunkel); die Einstellung „Natur-Form“ entfällt (Honig = Waben, Laub = Baum). Neu: Spaces bearbeiten, Vault-Gruppen, schnellerer Live-Modus.

**Von 2.32.0 auf 2.33.0:** keine Migrationen, nur die Versionsnummern in der Compose-Datei ändern. Neu: Themes (Space, Natur, Classic), eigene Bereiche auf der Startseite, Profil-Export/-Import, obere Leiste auf den Übersichtsseiten. Die Startseiten-Einstellungen bleiben erhalten (sie wandern in den Standard-Bereich).

**Von 2.31.0 auf 2.32.0:** mehrere Migrationen laufen beim Start automatisch (`notifications`, `ai_helpers` mit Symbol/Farbe, Bibliotheksordner `ai_library_folders`, Gedächtnis je Chat `ai_chats.memory_mode`, `ai_schedules.notify`); ein Backup von `data/` vorher ist sinnvoll. Sonst nur Versionsnummern in der Compose-Datei ändern. Neu: Benachrichtigungen (Glocke), Helfer/Subagents (Einstellungen › Ask AI › Helfer), Ordner in „Dateien“, Gedächtnis-Schalter je Ordner/Chat, Kurs-Widget, ziehbare Tabellenspalten und – optional – das Gemini-Abo über die Antigravity CLI (Administration › KI, neue Verbindung; die CLI lädt der Server selbst nach `data/antigravity/`). Neue Variable `AI_ANTIGRAVITY_SHARE_ALL` nur zum Testen, im Echtbetrieb leer lassen.

**Von 2.30.0 auf 2.31.0:** keine Migration, nur Versionsnummern in der Compose-Datei ändern. „Lernen“ hat neue Adressen (`#/lernen/karte`, `#/lernen/ueben`); alte Lesezeichen leiten um. Die Einstellung „Bögen | Eckig“ der Kurskarte entfällt.

**Von 2.29.0 auf 2.30.0:** zwei Migrationen (`course_targets`: festgelegter Pfad je Nutzer; `attachment_text`: erkannter Text aus Bildern). Das Image bringt jetzt **Tesseract mit Deutsch und Englisch** mit (Texterkennung in Bildern, ca. 30 MB größer). Nach dem Start liest der Server nach und nach alle Bilder der Vaults (ein Bild nach dem anderen, wenige je 20 s) – abschaltbar unter Administration › Server › „Text in Bildern“. Weitere Sprachen: im `docker/Dockerfile` `tesseract-ocr-<code>` ergänzen und in der Einstellung „Sprachen“ eintragen. Kurse stehen nicht mehr auf der Startseite, sondern unter „Lernen“ (Symbol oben rechts). Sonst nur Versionsnummern in der Compose-Datei ändern; ein Backup vor dem Update ist wie immer sinnvoll.

**Von 2.28.0 auf 2.29.0:** eine Migration (`course_learn`: Übungsaufgaben und XP-Ereignisse der Lernfunktionen), sonst nur Versionsnummern in der Compose-Datei ändern. Neu: Seite „Üben“ (Symbol mit Zähler oben auf der Startseite), „Hilfe“ in Lektionen (Hinweise der KI), XP, Serie und Abzeichen (abschaltbar), Code-Übungen (Baustein `exercise`, laufen in der Sandbox; nur mit eingeschaltetem „Code ausführen“ unter Administration → KI). Die Kurskarte gleitet ruhiger. Ein Backup vor dem Update ist wie immer sinnvoll.

**Von 2.27.0 auf 2.28.0:** zwei Migrationen (`course_map`: Kursbereiche und Verknüpfungen, die Lernpfade bestehender Kurse werden beim ersten Start übernommen; `course_topic_areas`: Bereiche geplanter Themen), sonst nur Versionsnummern in der Compose-Datei ändern. Neu: Kurskarte (Knopf „Kurse“ auf der Startseite), Start-Dialog für `/goal`, neue Ziel-Leiste. Die Pfeile der Kurskarte lassen sich oben in der Karte zwischen „Bögen“ und „Eckig“ umschalten (zum Ausprobieren). Ein Backup vor dem Update ist wie immer sinnvoll.

**Von 2.26.0 auf 2.27.0:** keine Migrationen, nur Versionsnummern in der Compose-Datei ändern. Neu in Admin › KI › Websuche: „Suchschritte je Antwort“ (Standard 8) und „Suchen je Schritt“ (3). Kurse: neue Quiz-Arten, Lernpfad (Vault-Einstellung `course.path`, wird von der KI mit angelegt), bestandene Quizze haken die Lektion ab (`course.autoDone`, Standard an). Von 2.25.2 aus gelten zusätzlich die Hinweise zu 2.26.0.

**Von 2.25.2 auf 2.26.0 (Kurs-Ansicht und Bugfix-Runde):** eine Migration (`course_progress`, Kurs-Fortschritt je Leser) läuft beim Start automatisch. Neu in Admin › Einstellungen: „X-Vorschau über fxtwitter“ (Standard an) – Link-Karten für x.com/twitter.com holen Text und Zahlen dann bei api.fxtwitter.com; wer das nicht will, schaltet es dort aus (dann nur X-oEmbed). Sonst nur Versionsnummern in der Compose-Datei ändern.

**Von 2.25.1 auf 2.25.2:** keine Migrationen, nur Versionsnummern in der Compose-Datei ändern. Von 2.25.0 aus gelten zusätzlich die Hinweise zu 2.25.1.

**Von 2.25.0 auf 2.25.1 (Bugfix-Runde):**

- **Migrationen** laufen beim Start automatisch (neue Tabellen: Einschränkung von KI-Verbindungen und Modellen auf Benutzer/Gruppen, Hinweise in der Chat-Liste, Rundenplan von /goal, Reihenfolge der Gruppen). Ohne Einschränkung bleibt alles für alle verfügbar wie bisher. Die Compose-Datei ändert sich nur bei den Versionsnummern.
- **Neu einstellbar:** unter *Administration → Ask AI* bzw. *Gruppen › KI* lassen sich Verbindungen und einzelne Modelle auf Benutzer und Gruppen beschränken.
- Nach dem Update offene Browser-Tabs und Apps einmal neu laden.

**Von 2.24.0 auf 2.25.0 (Gruppen, Teilen, Forks, Protokoll):**

- **Migrationen** laufen beim Start automatisch (neue Tabellen für Gruppen-Rechte, Freigaben von KI-Ordnern und Chats, Forks, Ordner-Autoren, Protokoll-Indizes, Admin-Pause und nachzuholende Aufgaben-Ereignisse). Die Compose-Datei ändert sich nur bei den Versionsnummern.
- **Achtung, geändertes Verhalten bei geplanten Aufgaben:** Die Websuche läuft in einem Lauf nur noch, wenn sie im Reiter *Zugriff* der Aufgabe eingeschaltet ist – ein Preset allein reicht nicht mehr. Betroffene Aufgaben einmal öffnen und die Websuche dort einschalten.
- **Live-Kanal:** Hinter einem Reverse Proxy gilt für `/api/v1/ai/events` dasselbe wie für gestreamte Antworten (kein Puffern, Lese-Timeout über 25 s; siehe oben „Reverse Proxy“).
- Nach dem Update offene Browser-Tabs und Apps einmal neu laden.
- **Gruppen mit Rechten – „Standardrechte für neue Benutzer“ wird zur Gruppe „Standard“:** Beim ersten Start legt der Server die Gruppe **„Standard“** mit den bisherigen Standardrechten an, macht sie zur Standardgruppe und trägt **alle bisherigen Benutzer** ein (bewusst so entschieden, auch wenn einzelne dadurch Rechte dazubekommen). Persönliche Rechte bleiben. Neue Benutzer (Anlegen, Einladung) kommen automatisch in die Standardgruppe. Wer ein Recht nicht haben soll, das „Standard“ gibt: unter *Administration → Gruppen* die Rechte der Gruppe ändern oder den Benutzer aus „Standard“ nehmen. Gibt es schon eine Gruppe namens „Standard“ mit Vaults, entsteht stattdessen „Standard (neu)“. Beim Update kommt **kein** Recht dazu (auch nicht „Ask AI verwenden“); nur eine **neue** Installation legt „Standard“ mit „Ask AI verwenden“ an. Die Compose-Datei ändert sich dafür nicht.

**Von 2.23.0 auf 2.24.0 (Gesamtprüfung, Sicherheit, neue Funktionen):**

- **Migrationen** laufen beim Start automatisch (neue Tabellen u. a. für Gedächtnis-Kategorien, Wissen je Chat, Bereich geplanter Aufgaben, Ziel-Zustand, Link-Vorschau). Der Suchindex wird einmal neu aufgebaut (neues Index-Format), das kann bei großen Vaults nach dem Start ein paar Minuten dauern.
- **Link-Vorschau:** Der Server ruft für Links, die allein in einer Zeile stehen, Titel und Bild der Seite ab. Abschaltbar für alle unter Admin › Allgemein › Datenschutz, je Nutzer in den Einstellungen › Editor.

- **Neue Compose-Datei übernehmen:** Der Dienst `sandbox` bekommt `cap_add: [CHOWN, SETUID, SETGID]`. Der Runner startet jetzt als root (nur mit diesen drei Rechten), übernimmt das bestehende Volume `sandbox-sock` und startet jeden Code-/Skript-Lauf unter einer eigenen uid (20001…) in einem privaten Ordner. Ohne die drei Einträge beendet sich der Container mit der Meldung „the container needs cap_add: [CHOWN, SETUID, SETGID]“ (Ask AI meldet dann „Sandbox nicht erreichbar“). Das Volume muss nicht gelöscht werden.
- Optional neue Umgebungsvariablen im Dienst `vault`: `LOGIN_IP_FAILURE_LIMIT` (fehlgeschlagene Anmeldungen je IP in 5 min, Standard 30), `AUDIT_RETENTION_DAYS` (ab 2.25 nur Obergrenze der Einstellung *Admin › Server › Protokoll aufbewahren*, Standard dort 365 Tage; vorher fest 180), `AUDIT_MAX_ROWS` (Standard 200 000). Hinter einem Reverse Proxy `TRUST_PROXY=true` setzen, sonst teilen sich alle Nutzer die IP des Proxys.
- Sitzungen, die älter als 180 Tage sind, enden einmalig (neu anmelden). Neue Archiv-PINs brauchen 6–8 Ziffern; bestehende 4-stellige gelten weiter.
- **Kleinere Images:** `vault-server` rund 1,3 GB statt 1,64 GB, `vault-sandbox` rund 720 MB statt 860 MB; alles funktioniert wie vorher. Der erste Build nach dem Update lädt Chromium einmal neu (die Schicht ist umgebaut), spätere App-Updates bauen nur noch die letzten Schichten. Platz der alten Images danach freigeben: `docker image prune` (entfernt nur Images ohne Container).

**Von 2.22.0 auf 2.23.0 (Datei-Vorschau, Bibliothek „Dateien“, Meine Apps):**

- **Migrationen** laufen beim Start automatisch: `ai_apps_extras` (Kategorien, Reihenfolge, Versionen von Apps) und `ai_file_library` (Bibliothek und Verwendungen von Dateien). Bestehende Uploads, KI-Bilder und Antwort-Dateien werden dabei in die Bibliothek übernommen. Die Compose-Datei ändert sich nur bei den Versionsnummern.
- **Achtung, geändertes Verhalten:** Dateien bleiben in der Bibliothek, auch wenn ihr Chat gelöscht wird oder die Aufbewahrungsfrist abläuft. Löschen nur noch unter *KI → Dateien*.
- Nach dem Update offene Browser-Tabs und Apps einmal neu laden.

**Von 2.21.0 auf 2.22.0 (Ziele, Warteschlange, Geplante Aufgaben):**

- Kleine **Migrationen** laufen beim Start automatisch (Tabellen für Ziele, Warteschlange, Geplante Aufgaben und ihre Läufe); die Compose-Datei ändert sich nur bei den Versionsnummern.
- Geplante Aufgaben laufen im Server-Container, auch wenn kein Browser offen ist. Abschalten oder begrenzen unter *Administration → KI → Geplante Aufgaben*.
- Nach dem Update offene Browser-Tabs und Apps einmal neu laden.

**Von 2.20.0 auf 2.21.0 (Index, Gedächtnis mit Kategorien, Presets):**

- Drei kleine **Migrationen** laufen beim Start automatisch: `ai_memory_places` für die Kategorien des Gedächtnisses, `ai_preset_extras` und `ai_chat_presets` für die erweiterten Presets. Die Compose-Datei ändert sich nur bei den Versionsnummern.
- Bestehende Gedächtnis-Einträge stehen zunächst unter „Sonstiges“. Unter *Einstellungen → KI → Gedächtnis* sortiert „Einsortieren“ sie einmal ein.
- Nach dem Update offene Browser-Tabs und Apps einmal neu laden.

**Von 2.19.1 auf 2.20.0 (Interaktive Ansichten):**

- Zwei kleine **Migrationen** (Tabellen `ai_apps` für „Meine Apps“ und `ai_app_consent`) laufen beim Start automatisch; die Compose-Datei ändert sich nur bei den Versionsnummern.
- Neu im KI-Modus: Die KI baut Rechner, Diagramme, Karten, Quiz, Lernkarten, Timer, Listen und Mini-Apps direkt in die Antwort; standardmäßig an, abschaltbar unter *Administration → KI → Werkzeuge*. Dort optional ein **Routen-Server** (OSRM) für Straßenrouten auf Karten und unter *MCP* die **MCP Apps** samt Allowlist.
- Die Graph-Ansicht öffnet jetzt als Tab mit eigenen Einstellungen; der lokale Graph in der rechten Seitenleiste entfällt (Befehl „Lokalen Graph öffnen“).
- Nach dem Update offene Browser-Tabs und Apps einmal neu laden.

**Von 2.19.0 auf 2.19.1 (Bugfixes):**

- Eine kleine **Migration** (Tabelle `ai_review_created` für den Tagesrückblick) läuft beim Start automatisch; die Compose-Datei ändert sich nur bei den Versionsnummern.
- Behoben u. a.: Der Tagesrückblick konnte beim zweiten „In Tagesnotiz“ Text unter seinem Abschnitt löschen (Altbestand aus 2.19.0 – betroffene Notizen über den Versionsverlauf wiederherstellbar); „Verlinken“ bei ähnlichen Notizen setzte den Link vor die Überschrift; lokaler Graph und Backlinks aktualisieren sich jetzt live.
- Leseansicht und Export langer Notizen sind etwa dreimal schneller.
- Schreibvorschläge dürfen jetzt auch Cloud- und Abo-Modelle nutzen. Der Admin wählt unter *Administration → KI → Schreibvorschläge*; jeder Benutzer stimmt einem nicht-lokalen Empfänger selbst zu.
- Nach dem Update offene Browser-Tabs und Apps einmal neu laden.

**Von 2.18.3 auf 2.19.0 (Funktionsstufe):**

- Mehrere **Migrationen** laufen beim Start automatisch (Aufgaben, KI-Bewertungen, Ordner-Wissen, Chat-Tags/-Import, Tagesrückblick, Embeddings). Außerdem ist das **Index-Format** neu: Beim ersten Start wird jeder Vault einmal neu indexiert; bei großen Vaults sind Suche und Aufgaben in den ersten Sekunden bis Minuten unvollständig. Vorher wie immer `data/` sichern; die Compose-Datei ändert sich nur bei den Versionsnummern.
- Das Image enthält jetzt zusätzlich `math-worker.js` (Formeln im Export werden in einem eigenen Thread mit Zeit- und Speichergrenze gerendert) und KaTeX.
- PDFs werden in Chrome wieder angezeigt (vorher blieb der PDF-Tab leer).
- Neue Admin-Optionen unter *Administration → Ask AI* (standardmäßig aus): **Ähnliche Notizen** (Embedding-Modell, z. B. `nomic-embed-text` in Ollama) und **Schreibvorschläge** (nur lokale Modelle). Achtung: Mit einer Cloud-Verbindung für Embeddings gehen alle Notizen der gewählten Vaults an diesen Dienst (die Seite warnt).
- Nach dem Update offene Browser-Tabs und Apps einmal neu laden.

**Von 2.18.2 auf 2.18.3 (Bugfixes):**

- **Migration 27** läuft beim Start automatisch (neue Tabelle `note_stamps`). Beim ersten Start danach wird jeder Vault einmal neu indexiert; bei großen Vaults kann die Suche dabei die ersten Sekunden unvollständig sein. Ab dann indexiert ein Neustart nur noch Geändertes. Vorher wie immer `data/` sichern; die Compose-Datei ändert sich nur bei den Versionsnummern.
- Behoben: Umbenennen machte bei Namen mit `'` oder `[ ]` das Frontmatter verlinkender Notizen ungültig (Eigenschaften und Tags weg), Markdown-Links mit `&`, `+`, `,` usw. waren in Obsidian tot, Suche mit `path:`/`file:`/`-wort`, Papierkorb und große Notizen konnten den Server blockieren, der Datei-Watcher legte den Server bei sehr vielen Dateien lahm (vor allem macOS/Docker Desktop).
- Dateien mit Namen, die die App nicht zulässt (z. B. `A: Termin.md`, von außen angelegt), erscheinen nicht mehr im Dateibaum, bleiben aber unverändert auf der Platte; das Serverlog nennt sie. Vorher ließen sie Baum und globale Suche scheitern.
- Neu: Schalter „Eingefügtes HTML in Markdown umwandeln“, App-Kurzbefehle „Heutige Notiz“/„Neue Notiz“, deutsche Monats- und Tagesnamen mit Punkt wie Obsidian („Okt.“) – vorhandene Tagesnotizen ohne Punkt werden weiter gefunden.

**Von 2.18.1 auf 2.18.2 (Bugfixes):**

- Keine Migration, die Compose-Datei ändert sich nur bei den Versionsnummern. Vorher wie immer `data/` sichern.
- Neu: Papierkorb mit Wiederherstellen (Dateien landen in `.trash/` im Vault, wie bei Obsidian), Bilder per Ziehen skalieren, Strg/Cmd+V für Bilder und Dateien, Doppelklick bzw. F2 zum Umbenennen, Zeiten im KI-Chat.
- Verhaltensänderungen: `[[Ziel]]` löst in Ordnern mit Großbuchstaben jetzt wie Obsidian zuerst im Ordner der Notiz auf. Datumsformate kennen weitere Moment-Platzhalter (`Do`, `WW`, `GGGG` …) – nur, wenn sie nicht mitten in einem Wort stehen; bestehende Tagesnotizen behalten ihre Namen. In der KI zählt die Löschfrist der Chats ab der letzten Nachricht.
- Sicherheit: mehrere Lücken beim Kennwortschutz (Kopieren, Verschieben, Papierkorb, Schreibweisen, Offline-Cache, KI-Textaktionen) und zwei Wege, den Server mit präparierten Notizen zu blockieren, sind geschlossen (S-60…S-68 im Befundregister). Nach dem Update alle offenen Browser-Tabs und Apps einmal neu laden (wichtig für Notizen mit Windows-Zeilenenden); der Offline-Cache wird je Benutzer neu angelegt.

**Von 2.18.0 auf 2.18.1 (Überarbeitung):**

- Die Migrationen 24 bis 26 laufen beim Start automatisch: 24 bucht in der KI-Statistik den Prompt-Helfer der Bildgenerierung um (er zählte bis 2.18.0 als Bild und verbrauchte das Tageslimit für Bilder), 25 legt Indizes für Chats an, 26 eine Zuordnung für den Suchindex (einmal aus dem vorhandenen Index gefüllt; danach aktualisiert die Suche schneller). Vorher `data/` sichern. Die Compose-Datei ändert sich nur bei den Versionsnummern und einem Kommentar zum Dienst `voice-tts`.
- Live-Modus: „Gefühl in der Stimme“ und „Wie lange ein Ton gilt“ sind zu **„Ton der Stimme“** zusammengelegt („Leicht gefärbt“ oder „Neutral“, sichtbar nur bei Qwen3-TTS bzw. gpt-4o-mini-tts über einen Sprachdienst; Piper spricht immer gleich ruhig); die bisherige Einstellung wird übernommen (Gefühl aus bzw. „Kein Ton (gleichbleibend)“ → „Neutral“, sonst „Leicht gefärbt“). Die Einstellung „Überbrückung durch das schnelle Modell“ entfällt. Die Seite heißt jetzt *Administration → Ask AI → Live-Modus* (ohne „Beta“).
- Wer den eigenen Qwen-Server aus `docker/qwen-tts/` nutzt: neu bauen oder `QWEN_TTS_TEMPERATURE=0.6` setzen und neu starten (ruhigere, gleichmäßigere Stimme; vorher 0,9). Der Dienst `voice-tts` dieser Compose-Datei (Qwen3-TTS auf vLLM-Omni) lässt sich nicht so einstellen, er spricht weiter mit der Vorgabe des Modells (0,9); wer es ruhiger will, nimmt `docker/qwen-tts/`.
- „Immer erlauben“ für Notiz-Werkzeuge gilt jetzt je Aktion (schreiben, verschieben, kopieren, löschen) und Vault. Ältere Freigaben, die nach dem Vault-Namen gespeichert waren, greifen nicht mehr; die KI fragt einmal neu.
- Sicherheit: Weiterleitungen eigener MCP-Server geben keine Zugangsdaten mehr an fremde Adressen weiter (S-57). Ein Live-Gespräch endet jetzt sofort beim Abmelden, beim Widerruf der Sitzung, nach einem neuen Passwort, beim Deaktivieren oder Löschen des Benutzers und wenn ihm das Recht für Ask AI entzogen wird (S-58).
- Freigaben per Stimme: Löschen, Verschieben, Umbenennen, Überschreiben und Code bestätigt man im Live-Modus nur noch auf der Karte.

**Von 2.17.1 auf 2.18.0 (Live-Modus):**

- Keine Migration; die Daten bleiben mit 2.17.1 verträglich.
- **Ohne Zusatzdienst:** Unter *Administration → KI → Live-Modus (Beta)* den Live-Modus einschalten und bei „Spracherkennung“ und „Sprachausgabe“ jeweils „Modell laden“ drücken: Parakeet (487 MB) und eine oder beide Piper-Stimmen (80 bzw. 116 MB). Die Modelle kommen von GitHub, werden per Prüfsumme kontrolliert und liegen unter `data/voice/models/`. Sie laufen auf dem Prozessor. Dann „Sprachdienst testen“ und optional „Modell laden“ für die Erkennung des Gesprächsendes (Smart Turn).
- **Natürliche Stimme auf der GPU (empfohlen):** die auskommentierten Dienste `voice` (speaches mit faster-whisper für die Erkennung) und `voice-tts` (Qwen3-TTS auf vLLM-Omni) in der Compose-Datei einschalten; dafür ist die Nvidia-Treiber-App nötig. Schritte:
  1. Die Zeilen der beiden Dienste auskommentieren, „Update Stack“. Beim ersten Start laden sie ihre Modelle von Hugging Face (gut 5 GB), das dauert ein paar Minuten (`docker logs -f vault-voice-tts` zeigt den Fortschritt).
  2. Prüfen: `docker exec vault-server node -e "fetch('http://vault-voice-tts:8091/v1/audio/voices').then(r=>r.text()).then(console.log)"` listet die Stimmen.
  3. Im Admin bei „Sprachausgabe“: „Sprachdienst“, „Eigene Adresse“ `http://vault-voice-tts:8091/v1`, Modell `Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice`, Stimmen `vivian, ryan, serena, aiden`, „Gefühl in der Stimme“ an (ab 2.18.1 heißt die Einstellung „Ton der Stimme“, Standard „Leicht gefärbt“).
  4. Bei „Spracherkennung“: „Sprachdienst“, Adresse `http://vault-voice:8000/v1`, Modell `deepdml/faster-whisper-large-v3-turbo-ct2` – oder eingebaut lassen (Parakeet ist schnell genug).
  5. „Sprachdienst testen“. Die eingebauten Stimmen ruhig geladen lassen: Fällt der GPU-Dienst aus, spricht die eingebaute Stimme weiter.
  - VRAM: Qwen3-TTS braucht gut 4 GB plus Reserve, faster-whisper rund 1,5 GB, neben Ollama auf 16 GB. Startet `voice-tts` nicht („not enough memory“), erst die Ollama-Modelle entladen oder die Anteile bei `--stage-overrides` anpassen. Die Werte sind noch nicht gemessen.
- Im Browser fragt der Live-Modus nach Mikrofon und Kamera. Außer auf `localhost` geht das nur über **HTTPS** (Reverse Proxy, siehe Abschnitt 4).

**Von 2.17.0 auf 2.17.1:**

- Migration 23 läuft beim Start (entfernt eine ungenutzte Spalte). Die Compose-Datei ändert sich nur bei den Versionsnummern.
- Fehlerbehebungen aus der Gesamtprüfung, darunter zwei Sicherheitslücken beim Kennwortschutz (S-54, S-55); Details im CHANGELOG.
- Bilder gelöschter Chats bleiben jetzt in der Galerie. Gelöschte Bilder zählen weiter zum Tageslimit, und der Tag endet um Mitternacht in der Zeitzone des Servers (`TZ`).

**Von 2.16.0 auf 2.17.0:**

- Migration 22 läuft beim Start (Bildmodelle, Galerie, ComfyUI-Workflows). Die Compose-Datei ändert sich nur bei den Versionsnummern.
- Neu: Bildgenerierung. Unter *Administration → KI → Verbindungen* Bilddienste hinzufügen (OpenAI, Google Gemini, Black Forest Labs, Stability AI, fal.ai, Replicate, ComfyUI, AUTOMATIC1111/Forge; Ollama-Bildmodelle nur unter macOS) und die Bildmodelle aktivieren. Lokale Dienste im Homelab erreicht der Container über ihre IP oder `host.docker.internal`.

**Von 2.15.0 auf 2.16.0:**

- Keine Migration, die Compose-Datei ändert sich nur bei den Versionsnummern.
- Neu: Das Claude-Abo nutzt dieselben Werkzeuge wie die anderen Modelle (Notizen, Websuche im Nachdenken, Code, Skills, MCP-Server, Freigaben). Danach unter *Administration → KI* Claude Code aktualisieren.

**Von 2.14.0 auf 2.15.0:**

- Migration 21 läuft beim Start: Wer die Grenze „Züge mit Werkzeugen pro Antwort“ auf dem alten Standard 8 hatte, bekommt den neuen Standard 20.
- Die Compose-Datei ändert sich nur bei den Versionsnummern. Wer 2.14.0 noch nicht eingespielt hat, übernimmt sie wie unten bei 2.14.0 beschrieben, mit dem Dienst `sandbox`.
- Neu: KI-Panel im Vault (✦ in der Kopfzeile einer Notiz bzw. Strg/⌘+J), Ask AI auf markierten Text, Sammel-Werkzeuge für Notizen und Vaults.

**Von 2.13.1 auf 2.14.0:**

- Migration 19 (Skills, MCP-Server, Anmeldungen, Freigaben) läuft beim Start.
- **Neue Compose-Datei übernehmen:** Sie enthält den zweiten Dienst `sandbox` (Container `vault-sandbox` für Skripte von Skills und Code der KI, ohne Netz) und das Volume `sandbox-sock`; im Dienst `vault` kommen `SANDBOX_SOCKET` und das Volume dazu. Der erste *Compose Up* baut beide Images (das Sandbox-Image ist rund 750 MB groß, vor allem durch pandas und matplotlib). Wer keine Skripte und keinen Code ausführen will, lässt den Dienst weg und setzt `SANDBOX_SOCKET=` leer (oder schaltet *Code ausführen* unter *Administration → KI → Werkzeuge* ab). Arbeitsordner der Chats liegen unter `/data/ai-work/`.
- Optional `PUBLIC_URL` (z. B. `https://vault.example.com`), damit OAuth-Anmeldungen bei MCP-Servern sicher zur richtigen Adresse zurückkehren; sonst nimmt der Server die Adresse der Anfrage (hinter einem Reverse Proxy `TRUST_PROXY` setzen).
- Ask AI: Skills importieren und mit `/name` aufrufen; MCP-Server unter *Administration → KI → MCP-Server* einrichten (HTTP, SSE oder ein Programm im Container, z. B. `npx …`); Werkzeug-Aufrufe, die etwas verändern, erlaubt man im Chat. Benutzer brauchen für eigene Server das neue Recht „Eigene MCP-Server verbinden“.

**Von 2.13.0 auf 2.13.1:**

- Keine Migration.
- Der Vault-Graph wächst mit vielen Notizen langsamer; die Anordnung bleibt wie in 2.13.0.
- Ask AI: kleine Galaxie-Animation je Phase in der Statuszeile, Seitenleiste wie die Claude-App (jedes Symbol bleibt beim Ein- und Ausklappen stehen), Profil unten links, Begrüßung immer einzeilig.
- Übersicht, Archiv und Administration blenden ohne Zoom über.
- Umschalten zwischen Lesen und Bearbeiten behält die Stelle in der Notiz.
- Seitenleisten (Vault links und rechts, KI-Modus) lassen sich an ihrer Kante in der Breite ziehen; Doppelklick setzt zurück.
- Das Gedächtnis merkt sich bei „Automatisch dazulernen“ nur noch, was du über dich erzählst, keine reinen Fragen mehr.

**Von 2.12.0 auf 2.13.0:**

- Migration 18 läuft beim Start automatisch (Voreinstellungen für KI-Ordner).
- Neu: Ordner im KI-Modus mit eigener Seite und Voreinstellungen, Suche zeigt jede Fundstelle einer Notiz, *Administration → KI → Claude Code deinstallieren*.
- Wer Tastenkürzel mit Y oder Z auf einer deutschen Tastatur aufgenommen hatte, nimmt sie einmal neu auf: Sie waren vertauscht gespeichert.

**Von 2.11.1 auf 2.12.0:**

- Keine Migration.
- Mit eingeschalteter Websuche sucht das Modell jetzt selbst über ein Werkzeug, auch mehrmals.
- Wer die alte Suche vor der Antwort möchte, stellt unter *Administration → KI → Websuche* die *Art der Websuche* auf „Einmal vor der Antwort suchen“.
- Lokale Modelle ohne Werkzeug-Unterstützung (Ollama „does not support tools“) suchen automatisch wie bisher.

**Von 2.11.0 auf 2.11.1 (Sicherheitsupdate, dringend empfohlen):** keine Migration. Geändert: Der Vault-Import nimmt vorerst nur noch ZIP, 7z und RAR an (TAR vorübergehend aus); versteckte Ordner (`.vault`, `.obsidian`, `.trash`) sind über die Dateirouten nicht mehr erreichbar; Einladungen können nur noch eigene Vaults freigeben (ältere Einladungslinks mit fremden Vaults vergeben diese nicht mehr). Hinter einem Reverse Proxy muss der `Host`-Header durchgereicht werden (NPM und SWAG tun das) – sonst `TRUST_PROXY=true` und `X-Forwarded-Host` setzen, damit die Echtzeit-Bearbeitung im Browser funktioniert. Claude Code bitte unter *Administration → KI* aktualisieren: Ab Version 2.1.296 nutzt der Server zusätzliche Schutzoptionen. Alle Befunde: `docs/security/FINDINGS.md`.

**Von 2.0 auf 2.1.x:** keine Besonderheiten. Für das Wetter-Widget braucht der Container Internetzugang (Open-Meteo); `WEATHER_ENABLED=false` schaltet es ab.

**Von 1.x auf 2.0:** Vorher unbedingt `data/` sichern – ein Zurück auf 1.x ist danach nicht möglich. Das Extension-System entfällt; eigene Reihenfolge, Inhaltsverzeichnis- und Wortstatistik-Einstellungen übernimmt der Server beim ersten Start automatisch (nach `.vault/` im jeweiligen Vault bzw. in die persönlichen Einstellungen). Eine früher gesetzte Variable `EXTENSION_DIRS` kann entfernt werden.

## 6. Backup

Alles Wichtige liegt in `/mnt/user/appdata/vault-server/data`:
- `vault-server.db` (Benutzer, Rechte, Versionen, Index)
- `vaults/` (die Notizen als Markdown)
- `secret.key` (Schlüssel der verschlüsselten API-Keys von Ask AI – ohne ihn müssen die Keys neu eingegeben werden; entfällt, wenn `AI_SECRET_KEY` gesetzt ist)
- `ai-files/` (Bilder aus Ask-AI-Chats)
- `claude-code/` (nur beim Claude-Abo: installiertes CLI und Anmeldung; lässt sich neu installieren, die Anmeldung muss dann wiederholt werden)
- `antigravity/` (nur beim Gemini-Abo: Antigravity CLI und Anmeldung, wie `claude-code/`)
- `modules/` (ab 2.36: installierte Module; ihre gespeicherten Daten stehen in der Datenbank)

Das *Appdata Backup*-Plugin sichert den Ordner mit, wenn `vault-server` dort ausgewählt ist. Für ein konsistentes Backup der Datenbank stoppt das Plugin den Container kurz.

## 7. Notfall-Befehle (Unraid-Terminal)

```bash
# Passwort zurücksetzen (z. B. ausgesperrter Admin)
docker exec -it vault-server /app/entrypoint.sh reset-password admin 'neues-passwort'

# Kennwortschutz ohne Kennwort entfernen (Vault-ID steht unter Administration → Alle Vaults)
docker exec -it vault-server /app/entrypoint.sh remove-protection <vault-id> "Ordner/Notiz.md"

# Bestehenden Vault-Ordner von einem Share importieren
docker run --rm -v /mnt/user/appdata/vault-server/data:/data -v /mnt/user/Dokumente/MeinVault:/import:ro \
  -e PUID=99 -e PGID=100 vault-server:<version> import /import --owner admin --name "Mein Vault"
```

Den Import gibt es auch in der Web-UI: *Neuer Vault → Importieren* (ZIP/7z/RAR; TAR seit 2.11.1 vorübergehend aus).

## 8. Sicherheit

- **Port 5141 nicht im Router freigeben.** Zugriff von außen nur über den Reverse Proxy mit HTTPS oder per VPN (z. B. WireGuard in Unraid).
- `TRUST_PROXY=true` nur setzen, wenn ein Proxy davor steht. Ohne Proxy auf `false` stellen.
- Der Container startet als root, setzt den Besitzer von `data/` auf PUID:PGID und läuft danach ohne Root-Rechte.
- Kennwortgeschützte Notizen sind nur in der App geschützt. Auf der Platte bzw. per SMB bleiben sie normales Markdown.
- `AI_MOCK`, `AI_CLAUDE_SHARE_ALL` und `AI_ANTIGRAVITY_SHARE_ALL` nie im Echtbetrieb setzen (der Server warnt beim Start). `AI_MOCK` öffnet Testrouten ohne Anmeldung.
- Die Rechte „Benutzer verwalten“ und „Gruppen verwalten“ nur an Vertrauenspersonen geben: Wer Benutzer verwaltet, kann Passwörter normaler Konten setzen (und damit z. B. deren Claude-Abo nutzen).
