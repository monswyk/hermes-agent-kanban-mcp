# Development log

## Current state

v0.3.1 — all tool arguments carry English names; the German names of 0.1.x/0.2.x and camelCase spellings are still accepted and translated before validation (src/arg-aliases.js). kanban_create carries all hermes dispatch options, kanban_edit can also set priority/result/summary/metadata, the new kanban_set_model manages the per-card model override and every kanban tool scopes to an optional board slug. Runtime caps, retry floors and model clear words now mirror exactly what hermes stores and enforces. 28 tools, 138 tests green; a consistency test keeps README and registered tools in agreement on every run. No profile allow-list at startup anymore — it was replaced by an existence check on every call.

## Entries

### v0.3.1 — npm package, MCP Registry metadata, release workflow

- What: package.json carries `mcpName`; new server.json describes the npm package and its environment variables; new .github/workflows/release.yml creates the GitHub release from the changelog section and publishes server.json to the MCP Registry on every version tag; the README leads with npx. A new test keeps the version and the registry name equal in package.json, package-lock.json, server.json and src/index.js.
- Why: users should find and start the server without cloning it. The registry step runs in Actions because the repository belongs to an organization and the interactive `mcp-publisher login github` grants personal namespaces only, while GitHub OIDC works without a stored secret.
- Release order: push main, `npm publish`, then push the tag. The registry validates the published npm package, so the tag has to come last.
- Key files: server.json, .github/workflows/release.yml, package.json, README.md, test/docs-consistency.test.mjs.
- Tests: 138 (previously 137).

### v0.3.0 — English argument names, German names kept as deprecated aliases

- What: every German argument name was renamed to follow the hermes CLI flags and output keys (31 names, listed in DEPRECATED_NAMES). New src/arg-aliases.js translates deprecated and camelCase spellings to the canonical names on the incoming tools/call message; index.js installs it on the transport right after connect. Spellings that disagree are refused. The session_read-only alias keys and their resolvers in validate.js are gone, replaced by the general translation.
- Why: the German names were a barrier for users outside the German-speaking area, and renaming gets more expensive with every published version. The translation sits in front of the SDK because the SDK strips unknown keys before a handler runs; publishing both spellings in the schemas instead would have doubled the tool list and made required arguments optional.
- Key files: src/arg-aliases.js, src/tool-defs.js, src/tools.js, src/validate.js, src/index.js, README.md, test/arg-aliases.test.mjs.
- Tests: 137 (previously 136).

### v0.2.1 — npm test runs the suite via a glob

- What: the `test` script in package.json is now `node --test "test/*.test.mjs"` instead of `node --test test/`; version 0.2.0 → 0.2.1 in package.json, package-lock.json root entries and src/index.js.
- Why: Node 22 (seen on 22.24) tried to load the bare `test/` directory as a module and failed with `Cannot find module` before running a single test.
- Key files: package.json, package-lock.json, src/index.js, CHANGELOG.md.
- Tests: 136 (unchanged).

### v0.2.0 — Round-2 corrections: duration floor, retry floor, model clear words, README board truth

- What: validate.js `assertDuration` admits only the two forms hermes parses correctly — a bare whole number (the CLI parses bare values with `int()`, so `1.5` is malformed to it) and a suffixed duration whose value, after hermes' `int(n * unit)` floor, reaches at least 1 second (`0.5s` would store a 0-second cap and SIGTERM the worker on the next dispatcher tick); new `RETRIES_MIN = 1` mirrors hermes' own refusal of `--max-retries=0`; new `isModelClearWord` normalizes `none`/`null` (any case) in kanban_set_model to an omitted model — argv carries no model token and the answer reports a clear, never a stored model named `null`, and a clear word no longer counts as a model next to `anbieter`. README: board resolution rewritten for what childEnv actually does (only PATH/HOME/HERMES_HOME forwarded, so a server-side HERMES_KANBAN_BOARD is ignored and `board` is the only way off the current board), `max_laufzeit`/`max_wiederholungen` rows and the dispatch-options paragraph tightened to the new rules, kanban_set_model clear-word note, kanban_boards gains the caveat that hermes answers `boards` before applying the scope.
- Why: review round 1 (findings 2–5) — the old duration rule admitted caps hermes turns into a 0-second SIGTERM and a form the CLI rejects, RETRIES=0 spawned a child hermes exits 2 on, `modell: "null"` was reported as a stored model, and README §board contradicted the server's own environment table.
- Key files: src/validate.js, src/tools.js, src/tool-defs.js, README.md, test/validate.test.mjs, test/tools.test.mjs.
- Tests: 136 (previously 136; two stale expectations corrected, clear-word and duration branches covered).

