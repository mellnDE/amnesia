# Module

Module erweitern Vault Server um eigene Seiten, ohne dass der Server-Kern geändert werden muss. Ein Modul ist eine Web-Seite (HTML, JS, CSS), die der Admin als ZIP installiert. Sie läuft abgeschottet in einem Frame und spricht nur über das SDK mit der App. Jeder Zugriff geht über den Server und wird dort geprüft. Eingebaut sind Start, Ask AI und Lernen; installierbar sind Module ab 2.36.

Sicherheit und Restrisiken: [security/MODULES.md](security/MODULES.md). Beispiel: [modules/examples/dashboard](../modules/examples/dashboard). Vorlage: [templates/module-template](../templates/module-template).

## Schnellstart

```bash
cp -R templates/module-template ~/mein-modul
```

```bash
npm run module:pack -- ~/mein-modul
```

Danach unter Administration › Module „Modul installieren“ wählen und die ZIP aus `dist/modules/` hochladen. Im Dialog die Rechte bestätigen und festlegen, wer das Modul sieht. Es erscheint dann in der Leiste oben und unter `#/m/<id>`.

## Aufbau eines Moduls

```
mein-modul/
  module.json     Manifest (Pflicht)
  index.html      Einstiegsseite ("frontend")
  main.js         Skripte (auch als ES-Module, .mjs)
  style.css       Styles
  widget.html     Start-Widget (optional, über "widgets")
  backend/
    index.mjs     Backend-Einstieg (optional, über "backend", läuft im module-runner)
  img/…           Bilder (svg, png, jpg, webp, gif), Schriften (woff2), JSON
```

Ausgeliefert werden nur statische Typen (`MODULE_FILE_TYPES`). `backend`-Dateien (und deren Unterordner) sowie `module.sig` werden niemals über HTTP ausgeliefert (404), sondern nur im Container `module-runner` ausgeführt bzw. bei der Installation geprüft. Alles andere packt `module:pack` nicht mit und nennt es: README, Quellen (`.ts`), Source Maps, versteckte Dateien, `node_modules`. Ein Build-Schritt (Bundler) ist erlaubt, gepackt wird sein Ergebnis.

## Manifest (`module.json`, v1)

```jsonc
{
  "id": "mein-modul",          // a–z, 0–9, „-“, 2–40 Zeichen, beginnt mit Buchstaben; Adresse #/m/mein-modul
  "version": "1.0.0",          // SemVer; ein Update mit kleinerer Version ist erlaubt (Hinweis „Downgrade“)
  "apiVersion": 1,             // Host-API v1
  "name": "Mein Modul",        // deutsch; ohne Anführungs- und Steuerzeichen (Absender von Benachrichtigungen)
  "i18n": { "en": { "name": "My module" } },
  "icon": "puzzle",            // lucide-Name aus der festen Auswahl (apps/web/src/modules/icons.ts), sonst Puzzle
  "nav": { "order": 50 },      // Platz in der Leiste (Start 0, Ask AI 10, Lernen 20); fehlt: kein Eintrag
  "routes": ["", "list/:id"],  // eigene Unteradressen (nur Doku, nicht erzwungen)
  "requires": ["ai.use"],      // Rechte, die ein Nutzer zum Sehen braucht (optional)
  "permissions": ["vaults:read", "notes:write", "net:api.example.com"],
  "frontend": "index.html",    // HTML-Datei im Paket
  "backend": "backend/index.mjs", // optional (2.37): .js/.mjs im Modul für den isolierten module-runner
  "widgets": [                 // optional (2.37): max. 6 Start-Widgets
    {
      "id": "quick",
      "title": "Schnellnotiz",
      "i18n": { "en": { "title": "Quick note" } },
      "entry": "widget.html",
      "defaultHeight": 200,
      "minHeight": 140,
      "maxHeight": 360
    }
  ],
  "commands": [                // optional (2.37): max. 20 Befehle (Palette & Spotlight)
    {
      "id": "prompt",
      "title": "Tagesimpuls",
      "action": { "type": "backend", "method": "prompt" }, // oder { "type": "route", "path": "…" }
      "scope": "vault"         // "global" (Palette + Spotlight) oder "vault" (nur Palette)
    }
  ],
  "trusted": true              // optional (2.37): erfordert gültige ed25519-Signatur (module.sig)
}
```

