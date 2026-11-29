# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

The full development history — why each change was made, one entry per change —
lives in [docs/development.md](docs/development.md) (older entries in
[docs/development-archive.md](docs/development-archive.md)).

## Unreleased

### Changed

- `zod` raised to ^4.6.7, closing GHSA-mrhx-c7xc-m3w5 (high: memory exhaustion
  while validating oversized constrained collections). Tool argument validation
  errors now use zod v4 wording (e.g. "Invalid option: expected one of ..."
  instead of "Invalid enum value. ..."); the rejection decision, the -32602
  error code and the advertised tool list are unchanged.

## 0.1.0 - 2026-11-29

First public release.

### Added

- stdio MCP server (`hermes-agent-kanban-mcp`) exposing Hermes Agent kanban
  boards and session history to MCP clients such as Claude Desktop.
- Eleven tools: `kanban_list`, `kanban_get`, `kanban_create`, `kanban_link`,
  `kanban_comment`, `kanban_assign`, `kanban_edit`, `kanban_set_status`,
  `sessions_list`, `session_read` and `profiles_list`. Each tool maps onto
  exactly one real Hermes subcommand or a read-only store query.
- The Hermes profile is named in every call and checked per call for existence
  against the configured Hermes home — no startup allow-list, so profiles
  created later work without restarting the server.
- Session access is strictly read-only: the SQLite session store is opened in
  read-only mode; nothing is ever written to it.
- Protection against option injection: values reach Hermes only as single
  `--name=value` tokens or after a literal `--`, and profile, id and text
  arguments are validated by patterns that reject leading `-`. Hermes is always
  invoked via `execFile` without a shell.
- Output and time limits per Hermes call: stdout/stderr truncated at 50000
  characters each, an 8 MiB buffer cap, and a default 30 s timeout adjustable
  through `HKM_TIMEOUT_MS`.

### Notes

- Truncated output is marked with the literal `[truncated]` marker.
- Tool argument names are German (`profil`, `titel`, `beschreibung`,
  `zugewiesen_an`, `eltern`, `startstatus`, `arbeitsbereich`, `pfad`,
  `letzte_n`, …); tool names themselves are English.
- All profiles share the one currently active Hermes kanban board; board
  selection is not exposed by this server.
- There is no direct path to or from the `todo` column: Hermes has no such
  subcommand, and `kanban_set_status` / `kanban_create startstatus` return an
  explanatory error instead of pretending otherwise.