### v0.2.0 — session_read camelCase aliases; kanban_list profile scoping documented

- What: session_read's registered schema gained optional `sessionId`/`letzteN` aliases and `session_id` became schema-optional (handler-required via new validate.js resolveSessionId/resolveLastN over pickSpelling — canonical wins, disagreeing spellings refuse); five unit tests in sessions.test.mjs and three wire tests in integration.test.mjs (exact repro payload through the published schema, alias payload, no-spelling error). README: session_read alias rows, Argument names rewrite note, Troubleshooting -32602 entry, and an explicit kanban_list paragraph that `profil` is not a card filter (shared board; filter via zugewiesen_an/mandant/status/kompakt — the assignee filter shipped with hkm 4/5, `--assignee`).
- Why: a field report saw `-32602 … received undefined at session_id` twice although the id was sent; reproduction showed the payload works over the published schema and only breaks when a client camelCase-rewrites argument names, so the server now tolerates both spellings instead of losing the id.
- Key files: src/tool-defs.js, src/validate.js, src/tools.js, README.md, CHANGELOG.md, test/sessions.test.mjs, test/integration.test.mjs.
- Tests: 136 (previously 128).

### v0.2.0 — Documentation completion, docs-consistency test, version 0.2.0

- What: README rewritten where the series touched it — global board paragraph, kanban_set_model section, the 17 new parameter rows, the fixed-command-surface principle in the security model, HERMES_HOME as a documented input, corrected limitations and Development numbers; test/docs-consistency.test.mjs compares TOOL_DEFS (now exported; index.js only starts when run as a script) against the README sections, parameter by parameter, including the spelled-out tool count; CHANGELOG carries the whole series; version 0.1.0 → 0.2.0 in package.json, package-lock.json root entries and src/index.js.
- Why: the README is the public contract, and card 5/5 demanded a verified table — a checked-in test keeps it true instead of a one-off script.
- Key files: README.md, CHANGELOG.md, src/index.js, test/docs-consistency.test.mjs.
- Tests: 126 (previously 122).

### v0.2.0 — Remaining create/edit options, kanban_set_model, global board parameter

- What: kanban_create validates and maps prioritaet, skills (≤20), max_laufzeit (seconds or 90s/30m/2h/1d via assertDuration), max_wiederholungen, modell/anbieter (provider needs model), abschlussvertrag (assertContract), ziel + ziel_max_runden, projekt, branch (git check-ref-format rules), mandant, idempotenz_schluessel; kanban_edit adds prioritaet, ergebnis, zusammenfassung, metadaten (assertMetadata, 20000 serialized chars) and widens the at-least-one-field rule to all six; new tool kanban_set_model wraps set-model with clear-by-omission and local provider-needs-model refusal; kanbanCall gained opts.board inserting `--board=<slug>` directly after "kanban" and all 25 kanban handlers thread args.board through boardOpts() — unset leaves the argv byte-identical.
- Why: the flags existed verified in hermes --help but were unreachable; boards needed per-call scoping without touching the persisted current board; the store tools stay boardless because sessions live per profile.
- Key files: src/validate.js, src/hermes.js, src/tools.js, src/index.js, test/{hermes,tools,integration}.test.mjs.
- Tests: 122 (previously 112).

