# Beispielmodul „Dashboard“

Zeigt Vaults, zuletzt geöffnete Notizen und den Lernstand auf einer Seite. Es dient als Vorlage für eigene Module und nutzt alles, was das SDK v1 kann, außer `notes:read` und `notify`.

- Rechte: `vaults:read`, `notes:recent`, `learn:read` (dazu immer der eigene Speicher für „Kompakt“).
- Start-Widget (`widget.html`) für Startseite/Spaces (`startWidget`) und Befehl „Dashboard öffnen“ (`commands`).
- Unteradresse: `#/m/dashboard/vault/<id>` zeigt nur die Notizen dieses Vaults (`vault.navigate`, `vault.onRoute`).
- Theme: alle Farben aus den Theme-Variablen der App, mit Rückfallwerten.
- Sprache: Deutsch und Englisch nach `info.lang`.

Packen und installieren:

```bash
npm run module:pack -- modules/examples/dashboard
```

Die ZIP liegt danach unter `dist/modules/dashboard-1.0.0.zip`. Installiert wird sie unter Administration › Module › „Modul installieren“. Diese README wird nicht mitgepackt.

Anleitung: [docs/MODULES.md](../../../docs/MODULES.md).
