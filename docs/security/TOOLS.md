# Scanner und Werkzeuge

Alle Scanner laufen als Docker-Image (keine Installation auf dem Mac). Ergebnisse in einen Ordner im Scratchpad schreiben (`$SP/scan`), nicht ins Repo.

```sh
SP=<scratchpad>; mkdir -p $SP/scan
```

## npm audit (Abhängigkeiten)
```sh
npm audit --omit=dev     # nur Laufzeit
npm audit                # inkl. Entwicklung
```
- 2026-10-11: **kritisch** `maplibre-gl` ≤ 6.4.0 (XSS im `DOM.sanitize`, GHSA-jrc7-96c5-q579) → auf `^6.13.0` aktualisiert (S-22). Danach 0 Treffer.

## trivy (Abhängigkeiten, Secrets, Dockerfile)
```sh
docker run --rm -v "$PWD":/src:ro -v $SP/scan:/out -v $SP/scan/trivy-cache:/root/.cache aquasec/trivy:0.67.2 \
  fs --scanners vuln,secret,misconfig --skip-dirs /src/node_modules --skip-dirs /src/data --skip-dirs /src/release \
  --skip-dirs /src/apps/native/src-tauri/target --format table --output /out/trivy-fs.txt /src
```
Für das Image zusätzlich: `docker build -f docker/Dockerfile -t vault-server:scan .` und `… aquasec/trivy:0.67.2 image vault-server:scan` (mit `-v /var/run/docker.sock:/var/run/docker.sock`).

Bekannte, bewertete Treffer:
| Treffer | Bewertung |
|---|---|
| `glib` 0.18.5 (GHSA-wrw7-89jp-8q8g, Cargo.lock der Tauri-App) | **akzeptiert:** nur Linux-Build der nativen App, Unsoundness in einem Iterator; Fix erst mit gtk-rs 0.20 (kommt mit einem Tauri-Update) |
| AVD-DS-0002 „kein USER im Dockerfile“ | **Fehlalarm:** `docker/entrypoint.sh` gibt per `setpriv` die Rechte an PUID/PGID ab (Standard 1000, Unraid 99:100). PUID=0 wäre eine bewusste Admin-Entscheidung |

## semgrep (statische Analyse)
```sh
docker run --rm -v "$PWD":/src:ro -v $SP/scan:/out semgrep/semgrep:1.140.0 semgrep scan \
  --config p/javascript --config p/typescript --config p/nodejs --config p/secrets \
  --json --output /out/semgrep.json --exclude node_modules --exclude 'dist*' --exclude release --exclude data --exclude test-results /src
python3 -c "import json;[print(x['check_id'].split('.')[-1],x['path'],x['start']['line']) for x in json.load(open('$SP/scan/semgrep.json'))['results']]"
```
Bekannte, bewertete Treffer (2026-10-11: 4):
| Treffer | Bewertung |
|---|---|
| `gcm-no-tag-length` `secrets.ts` | **behoben** (S-24): Tag-Länge 16 erzwungen |
| `wildcard-postmessage-configuration` `CustomWidget.tsx` (2×) | **akzeptiert:** Ziel ist der eigene Sandbox-iframe mit opakem Origin (ein konkreter Origin ist nicht angebbar); Empfang prüft `e.source` |
| `raw-html-format` `ai-mock.ts` | **Fehlalarm:** nur Testmodus, kein HTML |

## Eigene Tests
- `npx vitest run apps/server/test/security.test.ts` – Regressionstests je Befund (Blocknamen = S-ID).
- `packages/shared/test/css-sanitize.test.ts`, `packages/markdown/test/embed-budget.test.ts`, `apps/server/test/ai26.test.ts` („security“), `apps/server/test/ai24.test.ts` (Websuche).
- `npx playwright test e2e/pack2111.spec.ts` – Browser-Befunde (S-13). Vorher `npm run build`.
