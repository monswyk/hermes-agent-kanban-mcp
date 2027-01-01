# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

The full development history — why each change was made, one entry per change —
lives in [docs/development.md](docs/development.md) (older entries in
[docs/development-archive.md](docs/development-archive.md)).

## Unreleased

### Added

- `glama.json`, so the listing on Glama can be claimed by its maintainer.
- README section "What you can do with it" with the main use cases.
- README section "Try it on Glama" and the Glama score badge.

## 0.3.1 - 2026-12-31

### Added

- First release on npm as `@monswyk/hermes-agent-kanban-mcp`: MCP clients can start the server with
  `npx -y @monswyk/hermes-agent-kanban-mcp`, no clone needed.
- `server.json` and `mcpName` for the official MCP Registry
  (`io.github.monswyk/hermes-agent-kanban-mcp`).
- A release workflow that creates the GitHub release and publishes to the MCP
  Registry when a version tag is pushed.

## 0.3.0 - 2026-12-31

### Changed

- All tool arguments now have English names that follow the hermes CLI
  (`profil` → `profile`, `titel` → `title`, `beschreibung` → `body`,
  `zugewiesen_an` → `assignee`, `eltern` → `parents`, …). The README lists every
  pair under "Argument names". Validation errors name the new arguments.
- camelCase spellings are accepted by every tool, not only by `session_read`.
  `sessionId` and `letzteN` keep working but are no longer listed in the
  published schema, and `session_id` is marked as required there.

### Deprecated

- The German argument names of 0.1.x and 0.2.x. They are still translated to the
  new names, but are no longer part of the published schemas and will be removed
  no earlier than 1.0.0.

### Fixed

- The README stated an outdated test count.

## 0.2.1 - 2026-12-31

### Fixed

- `npm test` passes a glob instead of the bare `test/` directory, which Node 22
  tried to load as a module (`Cannot find module`) without running any test.

## 0.2.0 - 2026-12-31

### Added

- The remaining card options went public and one argument became global.
  `kanban_create` gained `prioritaet` (`--priority`), `skills` (repeated
  `--skill`, at most 20), `max_laufzeit` (`--max-runtime`, plain seconds or
  `90s`/`30m`/`2h`/`1d`), `max_wiederholungen` (`--max-retries`), `modell` and
  `anbieter` (`--model`/`--provider`, the provider only together with a
  model), `abschlussvertrag` (`--completion-contract`: `local-only`,
  `OWNER/REPO` or an exact GitHub PR URL), `ziel` with optional
  `ziel_max_runden` (`--goal`, `--goal-max-turns`), `projekt`, `branch`
  (validated like `git check-ref-format`), `mandant` and
  `idempotenz_schluessel`. `kanban_edit` gained `prioritaet`, `ergebnis`,
  `zusammenfassung` and `metadaten` (a plain JSON object capped at 20000
  serialized characters); its at-least-one-field rule now spans all six
  fields, and result, summary and metadata also backfill an already
  completed card. Combinations hermes itself refuses are rejected locally.
- New tool `kanban_set_model`: sets a card's model override (optionally with
  `anbieter`) or clears it by omitting `modell` (`hermes kanban set-model`);
  the override applies on the next dispatch, and hermes refuses archived cards.
- Every kanban tool takes the optional global `board` slug, passed as the
  `--board=<slug>` global option before the subcommand; unset, the argv is
  byte-for-byte what it was before. The three store tools carry no `board`
  (sessions live per profile, boards per shared Hermes root), and an unknown
  slug fails — boards are never created implicitly.
- New consistency test `test/docs-consistency.test.mjs`: registered tools,
  README sections, per-parameter documentation and the stated tool count must
  agree, checked on every run.
- Seven read-only board views: `kanban_stats` (`stats --json`: per-status and
  per-assignee counts plus oldest-ready age), `kanban_runs` (`runs --json -- <id>`:
  one entry per attempt), `kanban_context` (`context -- <id>`: exactly what a
  dispatched worker sees, plain text), `kanban_log` (`log --tail=<budget> -- <id>`,
  answer tail-capped to the last `letzte_n` lines — default 200, max 1000 — with a
  `[last N of M lines]` marker when older lines were dropped), `kanban_diagnostics`
  (`diagnostics --json`, all severities), `kanban_assignees` (`assignees --json`:
  hermes' view of who works on the board, with task counts — unlike the filesystem
  scan `profiles_list` does) and `kanban_boards` (`boards list --json` only; no
  switch, create or delete).