Unbekannte Felder lehnt das Schema ab (`strict`). Für installierte Module ebenfalls abgelehnt: `builtin`, `trusted: true` ohne gültige Signatur eines hinterlegten Schlüssels, unbekannte Rechte, `net:<host>` oder `backend`-Befehle ohne `backend`, Anführungs-/Steuerzeichen in Modulnamen, Widget- oder Befehlstiteln, sowie eingebaute IDs (`home`, `ai`, `learn`). `provides` und `consumes` sind erlaubt, werden für installierte Module aber noch nicht ausgewertet.

## Rechte

| Recht | Gibt | SDK |
|---|---|---|
| `vaults:read` | Namen, Symbole und Kurs-Kennzeichen der (nicht archivierten) Vaults des Nutzers | `vault.vaults.list()` |
| `notes:recent` | Zuletzt geöffnete Notizen: Vault, Pfad, Zeitpunkte, kein Inhalt | `vault.notes.recent(limit)` |
| `notes:read` | Inhalt einer Markdown-Notiz (≤ 512 KB), die der Nutzer lesen darf; nie geschützte Notizen oder versteckte Ordner. **Der Admin wird gewarnt.** | `vault.notes.read(vaultId, path)` |
| `notes:write` | Markdown-Notizen anlegen, überschreiben und anhängen (≤ 512 KB); nie geschützte Notizen oder versteckte Ordner. **Eigene Bestätigung (`confirmWrite`).** | `vault.notes.create/write/append(vaultId, path, text)` |
| `notes:delete` | Markdown-Notizen löschen (Papierkorb über Workspace); nie geschützte Notizen oder versteckte Ordner. **Eigene Bestätigung (`confirmWrite`).** | `vault.notes.delete(vaultId, path)` |
| `net:<host>[:port]` | Ausgehende HTTP(S)-Anfragen des Backends über den Server-Proxy (`ModuleProxy`) an genau diesen öffentlichen Host (kein `localhost`, keine privaten/LAN-IPs, keine Wildcards) | `ctx.fetch(url, init)` im Backend |
| `learn:read` | Lernstand: fällige Karten, XP, Stufe, Serie | `vault.learn.stats()` |
| `notify` | Benachrichtigung „Modul „<Name>“: <Titel>“, ohne Links, 20 je Tag und Nutzer | `vault.notify(title, body)` |
| `storage` | eigener Speicher je Nutzer (immer gegeben) | `vault.storage.*` |
| Backend-Aufruf | Aufruf des eigenen Modul-Backends (sofern `backend` im Manifest) | `vault.backend.call(method, payload)` |

Nur Rechte eintragen, die das Modul braucht: Der Admin sieht sie vor der Installation im Klartext. Ein Update mit **mehr** Rechten schaltet das Modul aus, bis der Admin bestätigt. Mit gleichen oder weniger Rechten läuft es weiter. Jeder Aufruf gilt mit den Rechten des angemeldeten Nutzers: Ein Modul sieht nie mehr als er.

## SDK v1

```html
<script src="/api/v1/module-sdk/v1.js"></script>   <!-- definiert das globale „vault“ -->
<script type="module" src="main.js"></script>
```

```js
const info = await vault.ready();          // { module, lang, scheme, theme, path }
const vaults = await vault.vaults.list();
await vault.storage.set('compact', true);
vault.onRoute((path) => render(path));     // jetzt und bei jedem Wechsel der Unteradresse
vault.onTheme((info) => relabel(info.lang)); // jetzt und bei Theme-, Schema- oder Sprachwechsel
vault.navigate('list/3');                  // ändert #/m/<id>/list/3 (Verlauf, Zurück-Knopf)
```

