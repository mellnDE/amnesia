# Beispielmodul „Notiz-Helfer“

Kompaktes Beispielmodul für Vault Server ab 2.37: kombiniert ein containerisiertes Node-Backend (`backend/index.mjs`), das Schreibrecht `notes:write`, ein Startseiten-Widget (`widget.html`) und zwei Befehle (`global` + `vault`).

Packen und installieren:

```bash
npm run module:pack -- modules/examples/note-helper
```
