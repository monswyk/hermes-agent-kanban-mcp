# Entwicklungsdokumentation

## Aktueller Stand

v0.1.0 plus Profil pro Aufruf: MCP-Server (stdio) für Hermes-Kanban und
Sitzungslesung; 9 Werkzeuge, 56 Tests grün. Keine Profil-Allow-List mehr beim
Start — sie ist durch eine Existenzprüfung bei jedem Aufruf ersetzt.

## Einträge

### v0.1.0 — Profil pro Aufruf statt Allow-List

- Was: Profil-Allow-List und zugehörige Startprüfung entfernt; src/profiles.js prüft bei jedem Werkzeugaufruf Regex und Existenz (Verzeichnis mit Identitätsmarker, kein Tombstone; «default» = Root selbst); sessions-Laden folgt derselben Auflösung; neues Lese-Werkzeug profiles_list.
- Warum: Ein Profil soll ohne Neustart und ohne Startkonfiguration nutzbar sein; die Allow-List war ein zweites, leicht veraltetes Bild der Realität.
- Wichtigste Dateien: src/profiles.js, src/config.js, src/tools.js, src/sessions.js, src/index.js, test/profiles.test.mjs.
- Testzahl: 56 (vorher 45).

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