Typen für den Editor: `templates/module-template/vault.d.ts` (mit `// @ts-check` und `/// <reference path="./vault.d.ts" />`). Fehler sind `Error` mit `code`:
- `module_permission`: Recht fehlt.
- `module_gone`: Modul nicht mehr freigegeben; die App lädt ihre Liste neu.
- `forbidden` (geschützte Notiz), `not_found`, `too_large` (Notiz über 512 KB, Speichergrenze).
- `rate_limited` (Server), `busy` (mehr als 16 offene Aufrufe oder 5 Seitenwechsel je Sekunde), `bad_request`, `unknown_method` (von der App geprüft).

**Theme:** Die App setzt ihre Farben, Schriften, Radien und den Schatten als CSS-Variablen auf `<html>` des Moduls (`--bg`, `--text`, `--accent`, `--font-ui`, `--radius-lg` …; Liste in `MODULE_THEME_TOKENS`), dazu `data-color-scheme` und `lang`. Styles immer mit Rückfallwert schreiben: `var(--accent, #7c6cff)`.

**Unteradresse:** `info.path` und `onRoute` liefern, was hinter `#/m/<id>/` steht. Den Pfad kann jeder in einen Link schreiben: wie eine Eingabe prüfen (die App lässt nur einfache Pfadzeichen durch, mehr nicht).

## Was im Frame nicht geht

Das Modul läuft in `<iframe sandbox="allow-scripts">` mit eigener Sicherheitsrichtlinie:
- **Kein Netz:** `fetch`, XHR, WebSocket und Beacon sind gesperrt. Bilder und Schriften gehen nur aus dem Paket oder als `data:`. Daten kommen nur über das SDK.
- **Kein Inline-Code:** keine `<script>`-Blöcke, keine `<style>`-Blöcke, kein `style="…"`, kein `onclick="…"`. Styles per Klasse; `element.style.setProperty()` aus JS geht.
- **Keine Cookies, kein dauerhafter `localStorage`:** `localStorage` lebt nur bis zum Neuladen. Dauerhaftes gehört in `vault.storage`.
- **SVG-Dateien sind nur Bilder:** Skripte darin laufen nicht.
- **Keine Fenster, Formulare, Unter-Frames und WebRTC;** die App-Adresse lässt sich nur über `vault.navigate` ändern.
- **HTML muss UTF-8 sein** (`<meta charset="utf-8">`).
- **Nutzerdaten nur als Text einsetzen** (`textContent`), nie per `innerHTML`: Namen und Pfade stammen von Nutzern.

`module:pack` warnt bei Inline-Skripten, Inline-Styles, Ereignis-Attributen, fremden Adressen und fehlendem SDK.

## Packen & Signieren

```bash
npm run module:keygen -- --out keys/dev
npm run module:pack -- <ordner> [--out <datei.zip|ordner/>] [--sign keys/dev.priv.pem [--key-id <id>]]
```

`module:keygen` erzeugt ein ed25519-Schlüsselpaar (`<praefix>.priv.pem` mit `0600` und `<praefix>.pub.pem`) inklusive `Key-ID` und SHA-256-Fingerprint. Den öffentlichen Schlüssel hinterlegt der Admin unter Administration › Module › „Schlüssel verwalten“.

Das Pack-Skript (`scripts/module-pack.ts`) prüft dasselbe wie der Server (`moduleManifestSchema`, `moduleManifestProblems`): Einstiegsseite, Backend-Datei, Widget-Dateien, höchstens 500 Dateien, 50 MB entpackt, 20 MB gepackt, keine Symlinks, Dateinamen wie beim Entpacken (keine verbotenen Zeichen, kein Leerzeichen oder Punkt am Ende, keine von Windows reservierten Namen, keine zwei Schreibweisen, die sich nur in Groß-/Kleinschreibung unterscheiden). Mit `--sign` schreibt es die SHA-256-Hashes aller Dateien und die ed25519-Signatur nach `module.sig`. Warnungen gibt es für HTML, SVG und CSS sowie für Verweise auf Dateien, die nicht im Paket sind. Alle Fehler meldet es auf einmal. Das ZIP ist reproduzierbar (sortiert, festes Datum); Standardziel ist `dist/modules/<id>-<version>.zip`.