### v0.2.0-prep — Validation rules for dispatch options, contracts, git refs and metadata

- What: validate.js gained assertOptionWord/assertKey, PRIORITY bounds, SKILLS_MAX + assertSkills, DURATION_RE + assertDuration (JSON integer = seconds, parsed value must be > 0), RETRIES_MAX, GOAL_TURNS_MAX, MODEL_RE + assertModelName, assertContract (local-only, OWNER/REPO, exact GitHub PR URL), assertGitRef (check-ref-format rules) and METADATA_MAX + assertMetadata (plain non-empty object, serialized cap, circular input surfaces as ValidationError).
- Why: card 5/5's options need pattern-level hardening before any argv builder sees them; all rules live in validate.js per project convention.
- Key files: src/validate.js, test/validate.test.mjs.
- Tests: 112 (previously 104).

### v0.1.0 — raised read budget for kompakt list parsing

- What: runHermes gained opts.outMax (stdout only; stderr keeps HERMES_OUT_MAX) and validate.js the new LIST_JSON_OUT_MAX (2 MiB, below the 8 MiB maxBuffer). Only the kanban_list call with kompakt=true uses it.
- Why: kompakt trims the parsed array, so the whole stdout must survive the read — on a busy board HERMES_OUT_MAX head-cut the JSON into unparseable text exactly where compact mode is needed most; without kompakt the truncation behaviour is unchanged.
- Key files: src/hermes.js, src/validate.js, test/fixtures/stub.mjs (new hugelist mode).
- Tests: 104 (previously 102).

### v0.1.0 — kanban_list filters and kompakt mode

