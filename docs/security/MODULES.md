# Bedrohungsmodell: installierbare Module (ab 2.36)

Module sind fremder Code, den ein Admin als ZIP installiert (Administration › Module). Dieses Dokument beschreibt, wem wir dabei was zutrauen, welche Grenzen gelten, wo sie im Code stehen und was als Restrisiko bleibt. Aufbau und Entwickler-Anleitung: [../MODULES.md](../MODULES.md). Eigene Sicherheitsprüfung 2.36: S-234 bis S-237 in [FINDINGS.md](FINDINGS.md), Tests `apps/server/test/security-modules-2360.test.ts` und `apps/server/test/security-modules-2370.test.ts`.

## Grundannahmen

- **Das Modul ist feindlich.** Ein Modul kann von Anfang an böswillig sein oder es durch ein Update werden. Es darf nie mehr sehen und schreiben als der angemeldete Nutzer **und** die Rechte, die der Admin dem Modul bestätigt hat (Schnittmenge, nie Vereinigung).
- **Der Admin ist vertrauenswürdig, aber nicht allwissend.** Er entscheidet über Installation, Rechte, Schreib-/Löschzugriffe, Netz-Hosts (`net:<host>`) und Freigabe, liest aber den Code nicht. Die Oberfläche muss ihm die Folgen klar sagen (Rechte im Klartext, Warnung bei `notes:read`, `notes:write`, `notes:delete` und `net:<host>`, Unterschiede beim Update).
- **Nutzer, die ein Modul sehen, vertrauen ihm nicht automatisch.** Ein Modul kann sie nicht stellvertretend für sich handeln lassen: Schreib- und Löschaufrufe (`notes:write`, `notes:delete`) erfordern ab 2.37 eine eigene Admin-Bestätigung (`confirmWrite`), treffen nur Markdown-Notizen des Nutzers bis 512 KB und lassen passwortgeschützte Notizen sowie versteckte Ordner unangetastet.
- **„Vertraut“ gibt es ab 2.37 nur mit ed25519-Signatur und Admin-Bestätigung.** Ein `trusted: true`-Flag im Manifest ohne gültige Signatur eines vom Admin hinterlegten Schlüssels wird abgelehnt. Auch signierte Module laufen weiterhin im Sandbox-Frame bzw. im netzlosen `module-runner`-Container.

## Grenzen und wo sie stehen

