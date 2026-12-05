# Entwicklung: Befehle, Tests, Architektur-Konventionen

## Voraussetzungen
- **Node.js ≥ 22.13** (benötigt für `node:sqlite`)
- **npm-Workspaces** (`packages/*` und `apps/*`)
- **Docker** (optional, für Container-Builds, Sandbox- und Module-Runner-Tests)
- **Google Chrome / Chromium** (für Playwright E2E-Tests)
- **Rust & Tauri-Abhängigkeiten** (optional, nur für native Desktop-/Mobile-Builds in `apps/native`)

## Befehle
```bash
npm ci                   # Abhängigkeiten sauber installieren
npm run dev              # Server (tsx watch, :5141) + Vite (:5173, Proxy auf :5141)
npm run typecheck        # tsc für Server und Web (inkl. Workspace-Pakete)
npm test                 # Vitest: packages/*/test, apps/server/test, apps/web/test
npx vitest run apps/server/test/ai24.test.ts   # einzelne Testdatei
npm run build            # Web (vite) → apps/web/dist, Server (esbuild) → apps/server/dist/server.js
npm run test:e2e         # Playwright (läuft gegen den Produktions-Build – vorher npm run build!)
npm run test:e2e:parallel # Playwright parallelisiert in Shards
npm run check            # typecheck → test → build → test:e2e
npm run build:native-web # Web-Build für Tauri → apps/web/dist-native (VITE_NATIVE=1)
npm run module:pack -- modules/examples/dashboard   # Modul prüfen & packen → dist/modules/<id>-<version>.zip
npm run module:keygen    # ed25519-Schlüsselpaar zum Signieren von Modulen erzeugen
```

## Lokalen Server starten
Für lokale Tests gegen den Produktions-Build:
```bash
npm run build
PORT=5141 DATA_DIR=./data ADMIN_USERNAME=admin ADMIN_PASSWORD=change-me AI_MOCK=1 node apps/server/dist/server.js
```
- **API-Aufrufe mit `curl`:**
  - Schreibende Requests benötigen den CSRF-Header `X-Requested-With: vault`.
  - Login mit Cookie-Jar: `curl -c jar.txt -H 'X-Requested-With: vault' -H 'Content-Type: application/json' -d '{"username":"admin","password":"…"}' http://localhost:5141/api/v1/auth/login`.
- **Nach jedem `npm run build` den Server neu starten**, da `fastify-static` Asset-Hashes beim Start cacht.

## Tests

### Unit- und Integrationstests (Vitest)
- Server-Tests starten die App in-process mit temporärem `DATA_DIR` (`apps/server/test/helpers.ts`).
- Web-Unit-Tests laufen in Node ohne DOM (`apps/web/test/`). Immer aus dem Repo-Root starten (`npx vitest run …`), damit `vitest.config.ts` und `vitest.setup.ts` die englischen Übersetzungen laden.
- `apps/web/test/i18n.test.ts` prüft, dass jeder `t('…')`-Schlüssel in `packages/shared/src/i18n-en.ts` übersetzt ist.
- Fake-Provider im Test laufen als lokale `node:http`-Server (z. B. Ollama/SearXNG-Attrappen).
- Sicherheits-Regressionstests stehen in `apps/server/test/security.test.ts`, `apps/server/test/security-modules-2360.test.ts` und `apps/server/test/security-modules-2370.test.ts`.

### E2E-Tests (Playwright)
- Laufen gegen den **Produktions-Build** (`apps/server/dist/server.js` + `apps/web/dist`) auf Port `5199` mit frischem Datenordner.
- Env im Testmodus: `AI_MOCK=1` (Mock-LLM unter `/api/v1/_test/llm`, Mock-SearXNG unter `/_test/searxng/…`, Test-MCP-Server unter `/_test/mcp*`), `LOGIN_RATE_LIMIT=100`, `STORE_DEBOUNCE_MS=300`.
- Neue Specs importieren `test`/`expect` aus `./pw` (`e2e/pw.ts`), damit geöffnete Browser-Kontexte beim Dateiwechsel sauber geschlossen werden.
- Vor dem Start eigener E2E-Läufe sicherstellen, dass `npm run build` aktuell ist.

## Docker-Builds & Image-Aufbau
```bash
docker build -f docker/Dockerfile --build-arg VERSION=2.37.0 -t amnesia:2.37.0 .
docker build -f docker/sandbox/Dockerfile --build-arg VERSION=2.37.0 -t amnesia-sandbox:2.37.0 .
docker build -f docker/module-runner/Dockerfile --build-arg VERSION=2.37.0 -t amnesia-module-runner:2.37.0 .
```
- Der Haupt-Container lauscht auf Port `5141` und speichert Datenbank sowie Vaults unter `/data`.
- `docker/Dockerfile` nutzt `debian:bookworm-slim` plus Node 24, `tini`, `libarchive-tools`, `tesseract-ocr` (`deu`/`eng`), `chromium` (für PDF-Export, ohne Desktop-GPU-Stack) und `uv`/`uvx` für lokale MCP-Server.
- `docker/sandbox/Dockerfile` isoliert Python-/Bash-Tool-Läufe (`network_mode: none`, `read_only: true`).
- `docker/module-runner/Dockerfile` isoliert installierte Modul-Backends ohne direkten Netzwerkzugang; ausgehende erlaubte Hosts laufen über den Server-Proxy.
- Auf macOS bei Container-Tests immer ein benanntes Docker-Volume (`-v amnesia-data:/data`) verwenden, keinen Host-Bind-Mount für SQLite-WAL-Dateien.

## Konventionen
- **UI-Texte:** `t('Deutscher Text')`; englische Übersetzungen in `packages/shared/src/i18n-en.ts`.
- **Englisch wird im Web-Client nachgeladen:** `i18n-en` nie statisch in Web-Code importieren (überwacht durch `apps/web/test/i18n-lazy-2250.test.ts`).
- **Code-Kommentare:** Englisch; UI-Texte und Nutzer-Doku auf Deutsch bzw. über `t()` übersetzt.
- **Formatierung:** Keine globale Umformatierung (kein Prettier auf bestehende Dateien anwenden), Änderungen minimal und gezielt halten.
- **Gemeinsame Typen & Schemas:** Zod-Schemas und gemeinsame Hilfen in `packages/shared`; der API-Client liegt in `packages/api-client`.
- **Datenbank-Migrationen:** Neue Migrationen immer am Ende von `MIGRATIONS` in `apps/server/src/db.ts` anhängen und wiederholbar (`IF NOT EXISTS`) schreiben.
- **Nutzereinstellungen:** `packages/shared/src/user-settings.ts` parst lenient und fällt bei fehlenden/ungültigen Feldern auf Defaults zurück.
- **Server-Build (`apps/server/build.mjs`):** Erzeugt `dist/server.js` sowie die Worker `dist/math-worker.js`, `dist/bases-worker.js`, `dist/preview-worker.js` und `dist/export-worker.js`.
- **Sicherheit vor Änderungen:** Vor Änderungen an Dateirouten, Import, Einladungen, Sitzungen, Kennwortschutz, CLI-Brücken oder Modulen die Bedrohungsmodelle in [security/README.md](security/README.md) prüfen und Regressionstests ergänzen.
