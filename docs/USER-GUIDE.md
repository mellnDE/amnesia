# Vault Server

Selbst gehostete, **Obsidian-kompatible** Notiz-Plattform für das Homelab:

- **Ein Docker-Container** (Port **5141**) speichert und verwaltet deine Vaults. Sie liegen als ganz normale Ordner mit `.md`-Dateien auf der Platte und lassen sich jederzeit auch in Obsidian öffnen.
- **Vollwertige Web-UI**: `http://<server-ip>:5141` im Browser, auch auf dem Handy, als App installierbar (PWA, mit den Kurzbefehlen „Heutige Notiz“ und „Neue Notiz“ im zuletzt geöffneten Vault).
- **Native Apps** (Tauri 2) für macOS, Windows, Linux, iOS und Android: Server-IP eingeben, anmelden, fertig.
- **Benutzer & Rechte**: Login mit Benutzername und Passwort. Der Admin legt fest, wer Vaults erstellen, löschen und teilen darf.
- **Zusammenarbeit in Echtzeit** (Yjs/CRDT): Vault-Besitzer laden Benutzer zum **Bearbeiten** oder **Nur lesen** ein und können das später im Einstellungstab ändern. Live-Cursor zeigen, wer gerade wo schreibt.
- **Benutzergruppen**: Der Admin gruppiert Benutzer. Vault-Besitzer geben ihren Vault über einen einmaligen **Freigabecode** an eine Gruppe frei, wahlweise zum Bearbeiten oder Nur-Lesen.
- **Gruppen mit Rechten (ab 2.25)**: Unter *Administration → Gruppen* bekommt jede Gruppe in Reitern **Mitglieder**, **Rechte** (Vaults erstellen/löschen/teilen, Ask AI, eigene MCP-Server), **KI** (Datei-Kontingent, Bilder pro Tag, erlaubte Werkzeuge, freigegebene Modelle) und **Vaults**. Wer in mehreren Gruppen ist, bekommt das Großzügigste; ein persönliches Kontingent am Benutzer geht vor. Eine Gruppe ist die **Standardgruppe** (Stern): neue Benutzer – angelegt oder per Einladung – kommen automatisch hinein; auswählbar auch unter *Administration → Server → Neue Benutzer*. *Benutzer bearbeiten* zeigt die Gruppen als Chips und bei jedem Recht, ob es persönlich oder über eine Gruppe wirkt. „Benutzer verwalten“ und „Gruppen verwalten“ vergibt nur ein Admin, je Person. Beim Update auf 2.25 werden die bisherigen „Standardrechte für neue Benutzer“ zur Gruppe „Standard“, und alle bisherigen Benutzer kommen hinein. Bei einer neuen Installation darf „Standard“ außerdem Ask AI verwenden (eigene MCP-Server nicht).
- **Protokoll (ab 2.25)**: *Administration → Protokoll* (nur Admins) hat zwei Reiter. **Ereignisse**: wer wann was getan hat – filterbar nach Bereich (Anmeldung & Sitzungen, Benutzer & Gruppen, Vaults & Teilen, KI, Geplante Aufgaben, Server), Benutzer und Zeitraum, mit Suche, aufklappbaren Details, „Ältere laden“ und **CSV-Export** aller Treffer. Fehlgeschlagene Anmeldungen werden mitgeschrieben (Benutzername, nie das Passwort; Wellen zusammengefasst). **Geplante Aufgaben**: alle Aufgaben aller Benutzer mit Status, Fehlern und Lauf-Verlauf – ohne Inhalte; der Admin kann eine Aufgabe **pausieren** (der Besitzer sieht „vom Admin pausiert“ und kann sie nicht selbst wieder einschalten), fortsetzen und einen laufenden Lauf **stoppen**. Die Aufbewahrung stellt der Admin unter *Administration → Server* ein (Standard 365 Tage).
- **Forks im KI-Chat (ab 2.25)**: *Forken* im Menü eines Chats kopiert ihn ganz, *Ab hier forken* im „…“ einer Frage oder Antwort nur bis dorthin – der Fork ist ein eigener Chat „… (Fork)“ und öffnet sich sofort. In der Seitenleiste trägt er ein Gabel-Symbol, unter dem Kopf zeigt eine Leiste Original und alle Forks (ein Klick springt, am Handy seitlich scrollbar), im Verlauf markiert eine Linie, wo die Kopie endet. Ist das Original gelöscht, steht dort „Original gelöscht“. Neue Forks erscheinen auch in anderen offenen Tabs sofort.
- **Geteilte KI-Ordner und Chats (ab 2.25)**: Ordner mit Rollen *Ansehen*/*Bearbeiten*, Chats nur zum Ansehen, an Benutzer und Gruppen; „Mit mir geteilt“ oben in der KI-Seitenleiste, Mitlesen live, Forken zum Weiterfragen (Einzelheiten unter *Ask AI → Teilen*).
- **Kennwortschutz** für Notizen und Ordner: Bearbeiten (optional auch Lesen) erst nach Eingabe des Kennworts, für alle inklusive Besitzer.
- **Profile**: Profilbild, Status Online/Unsichtbar, Einstellung „darf eingeladen werden“.
- **Rechtsklick-Menüs** wie in Obsidian (Editor, Leseansicht, Dateibaum, Tabs, Vault-Karten). Auf dem Handy per langem Druck.
- **Einstellungen wie in Obsidian**: Farbschema, Akzentfarbe, Schriften, eigene CSS-Skins, Editor (Live-Vorschau oder Quelltext, Zeilennummern, Faltung, Vim …), Wortstatistik und frei belegbare Tastenkürzel – pro Konto auf allen Geräten.
- **Export** von Seiten, Ordnern und ganzen Vaults als PDF, HTML (einzelne Seite oder statische Website) und Markdown (ZIP).
- **Bases** wie in Obsidian (`.base`, Verhalten wie Obsidian 1.14): Tabellen, Karten, Listen, **Kanban** und Landkarten über die Eigenschaften deiner Notizen, mit Filtern, Formeln, Suche, manuellen Gruppen, Zusammenfassungen und CSV-Export.
- **Farbige Hervorhebungen** wie in Obsidian 1.14: `==🔴Text==` (🔴 🟠 🟡 🟢 🔵 🟣).
- **Einladungslinks**: Neue Benutzer registrieren sich selbst, optional direkt mit Zugriff auf bestimmte Vaults.
- **Eigenschaften & Tags per Klick**: Eigenschaften-Panel über jeder Notiz, Tags als Chips (auch in der rechten Seitenleiste).
- **Eigene Vault-Übersicht**: Gruppen mit eigenem Layout und eigener Sortierung, Vaults und Gruppen per Drag & Drop anordnen, eigenes Symbol pro Vault, Suche bis in die Inhalte (klappt mit `⌘/Strg + F` oder der Lupe auf; in den *Einstellungen* dauerhaft einblendbar), Button zum Neuladen der Liste, **Archiv** mit optionaler PIN oder Passwort.
- **Lesemodus als Standard** für Wikis und Nachschlage-Vaults.
- **Startseite mit Widgets** (Begrüßung, Uhrzeit, Wetter, eigener Text, zuletzt geöffnet, Notiz, eigenes Widget in einer Sandbox), Widget-Gruppen und Rotation; **Spotlight** durchsucht alle Vaults und die eigenen KI-Chats.
- **Ask AI**: KI-Chat im Stil von Open WebUI mit eigenen Verbindungen (OpenAI-kompatibel, Anthropic, Ollama/llama.cpp, ChatGPT- und Claude-Abo), Websuche über SearXNG, Gedächtnis, Nachdenken mit Stufen, Anhängen, Vorlesen und Diktieren, **Skills** (Agent-Skills-Format, Aufruf mit `/name`, Skripte in einer Sandbox ohne Netz), **Code ausführen** (Python/Bash in der Sandbox, mit Dateien aus dem Chat), **Notizen der Vaults** als Wissensquelle und **MCP-Server** (Werkzeuge mit Freigabe im Chat, Prompts, Ressourcen, OAuth). Alle Aufrufe laufen über den Server.
- **Vault-Graph** als Galaxie über alle Vaults (`⌘/Strg + Shift + G`) und **Links in andere Vaults** (`[[Vault:Notiz]]`, `obsidian://open`); die Anmeldeseite zeigt eine Galaxie in fünf Formen.
- **Deutsch und Englisch**, Zeitzone pro Konto.
- **Fest eingebaut**: eigene Dateireihenfolge (*Struktur*), Inhaltsverzeichnisse, Wortstatistik, Vorlagen, tägliche Notizen, automatische Link-Aktualisierung beim Umbenennen. Vault-weite Einstellungen liegen wie bei Obsidian im Vault selbst (`.vault/`).

Weitere Infos: [Architektur](ARCHITECTURE.md) · [Roadmap & Stand](ROADMAP.md)

---

## Schnellstart mit Docker

```bash
cd docker
docker compose up -d --build
```

Dann `http://<server-ip>:5141` öffnen. Beim ersten Aufruf legt der **Einrichtungsassistent** das Administratorkonto an.

Alle Daten liegen in `docker/data` (Volume `/data`):

| Pfad | Inhalt |
|---|---|
| `/data/vault-server.db` | Benutzer, Rechte, Sitzungen, CRDT-Zustände, Suchindex, Versionsverlauf |
| `/data/vaults/<vault-id>/` | die Vaults als normale Markdown-Ordner (Obsidian-kompatibel) |

**Backup:** den Ordner `data/` sichern (am besten bei gestopptem Container oder per `sqlite3 .backup`).

**HTTPS:** `docker/Caddyfile` anpassen und `docker compose --profile tls up -d` starten. Hinter einem Proxy `TRUST_PROXY=true` und `COOKIE_SECURE=true` setzen.

### Vault aus einem Archiv importieren

In der Web-UI: **Neuer Vault → Importieren**. Das Archiv auswählen oder hineinziehen: ZIP, 7z oder RAR (TAR-Archive sind seit 2.11.1 vorübergehend abgeschaltet, siehe unten). Dafür braucht der Benutzer das Recht „Vaults erstellen“. Enthält das Archiv genau einen Ordner (ein gezippter Vault-Ordner), wird dieser ausgepackt und sein Name vorgeschlagen. Unterordner, Anhänge und `.obsidian` werden übernommen, `__MACOSX` und `.DS_Store` verworfen.

Sicherheit:
- Angenommen werden nur ZIP, 7z und RAR (eindeutige Signatur am Dateianfang). TAR und komprimiertes TAR sind vorübergehend aus: libarchive erkennt dort Kompressionsschichten und Formate selbst, darunter solche, die Dateien des Servers einlesen. Sie kommen zurück, sobald der Server TAR mit seinem eigenen Parser liest. Ein TAR-Archiv vorher z. B. als ZIP neu packen.
- Der Server entpackt mit libarchive (`bsdtar`) in einen Datenstrom und schreibt jede Datei selbst.
- Pfade außerhalb des Vaults (`../`, absolut), Symlinks und Gerätedateien werden verworfen.
- Größe und Dateizahl werden an den tatsächlich entpackten Bytes gemessen. Zip-Bomben brechen ab, und es bleibt kein halber Vault zurück.
- Verschlüsselte Archive werden nicht unterstützt.
- Übersprungene Einträge meldet der Import nach dem Anlegen (ab 2.24): Namen, die sich nur in Groß-/Kleinschreibung unterscheiden (`Notiz.md` neben `notiz.md` – auf macOS und Windows wäre das eine Datei), ungültige Namen, Verknüpfungen und Windows-Gerätenamen (`CON`, `NUL`, `COM1` …).

### Bestehende Vaults vom SMB-Share übernehmen

```bash
docker compose run --rm -v /pfad/zum/share/MeinVault:/import:ro vault import /import --owner admin --name "Mein Vault"
```

Der Ordner wird kopiert, inklusive `.obsidian`. Notizen, Links und Tags werden indiziert. Wer weiter direkt auf die Dateien zugreifen will (SMB, Obsidian Desktop), gibt `data/vaults/<id>` frei. Externe Änderungen erkennt der Server automatisch und spielt sie live in offene Editoren ein.

Kennwortschutz ohne Kennwort entfernen (Notfall, z. B. vergessenes Kennwort):

```bash
docker compose run --rm vault remove-protection <vault-id> "Ordner/Notiz.md"
```

Passwort eines ausgesperrten Admins zurücksetzen:

```bash
docker compose run --rm vault reset-password admin 'neues-passwort'
```

### Konfiguration (Umgebungsvariablen)

| Variable | Standard | Bedeutung |
|---|---|---|
| `PORT` | `5141` | HTTP-Port (API, WebSocket `/sync`, Web-UI) |
| `DATA_DIR` | `./data` (`/data` im Container) | Datenverzeichnis |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | – | Admin beim allerersten Start ohne Assistent anlegen |
| `SESSION_TTL_DAYS` | `30` | Gültigkeit einer Anmeldung (verlängert sich bei Nutzung) |
| `TRUST_PROXY` | `false` | hinter Reverse-Proxy auf `true` |
| `COOKIE_SECURE` | auto | Secure-Flag für das Session-Cookie |
| `CHROMIUM_PATH` | auto | Chromium für den PDF-Export (im Image enthalten) |
| `WATCH_FILES` | `true` | Ordner auf externe Änderungen überwachen |
| `STORE_DEBOUNCE_MS` | `2000` | Verzögerung beim Speichern auf die Platte |
| `LOG_LEVEL` | `info` | `silent`, `warn`, `info`, `debug` |
| `IMPORT_MAX_UPLOAD_MB` | `500` | maximale Archivgröße beim Vault-Import |
| `IMPORT_MAX_EXTRACTED_MB` | `2048` | maximale entpackte Größe |
| `IMPORT_MAX_FILES` | `50000` | maximale Dateianzahl pro Import |
| `BSDTAR_PATH` | `bsdtar` | libarchive-Werkzeug für den Import (im Image enthalten) |
| `MAP_TILE_URL` | OpenFreeMap (`https://tiles.openfreemap.org/styles/bright`, im dunklen Modus `…/dark`) | Standard-Hintergrund der Karten-Ansichten in Bases, wie im Maps-Plugin von Obsidian: Vektor-Stil-URL oder Raster-Kacheln (`https://…/{z}/{x}/{y}.png`). Leer = Karten aus. Beim Anzeigen einer Karte lädt der Browser die Kacheln von diesem Server. |
| `WEATHER_ENABLED` | `true` | Wetter-Widget der Startseite. Der **Server** fragt Open-Meteo ab (kein API-Schlüssel, 15 Minuten Cache) und braucht dafür Internetzugang; Browser kontaktieren keine Dritten. `false` schaltet das Widget ab. |
| `WEATHER_API_URL`, `GEOCODING_API_URL` | Open-Meteo | eigene Endpunkte mit Open-Meteo-kompatibler API (z. B. selbst gehostet) |
| `AI_SECRET_KEY` | automatisch | Schlüssel (32 Byte, base64) für die verschlüsselt gespeicherten API-Keys von Ask AI. Ohne Angabe legt der Server `DATA_DIR/secret.key` an – diese Datei gehört zum Backup, sonst müssen die Keys neu eingegeben werden. Erzeugen: `openssl rand -base64 32` |
| `SANDBOX_SOCKET` | – | Unix-Socket des Sandbox-Containers für Skripte von Skills und Code der KI (ab 2.14; im Unraid-Stack `/sandbox/run.sock`). Leer = Skripte und Code aus |
| `PUBLIC_URL` | aus der Anfrage | Adresse, unter der Benutzer den Server erreichen (z. B. `https://vault.example.com`), für die Rückkehr von OAuth-Anmeldungen bei MCP-Servern |

---

## Ohne Docker

Voraussetzung: **Node.js ≥ 22.13** (für `node:sqlite`). Für den PDF-Export zusätzlich Chrome oder Chromium.

```bash
npm install
npm run build
npm start              # http://localhost:5141
```

---

## Clients

### Browser
`http://<server-ip>:5141`. Auf iPhone und Android: im Browser „Zum Home-Bildschirm“ wählen. Dann startet Vault wie eine App im Vollbild.

### Native Apps (Tauri 2)
Das Projekt liegt in `apps/native`. Die App ist der Web-Client im *Native-Modus*: Beim ersten Start fragt sie nach der Serveradresse (`192.168.1.10` wird zu `http://192.168.1.10:5141`), danach nach dem Login. Die Anmeldung bleibt als Token auf dem Gerät gespeichert.

Voraussetzungen: [Rust](https://rustup.rs) und die [Tauri-Voraussetzungen](https://tauri.app/start/prerequisites/) der Zielplattform (Xcode für macOS/iOS, Android Studio + NDK für Android, WebView2/MSVC für Windows).

```bash
npm install
cd apps/native
npm run dev                 # Desktop-App im Entwicklungsmodus
npm run build               # Installer für das aktuelle Betriebssystem (.dmg / .msi / .AppImage …)
npm run ios:init && npm run ios:build          # iOS (Xcode nötig)
npm run android:init && npm run android:build  # Android
```

Hinweise:
- iOS: `src-tauri/Info.ios.plist` erlaubt HTTP im lokalen Netz (Homelab ohne TLS).
- Android: nach `android:init` in `gen/android/app/src/main/AndroidManifest.xml` `android:usesCleartextTraffic="true"` setzen, falls der Server ohne HTTPS läuft.
- Exporte und externe Links öffnen die Apps im System-Browser, über einmalige Download-Tickets.

---

## Bedienung (Kurzüberblick)

Die App zeigt Tastenkürzel passend zur Plattform an: auf macOS/iOS mit ⌘ (z. B. `⌘F`, `⇧⌘F`), auf Windows und Linux mit Strg (z. B. `Strg+F`, `Strg+Umschalt+F`). Alle Kürzel lassen sich in den Einstellungen umbelegen; Tooltips und Menüs zeigen immer die eigene Belegung.

| Aktion | Tastenkürzel |
|---|---|
| Befehlspalette | `⌘/Strg + P` |
| Datei öffnen / neue Notiz per Name | `⌘/Strg + O` |
| Volltextsuche (`tag:xyz` für Tags, `OR` für Alternativen) | `⌘/Strg + Shift + F` |
| Suchen & Ersetzen in der Notiz (in der Leseansicht: Volltextsuche; in der Vault-Übersicht: Suche aufklappen) | `⌘/Strg + F` |
| Neue Notiz | `⌘/Strg + N` |
| Lese-/Bearbeitungsmodus | `⌘/Strg + E` |
| Checkbox umschalten (Zeile → Aufgabe → erledigt) | `⌘/Strg + L` |
| Hervorheben (Standardfarbe) | `⌘/Strg + Shift + H` |
| Neue Base (im Vault) | `⌘/Strg + Alt + B` |
| Startseite: neuer Vault / neue Gruppe | `⌘/Strg + Alt + N` / `⌘/Strg + Alt + G` |
| Suche überall (Spotlight, auch aus einem Vault) | `⌘/Strg + Shift + K` |
| Ask AI öffnen | `⌘/Strg + Alt + A` |
| KI-Panel im Vault | `⌘/Strg + J` |
| Link folgen (im Editor) | Klick auf gerenderten Link, `⌘/Strg`-Klick = neuer Tab |

- `[[` öffnet die Link-Vervollständigung, `#` die Tag-Vervollständigung, `==` schlägt die Farben für Hervorhebungen vor. Links auf noch nicht existierende Notizen legen die Notiz beim Anklicken an. **Links in andere Vaults:** `[[Vault:Ordner/Notiz]]` (bzw. `[[Vault:]]` für den Vault selbst) oder Obsidians `obsidian://open?vault=…&file=…` öffnen den anderen Vault an der Notiz.
- Bilder und Dateien per **Einfügen (`⌘/Strg + V`)** oder Drag & Drop in den Editor bzw. auf einen Ordner im Dateibaum hochladen. Sie werden im Link-Format des Vaults eingebettet (`![[bild.png]]` oder Markdown, siehe *Vault-Einstellungen → Dateien & Links*); `⌘/Strg + Shift + V` fügt nur Text ein; ob eingefügtes HTML zu Markdown wird, regelt *Einstellungen → Editor → Eingefügtes HTML in Markdown umwandeln*. **Bildgröße:** am Griff unten rechts ziehen (wie Obsidian `![[bild.png|300]]`), Doppelklick auf den Griff setzt zurück; ein Klick im Lesemodus bzw. `⌘/Strg`-Klick oder Doppelklick im Editor öffnet die Großansicht, Rechtsklick das Bildmenü.
- **Dateibaum:** Doppelklick oder `F2` benennt um (`F2` auch die offene Datei), `⌘/Strg + C`/`V` kopiert Einträge, Pfeiltasten und Enter bewegen und öffnen. Gelöschtes landet im **Papierkorb** (`.trash` im Vault wie bei Obsidian): „Rückgängig“ im Hinweis oder *Befehlspalette → Gelöschte Dateien wiederherstellen*.
- Im **KI-Chat** stehen Uhrzeit und Datum an jeder Nachricht (in Sprache und Zeitzone deiner Einstellungen).
- Versionsverlauf und Export findest du im `…`-Menü einer Notiz oder per Rechtsklick. Mitglieder, Gruppen, Kennwortschutz, Struktur, Dateien & Links, Inhaltsverzeichnis, Vorlagen, Versionen, CSS-Snippets, Export und das Löschen des Vaults findest du in den **Vault-Einstellungen** (Zahnrad oder Klick auf den Vault-Namen). Deine persönlichen **Einstellungen** öffnest du mit dem Schieberegler-Symbol, dem Zahnrad neben dem Archiv oder `⌘/Strg + ,`.
- **Treffer der Volltextsuche** (im Vault, auf der Startseite und in Spotlight) öffnen die Notiz an der Fundstelle; im Editor ist der Treffer markiert, in der Leseansicht kurz hervorgehoben. Kommt ein Wort oder eine Phrase in einer Notiz mehrfach vor, steht **jede Fundstelle** einzeln darunter (nahe beieinander liegende teilen sich einen Ausschnitt). Mehrere Wörter zählen dort, wo sie zusammenstehen; `"in Anführungszeichen"` sucht genau diese Phrase.
- **Suchsyntax** (wie in Obsidian; im Vault, auf der Startseite und in Spotlight gleich): Wörter nebeneinander müssen alle vorkommen (Präfix, ohne Groß-/Kleinschreibung und Akzente), `"genaue Wortfolge"` sucht eine Phrase, `-wort` bzw. `-"wortfolge"` lässt Notizen damit weg. `path:ordner` / `file:name` grenzen nach Pfad bzw. Dateiname ein (verneint `-path:` / `-file:`). `tag:projekt` (auch `tag:#projekt`) findet Notizen mit dem Tag oder einem darunter (`projekt/alt`), auch zusammen mit Wörtern (`tag:projekt garten`), mehrere Tags müssen alle vorhanden sein, `-tag:projekt` lässt Notizen mit dem Tag weg. `OR` (groß geschrieben) trennt Alternativen: `apfel OR birne`; ohne Klammern bindet das Leerzeichen stärker (`a b OR c` = „a und b“ oder „c“), Klammern gruppieren: `tag:projekt (apfel OR birne)`. Höchstens 8 Alternativen je Suche. Nur Tags ohne Wörter listen alle Notizen mit dem Tag (ohne Fundstellen).
- **Zurück an dieselbe Stelle:** Ein Vault öffnet wieder die zuletzt offene Notiz, und jede Notiz merkt sich auf diesem Gerät Scrollposition, Cursor und Lese- bzw. Bearbeitungsansicht.
- **Anmeldeseite:** Hinter dem Login (und der Ersteinrichtung) dreht sich langsam eine Galaxie aus Notizen. Knoten lassen sich ziehen, das Mausrad bzw. zwei Finger zoomen, Doppelklick setzt zurück – beim Hineinzoomen erscheinen die Namen. Sie sind keine echten Notizen, sondern kleine Easter Eggs. Der Admin wählt die **Ansicht** (ganze Galaxie oder ein Zoom-Ausschnitt mit den Namen der Hubs); oben links wechseln Besucher in die andere. Alle Farben der Galaxie folgen der Akzent- bzw. Serverfarbe. Die **Form** (Spiral-, Balkenspiral-, irreguläre, elliptische oder Ringgalaxie) und den **Leistungsmodus** (weniger Sterne, kein Leuchten, keine Drehung) gibt der Admin vor; jeder Benutzer kann beides unter *Einstellungen → Galaxie* ändern.
- **Vault-Graph:** Das Orbit-Symbol in der Kopfzeile der Übersicht öffnet alle eigenen Vaults als eine Galaxie: der Servername im Kern, die Vaults als Hubs, daran ihre Ordner und Notizen. Verweisen Vaults aufeinander (siehe Links in andere Vaults), sind sie verbunden. Ein Klick öffnet Vault, Ordner (im Dateibaum aufgeklappt) oder Notiz. Archivierte und aus der Suche ausgeblendete Vaults fehlen.
- **Umbenennen:** Klick auf den Titel über dem Text oder in der rechten Seitenleiste, Doppelklick auf den Tab (oder Rechtsklick → Umbenennen).
- **Online-Benutzer:** Ein Klick auf einen Benutzer unter *Online* springt zu seiner Notiz. Als Besitzer kannst du dort auch seine Rolle ändern, ihn entfernen oder ihm den Besitz übertragen.
- **Besitz übertragen:** In den Vault-Einstellungen unter *Mitglieder* bei einem direkt eingeladenen Mitglied die Rolle „Besitzer“ wählen. Du bleibst danach als Bearbeiter im Vault.
- **Grenzen (ab 2.24):** Eine Notiz bzw. Textdatei (`.md`, `.txt`, `.json`, `.csv`, `.canvas`, `.base`, `.css`) lässt sich bis **10 MB** bearbeiten. Größere Textdateien kannst du hochladen und herunterladen, sie öffnen sich aber nicht im Editor („Zu groß zum Bearbeiten“), und die Suche kennt nur ihren Anfang (1 MB). Wächst eine Notiz im Editor über 10 MB, wird sie nicht mehr gespeichert, bis du sie kürzt (Hinweis im Editor). Anhänge (Bilder, Videos, PDFs) bis 200 MB je Upload; Videos und Audio lassen sich auch in Safari/iOS spulen. Exporte: höchstens zwei gleichzeitig je Person (und vier auf dem Server), größere Exporte kommen als Datenstrom. Lesezeichen: höchstens 1 000. Neue Namen dürfen keine Windows-Gerätenamen sein (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, auch mit Endung wie `con.md`) – solche Dateien aus Obsidian bleiben lesbar und lassen sich umbenennen. Ein gelöschter Vault verschwindet sofort, aufgeräumt wird im Hintergrund.

### Kurse (2.26/2.27)
- **Vault als Kurs:** Vault-Einstellungen › „Als Kurs anzeigen“ oder „Als Kurs öffnen“ im Menü der Vault-Karte. Ordner sind Kapitel, Notizen Lektionen; jeder Leser hat seinen eigenen Fortschritt, Quiz-Antworten bleiben auf dem Server, nie in der Notiz. Alt+←/→ blättert, am Handy sind die Kapitel eine Schublade.
- **Kurs von der KI:** `/kurs <Thema>` im Chat – Recherche, eine Freigabe, fertiger Kurs mit Quiz je Kapitel und Lernpfad.
- **Quiz-Arten** (` ```vault-ui `, `quiz`, Feld `type` je Frage): Auswahl, `truefalse`, `input` (eintippen), `cloze` (Lückentext mit `{{Lösung}}`), `order` (Reihenfolge), `match` (zuordnen); `"mode":"step"` fragt eine nach der anderen und zeigt am Ende die Punkte. Ein bestandenes Quiz (ab 60 %, `pass`) hakt die Lektion ab (abschaltbar mit `course.autoDone: false` in `.vault/settings.json`). Mini-Apps (` ```vault-app `) laufen im Kurs als Übung mit eigenem Stand.
- **Lernpfad** (Umschalter oben im Kurs): Vorkenntnisse mit Anleitung, der Kurs, weiterführende Themen mit „teilweise erfüllt“. Gespeichert in `.vault/settings.json` → `course.path`; andere Kurse werden über ihren Namen, `topic` oder `aliases` gefunden, fehlende per „Mit KI erstellen“ angelegt.

### Neu in 2.34
- **Themes Honig und Laub:** „Natur“ ist jetzt zwei Themes mit je Hell und Dunkel – **Honig** (Honigwaben-Graph, Bienen-Animationen) und **Laub** (Wissensbaum mit Stamm, Wurzeln und Krone, Blätter-Animationen). Bisherige Natur-Einstellungen werden übernommen (dunkel → Laub, sonst Honig). Eine eigene Akzentfarbe färbt Honig und Laub komplett ein; dezente Waben bzw. Blattadern im Hintergrund von Startseite, Ask AI und Lernen.
- **Wissensbaum:** neuer Stammfuß mit Brettwurzeln; beim Ein- und Ausblenden von Kursen wächst er ruhig nach und bildet sich zurück.
- **Spaces:** bearbeiten, verschieben und löschen per Rechtsklick, mehrere Vault-Gruppen je Space, Suche und KI-Ordner je Space; Admins legen das Standard-Theme fest.
- **Live-Modus schneller:** „Stimme zu Stimme“ in den Details, Modelle bleiben warm, Erkennung und Weiche laufen schon in der Sprechpause (Antwort ab Server im Median ~1,9 s statt 2,8 s).
- **Tempo und Feinschliff** in Ask AI, Sprachmodus und Notizenansicht; Sicherheit S-231/S-232.

### Neu in 2.33
- **Themes:** Einstellungen › Darstellung › Theme-Stil – **Space** (Galaxie wie bisher), **Natur** (helles und dunkles Grün; Vault-Graph als Honigwaben oder Wissensbaum mit Stamm, Ästen und Blättern) oder **Classic** (schlicht wie Obsidian). Ecken-Radius einstellbar; die KI-Animationen bleiben im Space-Theme unverändert, in den anderen auf Wunsch auch.
- **Bereiche (Spaces):** eigene Startseiten mit eigenen Widgets (Vaults gefiltert, Ask AI schnell, Lesezeichen), Wechsel über die obere Leiste. Die Leiste (Bereiche, Start/Ask AI/Lernen, Suche, Vault-Graph, Glocke, Einstellungen, Konto mit Archiv und Administration) steht auf den Übersichtsseiten; in Vault, Ask AI und Kurs nur auf Wunsch.
- **Profil übertragen:** Einstellungen › Profil & Backup – Einstellungen als Datei exportieren und auf einem anderen Konto oder Server importieren (Vorschau, Zusammenführen oder Ersetzen, Rückgängig; CSS-Skins und Code-Widgets nur mit Häkchen).
- **Sicherheit und Tempo:** Härtung S-220 bis S-230 (Kurse, Bildgenerator, Helfer, Rate-Limits, Profil-Import, CSS-Filter, Abmelden), deutlich kleinerer Startdownload.

### Neu in 2.32
- **Benachrichtigungen:** Glocke mit Liste (Übersicht, KI, Vault, Admin, Kurs), Popups oben rechts, auf Wunsch System-Benachrichtigungen. Einstellungen › Benachrichtigungen legt je Art fest, ob sie in die Liste kommt und aufpoppt. „Antwort fertig“ kommt nur, wenn kein Tab den Chat gerade zeigt.
- **Helfer (Subagents):** Einstellungen › Ask AI › Helfer – eigene Profile mit Modell, Stärken, Anweisung, Symbol und Farbe. Das Chat-Modell gibt passende Teilaufgaben ab, oder du rufst einen mit `@Name`. Er nutzt dieselben Werkzeuge und Freigaben wie der Chat. Beim Zeigen auf den Namen erscheint eine Karte mit Modell und Fähigkeiten (Voll/Kompakt/Aus).
- **Gemini-Abo:** Administration › KI › neue Verbindung „Gemini-Abo (über Antigravity CLI)“ – wie das Claude-Abo, mit Anmeldung bei Google; Bilder aus Geminis Bildgenerator hängen an der Antwort. Die Bedingungen von Google verbieten das ggf.; der Dialog nennt das Risiko.
- **Ordner in „Dateien“**, **Gedächtnis-Schalter** je KI-Ordner und Chat, **Kurs-Widget** auf der Startseite, **Tabellen** mit Spalten nach Inhalt und ziehbaren Breiten (`.vault/tables.json`).

### „Lernen“ vereinheitlicht (2.31)
- **Eine Leiste für Kurse, Karte und Üben:** Die Tabs stehen immer an derselben Stelle, auch beim Nachladen; am Handy als zweite Zeile. Adressen `#/lernen`, `#/lernen/karte`, `#/lernen/ueben` (alte leiten um).
- **Kurse:** Band „Heute“ (nächster Pfad-Schritt, fällige Übungen, Serie, XP), Suche und Filter nach Stand und Stufe, einklappbare Bereiche (leere mit „Neuer Kurs“), geplante Themen als Kacheln mit „Mit KI erstellen“.
- **Karte:** baut sich ruhig auf (Bereiche, Karten, Pfeile) und steht beim Zurückkommen sofort da, am selben Ausschnitt. Pfeile sind immer Bögen.
- **Üben:** erst die Runde, dann der Fortschritt mit einer Tabelle je Kurs (XP, Quizquote, fällig), dann die Abzeichen. Der Kurskopf zeigt die XP des Kurses.

### Lernen, Pfad und Text in Bildern (2.30)
- **Bereich „Lernen“:** Kurse stehen nicht mehr auf der Startseite, sondern unter dem Symbol „Lernen“ oben rechts (mit Zahl der fälligen Übungen): Reiter **Kurse** (Kacheln nach Bereich), **Karte** und **Üben**. Suche, Spotlight und Widgets finden Kurse weiter (Abzeichen „Kurs“). Im Vault-Graphen blendet „Kurse zeigen“ sie ein.
- **Festgelegter Pfad:** Rechtsklick auf eine Kachel bzw. das Seitenfeld der Karte → „Als Ziel festlegen“. Daraus wird ein fester Weg mit allen Vorkenntnissen: die Leiste „Schritt n von m · Weiter“, die Seite „Dein Pfad“ (fehlende Themen „Mit KI erstellen“ oder „Überspringen“), nummerierte Kurse auf der Karte und „Weiter im Pfad“ am Kursende.
- **Text in Bildern:** Die Suche findet Text auf Fotos und Screenshots in den Vaults (mit Vorschaubild, „Text im Bild“). Standard ist Tesseract auf dem Server; ein Vision-Modell von Ask AI ist wählbar unter *Administration → Server → Text in Bildern*.
- **SVG und GIF:** Inline-`<svg>` und `<img src="x.svg">` werden angezeigt; Bilder, GIFs, Videos und PDFs aus den `[[`-Vorschlägen werden eingebettet (`![[…]]`).

### Lernen in Kursen (2.29)
- **Üben:** Unter „Lernen“ › Üben (seit 2.30; die Zahl am Symbol zeigt die fälligen Aufgaben). Quizfragen und Lernkarten aus deinen Kursen kommen dort wieder: falsch beantwortete bald, richtige immer seltener (nach 1, 3, 7, 16, 35, 90 Tagen).
- **Hilfe in der Lektion:** „Hilfe“ neben dem Titel jeder Lektion (und an jeder Code-Übung) fragt die KI mit deinem Standardmodell: erst ein Denkanstoß, dann ein genauerer Hinweis, die Lösung nach zwei Hinweisen.
- **XP, Serie, Abzeichen:** XP für Lektionen, bestandene Quizze, Übungen, Wiederholungen und fertige Kurse; Stufen, eine Tagesserie mit einem Joker pro Woche und Abzeichen. Stand im Kurskopf und auf „Üben“; dort lässt sich alles mit „XP und Serie zeigen“ ausblenden.
- **Code-Übungen:** Baustein `exercise` in einem ` ```vault-ui `-Block (Aufgabe, Startcode, Tests, Lösung). „Ausführen“ startet den Code, „Prüfen“ den Code mit den Tests in der Sandbox des Servers; bestanden hakt die Lektion ab. Python, JavaScript, Bash. Braucht „Code ausführen“ unter *Administration → KI*. Die KI legt bei Programmierkursen Übungen an.
- **Kurskarte:** gleitet ruhig zwischen Übersicht, Bereich und Kurs; Strg + Mausrad zoomt in kleinen Schritten.

### Kurskarte und Ziele (2.28)
- **Kurskarte:** Knopf „Kurse“ auf der Startseite (nur mit Kursen). Die Übersicht zeigt die Bereiche als Pfad, in der Reihenfolge, in der sie aufeinander aufbauen (am Handy nach unten). Ein Klick in einen Bereich zeigt ihn groß mit allem, was hinein- und hinausführt; ein Klick auf einen Kurs zeigt seine Vorgänger und Nachfolger bis drei Schritte weit und den längsten Lernweg. Esc bzw. „Zurück“ geht einen Schritt zurück. Das Seitenfeld verknüpft Kurse und geplante Themen und wählt den Bereich.
- **Pfeile:** farbige Bögen (der Umschalter „Eckig“ ist seit 2.31 entfernt).
- **Die KI pflegt die Karte:** Sie ordnet Kurse und geplante Themen in Bereiche, teilt zu grobe Bereiche auf, verknüpft Vorgänger und Nachfolger (auch Thema → Thema) und legt Doppeltes zusammen – alles auf einer Freigabe-Karte „Kurskarte umbauen“.
- **Ziele (`/goal`):** Ein Start-Dialog fragt Runden und vorab erlaubte Werkzeuge (`/goal! …` startet sofort). Die Ziel-Leiste zeigt eine Zeitleiste, die Karte „Jetzt“ und den Verbrauch in Tokens.

### Neu in 2.25.1 (Bugfix-Runde)
- **Modelle und Verbindungen beschränken:** Im Dialog einer KI-Verbindung bzw. eines Modells (*Administration → Ask AI*) und unter *Gruppen › KI* lassen sich Verbindungen und einzelne Modelle auf Benutzer und Gruppen beschränken; ohne Einschränkung gilt „alle“. Wer ein Modell nicht nutzen darf, sieht es nirgends (Chat, Panel, Standardmodell, Live, Aufgaben), der Server lehnt es ab; ein Chat, dessen Modell entzogen wurde, sagt das und nimmt das nächste erlaubte.
- **/goal wie in Claude Code:** Die KI plant Runden mit eigenem Fokus (`goal_plan`), nach **jeder** Runde prüft ein eigener Aufruf, ob das Ziel erreicht ist; wenn nicht, folgt die nächste Runde. Die Ziel-Leiste zeigt Plan, Fokus, Prüfergebnisse und Begründungen.
- **Hinweise in der Chat-Liste:** Ein Symbol zeigt, wenn eine Antwort auf deine Zustimmung wartet oder fehlgeschlagen ist (nicht erreichbar, Kontingent, Rate-Limit, Modell gesperrt) – live, auch im eingeklappten Ordner.
- **Verschieben überall wie bei den Vault-Karten** (Kategorien, Widgets, Notizen und Ordner, Tabs, KI-Ordner, Presets, Gruppen, Kanban, Bases-Spalten), **breitere Dialoge**, **Platzhalter statt Nachrutschen** beim Laden und **Strg/⌘+Z nach Tabellen-Änderungen** auch außerhalb der Tabelle.