## Installieren, Update, Entfernen

- **Installieren:** Administration › Module › „Modul installieren“. Danach bestätigt der Admin genau diesen Upload (Revision) und wählt, wer das Modul sieht: alle, Gruppen oder niemand.
- **Update:** dieselbe `id`, höhere (oder niedrigere) `version`. Über „Update hochladen“ oder erneut „Modul installieren“. Die alte Version wird sofort nicht mehr ausgeliefert. Der Frame lädt neu, weil sich die Adresse ändert.
- **Deinstallieren:** Dateien, Freigaben und der Speicher des Moduls sind weg.
- **Daten liegen** unter `DATA_DIR/modules/<id>/` und in der Datenbank. Beides gehört ins Backup.

## Grenzen auf einen Blick

| Was | Grenze |
|---|---|
| Upload | 20 MB, 20 je 10 Minuten |
| Entpackt | 50 MB, 500 Dateien |
| `module.json` | 64 KB |
| HTML-Seite | 2 MB |
| Speicher je Nutzer | 1 MB, 1000 Schlüssel, 256 KB je Wert |
| Nachricht an die App | 320 KB, 16 gleichzeitig offen |
| Host-Aufrufe | 240 je Minute und Methode; `notify` 10 je Minute, 20 je Tag |
| `navigate` | 5 je Sekunde |

## Aufbau im Code (Stand je Paket)

## Stand 2.35 (M1)

| Teil | Ort | Aufgabe |
|---|---|---|
| Manifest-Schema v1 | `packages/shared/src/modules.ts` | `moduleManifestSchema` (Zod, strict), `BUILTIN_MODULES` (Start, Ask AI, Lernen), `ModuleInfo`, `MODULE_API_VERSION = 1` |
| Web-Register | `apps/web/src/modules/registry.ts` | `MODULES`: Symbol, Name, Ziel-Route, `match(route)`, `available(user)` (async, fragt bei Unbekanntem den Server), Hook `useModuleState(user)` (verfügbar, Zähler, Tooltip). Dazu `moduleForRoute`, `moduleById`, `pillEntries` |
| Web-Bildschirme | `apps/web/src/modules/screens.tsx` | Bildschirm je Modul (`moduleScreen`). Ask AI und Lernen werden erst beim ersten Öffnen geladen. Dazu die Weiterleitung von `#/m/<id>` |
| Pille | `components/AppTopbar.tsx` | Einträge aus `MODULES` in Manifest-Reihenfolge. Mobil (≤ 820 px) ab 5 Modulen 3 Einträge plus „Mehr“ |
| Weiche | `App.tsx` | Start, Ask AI und Lernen über `moduleScreen`. Vault, Kurs, Admin, Archiv und Einladung bleiben eigene Seiten |
| Adresse | `lib/router.ts` | `#/m/<id>[/<pfad>]` → Route `{ name: 'module', id, path }`. Ein eingebautes Modul leitet auf seine eigene Adresse weiter |
| Start-/Home-Ziel | `NavTarget` `{ kind: 'module', id }` | `resolveNavTarget` führt zum Modul, falls verfügbar, sonst zum Start |
| Server | `GET /api/v1/modules` (`routes/modules.ts`) | sichtbare Module des Nutzers: `requires` (Rechte), Ask AI nur mit eingerichtetem Modell |

## Stand 2.36 Paket A (M1 abgeschlossen)

