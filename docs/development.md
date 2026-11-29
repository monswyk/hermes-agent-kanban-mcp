# Development log

## Current state

v0.1.0 plus parked cards and workspaces: MCP server (stdio) for Hermes kanban and session reading; 11 tools, 68 tests green. No profile allow-list at startup anymore — it was replaced by an existence check on every call.

## Entries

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