| Grenze | Umsetzung | Code / Test |
|---|---|---|
| Kein Code am Server | `backend` wird abgelehnt; der Server entpackt, prüft und liefert nur statische Dateien aus | `services/modules.ts` `readManifest`, `moduleManifestProblems` (shared) |
| Installation | Nur ZIP (Magic-Bytes), 20 MB gepackt, 50 MB entpackt, 500 Dateien, 60 s; Links, kollidierende oder ausgelassene Einträge brechen ab (Grundsatz 6b); nur Admins | `install`, `modules-install-2360.test.ts` |
| Rechte | Katalog v1 (`MODULE_PERMISSIONS`), unbekannte Rechte lehnen die Installation ab. Neu installiert: aus und für niemanden. Update mit mehr Rechten: aus, bis der Admin genau diesen Upload bestätigt (`revision`, je Upload neu, auch bei gleicher Versionsnummer; 409 sonst, S-237) | `place`, `confirm`, `modules-install-2360.test.ts` |
| Host-API | Je Aufruf: Zod strict, Recht des Moduls, Rechte des Nutzers (`vaultAccessFor`), Sichtbarkeit des Moduls (sonst 404 `module_gone`) | `routes/modules.ts` `host`, `modules-host-2360.test.ts` |
| Notizen lesen | Nur Markdown bis 512 KB, nie versteckte Pfade (`.trash`, `.obsidian`, `.vault` …), nie geschützte Notizen – auch nicht, wenn sie in der Sitzung entsperrt sind | `host` `notes.read`, Tests B-01 |
| Frame | `<iframe sandbox="allow-scripts">` ohne `allow-same-origin`, `allow-forms`, `allow-popups`, `allow-top-navigation`: opaker Origin, keine Cookies, kein Speicher der App, kein Fenster, keine Navigation der App | `ModuleFrame.tsx`, E2E `pack2360-modules` |
| CSP der Modulseite | `MODULE_FRAME_CSP`: `default-src 'none'`, Skripte/Styles nur eigene Dateien (kein Inline), `connect-src 'none'` (kein `fetch`, WebSocket, EventSource), `frame-src 'none'`, `form-action 'none'`, `base-uri 'none'`, `sandbox allow-scripts` auch als Header | `routes/modules.ts`, `modules-files-2360.test.ts` |
| Dateien | Nur mit dem geheimen Token eines eingeschalteten Moduls, feste MIME-Liste (`MODULE_FILE_TYPES`, kein WebAssembly), kein `module.json`, keine versteckten Dateien, keine Source Maps (Namen ohne Rücksicht auf Groß-/Kleinschreibung); `nosniff`, `X-DNS-Prefetch-Control: off`. HTML-Seiten höchstens 2 MB (sonst 413, S-234). SVGs mit eigener Richtlinie `MODULE_SVG_CSP` ohne Skripte (S-236) | `routes/modules.ts`, `modules-files-2360.test.ts` |
| Shim | Vor jedem Skript des Moduls (nach dem Doctype; davor nur Leerraum und Kommentare nach den Regeln des HTML-Tokenizers, linear gesucht – sonst ganz vorn, S-234/S-235): nimmt WebRTC weg (`RTCPeerConnection` u. a.), ersetzt `localStorage` durch Speicher im Arbeitsspeicher, `focus()` ohne Wirkung | `modules-shim.ts`, `module-sdk-2360.test.ts`, E2E |
| Port | Nur `vault:ready` vom eigenen Frame (`e.source`, Herkunft `null`) bekommt einen `MessageChannel`-Port; die Modul-ID kommt nie aus einer Nachricht. Je Nachricht 320 KB, Schema strict, bekannte Methode, höchstens 16 offen; höchstens 20 Begrüßungen je Frame | `frame-host.ts`, `module-frame-2360.test.ts` |
| Navigation | `navigate` nur einfache Unterpfade des eigenen Moduls (`modulePathSchema`), gleicher Pfad nichts, höchstens 5 je Sekunde. Der Pfad aus der Adresszeile geht nur geprüft an das Modul (`safeModulePath`) | `frame-host.ts`, Tests C-06/C-09 |
| Benachrichtigungen | Art `module`, Titel immer „Modul „<Name>“: …“; Name ohne Anführungs- und Steuerzeichen; keine Links; 10 je Minute, 20 je Tag und Nutzer; je Nutzer abschaltbar | `host` `notify`, Tests B-03/B-12 |
| Speicher | Eigener Schlüssel-Wert-Speicher je Modul und Nutzer, 1 MB und 1000 Schlüssel, 256 KB je Wert | `storageSet`, Test B-06 |
| Last | Rate-Limit 240 Aufrufe je Minute, Nutzer, Modul und Methode; Upload 20 je 10 Minuten | `routes/modules.ts` |
| Nachvollziehbarkeit | Audit `module.install`, `.update`, `.grant`, `.access`, `.enable`, `.disable`, `.uninstall` | `audit-labels`-Test |

## Angriffe und Antworten

### Bösartiges Modul liest mehr, als es darf
- **Fremde Vaults oder Notizen:** Jeder Host-Aufruf läuft mit den Rechten des angemeldeten Nutzers. Ein Modul mit `notes:read` liest nur, was der Nutzer selbst lesen dürfte. Tests: fremder Vault 403/404, geschützte Notiz 403, `.trash` 404.
- **Rechte ohne Bestätigung:** Ein Recht, das nicht bestätigt ist, ergibt 403 `module_permission`. Ein Update kann keine Rechte „mitnehmen“: Neue Rechte schalten das Modul aus, bis der Admin genau diese Version bestätigt.
- **Andere Module oder die App:** Opaker Origin, eigene Adresse mit Token, keine Cookies. Die Modul-ID eines Aufrufs legt die App fest, nicht das Modul.

### Rechte-Ausweitung über die App
- **Navigation der App:** `allow-top-navigation` fehlt; `navigate` ändert nur `#/m/<id>/<pfad>` mit einfachen Pfadzeichen.
- **Klick-Täuschung:** Das Modul sitzt unter der Leiste der App, die immer sichtbar bleibt. Benachrichtigungen tragen den Modulnamen als Absender; der Name kann keinen anderen Absender vortäuschen.
- **Eingaben aus dem Link:** Wer einem Nutzer einen Link `#/m/<id>/<pfad>` schickt, bestimmt `info.path`. Die App gibt nur einfache Pfade weiter; das Modul muss ihn trotzdem wie jede Eingabe prüfen (Anleitung).