| Teil | Ort | Aufgabe |
|---|---|---|
| Verfügbarkeit | `GET /modules`, `modules/store.ts` | Nur der Server entscheidet (Rechte, Modell, Kurse). Web-Store mit letzter Antwort je Nutzer (sessionStorage), 30 s Frische, Neuladen bei Tab-Fokus, KI-Wechsel, Kurs an/aus |
| Slots | `modules/slots.tsx` | `SETTINGS_SLOTS` (Seiten in Einstellungen, Hook je Modul in fester Reihenfolge) und `ADMIN_SLOTS` (Reiter mit eigener Adresse `#/admin/<tab>`); Ask AI füllt beide |
| Startziel | `SettingsDialog` `StartPageSetting` | Optionen aus dem Register, Wert `module:<id>`; `{kind:'ai'|'learn'}` gilt weiter |
| Leiste je Nutzer | `navigation.modulesHidden/modulesOrder`, `arrangeModules`, `moveModule` | Ausblenden (nicht Start, nicht das offene Modul) und Reihenfolge |

Früherer Stand der Restpunkte (2.35, erledigt bis auf Start-Widgets/Befehle): Die Verfügbarkeit steht noch doppelt, einmal im Web-Register und einmal in `GET /modules`. Der Server kennt „Lernen nur mit Kursen“ nicht. Die Einstellungs-UI bietet ein Modul noch nicht als Startziel an. Außerdem fehlen Admin-Reiter, Einstellungs-Abschnitte, Start-Widgets und Befehle. Die Felder dafür (`slots`) stehen schon im Manifest.

## Stand 2.36 Paket B (Host am Server)

| Teil | Ort | Aufgabe |
|---|---|---|
| Datenmodell | `db.ts` Migration | `modules` (Version, Manifest, `file_token`, `enabled`, `pending`, `access`), `module_groups`, `module_grants`, `module_storage` (Schlüssel-Wert je Modul und Nutzer). Löschen eines Moduls löscht alles mit |
| Installation | `services/modules.ts` `install` | Nur ZIP (Magic `PK\x03\x04`), 20 MB hochgeladen, 50 MB entpackt, 500 Dateien, 60 s; ausgelassene Einträge (Links, Kollisionen) brechen ab; ein umschließender Ordner wird abgestreift. Abgelehnt: eingebaute IDs, `trusted`/`builtin`, `backend`, unbekannte Rechte, `frontend` keine HTML-Datei im Paket. Der Name darf keine Anführungs- oder Steuerzeichen enthalten (er kennzeichnet Benachrichtigungen). Je ID nacheinander. Neu: aus, `pending`, für niemanden |
| Update | `place` | Gleiche oder weniger Rechte: läuft weiter, entfallene Freigaben gehen. Mehr Rechte: aus und `pending`, bis der Admin bestätigt. Downgrade erlaubt (`update.downgrade`). Die alte Version wird sofort nicht mehr ausgeliefert, ihr Ordner geht nach 60 s bzw. beim nächsten Start |
| Freigabe | `PATCH /admin/modules/:id` | `confirm` mit `version` (Rechte genau der gesehenen Version bestätigen, sonst 409), `enabled`, `access` (`none`/`all`/`groups`), `groupIds`. Einschalten erst nach Bestätigung. Audit `module.*` |
| Host-API | `POST /modules/:id/host/:method` | `vaults.list`, `notes.recent`, `notes.read`, `learn.stats`, `notify`, `storage.get/set/remove/list`. Zod je Methode (strict), Recht des Moduls **und** Rechte des Nutzers; geschützte Notizen und versteckte Pfade (`.trash`, `.obsidian` …) nie; nur Markdown bis 512 KB. Speicher: 1 MB und höchstens 1000 Schlüssel je Nutzer. Rate-Limit je Nutzer, Modul, Methode (240/min, `notify` 10/min und 20 je Tag) |
| Dateien | `GET /module-files/:id/:token/*` | Ohne Sitzung, nur mit dem Token eines eingeschalteten Moduls; sonst 404. MIME-Liste (ohne WebAssembly), keine versteckten Dateien, kein `module.json`, keine `.map`. HTML/SVG mit `MODULE_FRAME_CSP`, alle mit `Access-Control-Allow-Origin: *` und `Cross-Origin-Resource-Policy: cross-origin` (Spike B0). `frame-ancestors *` (native Apps betten aus anderer Herkunft ein). Kein Inline-JS, keine Inline-Styles; HTML muss UTF-8 sein. HTML `no-store`, Rest `immutable` |
| Shim | `GET /module-sdk/v1/shim.js`, `modules-shim.ts` | Wird in jede HTML-Seite direkt nach dem Doctype eingesetzt: nimmt WebRTC weg, Speicher im Arbeitsspeicher statt werfendem `localStorage`, kein `focus()`-Klau |
| Benachrichtigung | Art `module` | Titel „Modul „{module}“: {title}“, Text ohne Links, Link `#/m/<id>`; je Nutzer abschaltbar |

