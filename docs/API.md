# REST-API (Übersicht)

- Basis: `/api/v1`. WebSockets an der Wurzel (nicht unter `/api/v1`): `/sync` (Hocuspocus, Echtzeit) und seit 2.18 `/live` (Live-Modus). Statische Web-UI: `/`.
- Auth: Session-Cookie (Web) oder `Authorization: Bearer` (Apps).
- Schreibende Requests mit Cookie brauchen den Header `X-Requested-With: vault` (CSRF).
- Fehlermeldungen sind deutsch (siehe `apps/server/src/errors.ts`); der Client übersetzt sie.
- **Seit 2.11.1 (Sicherheit, siehe [security/FINDINGS.md](security/FINDINGS.md)):**
  - Ohne Anmeldung: Schreib-Requests mit `application/octet-stream` oder über 64 KB → 401 (vor dem Parsen).
  - Dateirouten (`/content`, `/raw`, `/files`, `/properties`) lehnen versteckte Pfade (`.vault`, `.obsidian`, `.trash` …) mit 400 ab; diese sind nur über die Konfigurationsrouten erreichbar.
  - `/vaults/import` nimmt nur ZIP, 7z und RAR an (TAR vorübergehend aus, S-36).
  - `/sync`: Upgrade von fremdem `Origin` verliert das Cookie (Bearer-Token gehen weiter).
  - Logout, Sitzungs-Widerruf, Passwortwechsel und Ablauf trennen offene WebSocket-Verbindungen (Code 4401); Download-Tickets gelten nur, solange die Sitzung besteht.
- Routen-Dateien: `apps/server/src/routes/*.ts`, dazu `app.ts` (health, downloads).

> Pflege: Neue Routen hier eintragen. Diese Liste lässt sich regenerieren mit
> `grep -rhozE "\.(get|post|put|patch|delete)(<[^>]*>)?\(\s*['\`][^'\`]+" apps/server/src/routes | tr '\0' '\n'` (`-z` findet auch Routen, deren Pfad in der nächsten Zeile steht).

## System & Auth (`auth.ts`, `app.ts`)
| Methode | Pfad | Zweck |
|---|---|---|
| GET | `/health` | Healthcheck |
| GET | `/info` | Version, Servername, Setup nötig, `aiEnabled`, `accent` (Serverfarbe, 2.7), `galaxyView` (`full` bzw. `zoom`, 2.8), `galaxyShape` und `galaxyLowPerf` (2.10), **2.34:** `defaultAppTheme` und `defaultNatureShape` (Pre-Login & Server-Theme) usw. |
| POST | `/setup` | Einrichtungsassistent (erster Admin) |
| POST | `/auth/login`, `/auth/logout` | Anmelden und Abmelden (Rate-Limit `LOGIN_RATE_LIMIT` je IP+Name; ab 2.24 zusätzlich `LOGIN_IP_FAILURE_LIMIT` Fehlversuche je IP, argon2-Tor → 429) |
| GET, PATCH | `/auth/me` | eigenes Konto |
| GET | `/auth/me/access` | 2.25: eigene Rechte mit Herkunft (`EffectiveAccessDTO`: Gruppen, je Recht persönlich/über Gruppen, Kontingent mit Quelle, Werkzeug-Familien, Modelle) – Konto-Dialog. `/auth/me` liefert in `user.capabilities` die **wirksamen** Rechte (persönlich ∪ Gruppen), in `personalCapabilities` die eigenen |
| GET, PATCH | `/auth/me/settings` | persönliche Einstellungen (`user-settings.ts`, ab 2.34 mit `ownTheme` zur Unterscheidung von Server-Standard und expliziter Wahl; der entfernte Schlüssel `appearance.alwaysGalaxyAnimations` wird von alten Clients und Profil-Exporten noch angenommen und verworfen) |
| PUT, DELETE | `/auth/me/avatar` | Profilbild |
| PUT | `/auth/me/archive-lock` | PIN bzw. Passwort fürs Archiv |
| GET | `/auth/me/recent` | zuletzt geöffnet bzw. bearbeitet (Widgets); seit 2.30 mit `vaultCourse: true`, wenn der Vault ein Kurs ist (die Notiz öffnet als Lektion) |
| POST | `/auth/password` | Passwort ändern (ab 2.24: 10/10 min je Nutzer, Fehlversuche im gemeinsamen Re-Auth-Budget mit dem Archiv → 429) |
| GET, DELETE | `/auth/sessions[/:id]` | Sitzungen |
| GET | `/users`, `/users/:userId/avatar` | Benutzerliste für Einladungen, Avatare |
| GET | `/branding/icon` | Server-Icon (öffentlich) |
| POST | `/downloads` | Download-Ticket (60 s, für native Apps) |
| GET, POST | `/invites/:token`, `/invites/:token/accept` | Einladungslink und Registrierung |