### Neu in 2.24 (Kurzüberblick)
- **Links als Karte:** Steht ein Web-Link allein in einer Zeile (`https://…` oder `[Titel](https://…)`), zeigen Editor, Leseansicht und KI-Chat eine Karte mit Titel, Bild und Beschreibung; YouTube mit Vorschaubild, Bild-Adressen als Bild. Ein Klick öffnet die Seite in einem neuen Tab. Mit der Maus oben rechts (am Handy per Lang-Drücken): *Link bearbeiten* (Cursor in die Zeile, die Adresse wird sichtbar), *Als normalen Link anzeigen* (schreibt `<url>`, bleibt ein Link) und *Vorschau neu laden*. Links mitten im Satz bleiben normale Links, im Markdown ändert sich nichts. Die Daten holt der Server, nicht dein Browser (7 Tage zwischengespeichert). Einstellungen unter *Einstellungen → Editor*: „Links als Vorschau anzeigen“ und „Videos direkt abspielen“ (YouTube läuft dann über youtube-nocookie.com in der Notiz). Für eine Notiz abschalten: Eigenschaft `linkvorschau: false`. Admins können die Link-Vorschau unter *Administration → Allgemein → Datenschutz* ganz abschalten.
- **Tabellen direkt bearbeiten:** Im Live-Preview bleibt eine Tabelle gerendert; ein Klick in eine Zelle bearbeitet sie wie in Obsidian (die Zelle zeigt dabei ihren Markdown). `Tab`/`Shift+Tab` springen zur nächsten/vorigen Zelle (in der letzten Zelle entsteht eine neue Zeile), `Enter` geht eine Zeile tiefer, Pfeiltasten wechseln an den Textenden die Zelle und führen aus der Tabelle heraus, `Esc` setzt den Cursor unter die Tabelle. „+“-Leisten rechts und unten fügen Spalten bzw. Zeilen an; Rechtsklick auf eine Zelle (oder die Griffe am Zeilen- und Spaltenrand) bietet Zeile oberhalb/unterhalb, Spalte links/rechts einfügen, Zeile/Spalte löschen, Ausrichten (links, zentriert, rechts) und „Tabelle als Markdown bearbeiten“ (zeigt den Quelltext, bis der Cursor die Tabelle verlässt). `|` in einer Zelle wird als `\|` gespeichert. *Einfügen → Tabelle* setzt den Cursor in die erste Kopfzelle. Rückgängig wie gewohnt mit `⌘/Strg + Z`.
- **Wissen für diesen Chat:** Im „+“-Menü des Eingabefelds „Wissen für diesen Chat …“ (auch schon im neuen, leeren Chat) – ein ganzer Vault, Ordner oder Notizen gelten dann für jede Frage dieses Chats (nicht nur für eine Nachricht), als ruhige Chips über dem Eingabefeld; „×“ entfernt einen Eintrag. Wie beim Ordner-Wissen werden die Notizen bei jeder Frage mit deinen aktuellen Rechten gelesen, geschützte Notizen nie; liegt der Chat in einem KI-Ordner mit Wissen, gilt beides.
- **Dateien durchsuchen:** Schalter unter „Werkzeuge“ (und als Vorgabe in den KI-Einstellungen): Die KI sucht und liest in deiner Bibliothek „Dateien“ (Word, PDF, Excel, Text), ändern kann sie dort nichts.
- **Word, Excel, PowerPoint ohne Sandbox:** Solche Anhänge werden immer angenommen; ihr Text geht wie bei einem PDF mit der Frage.
- **Ziele (`/goal`) arbeiten wie ein Agent:** Die KI führt eine Fortschrittsnotiz (erledigt, offen, als Nächstes), sieht die Ergebnisse der vorigen Runde, prüft am Ende, ob das Ziel wirklich erreicht ist, wiederholt bei Verbindungsfehlern und pausiert, wenn zwei Runden nichts bewegen. Werkzeuge lassen sich für ein Ziel vorab erlauben.
- **Dateibaum-Kopf:** „+“-Menü „Neu …“ (Notiz, Ordner, Base, Canvas), Sortieren und „Alle auf-/zuklappen“ passen in jede Breite.
- **Suche per Tastatur:** In Startseiten-Suche und Spotlight wählen ↑/↓ den Treffer, Enter öffnet ihn.
- **Schneller:** Große Notizen öffnen und exportieren, ohne den Server zu blockieren; Graph und Bases antworten bei großen Vaults schneller; die App startet mit weniger Code. Die Docker-Images sind rund 20 % kleiner.
- **Chat löschen fragt:** Hat ein Chat eigene Dateien in „Dateien“, fragt das Löschen „Dateien behalten“ (Standard) oder „Dateien mit löschen“. Dateien, die andere Chats nutzen, bleiben immer.