### Datenabfluss
- **Netz:** `connect-src 'none'` sperrt `fetch`, XHR, WebSocket, EventSource und `sendBeacon`. Bilder und Schriften nur aus eigenen Dateien bzw. `data:` (Bilder auch `blob:`), Medien nur `data:`/`blob:` (das Paket kann keine Mediendateien ausliefern). WebRTC nimmt der Shim weg; eine CSP-Regel dafür gibt es in Browsern noch nicht.
- **Navigation des eigenen Frames (C-02, Restrisiko):** Ein Modul kann `location.href` setzen. Ob der neue Inhalt geladen wird, entscheidet `frame-src` der **App-Seite** (`'self' blob: https://www.youtube-nocookie.com`), denn `navigate-to` gibt es in Browsern nicht. Fremde Adressen sind damit gesperrt (E2E prüft Chrome). Erlaubt bleiben:
  - Adressen des eigenen Servers: Das Modul verliert dabei seine Seite und kann die Antwort nicht lesen; Cookies gehen wegen `SameSite=Strict` und opakem Ursprung nicht mit.
  - `youtube-nocookie.com`: Daten könnten in der Adresse an Google gehen. Ein Angreifer sieht sie dort nicht direkt; trotzdem ist das ein Kanal nach außen.
  - `blob:`-Adressen, die das Modul selbst erzeugt: Das neue Dokument erbt Sandbox und CSP der Modulseite (`connect-src 'none'`), nur der Shim läuft dort nicht. Neue Abflusswege entstehen dadurch nicht über die oben genannten hinaus; WebRTC ohne Shim ist der Grund, warum R-M2 bleibt.

  Voraussetzung für „fremde Adressen gesperrt“: Der eigene Server hat keine Weiterleitung oder Proxy mit frei wählbarem Ziel ohne Anmeldung. Geprüft 2.36: keine `redirect`/`Location`-Antworten außer der Test-Route unter `/_test` (nur mit `AI_MOCK=1`). Wer so etwas einbaut, muss C-02 neu bewerten.

  Wer `frame-src` der App erweitert, öffnet Modulen einen Abflussweg. Das gilt auch für die nativen Apps (C-01).
- **DNS:** `X-DNS-Prefetch-Control: off` und `default-src 'none'`; ganz ausschließen lässt sich eine DNS-Anfrage in allen Browsern nicht.
- **Über Nutzer:** Ein Modul kann Nutzer bitten, etwas abzutippen oder einen Link zu öffnen (angezeigter Text). Dagegen hilft nur die Auswahl durch den Admin. Deshalb warnt der Freigabe-Dialog bei `notes:read`: Gelesenes kann trotz Abschottung nach außen gelangen.

### Ausbruch aus dem Frame
- **Sandbox-Flags:** Ohne `allow-same-origin` kann ein Skript die Sandbox nicht selbst aufheben. Die App setzt keine weiteren Flags.
- **Neue Realms:** Ein `iframe` ohne `src` bekommt sein erstes `about:blank` ohne Navigation; `frame-src 'none'` hält das nicht auf. In der Sandbox ist es aber ein fremder (opaker) Ursprung: Der Zugriff auf `window[0]`/`contentWindow` wird blockiert (E2E `pack2360-modules`, Chrome). Andere Ziele laden nicht (`frame-src 'none'`); Fenster verbietet die fehlende `allow-popups`. Worker aus eigenen Dateien sind möglich (`script-src 'self'`); dort gilt die CSP der Seite, ohne Shim (R-M2).
- **Nachrichten an die App:** Nur die erste Begrüßung bekommt einen Port; alles Weitere läuft über ihn und durch `FrameHost`. Unbekannte Methoden, Prototyp-Schlüssel und zu große oder zyklische Nachrichten werden abgelehnt.

