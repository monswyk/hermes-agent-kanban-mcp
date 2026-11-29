# Development log — archived entries

Entries older than the five kept in `development.md`. Append here when an entry falls off the top of that file.

### v0.1.0 — First release

- What: MCP server with 6 kanban tools (CLI via execFile) and 2 read-only session tools (SQLite read-only).
- Why: `hermes mcp serve` does not offer kanban/sessions; clients like Claude Desktop should be able to manage cards and read reports.
- Key files: src/index.js, src/tools.js, src/hermes.js, src/sessions.js, test/.
- Tests: 38 (node:test, hermes stub via HKM_HERMES_BIN).