### Neu in 2.20 (Kurzüberblick)
- **Interaktive Ansichten im KI-Modus:** Die KI baut Rechner, Diagramme, Tabellen, Formulare, Checklisten, Karten (mit Strecke, optional über einen eigenen OSRM-Server entlang der Straßen), Quiz, Lernkarten, Timer, bearbeitbare Listen und Bilder direkt in die Antwort; Werte rechnen sofort. Mini-Apps (Spiele, Simulationen) laufen abgeschottet ohne Netz und dürfen nach Zustimmung die KI fragen. Eingestellte Werte gehen still mit der nächsten Frage mit, „An die KI senden“ schickt sie ausdrücklich.
- **Weiterverwenden:** „Bearbeiten lassen“ mit Versionen (auch direkt in „Meine Apps“), in „Meine Apps“ anheften (auch als Startseiten-Widget; dort mit eigenen Kategorien, Sortieren und Verschieben per Ziehen), als Notiz speichern (Blöcke rendern im Live-Preview und behalten ihren Stand), als HTML, PNG oder SVG exportieren; Daten aus Bases und Suchen mit den eigenen Rechten.
- **MCP Apps:** Werkzeuge verbundener MCP-Server können ihre eigene Oberfläche als Karte zeigen (Admin-Schalter und Allowlist).
- **Graph-Ansicht** als Tab wie in Obsidian: Global/Lokal mit Tiefe, Filter (`path:`, `file:`, `tag:`), Farbgruppen, Darstellung, Kräfte, Anhänge und nicht existierende Notizen, Tastatursteuerung.
- **Editor:** umbrochene Listenpunkte laufen unter ihrem Text weiter (hängende Einrückung).
- **Ask AI:** Kontext-Ring auch für Ollama und OpenAI-kompatible Server, ältere Claude-Modelle per „Modell hinzufügen“, bessere Schreibvorschläge.