### DoS
- **Server:** Rate-Limits je Methode, Speichergrenzen und Größengrenzen beim Upload und Entpacken (Zeitlimit).
- **App:** höchstens 16 offene Aufrufe je Frame, Navigation 5 je Sekunde, 20 Begrüßungen. Ein Modul kann seinen eigenen Frame auslasten (Endlosschleife). Das betrifft in Chrome je nach Prozessaufteilung auch die App; der Nutzer verlässt die Seite über die Leiste.
- **Benachrichtigungen:** 20 je Tag und Nutzer, abschaltbar.

### Native Apps (C-01)
Die Tauri-CSP der Apps erlaubt keine Frames vom Server. Die Modulseite zeigt dort „nur im Browser“. Eine breite `frame-src`-Freigabe würde C-02 schwächen. Eine eigene Lösung folgt später, etwa eine eigene Herkunft für Module oder ein eigenes Webview.

## Restrisiken (bewusst getragen)

| ID | Risiko | Warum getragen | Gegenmaßnahme |
|---|---|---|---|
| C-02 | Abfluss per Navigation zu Zielen in `frame-src` der App (eigener Server, `blob:`, `youtube-nocookie.com`) | Kein `navigate-to` in Browsern; YouTube-Einbettung ist eine Funktion der App | `frame-src` nicht erweitern; Test im E2E; Admin-Warnung bei `notes:read` |
| R-M1 | Ein Modul mit `notes:read` kann Gelesenes über Nutzer (Text, abgetippte Links) oder C-02 hinausbringen | Ohne Netzsperre auf Ebene des Betriebssystems nicht ganz zu schließen | Warnung im Dialog, Recht nur bewusst geben, Audit |
| R-M2 | DNS-Vorabfragen, WebRTC in einem `blob:`-Dokument oder Worker ohne Shim, künftige Browser-Funktionen außerhalb der CSP | Browser-abhängig. Die CSP-Direktive `webrtc 'block'` kennt Chrome nicht (geprüft 2.36: Konsolenfehler bei jedem Laden), deshalb nicht gesetzt. Der Shim ist eine Hürde, keine Grenze | `X-DNS-Prefetch-Control: off`, Shim, CSP mit `default-src 'none'` |
| R-M3 | Last im eigenen Frame bremst die App | Gleicher Renderer-Prozess je nach Browser | Leiste bleibt bedienbar; Modul ausschalten |
| R-M4 | Tageslimit für Benachrichtigungen zählt vorhandene Zeilen: Löscht der Nutzer seine Hinweise, kann das Modul erneut senden | Höchstens 10 je Minute; der Nutzer kann die Art abschalten | Abschaltbar je Nutzer |
| C-01 | Module in den nativen Apps nicht nutzbar | Sicherheit vor Bequemlichkeit | Hinweis „nur im Browser“ |

## Prüfen

```bash
npx vitest run apps/server/test/security-modules-2360.test.ts apps/server/test/security-modules-2370.test.ts apps/server/test/modules-install-2360.test.ts apps/server/test/modules-host-2360.test.ts apps/server/test/modules-files-2360.test.ts apps/server/test/module-sdk-2360.test.ts apps/server/test/module-pack-2360.test.ts apps/server/test/modules-backend-2370.test.ts apps/server/test/modules-trust-2370.test.ts apps/server/test/modules-write-2370.test.ts apps/web/test/module-frame-2360.test.ts apps/web/test/module-widgets-commands-2370.test.ts
```

```bash
npx playwright test e2e/pack2360-modules.spec.ts e2e/pack2360-module-admin.spec.ts e2e/pack2360-dashboard.spec.ts e2e/pack2370-modules.spec.ts
```

Bei Änderungen an `MODULE_FRAME_CSP`, den Sandbox-Flags, `frame-src` der App, dem Shim, `MODULE_HOST_CALLS`, `ModuleProxy`, `docker/module-runner/runner.mjs` oder `module-signing.ts` dieses Dokument und die Tests mitziehen. Neue Befunde bekommen eine S-ID in [FINDINGS.md](FINDINGS.md), sobald ein Test sie bestätigt.

## Ab 2.37: Backends, Schreibrechte, Signaturen, Widgets & Befehle