## Module (2.35 M1, 2.36 B, 2.37, `modules.ts`)

| Methode | Pfad | Zweck |
|---|---|---|
| GET | `/modules` | Sichtbare Module des Nutzers: `{ apiVersion: 1, modules: ModuleInfo[] }` mit `{ id, version, name, icon, builtin, order, widgets?, commands?, hasBackend?, trusted? }`. Ein Modul mit `requires` erscheint nur, wenn der Nutzer alle diese Rechte hat. Ask AI erscheint nur mit eingerichtetem Modell, Lernen (2.36) nur mit einem Kurs, den der Nutzer öffnen kann (`courseVaultsOf`, gleiche Sicht wie `GET /courses`). Die eine Quelle für die Sichtbarkeit; die Web-App rät nicht mehr selbst. Schema: `packages/shared/src/modules.ts`, Anleitung: [MODULES.md](MODULES.md) |
| GET | `/admin/modules` | **2.36 B / 2.37:** `{ modules: ModuleAdminDTO[], runner: ModuleRunnerStatus }` (inkl. `signedBy`, `signatureKeyName`, `signatureValid`, `trusted`, `trustedRequested`, `hasBackend`, `netGranted`, `netRequested`, `revision`, sowie Status des `module-runner`). Nur Admins |
| GET | `/admin/modules/keys` | **2.37:** Liste der hinterlegten ed25519-Signaturschlüssel (`ModuleTrustedKeyDTO`). `admin.settings` |
| POST | `/admin/modules/keys` | **2.37:** ed25519-Schlüssel (`{ name, publicKeyPem }`) hinterlegen → `{ key }`. Nur Admins; Audit `module.key.add` |
| DELETE | `/admin/modules/keys/:keyId` | **2.37:** Schlüssel entfernen; entzieht allen damit signierten Modulen `trusted`, setzt `pending = 1` und `enabled = 0`, beendet laufende Backends. Nur Admins; Audit `module.key.remove` |
| POST | `/admin/modules` | **2.36 B / 2.37:** Modul als ZIP (`application/octet-stream`, höchstens 20 MB, 20 je 10 min) installieren oder aktualisieren → `ModuleInstallResult {module, update, added, removed, netAdded, netRemoved}`. Prüft `module.sig`; `trusted: true` ohne gültige Signatur eines hinterlegten Schlüssels wird abgelehnt (400). Nur Admins; Audit `module.install`/`module.update` |
| PATCH | `/admin/modules/:id` | **2.36 B / 2.37:** `{confirm?: true, confirmWrite?: true, trusted?: boolean, confirmTrust?: true, revision?, enabled?, access?: 'none'\|'all'\|'groups', groupIds?}`. `confirm` verlangt `revision` (409 `module_changed` sonst, S-237); `notes:write`/`notes:delete` verlangen `confirmWrite: true`; `trusted: true` verlangt `confirmTrust: true`, `confirm: true`, `revision` und erneute ed25519-Prüfung. Einschalten erst nach `confirm`. Audit `module.grant/trust/untrust/access/enable/disable` |
| DELETE | `/admin/modules/:id` | **2.36 B:** deinstallieren – Dateien und gespeicherte Daten weg (beendet laufende Backends). Audit `module.uninstall` |
| POST | `/modules/:id/host/:method` | **2.36 B / 2.37:** Host-API eines installierten Moduls (Body = Argumente, Antwort `{result}`). Methoden und Rechte: `MODULE_HOST_CALLS` (inkl. `notes.create`, `notes.write`, `notes.append`, `notes.delete` über CRDT mit `vault.write`, ohne versteckte Pfade/geschützte Notizen, max. 512 KB, 60/min; sowie `backend.call` an den `module-runner`, 60/min, 503 `runner_unavailable` ohne Runner). 404 `module_gone` für unsichtbare Module, 404 für unbekannte Methoden, 403 `module_permission` ohne Freigabe, 413 bei Speichergrenzen |
| GET | `/module-files/:id/:token/*` | **2.36 B / 2.37:** Dateien eines eingeschalteten Moduls ohne Sitzung (Token aus `ModuleInfo.entry`); Modul-CSP, CORS `*`, CORP `cross-origin`; Shim im HTML (Seiten über 2 MB: 413), SVG mit `MODULE_SVG_CSP` ohne Skripte, `X-DNS-Prefetch-Control: off` (2.36 E/F). `module.sig` sowie die Backend-Datei und ihr Ordner werden nicht ausgeliefert (404). Erlaubte Dateitypen: `MODULE_FILE_TYPES` (shared, auch von `npm run module:pack` genutzt). Sonst einheitlich 404 |
| GET | `/module-sdk/v1/shim.js` | **2.36 B:** das erzwungene Shim-Skript der Modulseiten |
| GET | `/module-sdk/v1.js` | **2.36 C:** SDK für Modulseiten (globales `vault`), ohne Sitzung, CORS `*`, CORP `cross-origin` |

