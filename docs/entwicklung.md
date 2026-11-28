# Entwicklungsdokumentation

## Aktueller Stand

v0.1.0 Erstausgabe: MCP-Server (stdio) für Hermes-Kanban und Sitzungslesung;
8 Werkzeuge, 38 Tests grün.

## Einträge

### v0.1.0 — Erstausgabe

- Was: MCP-Server mit 6 Kanban-Werkzeugen (CLI via execFile) und 2 Lese-Sitzungswerkzeugen (SQLite read-only).
- Warum: `hermes mcp serve` bietet Kanban/Sitzungen nicht an; Clients wie Claude Desktop sollen Karten führen und Berichte lesen.
- Wichtigste Dateien: src/index.js, src/tools.js, src/hermes.js, src/sessions.js, test/.
- Testzahl: 38 (node:test, Hermes-Attrappe via HKM_HERMES_BIN).