### Modul-Backends im eigenen Container & interner Netz-Proxy (`net:<host>`, SSRF, C-02)
- **Container-Isolierung:** Modul-Backends (`manifest.backend`, `.js`/`.mjs`) laufen niemals im Server-Prozess, sondern im eigenen Container `module-runner` (`docker/module-runner/Dockerfile`, `runner.mjs`) mit `network_mode: none`, `read_only: true`, `no-new-privileges: true`, `cap_drop: ALL` (nur `CHOWN`, `SETUID`, `SETGID` für den Slot-Start) sowie Speicher-, PID- und CPU-Limits (`512m`, `128`, `1.0`).
- **Prozess- & Dateisystem-Isolation je Aufruf:** Jeder Aufruf erhält eine frische Slot-UID (`21001–21004`), einen privaten Arbeitsordner (`0700`), schreibgeschützte Moduldateien (`0555`/`0444`), bereinigte Umgebung (`PATH`, `HOME`, `TMPDIR`, `LANG`, `TZ` – keine Server-Secrets), `ulimit`-Grenzen, einen 256-MB-Heap, 15 s Standardtimeout (max. 30 s) und 1 MB Ergebnislimit. `runner.mjs` lehnt Symlinks sowie Pfadtraversierungen (`..`, `\`, `\0`) ab und beendet Prozessbaum sowie `/tmp`/`/dev/shm`-Reste der Slot-UID beim Aufräumen; Update, Deaktivierung, Entzug oder Deinstallation rufen `evict(moduleId)` auf.
- **Interner Netz-Proxy (`ModuleProxy`, Unix-Socket):** Da der Runner-Container `network_mode: none` nutzt, erreichen Backends das Netz ausschließlich über `ctx.fetch` → `ModuleProxy` auf einem Unix-Domain-Socket (`MODULE_PROXY_SOCKET`, niemals TCP; C-02 bleibt unberührt, weil die App-CSP und der Browser-Frame kein Netz erhalten). `globalThis.fetch` wird zusätzlich im Bootstrapper gesperrt.
- **Proxy-Grenzen & SSRF-Schutz:**
  - Pro `backend.call`-Aufruf vergibt der Server ein kurzlebiges Bearer-Token (max. 10 Requests, TTL = Timeout + 5 s, Widerruf im `finally`-Block).
  - Erlaubte Hosts stammen ausschließlich aus bestätigten `net:<host>[:port]`-Grants; `parseNetPermission` verwirft Wildcards (`*`), Pfade, Zugangsdaten, `localhost`, `.local`/`.internal`/`.localhost`/`.arpa`, einlabelige Namen und IP-Literale (einschließlich numerischer/hexadezimaler TLD-Formen).
  - `ModuleProxy` prüft Ziel-IPs und **jede DNS-Antwort** (`checkedLookup` mit `all: true`) gegen `isPrivateAddress` (IPv4/IPv6 privat, Loopback, Link-Local/Cloud-Metadaten `169.254.169.254`, IPv4-mapped `::ffff:…`), folgt Redirects manuell (max. 3 Hops) mit vollständiger Re-Validierung und entfernt `Authorization`/`Cookie` bei Origin-Wechsel (`nextUrl.origin !== u.origin`). Request-Body max. 512 KB, Response-Body max. 2 MB (komprimiert und dekomprimiert), Header-Sanitierung gegen CRLF/Hop-by-Hop-Header.
- **Auslieferungsschutz:** `/api/v1/module-files/:id/:token/*` verweigert `module.sig` (case-insensitiv) sowie die Backend-Datei und den gesamten Backend-Ordner (ebenfalls case-insensitiv, 404).

### Schreibrechte (`notes:write`, `notes:delete`, eigene Bestätigung, Schutz passwortgeschützter Notizen)
- **Explizite Bestätigung (`confirmWrite`):** Werden `notes:write` oder `notes:delete` neu angefordert (bei Erstinstallation oder Update), muss der Admin im Freigabe-Dialog ein zusätzliches Kontrollkästchen setzen (`confirmWrite: true`); der Server erzwingt dies in `ModuleService.patch` zusätzlich an `revision` gebunden.
- **Grenzen je Aufruf (`prepareNoteWrite`, `routes/modules.ts`):**
  - Schnittmenge aus Modul-Grant (`notes:write` bzw. `notes:delete`) und `vaultAccessFor(…, 'vault.write')` (Leser/Viewer → 403, Nicht-Mitglieder → 404, gesperrtes Archiv → 423).
  - Nur Markdown-Dateien (`isMarkdown`), keine versteckten/System-Ordner (`.vault/`, `.obsidian/`, `.trash/`, 404).
  - Passwortgeschützte Notizen (`protections.lockChecker(vaultId, null, 'write')` **und** `'read'`) sind für Module **immer** gesperrt (403) – auch wenn der Nutzer die Notiz in seiner aktuellen Sitzung entsperrt hat (`sessionId = null`).
  - Hartes 512-KB-UTF-8-Limit (`MODULE_LIMITS.noteBytes`), auch beim kombinierten Ergebnis von `notes.append` (413).
  - Alle Mutationen laufen über den CRDT-`Workspace` (`createEntry`, `setText`, `deleteEntry`) und werden ohne Notizinhalt im Audit-Log protokolliert (`module.note.write`, `module.note.delete`), Rate-Limit 60/min je Nutzer, Modul und Methode.

### „Vertraut“ nur mit ed25519-Signatur (Grundsatz 5a, doppelte Schranke, Schlüsselentzug)
- **Keine Selbst-Erklärung (Grundsatz 5a):** `trusted: true` im Manifest ohne gültige `module.sig` eines im Server hinterlegten ed25519-Schlüssels lehnt die Installation sofort ab (400).
- **1:1-Prüfung (`module-signing.ts`):** `verifyModuleDirectory` lehnt Symlinks ab, prüft kanonische JSON-Nutzlast `{ version: 1, algorithm: 'ed25519', keyId, files }` gegen die Signatur und erzwingt exakte 1:1-Übereinstimmung der SHA-256-Hashes aller Dateien im entpackten Paket (ausgenommen `module.sig`) – manipulierte Dateien oder zusätzliche unsignierte Dateien schlagen fehl.
- **Doppelte Schranke:** Selbst bei gültiger Signatur startet ein neu installiertes Modul mit `trusted = false` und `pending = 1`. Erst ein Admin setzt `trusted: true` explizit mit `confirm: true`, `confirmTrust: true` und aktueller `revision` (409 bei zwischenzeitlichem Upload), wobei der Server die Signatur auf Platte erneut prüft.
- **Update & Schlüsselentzug:** Ein Update mit **demselben** Signaturschlüssel und `trusted: true` behält `trusted` bei; ein anderer Schlüssel oder fehlendes `trusted` bricht das Vertrauen (`trusted = 0, pending = 1, enabled = 0`). Wird ein Schlüssel unter `/admin/modules/keys/:keyId` gelöscht, entzieht der Server allen damit signierten Modulen in einer Transaktion `trusted = 0`, setzt `pending = 1` und `enabled = 0`, beendet laufende Backends (`onEvict`) und protokolliert `module.key.remove`.

### Start-Widgets & Befehle (Frame-Abschottung, Spoofing-Schutz, C-01)
- **Widgets (`widgets[]`):** Jedes Modul-Widget auf der Startseite oder in einem Space läuft im identischen `<iframe sandbox="allow-scripts">` (`ModuleFrame` mit `mode="widget"`, ohne `navigate`-Recht). Die Höhe wird auf `[minHeight, maxHeight]` des Manifests geklemmt (`clampModuleWidgetHeight`). Ist das Modul deaktiviert, gesperrt oder deinstalliert, verschwindet der Frame sofort und zeigt einen Platzhalter.
- **Befehle (`commands[]`) & Spoofing-Schutz:** Befehle erscheinen in Befehlspalette (`commands.ts`) und globaler Suche (`SpotlightSearch.tsx`, dort nur `scope: 'global'`) immer mit dem Präfix `<Modulname>: <Befehlstitel>`. `moduleManifestProblems` lehnt Anführungs- und Steuerzeichen (`ANTI_SPOOF_RE`) in Modulnamen, Widget- und Befehlstiteln (inkl. `i18n`) ab. Routen-Befehle werden durch `safeModulePath` bereinigt; Backend-Befehle erfordern `manifest.backend` und laufen über `backend.call`.
- **C-01 & C-02 unverändert:** `frame-src` der App und `tauri.conf.json` werden **nicht** erweitert; in den nativen Apps zeigen Modulseiten und Modul-Widgets weiterhin den Hinweis „nur im Browser“.