## Übersicht & Archiv (`overview.ts`)
| Methode | Pfad | Zweck |
|---|---|---|
| GET, PUT | `/overview` | Startseite und Layout |
| POST, PATCH, DELETE | `/vault-groups[/:gid]` | Gruppen der Übersicht |
| POST | `/archive/lock`, `/archive/unlock` | Archiv sperren und entsperren |
| GET | `/vaults/search` | **2.34:** optional `vaults=<id,…>` (auch wiederholt, dedupliziert, höchstens 100 gültige IDs; Rate-Limit `120/min`): sucht nur in diesen Vaults – Schnittmenge mit den lesbaren, fremde/unbekannte IDs fallen still weg, leere Liste = keine Treffer (Suche eines Space). Vault-übergreifende Suche (höchstens 3 Notizen pro Vault). Jeder Treffer `{path, title, snippet}` hat ab 2.13 zusätzlich `matches: {snippet, nth}[]` (jede Fundstelle, nahe Stellen eines Absatzes in einem Ausschnitt, höchstens 50) und `total` (Fundstellen insgesamt); `nth` zählt wie `findOccurrences` in `packages/shared/src/search-text.ts`. Mehrere Wörter: alle müssen vorkommen, gezählt wird, wo sie zusammenstehen; `"…"` sucht eine Phrase **2.30 (D):** nach den Notizen Bilder, deren erkannter Text passt (`kind: 'image'`, `title` = Dateiname), innerhalb der 3 Treffer je Vault |
| GET | `/courses/learn[?vault=]` | XP, Stufe, Serie, Abzeichen und Fälliges des Lesers; mit `vault` zusätzlich `course` (XP und Quizquote dieses Kurses). **2.31 (D):** `courses: {vaultId, xp, quizzes, quizShare, due}[]` für jeden lesbaren Kurs mit Aktivität (drei Abfragen insgesamt; ein Kurs ohne Zugriff fällt heraus, S-215) |
| GET | `/vaults/universe` | Vault-Graph (2.10): `serverName`, Vaults (ohne Archiv und ohne „aus der Suche ausgeblendet“) mit Ordnern und Notizen, `links` zwischen Vaults (`[[Vault:Pfad]]`, `obsidian://open`). **2.30 (B):** Kurs-Vaults tragen `course: true`; die App blendet sie aus, solange die Einstellung `galaxy.showCourses` aus ist (Standard) |
## Vault-Konfiguration (`bases.ts`, Auszug)
| Methode | Pfad | Zweck |
|---|---|---|
| GET, PUT | `/vaults/:id/order` | eigene Reihenfolge im Dateibaum (`.vault/order.json`) |
| GET | `/vaults/:id/tables` | 2.32: Spaltenbreiten der Markdown-Tabellen (`.vault/tables.json`, `vault.read`) |
| PUT | `/vaults/:id/tables` | 2.32: `{path, key, widths}` einer Tabelle (`widths: null` = automatisch); `vault.write`, nur vorhandene Notizen, Schreibschutz der Notiz gilt, Grenzen siehe ARCHITECTURE |

## Ask AI – Bibliothek und Gedächtnis (2.32, Auszug)
| Methode | Pfad | Zweck |
|---|---|---|
| GET | `/ai/library?folder=root\|<id>` | Dateien eines Ordners; ohne `folder` alle (Suche); jede Datei mit `folderId` |
| GET, POST | `/ai/library/folders` | Ordner der Bibliothek (mit Dateizahl und verknüpftem KI-Ordner) / neuer Ordner `{name, parentId?}` |
| PATCH, DELETE | `/ai/library/folders/:id` | umbenennen/verschieben `{name?, parentId?}` / löschen (Dateien und Unterordner wandern eine Ebene hoch) |
| POST | `/ai/library/move` | `{ids, folderId}` Dateien verschieben (`null` = Wurzel) |
| PATCH | `/ai/chats/:id` | neu: `memory: 'inherit'\|'on'\|'off'` |
| PATCH | `/ai/folders/:id` | neu in `settings`: `memory: false`, `files: 'folder'` (beide live) |

## Helfer (2.32, Paket F)
Nur eigene Profile (fremde IDs → 404); das Modell muss für den Nutzer nutzbar sein (400), der Name eindeutig (409).