## Stand 2.36 Paket C (Modulseite und SDK)

| Teil | Ort | Aufgabe |
|---|---|---|
| Register | `modules/registry.ts` (`installedDef`, `allModules`, `useModuleDefs`), `modules/icons.ts` | Installierte Module aus `GET /modules` werden Einträge mit Route `#/m/<id>`; in der Leiste nur mit `nav`. Symbole aus einer festen Auswahl von ~50 lucide-Namen, sonst Puzzle. Eingebaute IDs nie überdeckt |
| Seite | `modules/ModuleFrame.tsx` (`ModulePage`, `ModuleFrame`) | Leiste + `<iframe sandbox="allow-scripts">` mit `api.url('/'+entry)`; neue Version = neue Adresse = Frame lädt neu. Nicht (mehr) sichtbar → Hinweis und Start. In den nativen Apps vorerst Hinweis „nur im Browser“ (App-CSP `frame-src`) |
| Port | `ModuleFrame` + `modules/frame-host.ts` (`FrameHost`) | Nur `vault:ready` vom eigenen Frame (`e.source`, Herkunft `null`) bekommt einen `MessageChannel`-Port; Neuladen ersetzt den alten. Je Nachricht: Größe (320 KB), Schema strict, Methode aus `MODULE_HOST_CALLS` oder `navigate`, höchstens 16 offen. `navigate` nur einfache Unterpfade, 5 je Sekunde |
| Theme | `themeTokens`, `MODULE_THEME_TOKENS` | Farben, Schriften, Radien, Schatten der App als CSS-Variablen im Frame; Aktualisierung bei jeder Änderung an `<html>` und bei Sprache/Unterpfad |
| SDK | `GET /module-sdk/v1.js` (`apps/server/src/module-sdk.ts`) | `vault.ready()`, `vault.call()`, `vaults.list()`, `notes.recent/read()`, `learn.stats()`, `notify()`, `storage.get/set/remove/list()`, `navigate()`, `onTheme()`, `onRoute()` |

Ein Modul einbinden:

```html
<!doctype html>
<link rel="stylesheet" href="style.css">
<script src="/api/v1/module-sdk/v1.js"></script>
<script type="module" src="main.js"></script>
<!-- main.js: const info = await vault.ready(); const vaults = await vault.vaults.list(); -->
```

`info.path` (Unteradresse) kommt aus der Adresszeile: Module prüfen ihn wie jede Eingabe.

## Stand 2.36 Paket D (Administration › Module)

`screens/AdminModules.tsx`, Reiter „Module“ nach „Ask AI“, Adresse `#/admin/module[/<id>]` (Liste links, Einzelheiten rechts).

