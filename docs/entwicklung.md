# Entwicklungsdokumentation

## Aktueller Stand

v0.1.0 Erstausgabe plus Härtung gegen Werte mit führendem «-»: MCP-Server (stdio)
für Hermes-Kanban und Sitzungslesung; 8 Werkzeuge, 45 Tests grün.

## Einträge

### v0.1.0 — Härtung: Werte mit führendem «-»

- Was: Regexe für Profil/ID/Sitzungs-ID auf führendes [A-Za-z0-9_] verschärft; Optionen nur noch als ein Argument (--body=, --assignee=, --status=, --parent=); Freitext (Titel, Kommentar) und IDs hinter «--»; zugewiesen_an mit ID-Regex geprüft.
- Warum: «--help», «-x» oder «--json» landeten ungeschützt in argv und wurden von Hermes als Option gelesen (Abbruch mit «expected one argument»).
- Wichtigste Dateien: src/validate.js, src/tools.js, test/tools.test.mjs, test/validate.test.mjs, README.md.
- Testzahl: 45 (vorher 38).

### v0.1.0 — Erstausgabe

- Was: MCP-Server mit 6 Kanban-Werkzeugen (CLI via execFile) und 2 Lese-Sitzungswerkzeugen (SQLite read-only).
- Warum: `hermes mcp serve` bietet Kanban/Sitzungen nicht an; Clients wie Claude Desktop sollen Karten führen und Berichte lesen.
- Wichtigste Dateien: src/index.js, src/tools.js, src/hermes.js, src/sessions.js, test/.
- Testzahl: 38 (node:test, Hermes-Attrappe via HKM_HERMES_BIN).