- `kanban_list`: new optional filters `zugewiesen_an` (hermes `--assignee`, id
  pattern), `mandant` (`--tenant`, ≤200 characters, never option-shaped),
  `archiviert` (bare `--archived` flag) and `sortierung` (enum taken from the
  `--sort` choices in hermes' help), plus a boolean `kompakt` (default `false`):
  with `true` each card comes back as only id, title, status, assignee, priority
  and the created/started/completed timestamps — full rows carry complete card
  bodies and get very large on a busy board. That call reads with a raised
  internal budget (`LIST_JSON_OUT_MAX`, 2 MiB) so lists far above the standard
  50k output cap still parse and trim; every other call keeps the standard cap.
- New lifecycle tools `kanban_request_changes` (`request-changes -- <id> <grund>`,
  reviewer verdict returning the active review run to its implementer),
  `kanban_reopen_review` (`reopen-review [--reason=<grund>] -- <id>`, with the
  resulting-status read-back `kanban_unblock` uses), `kanban_reclaim`
  (releases an active worker claim — it interrupts the running worker),
  `kanban_reassign` (`reassign [--reclaim] -- <id> <zugewiesen_an>`;
  `vorher_reclaim: true` adds hermes' `--reclaim`), `kanban_unlink` (mirror of
  `kanban_link`) and `kanban_archive` (`archive -- <id> [further ids]`;
  hermes' permanent-delete mode `--rm` is not exposed).
- Bulk support where the hermes subcommand natively takes several ids: a new
  optional `weitere_ids` (at most 50 entries, each validated as an id, no
  duplicates, not a repeat of the primary id) on `kanban_set_status` (targets
  `scheduled`, `ready`, `blocked`, `done`; refused for `review`),
  `kanban_unblock` and `kanban_archive`. Each uses the subcommand's own bulk
  form (`--ids <further…>` or repeated ids) and reports hermes' output
  unchanged.
- New tool `kanban_unblock` (`hermes kanban unblock [--reason=<grund>] -- <id>`):
  releases cards parked in `blocked` or `scheduled`; the answer reads the card
  back and states the resulting status (`ready`, or `todo` while an unfinished
  parent remains).
- New tools `kanban_specify` and `kanban_decompose` (`hermes kanban
  specify|decompose --json -- <id>`): release a card parked in `triage` via
  Hermes' auxiliary LLM (flesh it out, or split it into child tasks). They run
  under the new `HKM_LLM_TIMEOUT_MS` budget (default 120 s); every other tool
  keeps `HKM_TIMEOUT_MS`. Hermes errors pass through verbatim.
- `kanban_set_status`: new target `scheduled` (`hermes kanban schedule`) and a
  new optional `grund`, Hermes' free-text reason, accepted exactly for the
  targets whose subcommand takes one (`scheduled`, `ready`, `blocked`).
- `kanban_create`: `startstatus: "scheduled"` — since Hermes has no create flag
  for it, the card is created blocked and immediately parked with
  `hermes kanban schedule`; the new optional `grund` is that schedule reason. A
  failing second step reports the card id and that it exists as `blocked`.
- `session_read` also accepts its arguments under the camelCase spellings
  `sessionId` and `letzteN`. Some MCP clients rewrite underscore argument
  names to camelCase before sending, which surfaced as
  `-32602 … received undefined at session_id` although the session id was
  sent. The underscore spelling stays canonical and wins when both are
  present; two spellings that disagree are refused, not guessed.

### Changed

- `zod` raised to ^4.6.7, closing GHSA-mrhx-c7xc-m3w5 (high: memory exhaustion
  while validating oversized constrained collections). Tool argument validation
  errors now use zod v4 wording (e.g. "Invalid option: expected one of ..."
  instead of "Invalid enum value. ..."); the rejection decision, the -32602
  error code and the advertised tool list are unchanged.

### Fixed

- The README now states explicitly that `profil` in `kanban_list` is not a
  card filter: every profile reads the same board, so the result contains the
  cards of all profiles; `zugewiesen_an`, `mandant`, `status` and `kompakt`
  narrow the set (the assignee filter itself shipped earlier in this series).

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