### Neu in 2.19 (Kurzüberblick)
- **Seitenvorschau:** Maus über einen Link (im Editor mit `⌘/Strg`) zeigt die Notiz in einem Fenster; am Handy langes Tippen. Abschaltbar unter *Einstellungen → Editor*.
- **Einbettungen im Live-Preview:** `![[Notiz]]`, `![[Notiz#Abschnitt]]`, `![[Notiz#^block]]` zeigen den Inhalt direkt; PDF, Audio und Video werden eingebettet. Callouts mit `-`/`+` lassen sich einklappen, `%%Kommentare%%` sind ausgeblendet.
- **Mathe und Diagramme:** `$…$`/`$$…$$` (KaTeX, auch im Export) und ` ```mermaid `-Blöcke.
- **Link-Vorschläge:** `[[Ziel#` schlägt Überschriften vor, `[[Ziel^` Blöcke (vergibt bei Bedarf eine `^id` wie Obsidian), `[[#` die eigene Notiz; Aliase erscheinen mit. Links in Eigenschaften sind anklickbar.
- **Rechtes Panel:** Reiter „Details“ und „Ähnliche Notizen“ (der lokale Graph ist seit 2.20 Teil der Graph-Ansicht); unter den Backlinks die **unverlinkten Erwähnungen** mit „Verlinken“.
- **Aufgaben:** Ribbon-Knopf bzw. *Befehlspalette → Aufgaben anzeigen* listet alle `- [ ]` des Vaults (offen/erledigt, nach Notiz oder Fälligkeit `📅`), abhaken direkt in der Liste.
- **Lesezeichen:** Reiter „Lesezeichen“ links neben „Dateien“ (wie Obsidian, `.obsidian/bookmarks.json`), setzen mit `⇧⌘D` oder im Kontextmenü.
- **Dateibaum und Tabs:** Mehrfachauswahl mit `⌥/Alt`-Klick bzw. `Shift`-Klick (am Handy langes Drücken → „Auswählen“), eigene Sortierung im Baum-Kopf, „Zufällige Notiz“; Tabs ziehen und anheften (ab 2.24 hebt sich der gezogene Tab an, die anderen rutschen zur Seite; am Rand scrollt die Leiste mit).
- **Ask AI:** Notizen mit `@` oder per Ziehen als Kontext, Schalter **Vault-Wissen** (sucht in deinen Notizen und zitiert sie), Ordner als **Projekte** mit Wissen (Notizen, Ordner, ganze Vaults – ab 2.23 je Frage durchsucht – und Dateien) und Anweisungen, **Tags/Titel vorschlagen**, **Vorlesen** mit der Live-Stimme, **Tagesrückblick**-Widget, **Kontext-Ring**, **Daumen**, **zwei Modelle vergleichen**, **ChatGPT-/Claude-Export importieren**, **Chat-Tags**. Admin-Optionen (standardmäßig aus): **ähnliche Notizen** per Embeddings und **Schreibvorschläge** (Ghost-Text, nur lokale Modelle). Geschützte Notizen gehen nie an ein Modell.

### Eigenschaften und Tags
Über jeder Notiz steht das **Eigenschaften-Panel** (das YAML-Frontmatter, wie in Obsidian). Werte werden passend zum Typ bearbeitet: Text, Zahl, Checkbox, Datum, Datum & Uhrzeit, Liste. Den Typ legt ein Klick auf den Namen der Eigenschaft fest; er wird wie bei Obsidian in `.obsidian/types.json` gespeichert. Kommentare und Formatierung im YAML bleiben beim Bearbeiten erhalten.

**Tags** fügst du als Chips hinzu: im Panel, über das Tag-Symbol in der Kopfzeile oder in der rechten Seitenleiste unter *Tags dieser Notiz*. Tags im Fließtext (`#tag`) erscheinen dort ebenfalls und werden im Text bearbeitet.

### Bases
Eine Base (`.base`, Rechtsklick im Dateibaum → *Neue Base*) zeigt Notizen als **Tabelle**, **Karten**, **Liste**, **Kanban** oder **Karte**. Sie verhält sich wie in Obsidian 1.14 (gleiches Dateiformat, gleiche Formeln, gleiche Ergebnisse; Details in [BASES.md](BASES.md)):
- **Filter** per Oberfläche (alle/mindestens eine/keine der Bedingungen, verschachtelte Gruppen, alle Obsidian-Operatoren auch verneint) oder als Ausdruck, z. B. `file.hasTag("buch") && seiten > 100`.
- **Formeln** mit den Obsidian-Funktionen (`if`, `now`, `today`, `date`, `duration`, `link`, `file`, `list`, Text-, Zahlen-, Listen-, Objekt- und Datumsmethoden, `file.*`, `this`), z. B. `(today() - datum).days`. Der Formel-Editor schlägt Funktionen, Eigenschaften und Methoden vor und zeigt Syntaxfehler sofort.
- **Werkzeugleiste:** Ansichten (hinzufügen, duplizieren, löschen, als Standard), Ergebnisse (Limit, Kopieren, CSV-Export), Suche, Sortierung, Filter, Gruppieren (A→Z, Z→A, *Manuell* mit Auswahl der Gruppen), Eigenschaften und Formeln, Ansichts-Optionen, *Neu* (legt „Unbenannt“ an und öffnet den Titel zum Umbenennen; Ordner und Eigenschaften aus den Filtern bzw. `newItemFolder`/`newItemTemplate`).
- **Tabelle:** Spalten per Drag verschieben und in der Breite ändern, Spaltenmenü (Sortieren, Gruppieren, Zusammenfassen, Eigenschaftstyp, Anzeigename), Zeilenhöhe, Zusammenfassungen (Summe, Durchschnitt, Median, Frühestes, Abgehakt, Leer, eigene …). Doppelklick bzw. Enter bearbeitet eine Zelle direkt in der Notiz, Entf leert sie, ⌘/Strg+Z macht es rückgängig.
- **Karten / Liste:** erste Eigenschaft als Titel, Bild aus einer Eigenschaft (Bild, Link, URL oder Farbe `#rrggbb`); Liste mit Nummern/Aufzählung, Einrückung und Trennzeichen. Gruppen lassen sich per Klick einklappen (gilt nur für dich).
- **Kanban:** Eigenschaft für die Spalten wählen (z. B. `status`); Notizen ohne Wert landen in *Keine*. Karten in eine andere Spalte ziehen setzt die Eigenschaft (bei `file.folder` wird die Datei verschoben; Formeln lassen sich nicht setzen). Spaltenköpfe ziehen bzw. Rechtsklick → *Spalte ausblenden* speichert eine manuelle Reihenfolge (`groupOrder`); *Gruppen bearbeiten …* blendet Spalten wieder ein. ＋ bzw. *Neu* in einer Spalte legt eine Notiz mit diesem Wert an. Auf Touch-Geräten verschiebt langes Drücken → *Verschieben nach* eine Karte.
- **Karte:** Koordinaten-Eigenschaft (`lat, lng` oder Liste `[lat, lng]`), Markerfarbe und -symbol aus Eigenschaften, Popup beim Überfahren, Rechtsklick für neue Notiz an der Stelle / Mittelpunkt / Zoom; eigene Kacheln je Ansicht (Raster-URL `{z}/{x}/{y}` oder Vektor-Stil), sonst `MAP_TILE_URL` (Standard wie Obsidian: OpenFreeMap, hell und dunkel).
- Einbetten in Notizen: ` ```base `-Codeblock oder `![[Name.base#Ansicht]]`; Befehl *Neue Base einfügen*.

### Vault-Übersicht und Archiv
- **Gruppen** (*Neue Gruppe*), z. B. Uni, Urlaub oder Finanzen. Jede Gruppe und die Bereiche *Eigene Vaults* / *Mit mir geteilt* haben ein eigenes **Layout** (Kacheln, Liste, Kompakt, Ordner) und eine eigene **Sortierung** (eigene Reihenfolge, Name A–Z / Z–A, zuletzt bearbeitet, zuletzt geöffnet, zuletzt erstellt). Die Einstellungen gelten nur für dich.
- Vaults per **Drag & Drop** oder Rechtsklick → *Verschieben nach …* in Gruppen sortieren; bei eigener Reihenfolge auch umordnen (ab 2.24 rutschen die anderen Karten beim Ziehen zur Seite; Touch: kurz halten, dann ziehen).
- Rechtsklick auf einen eigenen Vault → **Vault verwalten** → *Umbenennen …* / *Beschreibung ändern …*.
- Rechtsklick auf eine freie Stelle der Startseite: *Neuer Vault*, *Neue Gruppe*, Suche, Widgets bearbeiten – praktisch, wenn die Kopfzeile ausgeblendet ist. Rechtsklick auf eine Gruppe öffnet dasselbe Menü wie ihre drei Punkte.
- **Einfach lostippen:** Auf der Startseite öffnet schon das erste getippte Zeichen die Suche (abschaltbar unter *Einstellungen → Startseite*). Sie durchsucht wie Spotlight auch die eigenen KI-Chats.
- Die **Suche** oben findet Vault-Namen und Textstellen in allen deinen Vaults. Während du suchst, sind Überschrift und Buttons ausgeblendet. Ein Vault lässt sich in den Vault-Einstellungen unter *Allgemein* für alle Mitglieder **aus der Suche ausblenden**.
- **Archiv:** Rechtsklick → *Archivieren* blendet einen Vault aus. Das Archiv erreichst du über das Archiv-Symbol neben deinem Profil. Unter *Konto → Archiv* legst du fest, ob es zusätzlich mit deinem **Passwort** oder einer **PIN** geschützt ist. Dann sind archivierte Vaults auch per Link, in der Suche und im Live-Sync gesperrt, bis du das Archiv entsperrst (15 Minuten pro Gerät, 5 Fehlversuche pro 15 Minuten).

### Startseite und Widgets
Über der Suche zeigt die Startseite Widgets; darunter folgen die Suche und „Meine Vaults“. In den Einstellungen unter *Startseite* lässt sich das Verhalten anpassen:
- **Suche der Startseite:** liegt in der Seite, mit „Suche immer anzeigen“, „Widgets durch Suche ersetzen“ und „Widgets bei Suche ausblenden“. Über den Ergebnissen steht **„Ask AI: …“**; Enter übergibt die Eingabe an den Chat, die Suchleiste gleitet in die Chateingabe (abschaltbar: *Ask AI in der Suche*). Ein Klick auf eine Textstelle öffnet die Notiz **genau an dieser Stelle** und markiert den Treffer.
- **Spotlight** ist überall per Tastenkürzel erreichbar (auch auf der Startseite) und hat einen eigenen Bereich in den Einstellungen: Position *Oben* oder *Unten*. Esc, Klick daneben oder X schließen es. (Die frühere Wahl „Standard-Suche oder Spotlight“ entfällt seit 2.5.)
- **Rotation:** Eine rotierende Zelle ist immer so hoch wie ihr größtes Widget. Pfeiltasten ←/→ wechseln, wenn die Zelle fokussiert ist oder unter der Maus liegt. Die Position bleibt beim Öffnen der Suche erhalten.
- **Eigene Tage** der Begrüßung können jedes Symbol verwenden (Schnellauswahl oder „Weitere Symbole“ wie bei Vaults).
- **Widgets durch Suche ersetzen** (nur bei *Oben*): die geöffnete Suche erscheint an Stelle der Widgets, sodass sich die Vaults nicht verschieben (sonst öffnet sie sich unter den Widgets).
- **Widgets bei Suche ausblenden:** blendet die Widgets aus, sobald etwas in der Suche steht (Standard); ausgeschaltet bleiben sie über den Ergebnissen stehen.
- **Kopfzeile „Meine Vaults“ anzeigen:** ausgeschaltet verschwinden Titel, „Neue Gruppe“, „Neuer Vault“, Neu laden und Lupe; die Suche öffnet sich dann mit `⌘/Strg + F`.

| Widget | Inhalt |
|---|---|
| Begrüßung | zentriert und groß wie bei einem neuen Claude-Chat, z. B. „Guten Morgen, {name}“, davor ein Symbol der Tageszeit in der Akzentfarbe; darunter klein Uhrzeit, Datum und Wetter (jeweils ein- und ausblendbar). Eigene Texte und Uhrzeiten für Morgen, Tag, Abend und Nacht |
| Uhrzeit & Datum | mit oder ohne Sekunden, Datumsformat wie bei täglichen Notizen |
| Wetter | aktuelle Temperatur und Vorhersage für 3 Tage für einen Ort (°C/°F) |
| Eigener Text | Überschrift und Text mit Markdown |
| Zuletzt geöffnet / bearbeitet | die zuletzt geöffneten oder selbst bearbeiteten Notizen aus allen Vaults |
| Weitermachen | „Mache weiter, wo du aufgehört hast“: die zuletzt bearbeitete Notiz mit Öffnen-Button |
| Eigenes Widget | eigenes HTML, CSS und JavaScript mit Variablen, als Preset speicherbar (siehe unten) |
| Notiz anzeigen | Inhalt einer Notiz aus einem Vault (nur lesend) |
| Abstand | leerer Platz mit frei wählbarer Höhe (4–400 px), z. B. als Abstand nach oben oder zur Suche |

Platzhalter in Begrüßung und Text: `{name}`, `{vorname}`, `{username}`, `{datum}`, `{uhrzeit}`, `{wochentag}` (englisch: `{firstname}`, `{date}`, `{time}`, `{weekday}`).

**Begrüßungen:**
- *Rotierend:* Pro Tageszeit sind mehrere Varianten möglich (eine pro Zeile); bei jedem Aufruf erscheint eine andere. Auf Wunsch kommen eingebaute, teils humorvolle Sprüche passend zu Tageszeit und Wochentag dazu („Na, schon Kaffee gehabt, {name}?“, „Fast Wochenende, {name}“).
- *Besondere Tage:* Neujahr, Ostern, Halloween („Süßes oder Saures, {name}!“), Weihnachten, Silvester und dein Geburtstag ersetzen an ihrem Tag die Begrüßung – mit eigenem Symbol. Jeder Tag lässt sich abschalten und umtexten, eigene Tage (Datum, Text, Symbol) kommen dazu. Ganz abschaltbar in den Einstellungen der Begrüßung.
- Das Symbol wechselt animiert, wenn eine neue Tageszeit beginnt.

**Gruppen:** *Mit vorherigem Widget gruppieren* (Spalten-Symbol) stellt Widgets nebeneinander und macht sie zu einem Element – z. B. zwei mittlere Widgets in einer Zeile. Eine Gruppe kann auch Teil einer Rotation sein: dann wechselt etwa die breite Begrüßung mit „Uhrzeit + Notiz“ nebeneinander; die Zelle ist so hoch wie ihr größtes Element, die Begrüßung steht dabei mittig mit Abstand oben und unten.

**Rotation:** Beim Bearbeiten macht *Mit vorherigem Widget rotieren* (Stapel-Symbol) aus mehreren Widgets eine Zelle, in der sie sich abwechseln – z. B. oben breit die Begrüßung, darunter schmal „Zuletzt bearbeitet“ im Wechsel mit dem Wetter. *Alle Widgets nacheinander zeigen* lässt den ganzen Bereich rotieren. Das Intervall ist einstellbar; beim Darüberfahren pausiert der Wechsel, Punkte zeigen die Position.

**Eigenes Widget:** HTML, CSS und JavaScript mit Live-Vorschau und Variablen (`{name}`, `{uhrzeit}`, `{wetter.temp}`, `{vaults.anzahl}`, `{zuletzt.titel}` …; in JavaScript unter `vault.data`, Aktualisierung per `vault.on('update', …)`). Als **Preset** speicherbar. Sicherheit: Der Code läuft ausschließlich im Browser in einer Sandbox mit eigenem, leerem Ursprung (CSP `sandbox`, iframe ohne `allow-same-origin`) – ohne Zugriff auf Anmeldung, Cookies, Speicher, Vaults oder die App. Er wird nie auf dem Server ausgeführt. Netzwerkzugriff ist nur per https erlaubt.

Das **Stift-Symbol** oben rechts über den Widgets (erscheint beim Darüberfahren dieser Ecke) oder Rechtsklick → *Widgets bearbeiten* startet den Anpassen-Modus. `Esc` fragt, ob die Änderungen gespeichert oder verworfen werden:
- Widgets am Griff verschieben,
- Breite ändern (schmal, mittel, breit),
- Widgets aus- und einblenden, hinzufügen oder entfernen.

Dasselbe geht in den Einstellungen unter *Startseite*; dort lassen sich die Widgets auch konfigurieren oder ganz abschalten. Mit einer Akzentfarbe passt sich auch das Standardlogo (samt Favicon) an.

### Ask AI (Chat mit einem Sprachmodell)
Ein Chat wie bei Claude, ChatGPT oder Open WebUI – erreichbar über das **Sprechblasen-Symbol** neben dem Archiv, `⌘/Strg + Alt + A` oder direkt aus **Spotlight** und der **Suche der Startseite**: Frage eintippen und **Enter** drücken. Die Suchleiste gleitet dann nach unten, wird zur Chateingabe, und die Antwort erscheint im Chat. (Unter *Einstellungen → Ask AI* lässt sich Enter auf „erstes Ergebnis öffnen“ umstellen oder Ask AI in der Suche ganz ausblenden.) Unten links in der Chat-Seitenleiste öffnet das **Zahnrad** die Einstellungen – wie im Vault.

**Einrichten (Administration → Ask AI):**
1. *Verbindung hinzufügen*: **OpenAI-kompatibel** (OpenAI, llama.cpp-Server, vLLM, LM Studio, OpenRouter …), **Anthropic**, **Ollama**, **ChatGPT-Abo** oder **Claude-Abo** (siehe unten), dazu Basis-URL und API-Key. Beispiele: `https://api.openai.com/v1`, `http://192.168.1.10:8080/v1` (llama.cpp), `http://host.docker.internal:11434` (Ollama auf dem Docker-Host).
2. Die Modelle werden abgerufen und sind zunächst deaktiviert. Aktivieren, ein **Standardmodell** wählen (Stern) und bei Bedarf Anzeigename, Bild-Unterstützung, **Nachdenken** (Reasoning), System-Prompt, Parameter und **Zugriff** (alle oder nur bestimmte Benutzer/Gruppen) festlegen. Bei Ollama übernimmt „Modelle abrufen“ Bild- und Denk-Fähigkeit direkt vom Server.
3. Benutzern das Recht **„Ask AI verwenden“** geben (Benutzer-Popup; auch als Standardrecht für neue Benutzer möglich). Ohne dieses Recht ist Ask AI nicht sichtbar.

Weitere Server-Einstellungen: **Bildgenerierung** (ab 2.17, siehe unten), globaler System-Prompt, Standard-Parameter (Temperatur, Top P, max. Tokens, Kontextlänge), **Aufgaben-Modell** (Chat-Titel, Suchanfragen, Folgefragen, Gedächtnis – ein kleines, schnelles Modell genügt), Folgefragen, Gedächtnis, Vorschläge im leeren Chat, Datei-Anhänge und Bilder (Größe, Anzahl), Nachrichten pro Minute, gleichzeitige Antworten, Aufbewahrung alter Chats, Statusmeldungen und ein Hinweis unter der Eingabe.

**ChatGPT-Abo statt API-Key:** Der Typ *ChatGPT-Abo (Sign in with ChatGPT)* nutzt das Kontingent eines ChatGPT-Plus- oder Pro-Abos über OpenAIs offizielles „Sign in with ChatGPT“. Nach dem Speichern: *Anmeldeseite öffnen* → mit dem ChatGPT-Konto anmelden und freigeben → der Browser landet auf `http://127.0.0.1:1455/auth/callback?…` (die Seite lädt nicht, das ist richtig) → diese Adresse komplett in den Dialog einfügen → *Verbinden*. Die Zugangsdaten liegen verschlüsselt auf dem Server und werden automatisch erneuert. Alle Benutzer mit Zugriff auf die Modelle teilen sich dieses Abo. Das 5-Stunden- und Wochenlimit zeigt nur ChatGPT selbst (Link an der Verbindung); erreicht das Abo sein Limit, zeigt die Verbindung „Limit erreicht seit …“. *Gemini- oder Mistral-Abos lassen sich nicht so einbinden:* Google verbietet die Nutzung der Abo-Anmeldung in fremden Apps, Mistral bietet über das Abo keinen API-Zugang – dafür bleibt der API-Key.

**Claude-Abo (Pro/Max) über Claude Code:** Der Typ *Claude-Abo (über Claude Code)* nutzt dein Claude-Abo über das offizielle Claude-Code-Programm von Anthropic. Das Programm ist nicht im Image enthalten: Der Server lädt es auf Knopfdruck in den Datenordner (*Claude Code installieren*, rund 250 MB). Derselbe Bereich zeigt die Version, sucht nach Updates, aktualisiert und **deinstalliert** (löscht das Programm samt Anmeldungen; die Verbindungen bleiben abgemeldet bestehen). Anmelden: *Bei Claude anmelden* → *Anmeldeseite öffnen* → mit dem Claude-Konto anmelden → den Code, den Anthropic anzeigt, einfügen → *Verbinden*. Die Anmeldung behält Claude Code selbst, der Vault Server speichert keine Zugangsdaten. **Ein Claude-Abo gehört genau einer Person** (Anthropic erlaubt keine Weitergabe): Unter *Gehört zu* legst du fest, wem es gehört; nur diese Person sieht die Modelle der Verbindung. Wie viel vom 5-Stunden- und vom Wochenlimit verbraucht ist (dazu gegebenenfalls das Wochenlimit einzelner Modelle), steht an der Verbindung und in der Statistik. Es kommt mit jeder Antwort und auf Knopfdruck (*Aktualisieren*) direkt von claude.ai. *Modelle abrufen* holt alle Modelle, die dein Abo anbietet (z. B. Opus 5.5, Opus 4.8, Sonnet …), samt ihren Denk-Stufen. **Nur zum Testen:** Mit `AI_CLAUDE_SHARE_ALL=1` in der Compose-Datei gibt es bei *Gehört zu* zusätzlich „Alle (nur Test)“. Dann gilt der normale Zugriff am Modell. Nicht für den Echtbetrieb – Anthropic erlaubt die Weitergabe eines Abos nicht.

**Statistik:** Unter *Administration → Ask AI → Statistik* steht, wer welches Modell wie oft genutzt hat: Anfragen, Tokens (ein/aus), aktive Nutzer, Antwortzeit, Fehler, Anfragen pro Tag und Aufschlüsselung nach Nutzer, Modell, Verbindung und Art (Antworten, Titel, Folgefragen, Gedächtnis, Websuche) für 7 Tage bis „Gesamt“. Gespeichert werden nur Zahlen, keine Inhalte; sie bleiben auch erhalten, wenn Chats gelöscht werden.

**Websuche (SearXNG):** Unter *Administration → Ask AI → Websuche* die Adresse einer eigenen [SearXNG](https://docs.searxng.org/)-Instanz eintragen, z. B. `http://searxng:8080` oder als Vorlage `http://192.168.1.10:8390/search?q=<query>&format=json`, und mit *Testen* prüfen. In der `settings.yml` von SearXNG muss unter `search: formats:` auch `json` stehen. **Suchmaschinen:** Was in der SearXNG-Oberfläche eingeschaltet ist, gilt nur für den eigenen Browser (Cookie). Der Server nutzt die Standard-Suchmaschinen der `settings.yml` – oder die, die unter *Suchmaschinen* eingetragen bzw. per *Verfügbare laden* angeklickt sind; optional mit *Suchsprache*. Findet die Suche nichts, nennen *Testen* und die Antwort gesperrte Suchmaschinen (z. B. „brave: too many requests“). Benutzer schalten die Suche in der Eingabe pro Frage ein (🌐 *Websuche*). Unter *Art der Websuche* wählt der Admin, wie gesucht wird:

- **Das Modell sucht selbst (Werkzeug, Standard ab 2.12):** Das Modell entscheidet, wann und wonach es sucht, auch mitten im Nachdenken und mehrmals hintereinander.
- **Einmal vor der Antwort:** Das Aufgaben-Modell formuliert Suchbegriffe, dann sucht der Server.

Modelle ohne Werkzeug-Unterstützung suchen immer einmal vor der Antwort. Das Claude-Abo sucht ab 2.16 wie andere Modelle selbst, auch mitten im Nachdenken. Bei Ollama-Modellen auf Kontextlänge, `num_predict` und die Vorlage achten. Die Checkliste steht in [OLLAMA-MODELLE.md](OLLAMA-MODELLE.md). Der Server liest jeweils die besten Seiten (abschaltbar), und das Modell antwortet mit Quellenangaben **[1]**. Die Quellen stehen über der Antwort. Seiten werden nur von öffentlichen Adressen geladen – Adressen im lokalen Netz (auch über Weiterleitungen oder DNS) lehnt der Server ab.

**Im Chat:**
- Seitenleiste wie in gängigen Chat-Apps (oben Home und Einklappen, eingeklappt eine schmale Icon-Leiste, Zahnrad immer unten links) mit *Neuer Chat*, Suche (Titel und Inhalt), **Ordner** (per Drag & Drop oder Menü), angepinnten Chats, Gruppen nach Datum und **Archiv**; pro Chat: umbenennen, anpinnen, verschieben, als Markdown exportieren, **als Notiz in einem Vault speichern**, archivieren, löschen.
- **Ordner wie Projekte in ChatGPT:** Ein Klick auf einen Ordner öffnet seine Seite mit Eingabefeld und den Chats darin; die erste Nachricht legt den Chat direkt im Ordner an (der Pfeil klappt den Ordner nur auf und zu). Unter *Ordner-Einstellungen* (Regler-Symbol auf der Ordner-Seite oder Rechtsklick auf den Ordner) bekommt ein Ordner **Voreinstellungen**: Modell, Nachdenken, Stufe, Websuche, System-Prompt und Parameter wie Kontextlänge. Sie sind eine Vorlage für neue Chats im Ordner; bestehende Chats bleiben unverändert, und jeder Chat kann einzeln abweichen.
- **Teilen (ab 2.25):** *Teilen …* im Menü eines eigenen Ordners oder Chats teilt ihn mit Benutzern und Gruppen (Suche nach Name, @Benutzer oder Gruppe; kein öffentlicher Link). Ein **Ordner** mit der Rolle **Ansehen** (alle Chats darin lesen und forken, eigene Chats darin anlegen) oder **Bearbeiten** (zusätzlich Wissen und Anweisungen des Ordners ändern); jede Frage läuft mit den Rechten der fragenden Person, das Gedächtnis bleibt privat. Ein **Chat** nur zum Ansehen. Was andere mit dir teilen, steht oben in der Seitenleiste unter **„Mit mir geteilt“**; Chats anderer tragen ein kleines Avatar, eigene geteilte Ordner einen Avatar-Stapel. Ein fremder Chat zeigt oben „Geteilt von … · nur Ansicht“, die Eingabe ist aus, neue Antworten des Besitzers erscheinen live – **Forken** macht daraus einen eigenen Chat zum Weiterfragen. Wird das Teilen beendet, meldet die Ansicht „Nicht mehr geteilt“. Achtung: Antworten können Inhalte aus Notizen zitieren – wer den Chat sieht, sieht diese Zitate.
- Modellwahl oben (auch mitten im Chat), **Presets** (System-Prompt, Parameter, Modell) und Chat-Einstellungen pro Chat.
- Antworten erscheinen live (Markdown, Code mit Kopieren-Knopf). Solange das Modell arbeitet, zeigt eine schimmernde Statuszeile, was passiert – wahlweise „Denke nach …“ oder im Stil von Claude Code „✻ Grübelt … (4 s · ↓ 120 Tokens)“ (*Statusanzeige während der Antwort*). Denkt das Modell nach, klappt ein Pfeil daneben seine Gedanken live auf. `Esc` oder der Stopp-Knopf bricht ab.
- **Neu erzeugen** (auch mit einem anderen Modell) und **Bearbeiten** einer Frage erzeugen Varianten, zwischen denen ‹ 1/2 › wechselt.
- **Datei-Vorschau (ab 2.23):** Ein Klick auf eine Datei im Chat öffnet sie rechts daneben (auf dem Handy als Vollbild): Excel und CSV als Tabelle, Word als Dokument, PowerPoint als Folien, PDF, Code und Markdown. Herunterladen über den Pfeil.
- **Geplante Aufgaben (ab 2.22):** Die KI arbeitet zu festen Zeiten, bei neuen oder geänderten Notizen oder fälligen Aufgaben selbstständig. Ab 2.24 legst du je Aufgabe im Reiter **Zugriff** fest, **worauf** sie zugreift (alle Vaults, ein Vault, ein Ordner oder eine Notiz – alles andere ist für sie unsichtbar, das prüft der Server) und **womit** (Werkzeuge, Skills, MCP-Server, Werkzeuge vorab erlauben). Laufende Läufe lassen sich stoppen.
- **Bibliothek „Dateien“ (ab 2.23):** Alle eigenen Uploads, KI-Bilder und von der KI gezeigten Dateien an einem Ort – mit Mini-Seiten, Suche, Filtern, Sortieren, Auswahl zum Herunterladen (ZIP) oder Löschen, *In Vault speichern*, *In neuem Chat verwenden* und *Verwendet in* mit Sprung in den Chat. Dateien bleiben, wenn du den Chat löschst (außer bei temporären Chats); gelöscht wird nur hier, dann aus allen Chats. Über **+ → Aus Dateien …** holst du Dateien als Kontext in einen anderen Chat. Der Admin kann ein Speicherlimit je Benutzer setzen.
- **Anhänge** über **+**: Text, Code, Markdown, CSV, PDF (als Text) und Bilder (für Modelle mit Bild-Unterstützung), auch per Einfügen oder Drag & Drop – oder eine **Webseite** (ihr Text wird angehängt).
- **Nachdenken:** Reasoning-Modelle (Qwen 3, DeepSeek R1, Claude …) zeigen ihre Gedanken eingeklappt über der Antwort („Hat 12 s nachgedacht“). Der Knopf *Nachdenken* in der Eingabe schaltet es pro Frage an oder aus („Aus“ ist schneller und kürzer); der Pfeil daneben öffnet einen kleinen Regler, mit dem du einstellst, wie gründlich das Modell nachdenkt (Niedrig, Mittel, Hoch, bei manchen Claude-Modellen Maximal); die höchste Stufe funkelt wie eine kleine Galaxie. Die Stufe geht je nach Anbieter als `reasoning_effort`, Denk-Budget oder `--effort` an das Modell.
- **Gedächtnis:** Die KI berücksichtigt, was sie über dich weiß. Mit „Merk dir …“ (oder automatisch, wenn eingeschaltet) speichert sie neue Fakten; unter der Antwort steht, was gemerkt wurde (mit *Rückgängig*). Alle Einträge siehst und bearbeitest du unter *Einstellungen → Ask AI → Gedächtnis*, geordnet nach Kategorien (Antwortstil, Person, Arbeit & Projekte, Vorlieben, Sonstiges). Ab 2.24 legst du dort mit **„Kategorie anlegen“** eigene an, etwa „Aquaristik“ oder „Laufen“; eine kurze Beschreibung hilft der KI beim Einsortieren. Über „…“ an einer eigenen Kategorie kannst du sie umbenennen, die Beschreibung ändern oder sie löschen – die Einträge wandern dann nach „Sonstiges“, verloren geht nichts.
- **Folgefragen** unter der letzten Antwort, **Vorschläge** im leeren Chat, **Vorlesen** einer Antwort, **Diktieren** per Mikrofon (wenn der Browser es kann), Antworten **bearbeiten**, Chats **duplizieren**.
- **Temporärer Chat** (Geist-Symbol oben rechts): erscheint nicht im Verlauf, nutzt kein Gedächtnis und wird beim Verlassen gelöscht.
- **Skills (ab 2.14):** Anleitungen für wiederkehrende Aufgaben im offenen Agent-Skills-Format (Ordner mit `SKILL.md`, Referenzen und Skripten). Importieren unter *Einstellungen → Ask AI → Skills* als `.zip`/`.skill`/`SKILL.md` oder von einer Adresse (auch ein Ordner auf GitHub), oder selbst schreiben. Im Chat tippst du **`/`**: Ein Menü zeigt die Skills (und Prompts der MCP-Server), Enter setzt den Skill als Chip vor deine Frage; der Text danach steht im Skill als `$ARGUMENTS`. Passende Skills kann die KI auch selbst laden (*Skills automatisch nutzen*). Skripte eines Skills laufen nur nach deiner Freigabe in einer **Sandbox ohne Netz**; Dateien, die sie erzeugen, erscheinen unter der Antwort (Bilder direkt, sonst zum Herunterladen). Der Admin legt Skills für alle oder bestimmte Gruppen an und kann eigene Skills erlauben oder verbieten. Ein Ordner kann Skills dauerhaft aktiv halten.
- **MCP-Server (ab 2.14):** Server nach dem Model Context Protocol geben der KI **Werkzeuge** (z. B. GitHub, Dateien, Kalender), **Prompts** (im `/`-Menü) und **Ressourcen** (*+ → Aus MCP anhängen …*). Der Admin richtet sie unter *Administration → Ask AI → Werkzeuge & Erweiterungen* ein: per HTTP, SSE oder als Programm im Container (`npx …`, `uvx …`), mit Token oder OAuth (eine Anmeldung für alle oder jeder für sich), für alle oder bestimmte Gruppen; *Testen* zeigt die Werkzeuge; im Dialog *Werkzeuge* der Server-Karte legst du je Werkzeug fest, ob es ohne Rückfrage, nach Rückfrage oder nie läuft. *Aus JSON einfügen* übernimmt das `mcpServers`-Format von Claude Desktop oder Cursor. Mit dem Recht „Eigene MCP-Server verbinden“ fügen Benutzer eigene Remote-Server hinzu (nur öffentliche Adressen). Im Eingabefeld schaltet der Chip **„Werkzeuge“** die Server pro Frage an oder aus und bietet die Anmeldung an. Ab 2.16 hat auch das Claude-Abo alle Werkzeuge (Websuche, Notizen, Code, Skills, MCP, Freigaben): Claude Code bekommt dafür nur eine interne Brücke zum Server, eigene Datei-, Shell- oder Netzzugriffe hat es weiterhin nicht.
- **Code ausführen (ab 2.14):** Die KI kann Python oder Bash in der Sandbox ohne Netz ausführen, z. B. um genau zu rechnen, Tabellen auszuwerten oder Diagramme zu zeichnen. Vor jedem Lauf zeigt eine Karte den Code (*Erlauben*, *Immer erlauben*, *Ablehnen*); aufgeklappt zeigt der Schritt Code und Ausgabe. Dateien, die du im Chat angehängt hast (auch Excel, Word oder Zip), liegen dem Code unter `dateien/` vor. Was der Code speichert, bleibt im Arbeitsordner des Chats für die nächsten Fragen erhalten; unter der Antwort erscheinen nur die Dateien, die die KI mit **„Dateien zeigen“** auswählt (ab 2.23; Prüf- und Zwischenbilder bleiben im Arbeitsordner). Die KI sieht erzeugte Bilder selbst. Code darf bis zu 1 Mio. Zeichen lang sein.
- **Notizen der Vaults (ab 2.14):** Die KI kann deine Notizen durchsuchen und lesen, mit deinen Rechten (nie kennwortgeschützte Notizen oder archivierte Vaults). Auf Wunsch schreibt sie Notizen (neu, ersetzen, anhängen), legt neue Vaults an und – ab 2.15 in einem Schritt – kopiert, verschiebt (auch zwischen Vaults oder einen ganzen Vault), löscht (wiederherstellbar) und benennt Vaults um – jedes Mal erst nach deiner Freigabe, die Karte zeigt Inhalt bzw. Einträge. Erreicht eine Antwort die Grenze der Werkzeug-Aufrufe, sagt die KI, was fehlt, und **Weiter** setzt fort. Die Notizen, die sie benutzt oder geschrieben hat, stehen als Chips am Schritt; ein Klick öffnet sie.
- **Dateien im Chat:** Nennt die KI eine Datei des Chats beim Namen, lädt ein Klick darauf sie herunter. *Weitere Aktionen → Dateien …* (oben rechts im Chat oder am Chat in der Seitenleiste) zeigt alle Dateien des Chats – hochgeladen, von der KI erstellt und den Arbeitsordner – zum Herunterladen und Löschen.
- **Einstellungen je Chat:** Ein Chat öffnet mit Nachdenken, Stufe, Websuche und Werkzeug-Schaltern so, wie du seine letzte Frage gestellt hast.
- **Werkzeuge im Eingabefeld:** Der Chip **„Werkzeuge“** zeigt die aktiven Werkzeuge als Symbole und schaltet je Frage *Websuche* (ab 2.15 hier statt als eigener Chip), *Code ausführen*, *Notizen der Vaults*, *Skills automatisch* und die MCP-Server an oder aus. Die Vorgaben stehen unter *Einstellungen → Ask AI → Werkzeuge*.
- **Ask AI im Vault (ab 2.15):** Das Symbol ✦ in der Kopfzeile einer Notiz oder `⌘/Strg + J` öffnet ein schmales **KI-Panel** neben dem Editor (gleitet ein und aus, ab 2.16 per Ziehen am linken Rand 300–720 px breit, Doppelklick setzt zurück); die offene Notiz geht als Kontext mit (Chip abschaltbar), der Chat erscheint auch im KI-Modus. **Markierter Text:** *Ask AI* in der Auswahl-Leiste bzw. im Rechtsklick-Menü übersetzt, formuliert um, korrigiert, macht Stichpunkte, fasst zusammen oder schreibt weiter. Das Ergebnis steht in einer Karte unter der Auswahl (*Ersetzen*, *Darunter einfügen*, *Kopieren*); Korrekturen erscheinen direkt im Text wie nachverfolgte Änderungen (*Annehmen*/*Verwerfen*, rückgängig mit `⌘/Strg + Z`). *Erklären* und *Frage stellen* öffnen das Panel. Abschaltbar unter *Einstellungen → Editor*.
- **Freigabe von Werkzeugen:** Will die KI ein Werkzeug benutzen, das etwas verändern kann, oder ein Skript ausführen, erscheint in der Antwort eine Karte mit Werkzeug, Server und Argumenten: *Erlauben* (einmal), über den Pfeil daneben *In diesem Chat immer* oder *In allen Chats immer*, oder *Ablehnen*. Nur lesende Werkzeuge laufen ohne Rückfrage. Was in allen Chats gilt, nimmst du unter *Einstellungen → Ask AI → Freigaben für Werkzeuge* zurück, was in einem Chat gilt, in dessen *Chat-Einstellungen*. Unter *Werkzeuge* an jedem MCP-Server legst du je Werkzeug fest, ob es an ist und ob es fragt (der Admin für alle, du für dich – nur strenger als der Admin). Im aufgeklappten Denk-Block stehen Gedanken, Suchen und Werkzeug-Aufrufe als Zeitleiste; ein Klick auf einen Aufruf zeigt Argumente und Ergebnis.
- **Bilder erzeugen (ab 2.17):** Unter *Administration → Ask AI* Bilddienste als Verbindung hinzufügen:
  - **OpenAI** (gpt-image, dall-e) und kompatible Dienste;
  - das **ChatGPT-Abo**;
  - **Ollama** (Bildmodelle wie `x/z-image-turbo`, bisher nur unter macOS);
  - **Google Gemini** (Nano Banana), **Black Forest Labs** (FLUX), **Stability AI**, **fal.ai**, **Replicate** (Modelle per Name hinzufügen);
  - lokal **ComfyUI** (Checkpoints und eigene Workflows im API-Format mit Platzhaltern wie `{{prompt}}`) und **AUTOMATIC1111/Forge/SD.Next**.

  Bildmodelle stehen in der Modellauswahl unter *Bildmodelle*. Der Chip **„Bild“** in der Eingabe zeigt, was das Modell kann: Format, Anzahl, Qualität, transparenter Hintergrund, Stil, Negativ-Prompt, Seed, Schritte, CFG, Sampler, Stärke. Unter dem Bild stehen *Neu erzeugen*, *Varianten*, *Bearbeiten*, *In Vault speichern* und *Prompt anzeigen*. Eine Folgefrage bearbeitet das letzte Bild („Bearbeitet dieses Bild“, mit × aus). Weitere Wege zu Bildern:
  - **Chat-Modelle** (auch Claude, das Claude-Abo, ChatGPT und Ollama) erzeugen Bilder über das Werkzeug **„Bilder“**, je nach Admin erst nach deiner Freigabe.
  - Ein Klick auf ein Bild öffnet die **Großansicht** mit Prompt und Einstellungen.
  - Der **Masken-Editor** (*Bearbeiten*) malt einen markierten Bereich neu (Pinsel, Radierer, Rückgängig, Umkehren; auch mit Finger oder Stift).
  - Im Vault: *Ask AI → Bild daraus erzeugen …* auf einer Auswahl, der Befehl *Bild erzeugen …* und Rechtsklick auf ein Bild → *Mit KI bearbeiten …*. Das Ergebnis kommt in den Anhang-Ordner und an den Cursor, bzw. als neue Datei neben das Original.
  - Alle Bilder stehen in der Bibliothek **Dateien** in der Seitenleiste des KI-Bereichs (bis 2.22 „Bilder“).

  Der Admin legt fest:
  - Standard-Bildmodell, ob Chat-Modelle Bilder erzeugen dürfen und ob vorher gefragt wird;
  - Prompt-Helfer, Bilder pro Anfrage und pro Tag (ab Mitternacht in der Zeitzone des Servers; gelöschte Bilder zählen mit), Zeitlimit, Größe, Masken-Editor;
  - je Bildmodell Standardwerte, Korrekturen und Zusatzfelder.
- **Live-Modus (ab 2.18):** Mit der KI sprechen wie bei ChatGPT Voice, komplett lokal möglich. Unter *Administration → Ask AI → Live-Modus* einschalten und die eingebauten Modelle laden: Spracherkennung **Parakeet** und Stimme **Piper „Thorsten“**, beide auf dem Prozessor. Optional geht eine natürlichere Stimme über **Qwen3-TTS** auf einer GPU (Anleitung in `docker/unraid/README.md`).
  - Der Knopf *Live-Gespräch* (Schallwellen-Symbol) in der Eingabe startet das Gespräch, in der KI-Ansicht im Vollbild, im **KI-Panel eines Vaults** direkt neben der Notiz. Die offene Notiz geht mit jeder Frage mit, eine Markierung im Editor einmal.
  - Ein **schnelles Modell** antwortet auf Einfaches und erledigt einzelne Werkzeugschritte selbst (Wetter, Notiz lesen oder anlegen). Schweres und mehrstufige Aufträge gehen an das **ausführliche Modell**. Beide (dazu Nachdenken und Werkzeuge) stellst du im Gespräch im Blatt *Einstellungen des Gesprächs* um; *Details* zeigt je Runde, wer geantwortet hat und wie lange es dauerte.
  - Die Stimme spricht ruhig, mit einer leichten Färbung aus einer ruhigen Auswahl (warm, sachlich, freundlich …), oder auf Wunsch immer neutral (*Administration → Ask AI → Live-Modus → Ton der Stimme*; nur bei Stimmen wie Qwen3-TTS, die Anweisungen folgen – Piper spricht immer gleich ruhig).
  - Du kannst dazwischenreden: „Stopp“ oder eine neue Frage beendet die Antwort, ein „Mhm“ nicht; *Stoppen* bzw. ein Tipp auf die Galaxie beendet nur die Sprache. Atempausen beenden deine Frage nicht; die *Wartezeit nach dem Sprechen* ist einstellbar (kurz, normal, lang). Der Text der KI läuft mit. Der Bildschirm bleibt während des Gesprächs an.
  - Will die KI etwas ändern, fragt sie und zeigt eine Karte; ein klares „Ja“ reicht für Anlegen und Schreiben, Löschen, Verschieben, Überschreiben und Code bestätigst du auf der Karte. Abmelden oder ein entzogenes Recht beendet ein laufendes Gespräch sofort.
  - Mikrofon und Kamera gehen im Browser außer auf `localhost` nur über **HTTPS**. Details: [AI.md](AI.md), Abschnitt „So arbeitet der Live-Modus“.
- System-Prompts kennen Variablen: `{{CURRENT_DATE}}`, `{{CURRENT_TIME}}`, `{{CURRENT_WEEKDAY}}`, `{{USER_NAME}}`, `{{USER_LANGUAGE}}`.
- Ein leerer Chat begrüßt dich wie die Startseite.

Persönlich (*Einstellungen → Ask AI*): Standardmodell, „Über mich & Anweisungen“, Temperatur und max. Tokens, Websuche standardmäßig an, Nachdenken und wie gründlich, Statusanzeige („Denke nach …“ oder Claude-Code-Stil), Gedanken ausgeklappt, Folgefragen, Senden mit Enter oder `⌘/Strg + Enter`, breite Ansicht, Begrüßung, automatische Titel, ob Enter in Spotlight die KI fragt, das **Gedächtnis** (an/aus, automatisch dazulernen, Einträge verwalten), **Skills** (importieren, schreiben, abschalten, automatisch nutzen), **Werkzeuge** (Code ausführen, Notizen der Vaults), **Werkzeuge (MCP)** (Anmelden, eigene Server) und **Freigaben für Werkzeuge**.

**Datenschutz und Sicherheit:** Alle Anfragen laufen über den Server – Browser und Apps sehen weder API-Keys noch die Adressen der Anbieter. Keys liegen AES-256-GCM-verschlüsselt in der Datenbank. Chats werden auf dem Server gespeichert und sind nur für ihren Besitzer sichtbar; die Inhalte gehen an den gewählten Anbieter. Bilder aus Antworten werden nicht nachgeladen (nur als Link angezeigt), damit eine Antwort keine Daten über Bild-Adressen abfließen lassen kann. Das Gedächtnis liegt pro Benutzer in der Datenbank und lässt sich jederzeit leeren; der Admin kann es für alle abschalten. Werkzeuge, die etwas verändern, und Skripte laufen nur nach deiner Freigabe; Skripte und Code nur im eigenen Container ohne Netz. Tokens und Zugangsdaten von MCP-Servern liegen verschlüsselt. Notizen liest die KI nur mit deinen Rechten und nie geschützte oder archivierte; der Admin kann das abschalten. Bilddienste (ab 2.17) bekommen Prompts und Eingabebilder; ihre Ergebnisse lädt der Server von fremden Adressen nur aus dem öffentlichen Netz und nimmt nur echte Bilder (PNG, JPEG, WebP) an.

### Lesemodus als Standard
In den Vault-Einstellungen unter *Allgemein*: „Notizen standardmäßig im Lesemodus öffnen“. Zum Schreiben auf **Bearbeiten** klicken oder `⌘/Strg + E` drücken. Checkboxen lassen sich auch im Lesemodus abhaken.

### Einstellungen (pro Konto)
Über das Zahnrad neben dem Archiv, im Vault über das unterste Symbol der Werkzeugleiste (Zahnrad; darüber liegen die Vault-Einstellungen) oder `⌘/Strg + ,`. Die Einstellungen betreffen die Oberfläche (nicht das Konto) und gelten auf allen Geräten:

| Bereich | Optionen |
|---|---|
| Darstellung | Farbschema (System/Hell/Dunkel), Akzentfarbe (Vorgaben oder frei), Schriften für Oberfläche, Text und Code, Schriftgröße, Größe der Oberfläche, lesbare Zeilenlänge, Titel über der Notiz, Ribbon, Animationen reduzieren |
| CSS-Skins | eigene CSS-Skins (an/aus, bearbeiten), CSS-Snippets der Vaults verwenden |
| Editor | Standardansicht, **Live-Vorschau oder Quelltext**, Eigenschaften sichtbar/ausgeblendet/als YAML, Zeilennummern, Falten, aktive Zeile, Auswahl-Leiste, Rechtschreibprüfung, Klammern schließen, Markdown-Zeichen um die Auswahl setzen, Listen fortsetzen, Tabs/Leerzeichen, Tab-Breite, **Vim** |
| Spotlight | Position (oben/unten), dauerhafte Leiste auf der Startseite, Enter fragt die KI |
| Ask AI | Standardmodell, Über mich & Anweisungen, Temperatur, max. Tokens, Websuche, Nachdenken, Folgefragen, Senden mit, breite Ansicht, Begrüßung, Statusanzeige, automatische Titel, Skills, Werkzeuge (Code, Notizen), Werkzeuge (MCP), Gedächtnis, Freigaben für Werkzeuge |
| Startseite | Widgets an/aus, Kopfzeile, Suche immer anzeigen, Widgets bei Suche ersetzen bzw. ausblenden, Ask AI in der Suche, Rotation, Reihenfolge, Breite und Einstellungen je Widget (siehe oben) |
| Galaxie | Form (wie der Server oder eine eigene), Leistungsmodus (wie der Server, an, aus) – gilt für die Anmeldeseite dieses Geräts und den Vault-Graphen |
| Dateien & Übersicht | Löschen bestätigen, beim Start zuletzt geöffneten Vault öffnen |
| Wortstatistik | Statusleiste (Lesezeit/Wörter/Zeichen/aus), Lesegeschwindigkeit, Vault-Statistik in der Seitenleiste, Code und Eigenschaften mitzählen |
| Tastenkürzel | jeden Befehl (auch Editor-Befehle wie Fett) neu belegen, entfernen, zurücksetzen; Konflikte werden markiert (Startseite und Vault dürfen dieselbe Taste nutzen) |
| Sprache & Region | **Sprache** der Oberfläche (Automatisch, Deutsch, English) und **Zeitzone** für Uhr, Begrüßung, Datumsangaben und tägliche Notizen |

### Vault-Konfiguration (`.vault/`)
Einstellungen, die alle Mitglieder betreffen, liegen im Vault selbst – wie `.obsidian` bei Obsidian – und lassen sich auch per SMB bearbeiten (Änderungen erscheinen sofort bei allen):

- `.vault/settings.json`: Struktur, Dateien & Links, Inhaltsverzeichnis, tägliche Notizen, Vorlagen, Versionsaufbewahrung, aktive Snippets
- `.vault/order.json`: eigene Reihenfolge im Dateibaum
- `.vault/snippets/*.css`: CSS-Snippets für alle Mitglieder

Ändern darf sie der Besitzer (die Reihenfolge jeder mit Schreibrechten) in den Vault-Einstellungen:
- **Struktur:** alphabetisch oder eigene Reihenfolge per Drag & Drop (oberer/unterer Rand = davor/danach, Mitte eines Ordners = hineinschieben, oder Rechtsklick → *Nach oben/unten*), Ordner zuerst, Position neuer Einträge.
- **Dateien & Links:** Speicherort neuer Notizen und Anhänge, Linkformat, **interne Links beim Umbenennen und Verschieben automatisch aktualisieren**, Papierkorb oder endgültig löschen.
- **Inhaltsverzeichnis:** Befehl „Inhaltsverzeichnis einfügen/aktualisieren“ (Palette oder Rechtsklick → Absatz); Linkformat, Aufzählung oder nummeriert, Ebenen, Einrückung, Titel, automatisch aktualisieren.
- **Notizen & Vorlagen:** tägliche Notiz (Ordner, Datumsformat wie `YYYY-MM-DD`, Vorlage), Vorlagenordner; „Vorlage einfügen“ ersetzt `{{title}}`, `{{date}}`, `{{time}}` und `{{date:FORMAT}}`.
- **Versionen:** Intervall und Aufbewahrung (Anzahl, Tage). Der Verlauf selbst liegt auf dem Server, nicht im Vault – so bleiben auch kennwortgeschützte Notizen geschützt. Gelöschte Notizen lassen sich über „Gelöschte Dateien wiederherstellen“ zurückholen; Änderungen per SMB oder Obsidian werden mitversioniert.
- **CSS-Snippets:** gelten für alle Mitglieder; externe Adressen (`@import`, `url(https://…)`) werden entfernt.

Die Wortstatistik zählt kennwortgeschützte Notizen erst nach dem Entsperren mit.

### Farbige Hervorhebungen
Wie in Obsidian 1.14: Ein Farb-Emoji direkt nach dem öffnenden `==` legt die Farbe fest, ohne Emoji gilt die Standardfarbe. Das Emoji wird beim Anzeigen ausgeblendet.

| Farbe | Syntax |
|---|---|
| Rot | `==🔴Wichtig==` |
| Orange | `==🟠Nachfassen==` |
| Gelb | `==🟡Merken==` |
| Grün | `==🟢Erledigt==` |
| Blau | `==🔵Referenz==` |
| Lila | `==🟣Idee==` |

Nach `==` schlägt der Editor die Farben vor. Steht der Cursor in einer Hervorhebung, ersetzt ein Farbkreis das Emoji; ein Klick darauf ändert die Farbe. Außerdem: Auswahl-Leiste über markiertem Text, Rechtsklick → *Formatieren → Hervorheben* und die Befehlspalette. Mehrzeilige Auswahlen werden zeilenweise hervorgehoben (Listen- und Überschriftenzeichen bleiben außerhalb).

Die frühere Extension *Textmarker* ist damit entfallen. Ältere Markierungen (`<mark style="background: …">`) werden weiter angezeigt und lassen sich mit *Hervorhebung entfernen* löschen.

### Benutzergruppen und Freigabecodes
1. Der **Admin** (oder ein Benutzer mit dem Recht „Gruppen erstellen / verwalten / löschen“) legt unter *Administration → Gruppen* eine Gruppe an und fügt Benutzer hinzu.
2. Der **Vault-Besitzer** erstellt unter *Vault-Einstellungen → Gruppen* einen **Freigabecode** mit Rolle (Bearbeiten / Nur lesen) und Gültigkeit (1 h, 24 h oder 7 Tage). Der Code wird nur einmal angezeigt und gibt der Besitzer an den Admin weiter.
3. Der **Admin** löst den Code bei der Gruppe ein. Alle Gruppenmitglieder erhalten damit Zugriff.
4. Der Besitzer sieht die verknüpften Gruppen und kann ihre Rolle ändern oder die Verknüpfung aufheben.

Ist der Admin selbst Besitzer eines Vaults, fügt er ihn ohne Code direkt einer Gruppe hinzu. Haben Benutzer mehrere Zugänge (direkt und über Gruppen), gilt die höchste Rolle.

Sicherheit:
- Die Codes haben 80 Bit Zufall, gespeichert wird nur ihr SHA-256.
- Sie sind einmalig verwendbar, zeitlich begrenzt, widerrufbar und an Vault und Rolle gebunden.
- Einlösen können nur Admins bzw. Gruppenverwalter, und nur 10 Versuche pro Minute. Das Recht „Gruppen verwalten“ können nur Administratoren vergeben, denn wer Gruppen verwaltet, kann sich selbst einer Gruppe hinzufügen.
- Ungültige Codes liefern dieselbe allgemeine Fehlermeldung.
- Ein Admin erhält durch das Einlösen **keinen** Lesezugriff auf den Vault.

### Kennwortschutz
Rechtsklick auf eine Notiz oder einen Ordner → **Kennwortschutz …** (nur der Besitzer). Optional lässt sich auch das Lesen sperren; dann sind Inhalt, Suchtreffer, Backlinks, Tags und Export verborgen.

Die Entsperrung gilt 30 Minuten für die jeweilige Anmeldung. Falsche Eingaben werden nach 5 Versuchen für 15 Minuten gesperrt und protokolliert.

Der Schutz wird vom Server durchgesetzt (App, API, Echtzeit-Sync). Auf der Server-Festplatte bzw. per SMB bleibt die Datei normales Markdown.

### Administration
- **Benutzer:** Die Liste zeigt eine Vorschau der Rechte. Ein Klick öffnet das Popup mit allen Rechten, Konto-Status, Passwort-Reset und Profilbild (auch direkt über das Kamera-Symbol in der Liste änderbar).
- **Server:** Servername (Pflicht), getrennt ein-/ausblendbar auf der Anmeldeseite und in der Kopfzeile. Eigenes **Server-Icon** (PNG/JPEG/WebP, beliebiges Seitenverhältnis); es ersetzt das Logo auf der Anmeldeseite, in der Kopfzeile und als Favicon. Der Server kodiert es neu und begrenzt die Größe auf 2048×512. **Serverfarbe:** Neue Benutzer bekommen sie als Akzentfarbe (änderbar in ihren Einstellungen), und die Anmeldeseite zeigt sie allen, die noch nicht angemeldet waren; bestehende Benutzer behalten ihre Farbe. **Galaxie:** Ansicht (Voll oder Zoom) für die Anmeldeseite, Form und Leistungsmodus als Standard für Anmeldeseite und Vault-Graph.
- **Einladungen:** Zuerst *Einladungen aktivieren* (nur Administratoren). Dann *Einladung erstellen* mit Bezeichnung, Gültigkeit (1/7/30 Tage, Datum oder unbegrenzt), maximaler Zahl an Nutzungen und optional Vaults samt Rolle, denen neue Konten beitreten (nur Administratoren, und nur Vaults, deren Besitzer sie sind). Der Link (`…/#/invite/<token>`) wird kopiert und lässt sich in der Liste jederzeit erneut kopieren oder löschen. Die Liste zeigt Nutzungen, Status und wer den Link verwendet hat. Ein **Klick auf eine Einladung** öffnet sie zum Bearbeiten: Gültigkeit verlängern oder verkürzen, Nutzungslimit erhöhen oder verringern, Vaults ändern und die Einladung deaktivieren bzw. wieder aktivieren (ein deaktivierter Link funktioniert nicht). Ein Klick auf ein Konto, das sich über den Link registriert hat, öffnet dessen Benutzerverwaltung. Neue Konten erhalten die Standardrechte für neue Benutzer. Registrierungen sind wie Anmeldungen rate-limitiert; ist die Funktion aus, funktionieren keine Links.
- **KI:** Verbindungen zu LLM-Anbietern, Modelle mit Zugriff je Benutzer/Gruppe und die Einstellungen von Ask AI (siehe oben).
- **Alle Vaults:** inklusive Vault-ID (z. B. für die CLI `remove-protection`).

### Profil
Unter *Konto → Profil*:
- **Profilbild:** PNG, JPEG oder WebP. Der Server kodiert es neu (256×256 WebP); Metadaten und eingeschleuster Code werden dabei entfernt. SVG und GIF werden abgelehnt.
- **Status „Unsichtbar“:** keine Online-Anzeige und kein Cursor bei anderen.
- **„Andere dürfen mich zu Vaults einladen“:** Ist das ausgeschaltet, bleiben bestehende Freigaben erhalten.

---

## Upgrade von 1.x auf 2.0
Version 2.0 entfernt das Extension-System; Inhaltsverzeichnis, Wortstatistik und die eigene Reihenfolge sind fest eingebaut. Beim ersten Start übernimmt der Server automatisch:
- die eigene Reihenfolge (Organize MD) und die Einstellungen von Inhaltsverzeichnis und Organize MD nach `.vault/` im jeweiligen Vault,
- die Wortstatistik-Einstellungen als persönliche Einstellungen des Vault-Besitzers,
- „Suche immer anzeigen“ und das Farbschema in die neuen Einstellungen.

Benutzer, Vaults, Mitglieder, Gruppen, Archiv und Versionen bleiben erhalten. Schriftfarben (Colorful) werden weiter angezeigt, lassen sich aber nicht mehr neu setzen. **Ein Zurück auf 1.x ist danach nicht möglich – vorher `data/` sichern.**

## Entwicklung

Ausführliche Entwickler-Doku (Architektur, Tests, Release-Ablauf): [docs/README.md](README.md).

```bash
npm install
npm run dev            # Server (tsx watch, :5141) + Vite-Dev-Server (:5173, Proxy auf :5141)
npm run typecheck
npm test               # Unit- und Integrationstests (Vitest)
npm run build
npm run test:e2e       # Playwright mit lokal installiertem Chrome (zwei Benutzer, echter Browser)
npm run check          # alles nacheinander
```

Struktur:

```
apps/server      Fastify-API, Hocuspocus (Yjs), SQLite, Export, CLI
apps/web         React-Client (Browser + Native-Modus)
apps/native      Tauri-2-Projekt (Desktop + iOS + Android)
packages/shared  Typen, Zod-Schemas, Rechte (can()), Pfade, Text-Diff
packages/markdown  Obsidian-Markdown → HTML (Wikilinks, Embeds, Callouts, Tags) + Metadaten
packages/editor  CodeMirror-6-Erweiterungen (Live-Preview, Autovervollständigung)
packages/api-client  typisierter REST-Client
packages/bases   Bases-Engine wie Obsidian 1.14.4 (Formeln, Ansichten, Schreibaktionen, Karte)
docker/          Dockerfile, docker-compose.yml, Caddyfile
e2e/             Playwright-Tests
scripts/         release.sh, module-pack.ts, module-keygen.ts
dev/             Test-Zugangsdaten für lokale Entwicklung, Icon-Generator
```
