# Modul-Vorlage

Ein minimales Modul für Vault Server ab 2.36. Kopieren, umbenennen, loslegen:

```bash
cp -R templates/module-template ~/mein-modul
```

```bash
npm run module:pack -- ~/mein-modul
```

1. In `module.json` die `id` (Kleinbuchstaben, Ziffern, `-`; 2–40 Zeichen), den `name` und die `permissions` anpassen. Nur die Rechte eintragen, die das Modul wirklich braucht.
2. `index.html`, `main.js` und `style.css` ausbauen. `vault.d.ts` liefert die Typen des SDK (Editor-Hilfe über `// @ts-check`).
3. Packen (siehe oben). Das Skript prüft Manifest, Einstiegsseite und Grenzen und warnt bei allem, was im abgeschotteten Frame nicht geht. Optional signieren: `--sign <priv.pem>`.
4. Unter Administration › Module installieren, die Rechte bestätigen und freigeben.

Verfügbare Host-Aufrufe im SDK (`vault`):
- `vault.vaults.list()` (`vaults:read`), `vault.learn.stats()` (`learn:read`), `vault.notify(title, body)` (`notify`)
- `vault.notes.recent(limit)` (`notes:recent`), `vault.notes.read(vaultId, path)` (`notes:read`)
- `vault.notes.create / write / append(vaultId, path, text)` (`notes:write`), `vault.notes.delete(vaultId, path)` (`notes:delete`)
- `vault.storage.{get,set,remove,list}` (immer erlaubt)
- `vault.backend.call(method, payload)` (erfordert `backend` in `module.json`; läuft im isolierten Runner-Container, externes Netz nur über explizites `net:<host>`)
- `widgets` (`startWidget`-Slot) und `commands` (`commands`-Slot) in `module.json` für Startseiten-Widgets und Befehlspalette/Spotlight.

Was im Frame nicht geht:
- kein Netz (`fetch`, WebSocket, fremde Bilder oder Schriften),
- keine Inline-Skripte, keine Inline-Styles, keine `onclick`-Attribute,
- keine Cookies und kein dauerhafter `localStorage` (dafür gibt es `vault.storage`).

HTML muss UTF-8 sein. `vault.d.ts` und diese README werden nicht mitgepackt.

Ausführlich: [docs/MODULES.md](../../docs/MODULES.md). Beispiele: [modules/examples/dashboard](../../modules/examples/dashboard) und [modules/examples/note-helper](../../modules/examples/note-helper).