| Methode | Pfad | Zweck |
|---|---|---|
| GET | `/ai/helpers` | `{helpers: AiHelperDTO[]}` mit `modelName`, `usable`, `contextWindow` (Tokens oder null, für die Karte), `icon` (lucide-Name oder null) und `color` (`AI_HELPER_COLORS` oder null) |
| POST | `/ai/helpers` | `{name, modelId, description, instructions?, icon?, color?}` → `{helper}` |
| PATCH | `/ai/helpers/:id` | Teilfelder → `{helper}`; weggelassene Felder bleiben (2.32: vorher leerte ein PATCH ohne `instructions` sie), `icon`/`color: null` setzt auf Roboter/Türkis zurück |
| DELETE | `/ai/helpers/:id` | löschen |

Ordner: `settings.helpers` in `PATCH /ai/folders/:id` (IDs eigener Helfer, `null` = alle). Nutzereinstellung `ai.helperTurns` (1–20).

## Gemini-Abo über die Antigravity CLI (2.32, Paket G)
Alle Routen nur mit `admin.settings`. Verbindungstyp `antigravity` (`ownerId` bzw. `sharedAll` wie beim Claude-Abo; „Alle“ nur mit `AI_ANTIGRAVITY_SHARE_ALL=1`).

| Methode | Pfad | Zweck |
|---|---|---|
| GET | `/admin/ai/antigravity` (`?check=1`) | Status der CLI (`installed`, `latest`, `updateAvailable`, `installing`, `error`, `shareAllAllowed`) |
| POST | `/admin/ai/antigravity/install` | installieren bzw. aktualisieren im Hintergrund (Audit `ai.antigravity.install`) |
| DELETE | `/admin/ai/antigravity` | deinstallieren, alle Gemini-Abo-Verbindungen abgemeldet (409 während der Installation; Audit `ai.antigravity.uninstall`) |
| POST | `/admin/ai/connections/:id/cli/login/start` | Anmeldung einer CLI-Verbindung (Claude Code **oder** Antigravity) → `{url}` |
| POST | `/admin/ai/connections/:id/cli/login/complete` | `{code}` (eine Zeile) → `{connection}` |
| POST | `/admin/ai/connections/:id/cli/logout` | abmelden → `{connection}` |
| POST | `/admin/ai/connections/:id/cli/usage` | Limits des Abos über die CLI holen (Claude: claude.ai; Gemini: `agy -p /usage`, ohne Verbrauch) → `{connection}` mit `oauth.limits`; `…/claude/usage` bleibt als alter Pfad |

`POST /admin/ai/connections/:id/sync` meldet beim Gemini-Abo zusätzlich `gone`: Modelle, die das Konto nicht mehr anbietet, werden abgeschaltet, nicht gelöscht (G-7). Die Claude-Routen `…/claude/login/*` bleiben.

## Benachrichtigungen (2.32, Paket E)
Für alle Angemeldeten (ohne `ai.use`). Gespeichert werden nur Text-Schlüssel (`NOTIFY_TEXTS`) mit Parametern, Namen und ein Link – keine Inhalte.
| Methode | Pfad | Zweck |
|---|---|---|
| GET | `/notifications?before=<createdAt>` | neueste zuerst, 50 je Seite → `{notifications, unread, more}` |
| POST | `/notifications/read` | `{ids:[…]}` oder `{all:true}` → `{unread}` |
| DELETE | `/notifications/:id` | eine entfernen → `{unread}` |
| POST | `/notifications/viewing` | 2.32 (N-14): `{tab, chatId\|null}` – der Chat, den dieser Tab vorne zeigt (`tab` wie bei `/events?tab=`). Solange ein offener Tab einen Chat meldet, entsteht für ihn kein `chat.done`; beim Melden eines Chats werden dessen `chat.done`-Einträge gelöscht (`notifications.deleted`). → `{ok}` (false: kein offener Strom mit diesem Tab) |
| GET | `/events?tab=<id>` | Live-Kanal (SSE) je Tab (`tab` optional, `[A-Za-z0-9_-]{8,40}`, ein neuer Strom desselben Tabs ersetzt den alten): `hello`, `notification {notification, popup, stored}`, `notifications.read {ids\|'all'}`, `notifications.deleted {ids}`, `resync`. 8 Ströme je Nutzer, 500 gesamt (503), 120 Öffnungen/min, Herzschlag 25 s; Abmelden/Sitzung beendet/Nutzer gesperrt schließt die Ströme |
| PATCH | `/auth/me/settings` | neu: Abschnitt `notifications {popups: all\|important\|off, duration: 5\|8\|15, system, kinds: {<art>: {list, popup}}}` |