- What: kanban_list gained zugewiesen_an (--assignee, id pattern), mandant (--tenant via assertTenant), archiviert (bare --archived flag; only true sets it) and sortierung (LIST_SORTS enum from the --sort choices in hermes' help); new boolean kompakt (default false) trims each row to id/title/status/assignee/priority and the three timestamps, dropping absent keys instead of null-filling them.
- Why: every filter existed in `list --help` but was unreachable; full rows carry complete card bodies and blow up the answer on a busy board — kompakt gives an overview without forcing kanban_get per card.
- Key files: src/tools.js, src/index.js, test/fixtures/stub.mjs (new listfull mode).
- Tests: 102 (previously 99).

### v0.1.0 — Read-only board views: stats, runs, context, log, diagnostics, assignees, boards

- What: seven tools, each one hermes subcommand verified via --help; parseOrText keeps the text-only ones (context, log) as plain text. kanban_log stacks two caps: hermes' byte-based --tail gets HERMES_OUT_MAX so a long log keeps its real end, then the answer is line-capped to letzte_n (default 200, max 1000) with a "[last N of M lines]" marker. hermes' extra read filters (runs --state-type/--state-name, diagnostics --severity/--task, boards list --all) and board switch/create/delete stay unexposed on purpose.
- Why: clients could see cards but not the board's health — counts, attempt history, worker logs, dispatcher diagnostics or who is assignable; all exist read-only in the CLI.
- Key files: src/tools.js, src/index.js, test/fixtures/stub.mjs (new log mode).
- Tests: 99 (previously 92).

### v0.1.0 — Validation rules for the read-only tools and list filters

- What: LIST_SORTS (the nine --sort choices from `list --help`), LOG_LINES_DEFAULT/LOG_LINES_MAX (200/1000) and assertTenant (non-empty, ≤200 chars, no leading "-") in validate.js.
- Why: the new tools take a sort enum, a log tail count and free-text tenant — each needs the same pre-invocation hardening as every other argument; the values come from --help, not memory.
- Key files: src/validate.js.
- Tests: 92 (previously 89).

### v0.1.0 — Bulk id list rules in validate.js

- What: BULK_IDS_MAX (50) and assertBulkIds() — each entry must match the id pattern, the list is capped, duplicates are refused and it must not repeat the primary id; checked before any hermes call.
- Why: weitere_ids opens one call to many cards; without a per-entry pattern check and a cap, bulk arguments would bypass the hardening every single id already gets.
- Key files: src/validate.js.
- Tests: 81 (previously 79).

### v0.1.0 — Review and claim lifecycle tools

- What: kanban_request_changes {profil, id, grund required} → `request-changes -- <id> <grund>`; kanban_reopen_review → `reopen-review [--reason=<grund>] -- <id>` with the resulting-status read-back; kanban_reclaim → `reclaim [--reason=<grund>] -- <id>` (description warns it interrupts the running worker); kanban_reassign → `reassign [--reclaim] -- <id> <zugewiesen_an>` via vorher_reclaim.
- Why: reviewers and operators could approve or park cards but not send them back, reopen a review, release a stuck claim or move a card between profiles — all four exist in the CLI (--help verified).
- Key files: src/tools.js, src/index.js.
- Tests: 85 (previously 81).

### v0.1.0 — kanban_unlink, kanban_archive and weitere_ids bulk support

- What: unlink mirrors link; archive uses repeated positionals and deliberately omits hermes' `--rm` permanent delete; set_status (scheduled/ready/blocked via `--ids`, done via repeated ids), unblock and archive accept weitere_ids (validated by assertBulkIds, refused for review which takes one id); bulk answers report hermes' output unchanged, so the unblock read-back is skipped in bulk mode.
- Why: closing a card, releasing claims and removing edges one card per call forced N calls for board clean-up; hermes supports bulk natively and the response must not be rewritten.
- Key files: src/tools.js, src/index.js, test/fixtures/stub.mjs unchanged.
- Tests: 89 (previously 85).

### v0.1.0 — Separate timeout budget for auxiliary-LLM calls

- What: config gained HKM_LLM_TIMEOUT_MS (default 120000, same integer rule as HKM_TIMEOUT_MS); runHermes/kanbanCall accept a per-call opts.timeoutMs override so one call can use the LLM budget without raising everyone's.
- Why: hermes specify/decompose drive an auxiliary model and can plausibly exceed the 30 s default; raising the global default would mask genuinely stuck ordinary calls.
- Key files: src/config.js, src/hermes.js.
- Tests: 70 (previously 68).

### v0.1.0 — set_status: scheduled target and grund reason

- What: SET_STATUSES gained "scheduled" (mapped to `schedule -- <id> [reason]`); the new optional grund rides as hermes' positional free-text reason for schedule/promote/block only and is refused with a validation error for targets whose subcommand takes none.
- Why: scheduled was unreachable from this server, and silently dropping a reason would lie about what hermes recorded (--help confirms which subcommands take one).
- Key files: src/validate.js, src/tools.js, src/index.js.
- Tests: 72 (previously 70).

### v0.1.0 — New tool kanban_unblock with resulting-status read-back

- What: kanban_unblock {profil, id, grund?} maps to `unblock [--reason=<grund>] -- <id>`; after success the card is read back via `show --json` and the answer states "resulting status: ready|todo"; a failed read-back keeps ok:true and adds a note.
- Why: blocked/scheduled cards could not be released from this server, and hermes lands them in ready or todo depending on open parents — the client needs to know where it actually went.
- Key files: src/tools.js, src/index.js, test/fixtures/stub.mjs.
- Tests: 75 (previously 72).

### v0.1.0 — New tools kanban_specify and kanban_decompose

- What: {profil, id} each map to `specify --json -- <id>` / `decompose --json -- <id>`, run under cfg.llmTimeoutMs via the per-call override, and pass hermes errors (e.g. auxiliary model not configured) through verbatim.
- Why: cards parked in triage had no release path through this server; both subcommands exist in hermes and drive its auxiliary LLM.
- Key files: src/tools.js, src/index.js.
- Tests: 77 (previously 75).

### v0.1.0 — kanban_create startstatus 'scheduled' via create+schedule two-step

- What: START_STATUSES/index enum gained "scheduled"; the documented sequence creates with --initial-status=blocked and immediately schedules the returned id (optional grund = schedule reason, rejected without scheduled). Step-two failure answers ok:false naming the id and that the card exists as blocked; success reports the read-back status.
- Why: hermes create has no flag for a scheduled initial status (--help lists only blocked/running), so parking must be a two-step — and a half-applied park must never look like success.
- Key files: src/tools.js, src/index.js, test/fixtures/stub.mjs.
- Tests: 79 (previously 77).

### v0.1.0 — Empty-output guard: kanban_link covered over MCP too

- What: the integration test now drives kanban_link through the silent hermes stub as well (alongside comment/assign/edit/set_status) and checks that normal stub output passes through unchanged for comment, link and set_status; no behaviour change in src — the okText/toResult guard already guarantees one non-empty text entry per call.
- Why: a card reported the old -32602 "content[0]: expected string at text" symptom again; reproducing with the silent stub against the pre-guard tree confirmed the cause (JSON.stringify(undefined) in toResult), current main answers "ok: …", but kanban_link was missing from the MCP-level empty-output loop.
- Key files: test/integration.test.mjs.
- Tests: 68 (count unchanged; two more write tools asserted over MCP).

### v0.1.0 — Review fix: honest release paths for parked cards

- What: kanban_create's description and the README now name the real release path per park option — `blocked` releases via `kanban_set_status ready` (promote), while a card parked in `triage` can only be moved by hermes' own specifier (`hermes kanban specify`, not wrapped here); `pfad` without `arbeitsbereich` is now refused instead of silently ignored, with one added rejection assertion.
- Why: three user-facing spots promised "release via ready/assign" for triage cards, but hermes rejects promoting them ("promote only applies to 'todo' or 'blocked'") and assign never changes status (review round 1).
- Key files: src/index.js, src/tools.js, README.md, test/tools.test.mjs.
- Tests: 68 (count unchanged; one assertion added).

### v0.1.0 — Parked creation, workspaces, assign and edit

- What: kanban_create gained startstatus (triage via --triage, blocked via --initial-status=blocked; todo refused with guidance) and arbeitsbereich/pfad (--workspace=scratch|worktree|dir:<abs path>, dir path validated before any spawn); new tools kanban_assign (assign -- id profile, status-preserving) and kanban_edit (edit --title/--body); kanban_set_status now rejects triage as well as todo with the real hermes path named; write tools always return a non-empty text line ("ok: …") when hermes prints nothing.
- Why: clients must be able to create a card parked out of the dispatcher's reach, flesh it out and release it later; every card previously landed in ready immediately and always in workspace scratch. An empty hermes stdout once produced an invalid MCP result (-32602).
- Key files: src/validate.js, src/tools.js, src/index.js, test/tools.test.mjs, test/integration.test.mjs, README.md.
- Tests: 68 (previously 58).

### v0.1.0 — kanban_get hides heartbeat events by default

- What: kanban_get drops events with kind "heartbeat" unless the new optional boolean heartbeats=true is passed; when it drops any, the answer carries their count in heartbeats_omitted; everything else (task, comments, links, other events) is untouched.
- Why: long-running cards accumulate over a hundred heartbeat entries and bloat the answer for an MCP client.
- Key files: src/tools.js, src/index.js, test/fixtures/stub.mjs, test/tools.test.mjs, README.md.
- Tests: 58 (previously 56).

### v0.1.0 — Profile per call instead of an allow-list

- What: removed the profile allow-list and its startup check; src/profiles.js now checks the regex and the existence on every tool call (directory with an identity marker, no tombstone; "default" = the root itself); session loading follows the same resolution; new read-only tool profiles_list.
- Why: a profile should be usable without a restart and without startup configuration; the allow-list was a second, easily outdated picture of reality.
- Key files: src/profiles.js, src/config.js, src/tools.js, src/sessions.js, src/index.js, test/profiles.test.mjs.
- Tests: 56 (previously 45).