- **Installieren:** ZIP wählen → der Server installiert es aus und für niemanden → Dialog mit den Rechten (Warnung bei „Notizen lesen“) und „Wer sieht es danach“ → „Installieren“ bestätigt genau diese Version; „Abbrechen“ entfernt es wieder. Esc lässt es aus; „Rechte prüfen“ fragt dann erneut nach der Freigabe.
- **Update:** gleiche oder weniger Rechte → läuft weiter (Hinweis nennt entfallene Rechte, Downgrade); mehr Rechte → aus, Dialog mit `+`/`=`/`−`: „Später“, „Nur bestätigen“, „Bestätigen und einschalten“. Hat inzwischen jemand anderes eine Version hochgeladen (409), lädt die Liste neu.
- **Einzelheiten:** Ein/Aus (erst nach Bestätigung), Freigabe Alle/Gruppen/Niemand mit Gruppen-Chips, Rechte mit Zustand, „Update hochladen“, „Deinstallieren“ (mit Rückfrage; Dateien und Daten weg).
- Eingebaute Module (Ask AI, Lernen) stehen in der Liste mit kurzer Erklärung.

## Stand 2.36 Paket E (Beispiel, Vorlage, Packen)

| Teil | Ort | Aufgabe |
|---|---|---|
| Packen | `scripts/module-pack.ts`, `npm run module:pack` | Prüft wie der Server, warnt bei dem, was der Frame sperrt, baut ein reproduzierbares ZIP |
| Gemeinsame Regeln | `MODULE_FILE_TYPES`, `moduleManifestProblems` (shared) | Eine Liste der Dateitypen und eine Manifest-Prüfung für Server und Packer |
| Beispiel | `modules/examples/dashboard/` | Vaults, zuletzt geöffnet, Lernstand; Unteradresse `vault/<id>`, „Kompakt“ im Speicher, de/en, Theme-Variablen |
| Vorlage | `templates/module-template/` | Minimal: `module.json`, `index.html`, `main.js`, `style.css`, `vault.d.ts`, README |

## Stand 2.37 (Backends, Schreibrechte, Signaturen, Widgets & Befehle)

| Teil | Ort | Aufgabe |
|---|---|---|
| Runner-Container | `docker/module-runner/Dockerfile`, `runner.mjs`, `services/module-runner.ts` | Führt `manifest.backend` isoliert ohne Netz (`network_mode: none`, Slot-UID, `read_only`, `ulimit`, Timeout 15 s, max. 1 MB Ergebnis) über `MODULE_RUNNER_SOCKET` aus; `evict()` bei Update/Deaktivierung/Entzug |
| Netz-Proxy | `services/module-proxy.ts`, `parseNetPermission` (shared) | Unix-Socket (`MODULE_PROXY_SOCKET`), kurzlebige Tokens (10 Anfragen), strikte Host-Allowlist (`net:<host>`), SSRF-Schutz (`isPrivateAddress`, DNS-Prüfung, manuelle Redirects, Origin-Header-Strip) |
| Schreibrechte | `routes/modules.ts` `prepareNoteWrite`, `module-sdk.ts` | `notes:write` / `notes:delete` (`notes.create/write/append/delete`), eigene `confirmWrite`-Bestätigung, CRDT über `Workspace`, max. 512 KB, geschützte Notizen & versteckte Pfade immer gesperrt, Audit |
| Signaturen & „Vertraut“ | `services/module-signing.ts`, `scripts/module-keygen.ts`, `module-pack.ts --sign` | ed25519-Signatur (`module.sig`, 1:1-Dateihashes), `/admin/modules/keys`, doppelte Schranke (Signatur + Admin-`confirmTrust` je Revision), Entzug von Schlüssel/Vertrauen deaktiviert betroffene Module |
| Start-Widgets & Befehle | `Widgets.tsx`, `WidgetSettings.tsx`, `commands.ts`, `SpotlightSearch.tsx`, `registry.ts` | `widget.type === 'module'` im Sandbox-Frame mit Höhenbegrenzung; Befehle mit `<Modul>: <Befehl>`-Präfix, Anti-Spoofing-Filter im Manifest, Beispiel `modules/examples/note-helper` |

## Geplant (nach 2.37)

- **Notiz-Menü-Slot** (`noteMenu`) für installierte Module.
- **Ask AI und Lernen** als Modul-Abhängigkeiten hinter `ai@1` und `learn@1`.
