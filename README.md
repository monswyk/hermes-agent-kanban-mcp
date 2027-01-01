# hermes-agent-kanban-mcp

[![hermes-agent-kanban-mcp MCP server](https://glama.ai/mcp/servers/monswyk/hermes-agent-kanban-mcp/badges/score.svg)](https://glama.ai/mcp/servers/monswyk/hermes-agent-kanban-mcp)

An MCP (Model Context Protocol) server over **stdio** that lets any MCP client read and manage the [hermes-agent](https://github.com/nousresearch/hermes-agent) kanban board and browse its session history.

Use it to control Hermes Agent work from Claude Desktop or another MCP client: create tasks, assign them to Hermes workers, follow their runs and logs, and review the results. It needs no dashboard, no open port and no API key.

## Contents

- [What you can do with it](#what-you-can-do-with-it)
- [Why this exists](#why-this-exists)
- [Requirements](#requirements)
- [Installation](#installation)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [Tool reference](#tool-reference)
  - [Argument names](#argument-names)
- [Security model](#security-model)
- [Client setup](#client-setup)
- [Try it on Glama](#try-it-on-glama)
- [Limitations and honest notes](#limitations-and-honest-notes)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [License](#license)

## What you can do with it

- **Assign tasks to Hermes workers:** create cards, set the assignee, model and priority, and link cards into chains (`kanban_create`, `kanban_assign`, `kanban_link`).
- **Follow the work:** read worker logs, run history, diagnostics and board statistics (`kanban_log`, `kanban_runs`, `kanban_diagnostics`, `kanban_stats`).
- **Review results:** request changes, reopen a review, or set a card to done (`kanban_request_changes`, `kanban_reopen_review`, `kanban_set_status`).
- **Read Hermes Agent session history:** list the sessions of a profile and read their last messages, strictly read-only (`sessions_list`, `session_read`).

It does not chat with Hermes, send messages or answer approvals. Hermes' own `mcp-serve` plugin covers that, and both servers can run side by side.

## Why this exists

Hermes' own MCP mode is the `mcp-serve` plugin (`hermes plugins install mcp-serve`, formerly built into core as `hermes mcp serve`). Its catalog entry describes it as messaging-centric — list and read conversations, poll events, send messages, answer approvals — and states that "terminal, file and kanban tools are never exposed". There is therefore no official MCP path to board management. Session browsing in a machine-readable form (listing with metadata, last N messages) is not part of it either. This server fills exactly those two gaps: every kanban write goes through the official `hermes` CLI via `child_process.execFile` — never a shell, never direct database writes — and the session store is opened strictly read-only.

## Requirements

- Node.js **>= 22.5** (uses the built-in `node:sqlite` module; also declared in `package.json` engines)
- Hermes Agent CLI installed and working (`hermes --version`)
- The Hermes profiles you want to drive must exist in the Hermes home — that is the only gate; there is no list of profiles to configure up front

## Installation

No installation step is needed when the MCP client starts the server through `npx` (see [Client setup](#client-setup)):

```bash
npx -y @monswyk/hermes-agent-kanban-mcp
```

Or run it from a clone:

```bash
git clone https://github.com/monswyk/hermes-agent-kanban-mcp.git
cd hermes-agent-kanban-mcp
npm install
```

The only runtime dependencies are `@modelcontextprotocol/sdk` and `zod`.

## Quick start

1. Check `node --version` (>= 22.5) and `hermes --version`.
2. Point an MCP client at the server, for example Claude Desktop (see [Client setup](#client-setup)) or any other client that launches stdio servers.
3. Make the first call — `profiles_list` takes no arguments and returns the profiles that exist right now:

```json
{}
```

```json
{ "profiles": ["default", "researcher-a"] }
```

If the list is empty or a profile is missing, check `HKM_HERMES_HOME` (see [Configuration](#configuration)).

## Configuration

All configuration happens through environment variables:

| Variable             | Required | Default     | Meaning                                                                                                                                                                                                                                                                                                                                      |
| -------------------- | -------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HKM_HERMES_BIN`     | no       | `hermes`    | Path to the hermes binary used for every `hermes -p <profile> …` call. A bare name must be resolvable in the child's `PATH`.                                                                                                                                                                                                                 |
| `HKM_HERMES_HOME`    | no       | auto-detect | Hermes home root: it holds `state.db` (profile `default`) and `profiles/<name>/state.db` (named profiles). Used for session reads; when set, it is also passed to hermes child processes as `HERMES_HOME` (some installs need this to resolve `-p <profile>`).                                                                               |
| `HKM_TIMEOUT_MS`     | no       | `30000`     | Timeout per hermes invocation. Must be an integer between 100 and 600000; anything else makes the server exit at startup with `HKM_TIMEOUT_MS must be an integer between 100 and 600000`.                                                                                                                                                    |
| `HKM_LLM_TIMEOUT_MS` | no       | `120000`    | Timeout for the two tools that drive hermes' auxiliary LLM (`kanban_specify`, `kanban_decompose`); they can legitimately run far longer than other calls. Same integer rule and range as `HKM_TIMEOUT_MS`; every other tool keeps using it.                                                                                                  |
| `HERMES_HOME`        | no       | —           | Hermes' own variable, read as an input only: when `HKM_HERMES_HOME` is unset the server uses it to locate the store root (a `…/profiles/<name>` path resolves to its parent root). The server forwards no environment variables to hermes beyond `PATH`, `HOME` and `HERMES_HOME` — and the latter only when derived from `HKM_HERMES_HOME`. |

Auto-detection order for the Hermes home: `HKM_HERMES_HOME` → a plausible `HERMES_HOME` of the running process (if it points inside a `profiles/<name>` directory, the parent root is used) → `~/.hermes`.

**The profile is not configured at all.** Every tool call carries a `profile` argument and the server acts on that profile's kanban. On each call it checks that the name is well-formed and that the profile really exists in the Hermes home, exactly as hermes itself decides (`profiles/<name>` directory with an identity marker — one of `config.yaml`, `.env`, `SOUL.md`, `profile.yaml`, `auth.json`, `state.db` — and no delete tombstone under `profiles/.deleted/`; `default` is the root itself). A profile created after the server started is usable immediately — no restart, no reconfiguration. `profiles_list` shows what currently exists.

## Tool reference

Twenty-eight tools are exposed. Every result arrives as a single text content block: successful calls pretty-print JSON (2-space indent) or pass through hermes' stdout line for line; when a write subcommand succeeds without printing anything, the server returns a synthesized `ok: …` line rather than an empty block; failed calls arrive with the MCP error flag set and one plain-text message. The tables below list each argument's type, whether it is required, and its limits as enforced in `src/validate.js` and `src/index.js`.

Common patterns: `profile` always matches `^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$`; task ids match the same pattern; a value that starts with `-` is never a valid name or id.

Global argument `board`: every kanban tool additionally takes the optional board slug (same id pattern) and passes it to hermes as the global option `--board=<slug>` — an option of the `kanban` command itself, therefore placed before the subcommand. Without `board` nothing changes: the call is not scoped server-side but resolves entirely inside the hermes child (its own environment, then the persisted current board in `<root>/kanban/current`, then `default`). The server deliberately forwards only `PATH`, `HOME` and `HERMES_HOME` to every child, so a `HERMES_KANBAN_BOARD` (or `HERMES_KANBAN_DB`) set on the server process is ignored — `board` is the only way to address a board other than the current one. A slug that does not exist fails the call with hermes' `board '<slug>' does not exist` message; boards are never created implicitly, and creating or switching them stays a hermes-CLI action (`kanban_boards` only lists). The three store tools (`profiles_list`, `sessions_list`, `session_read`) carry no `board` — sessions live per profile while boards live per shared Hermes root, so there is nothing for the slug to scope there.

### kanban_list

| Argument   | Type    | Required | Limits                                                                                                                                                     |
| ---------- | ------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profile`  | string  | yes      | `^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$`, must exist                                                                                                            |
| `board`    | string  | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro                                                  |
| `status`   | string  | no       | one of `archived`, `blocked`, `done`, `ready`, `review`, `running`, `scheduled`, `todo`, `triage`                                                          |
| `assignee` | string  | no       | id pattern; filters to cards assigned to this name (hermes `--assignee`)                                                                                   |
| `tenant`   | string  | no       | 1–200 characters, must not start with `-`; tenant namespace filter (hermes `--tenant`)                                                                     |
| `archived` | boolean | no       | `true` also lists archived cards (hermes `--archived`, a bare flag)                                                                                        |
| `sort`     | string  | no       | one of `assignee`, `completed-desc`, `created`, `created-desc`, `priority`, `priority-desc`, `status`, `title`, `updated` (the choices of hermes `--sort`) |
| `compact`  | boolean | no       | default `false`; see below                                                                                                                                 |

Hermes command: `hermes -p <profile> kanban list [--status=…] [--assignee=…] [--tenant=…] [--archived] [--sort=…] --json`.
Returns: JSON array of task objects. The full rows contain complete card bodies and get very large on a busy board — for an overview pass `compact: true`, which returns per card only `id`, `title`, `status`, `assignee`, `priority`, `created_at`, `started_at` and `completed_at` (keys hermes omits stay absent). Use `kanban_get` for the details of one card.
`profile` is not a card filter: it selects which hermes answers, and every profile reads the same board (Hermes keeps boards in the shared Hermes root, see Limitations), so the result contains the cards of all profiles. Narrow the set with `assignee`, `tenant`, `status` or `archived`, and keep output small with `compact: true`.

```json
{ "profile": "default", "assignee": "researcher-a", "compact": true }
```

```json
[ { "id": "t_1", "title": "One", "status": "ready", "assignee": "researcher-a", "priority": 0, "created_at": 1796488693 } ]
```

### kanban_get

| Argument     | Type    | Required | Limits                                                                                                    |
| ------------ | ------- | -------- | --------------------------------------------------------------------------------------------------------- |
| `profile`    | string  | yes      | as above, must exist                                                                                      |
| `board`      | string  | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro |
| `id`         | string  | yes      | id pattern                                                                                                |
| `heartbeats` | boolean | no       | default `false`                                                                                           |

Hermes command: `hermes -p <profile> kanban show --json -- <id>`.
Returns: one task view (`task`, `latest_summary`, `parents`, `children`, `comments`, `events`, `runs`). Heartbeat events are dropped by default and their count reported as `heartbeats_omitted`; `heartbeats: true` keeps hermes' output untouched. A card without heartbeat events is returned unchanged.

```json
{ "profile": "default", "id": "t_1" }
```

```json
{
  "task": { "id": "t_1", "title": "One", "status": "running", "…": "…" },
  "parents": ["t_p"],
  "children": [],
  "comments": [ { "author": "a", "body": "b" } ],
  "events": [ { "kind": "created" }, { "kind": "claimed" } ],
  "heartbeats_omitted": 3
}
```

### kanban_create

| Argument              | Type                      | Required | Limits                                                                                                                                                                                                                                                                                                                          |
| --------------------- | ------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profile`             | string                    | yes      | as above, must exist                                                                                                                                                                                                                                                                                                            |
| `board`               | string                    | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro                                                                                                                                                                                                                       |
| `title`               | string                    | yes      | 1–200 characters                                                                                                                                                                                                                                                                                                                |
| `body`                | string                    | no       | ≤ 10000 characters                                                                                                                                                                                                                                                                                                              |
| `assignee`            | string                    | no       | id pattern; hermes decides whether the name can be assigned                                                                                                                                                                                                                                                                     |
| `parents`             | string[]                  | no       | each entry matches the id pattern                                                                                                                                                                                                                                                                                               |
| `initial_status`      | string                    | no       | one of `triage`, `blocked`, `scheduled`, `todo` — parks the new card out of the dispatcher's reach; `todo` is rejected at runtime (see below)                                                                                                                                                                                   |
| `reason`              | string                    | no       | ≤ 10000 characters; only with `initial_status: "scheduled"` — used as hermes' schedule reason, refused anywhere else                                                                                                                                                                                                            |
| `workspace`           | string                    | no       | one of `scratch`, `worktree`, `dir` — the workspace kind for the worker                                                                                                                                                                                                                                                         |
| `path`                | string                    | no       | only with `workspace: "dir"`: absolute path, `..`-free, existing directory (checked before hermes runs)                                                                                                                                                                                                                         |
| `priority`            | number                    | no       | integer -1000000 to 1000000; dispatcher tiebreaker, higher is picked sooner (hermes `--priority`)                                                                                                                                                                                                                               |
| `skills`              | string[]                  | no       | at most 20 entries, each the id pattern; each becomes one hermes `--skill` (skill names installed for the assigned profile)                                                                                                                                                                                                     |
| `max_runtime`         | number or duration string | no       | whole seconds as integer (`300`) or a unit duration (`90s`, `30m`, `2h`, `1d`, `1.5h`); pattern `^(?:[0-9]+|[0-9]+(\.[0-9]+)?[smhd])$` — a bare value must be whole (the CLI parses it with `int()`) and the value hermes floors to whole seconds must reach 1s (`0.5s` refused); per-task runtime cap (hermes `--max-runtime`) |
| `max_retries`         | number                    | no       | integer 1 to 1000; failures before the card auto-blocks — `1` trips on the first failure; hermes itself refuses `0` (hermes `--max-retries`)                                                                                                                                                                                    |
| `model`               | string                    | no       | model id, pattern `^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,199}$` (hermes `--model`)                                                                                                                                                                                                                                                    |
| `provider`            | string                    | no       | same pattern as `model`; only together with `model` — refused alone, as hermes refuses `--provider` without `--model`                                                                                                                                                                                                           |
| `completion_contract` | string                    | no       | `local-only`, `OWNER/REPO`, or an exact `https://github.com/OWNER/REPO/pull/N` URL (hermes `--completion-contract`)                                                                                                                                                                                                             |
| `goal`                | boolean                   | no       | `true` adds the bare hermes `--goal` flag (worker runs in a goal loop until a judge agrees the card is done)                                                                                                                                                                                                                    |
| `goal_max_turns`      | number                    | no       | integer 1 to 1000; turn budget for the goal loop, only with `goal: true` (hermes `--goal-max-turns`)                                                                                                                                                                                                                            |
| `project`             | string                    | no       | id pattern; links the card to a project, whose repo then backs worktree tasks (hermes `--project`)                                                                                                                                                                                                                              |
| `branch`              | string                    | no       | 1-255 characters validated like git's `check-ref-format` (no `..`, no `@{`, no leading/trailing `/`); branch name for worktree tasks (hermes `--branch`)                                                                                                                                                                        |
| `tenant`              | string                    | no       | 1-200 characters, must not start with `-`; tenant namespace (hermes `--tenant`)                                                                                                                                                                                                                                                 |
| `idempotency_key`     | string                    | no       | 1-200 characters, must not start with `-`; an existing non-archived card with the same key is returned instead of creating a duplicate (hermes `--idempotency-key`)                                                                                                                                                             |

Hermes command: `hermes -p <profile> kanban create [--body=…] [--assignee=…] [--parent=…]… [--workspace=scratch|worktree|dir:<path>] [--triage | --initial-status=blocked] [--priority=N] [--tenant=…] [--project=…] [--branch=…] [--idempotency-key=…] [--max-runtime=…] [--max-retries=N] [--skill=…]… [--model=…] [--provider=…] [--completion-contract=…] [--goal] [--goal-max-turns=N] --json -- <title>`.
Returns: JSON object of the created task.

```json
{ "profile": "default", "title": "Write changelog", "assignee": "writer" }
```

```json
{ "id": "t_new", "title": "Write changelog", "status": "ready", "…": "…" }
```

**Parked cards — create, flesh out, release.** A card with an assignee normally lands in `ready` and the dispatcher starts it right away. To prepare a card first, park it at creation: `initial_status: "blocked"` (`--initial-status=blocked`), `initial_status: "triage"` (`--triage`) or `initial_status: "scheduled"` — all keep the card out of reach even together with an assignee. Flesh it out with `kanban_edit` (title/body can be replaced in every non-archived status) and `kanban_comment`. The release path then depends on the park option. A `blocked` card is released via `kanban_set_status` to `ready` or via `kanban_unblock`. There is no create flag for `scheduled`: the server creates the card blocked and immediately parks it with hermes `schedule` (the optional `reason` becomes hermes' reason comment); `kanban_unblock` releases it again, and if the scheduling step fails the answer names the id and states that the card exists as `blocked`. A `triage` card is released by `kanban_specify` or `kanban_decompose`, which run hermes' auxiliary LLM. A card created with an unfinished parent lands in `todo` on its own and is promoted automatically when the parents complete — that is hermes' only path into `todo`, which is why `initial_status: "todo"` is refused with guidance instead of inventing one.

**Workspaces.** Without `workspace` hermes keeps its default (`scratch`; on a project-scoped board the project's worktree). `worktree` asks for a git worktree; this server never sends a path with it because hermes does not expect one there. `dir` runs the worker in an existing directory given via `path`.

**Dispatch options.** The remaining hermes create flags map one by one; see the table for the exact limits. Combinations hermes itself refuses are rejected here before anything spawns: `provider` without `model`, and `goal_max_turns` unless `goal: true`. `max_runtime` takes plain whole seconds as a JSON number (`300`) or the spelled form (`90s`, `30m`, `2h`, `1d`, `1.5h`); a bare value must be whole because the CLI parses it with `int()`, and the cap hermes floors to whole seconds must reach at least 1s — a `0.5s` cap would store 0 and SIGTERM the worker on the next dispatcher tick, so it is refused here first. `max_retries` starts at 1 because hermes itself refuses `--max-retries=0`.

### kanban_link

| Argument    | Type   | Required | Limits                                                                                                    |
| ----------- | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `profile`   | string | yes      | as above, must exist                                                                                      |
| `board`     | string | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro |
| `parent_id` | string | yes      | id pattern                                                                                                |
| `child_id`  | string | yes      | id pattern                                                                                                |

Hermes command: `hermes -p <profile> kanban link -- <parent_id> <child_id>`.
Returns: hermes' stdout line as plain text.

```json
{ "profile": "default", "parent_id": "t_p", "child_id": "t_c" }
```

```text
Linked t_p -> t_c
```

### kanban_unlink

Same arguments as `kanban_link`. Hermes command: `hermes -p <profile> kanban unlink -- <parent_id> <child_id>` — the mirror of `link`: it removes that parent→child edge. Hermes' own note about what the removal changes for the child (e.g. a card held in `todo` by that parent) is returned as-is.

```json
{ "profile": "default", "parent_id": "t_p", "child_id": "t_c" }
```

```text
Unlinked t_p -> t_c
```

### kanban_comment

| Argument  | Type   | Required | Limits                                                                                                    |
| --------- | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `profile` | string | yes      | as above, must exist                                                                                      |
| `board`   | string | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro |
| `id`      | string | yes      | id pattern                                                                                                |
| `text`    | string | yes      | 1–10000 characters                                                                                        |

Hermes command: `hermes -p <profile> kanban comment -- <id> <text>`.
Returns: hermes' stdout line as plain text.

```json
{ "profile": "default", "id": "t_1", "text": "Blocked on API keys." }
```

```text
Comment added to t_1
```

### kanban_assign

| Argument   | Type   | Required | Limits                                                                                                    |
| ---------- | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `profile`  | string | yes      | as above, must exist                                                                                      |
| `board`    | string | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro |
| `id`       | string | yes      | id pattern                                                                                                |
| `assignee` | string | yes      | profile name or `'none'` to unassign                                                                      |

Hermes command: `hermes -p <profile> kanban assign -- <id> <assignee>`.
Assigns or reassigns **without touching the status** — a parked card stays parked. Refused while the card runs under a live claim (hermes rejects it; the error is passed through).

```json
{ "profile": "default", "id": "t_new", "assignee": "worker" }
```

```text
Assigned t_new to worker
```

### kanban_edit

| Argument   | Type   | Required | Limits                                                                                                                                           |
| ---------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `profile`  | string | yes      | as above, must exist                                                                                                                             |
| `board`    | string | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro                                        |
| `id`       | string | yes      | id pattern                                                                                                                                       |
| `title`    | string | no       | 1–200 characters                                                                                                                                 |
| `body`     | string | no       | ≤ 10000 characters; replaces the whole body (hermes has no append)                                                                               |
| `priority` | number | no       | integer -1000000 to 1000000; new dispatcher tiebreaker (hermes `--priority`)                                                                     |
| `result`   | string | no       | ≤ 10000 characters; result text (hermes `--result`)                                                                                              |
| `summary`  | string | no       | ≤ 10000 characters; outcome summary (hermes `--summary`)                                                                                         |
| `metadata` | object | no       | plain JSON object (never an array, never empty), at most 20000 characters once serialized — it travels as one argv token (hermes `--metadata=…`) |

At least one of the six fields is required. Hermes command: `hermes -p <profile> kanban edit [--title=…] [--body=…] [--priority=N] [--result=…] [--summary=…] [--metadata=…] -- <id>`. `result`, `summary` and `metadata` double as recovery fields: they fill the result, summary and per-run metadata of an already completed card. Works in every non-archived status — the way to flesh out a parked card before releasing it.

```json
{ "profile": "default", "id": "t_new", "body": "Full spec with acceptance criteria." }
```

```text
Edited t_new
```

### kanban_set_model

| Argument   | Type   | Required | Limits                                                                                                                                                                   |
| ---------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `profile`  | string | yes      | as above, must exist                                                                                                                                                     |
| `board`    | string | no       | id pattern; global board option, see above                                                                                                                               |
| `id`       | string | yes      | id pattern                                                                                                                                                               |
| `model`    | string | no       | pattern `^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,199}$`; omit to clear the override — the clear words `none`/`null` (any case) clear identically and are never stored as a model |
| `provider` | string | no       | same pattern; only together with a real `model` — a clear word does not count as one                                                                                     |

Hermes command: `hermes -p <profile> kanban set-model [--provider=…] -- <id> [model]`. Sets (or clears) which model the card's workers run on. The override applies on the **next** dispatch — a worker already running is unaffected, and clearing makes the card fall back to its profile's configured model. A clear word is normalized to an omitted `model`: argv carries no model token and the answer reports a clear, never a model named `none`. A provider without a model is refused locally (hermes itself errors `provider_override requires a model_override`), and hermes refuses archived cards.

```json
{ "profile": "default", "id": "t_1", "model": "qwen3-235b", "provider": "openrouter" }
```

```text
Set model override on t_1: openrouter:qwen3-235b (applies on next dispatch)
```

### kanban_set_status

| Argument    | Type     | Required | Limits                                                                                                                                               |
| ----------- | -------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profile`   | string   | yes      | as above, must exist                                                                                                                                 |
| `board`     | string   | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro                                            |
| `id`        | string   | yes      | id pattern                                                                                                                                           |
| `status`    | string   | yes      | one of `scheduled`, `ready`, `review`, `done`, `blocked`, `todo`, `triage` — but `todo` and `triage` are rejected at runtime (see below)             |
| `reason`    | string   | no       | ≤ 10000 characters; hermes' reason note, accepted only with `scheduled`, `ready` and `blocked` — refused elsewhere instead of being silently dropped |
| `extra_ids` | string[] | no       | at most 50 entries, each id pattern, no duplicates and not a repeat of `id`; applies the same transition to several cards (see below)                |

Hermes command per target: `scheduled` → `kanban schedule -- <id> [reason]`, `ready` → `kanban promote -- <id> [reason]`, `review` → `kanban request-review -- <id>`, `done` → `kanban complete -- <id>`, `blocked` → `kanban block -- <id> [reason]`. The optional `reason` is the free-text reason hermes records (for `block` it is also appended as a comment).
With `extra_ids` the same transition runs over several cards in one hermes call, using each subcommand's own bulk form: repeated ids for `done`, and `--ids <further…>` before the primary id for `scheduled`/`ready`/`blocked`. The target `review` takes a single id, so `extra_ids` is refused there with a validation error.
Returns: hermes' stdout line as plain text.

No subcommand moves an existing card to `todo` or into `triage`, so the tool refuses both with an error naming the real path instead of faking it: release a triage card via `kanban_specify` / `kanban_decompose` (park one at creation with `initial_status: "triage"`), and cards with unfinished parents are created in `todo` by hermes itself — `kanban_unblock` lands there too while a parent is open.

```json
{ "profile": "default", "id": "t_1", "status": "done" }
```

```text
Completed t_1
```

### kanban_unblock

| Argument    | Type     | Required | Limits                                                                                                                      |
| ----------- | -------- | -------- | --------------------------------------------------------------------------------------------------------------------------- |
| `profile`   | string   | yes      | as above, must exist                                                                                                        |
| `board`     | string   | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro                   |
| `id`        | string   | yes      | id pattern                                                                                                                  |
| `reason`    | string   | no       | ≤ 10000 characters; recorded by hermes as the unblock reason (`--reason=<reason>`)                                          |
| `extra_ids` | string[] | no       | at most 50 entries, each id pattern, no duplicates and not a repeat of `id`; releases several cards in one call (see below) |

Hermes command: `kanban unblock [--reason=<reason>] -- <id>`. Releases a card parked in `blocked` or `scheduled`; hermes moves it to `ready`, or keeps it in `todo` while an unfinished parent remains. The tool then reads the card back with `show --json` and appends `resulting status: ready` (or `todo`). A failed read-back never turns the successful release into an error — it adds a note instead.
With `extra_ids` all named cards are released in one call (`unblock … -- <id> <further…>`); the answer then reports hermes' own per-id lines unchanged, without a read-back.

```json
{ "profile": "default", "id": "t_1" }
```

```text
Unblocked t_1
resulting status: ready
```

### kanban_specify

| Argument  | Type   | Required | Limits                                                                                                    |
| --------- | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `profile` | string | yes      | as above, must exist                                                                                      |
| `board`   | string | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro |
| `id`      | string | yes      | id pattern                                                                                                |

Hermes command: `kanban specify --json -- <id>`. hermes' auxiliary specifier LLM fleshes out a card parked in `triage` and promotes it to `todo`; the JSON answer is returned as-is. Because this call drives an LLM it runs under its own timeout budget (`HKM_LLM_TIMEOUT_MS`, default 120 s). Hermes errors — e.g. no auxiliary model configured — pass through verbatim.

### kanban_decompose

Same arguments as `kanban_specify`. Hermes command: `kanban decompose --json -- <id>`. Instead of promoting one card, hermes' auxiliary LLM turns a triage card into a graph of child tasks; same timeout budget and error pass-through as `kanban_specify`.

### kanban_request_changes

| Argument  | Type   | Required | Limits                                                                                                    |
| --------- | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `profile` | string | yes      | as above, must exist                                                                                      |
| `board`   | string | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro |
| `id`      | string | yes      | id pattern                                                                                                |
| `reason`  | string | yes      | 1–10000 characters; the concrete changes hermes records for the implementer                               |

Hermes command: `hermes -p <profile> kanban request-changes -- <id> <reason>` — the reviewer verdict: it returns the **active review run** to its implementer with `reason` as the required changes. A card merely sitting in status `review` has no active run; hermes then refuses (`task is not in an active review run`) and that line is passed through unchanged.

```json
{ "profile": "default", "id": "t_1", "reason": "Add the bulk tests first." }
```

### kanban_reopen_review

| Argument  | Type   | Required | Limits                                                                                                    |
| --------- | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `profile` | string | yes      | as above, must exist                                                                                      |
| `board`   | string | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro |
| `id`      | string | yes      | id pattern                                                                                                |
| `reason`  | string | no       | ≤ 10000 characters; recorded by hermes as a comment before reopening (`--reason=<reason>`)                |

Hermes command: `hermes -p <profile> kanban reopen-review [--reason=<reason>] -- <id>` — sends a card sitting in `review` back for changes without a verdict. Like `kanban_unblock`, where the card lands is hermes' decision (`ready`, or `todo` while an unfinished parent remains), so the tool reads the card back and states the resulting status.

```json
{ "profile": "default", "id": "t_1", "reason": "Still needs the read-back test." }
```

```text
Reopened t_1: Still needs the read-back test.
resulting status: ready
```

### kanban_reclaim

| Argument  | Type   | Required | Limits                                                                                                    |
| --------- | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `profile` | string | yes      | as above, must exist                                                                                      |
| `board`   | string | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro |
| `id`      | string | yes      | id pattern                                                                                                |
| `reason`  | string | no       | ≤ 10000 characters; recorded by hermes on the reclaimed event (`--reason=<reason>`)                       |

Hermes command: `hermes -p <profile> kanban reclaim [--reason=<reason>] -- <id>` — releases an active worker claim. **This interrupts the running worker**: its claim is released and the card returns to `ready`. Reclaiming a card that is not running yields hermes' own note, passed through.

### kanban_reassign

| Argument        | Type    | Required | Limits                                                                                                    |
| --------------- | ------- | -------- | --------------------------------------------------------------------------------------------------------- |
| `profile`       | string  | yes      | as above, must exist                                                                                      |
| `board`         | string  | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro |
| `id`            | string  | yes      | id pattern                                                                                                |
| `assignee`      | string  | yes      | id pattern; `'none'` unassigns                                                                            |
| `reclaim_first` | boolean | no       | default `false`; adds hermes' `--reclaim` (see below)                                                     |

Hermes command: `hermes -p <profile> kanban reassign [--reclaim] -- <id> <assignee>` — moves the card to another profile without changing its status. While the card runs under a live claim, hermes requires `--reclaim`: set `reclaim_first: true` for that (it releases the active claim first and thereby interrupts the running worker); without it hermes refuses and the error is passed through.

### kanban_archive

| Argument    | Type     | Required | Limits                                                                                                          |
| ----------- | -------- | -------- | --------------------------------------------------------------------------------------------------------------- |
| `profile`   | string   | yes      | as above, must exist                                                                                            |
| `board`     | string   | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro       |
| `id`        | string   | yes      | id pattern                                                                                                      |
| `extra_ids` | string[] | no       | at most 50 entries, each id pattern, no duplicates and not a repeat of `id`; archives several cards in one call |

Hermes command: `hermes -p <profile> kanban archive -- <id> [further ids]`. Archived cards leave the board's active views but stay on the board — readable with `kanban_list` `status: "archived"`. Hermes' permanent-delete mode (`--rm`) is deliberately not exposed.

### kanban_stats

| Argument  | Type   | Required | Limits                                                                                                    |
| --------- | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `profile` | string | yes      | as above, must exist                                                                                      |
| `board`   | string | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro |

Hermes command: `hermes -p <profile> kanban stats --json`. Read-only.
Returns: JSON object with per-status counts (`by_status`), per-assignee per-status counts (`by_assignee`) and `oldest_ready_age_seconds` — how long the oldest ready card has been waiting, `null` when nothing is ready.

```json
{ "profile": "default" }
```

```json
{ "by_status": { "ready": 2, "running": 1 }, "by_assignee": { "researcher-a": { "ready": 2 } },
  "oldest_ready_age_seconds": 45, "now": 1796495541 }
```

### kanban_runs

| Argument  | Type   | Required | Limits                                                                                                    |
| --------- | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `profile` | string | yes      | as above, must exist                                                                                      |
| `board`   | string | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro |
| `id`      | string | yes      | id pattern                                                                                                |

Hermes command: `hermes -p <profile> kanban runs --json -- <id>`. Read-only.
Returns: JSON array with one entry per attempt — `{id, profile, status, outcome, started_at, ended_at, summary, error, metadata, …}`; the newest run is last. Hermes' optional `--state-type`/`--state-name` run filters are not exposed here.

```json
{ "profile": "default", "id": "t_1" }
```

### kanban_context

| Argument  | Type   | Required | Limits                                                                                                    |
| --------- | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `profile` | string | yes      | as above, must exist                                                                                      |
| `board`   | string | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro |
| `id`      | string | yes      | id pattern                                                                                                |

Hermes command: `hermes -p <profile> kanban context -- <id>`. Read-only.
Returns the full context a dispatched worker sees for the card — title, body, parent results and comments — as plain text; hermes has no JSON mode for it, so the answer passes through unchanged and can be large.

```json
{ "profile": "default", "id": "t_1" }
```

### kanban_log

| Argument  | Type    | Required | Limits                                                                                                    |
| --------- | ------- | -------- | --------------------------------------------------------------------------------------------------------- |
| `profile` | string  | yes      | as above, must exist                                                                                      |
| `board`   | string  | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro |
| `id`      | string  | yes      | id pattern                                                                                                |
| `last_n`  | integer | no       | default 200, range 1–1000                                                                                 |

Hermes command: `hermes -p <profile> kanban log --tail=<byte budget> -- <id>` (the byte budget is the standard output cap of this server). Read-only.
Returns the worker log as text, tail-capped to the last `last_n` lines; when older lines were dropped the answer starts with `[last N of M lines]`. A card that never spawned a worker returns hermes' `(no log … — task may not have spawned yet)` line as an error.

```json
{ "profile": "default", "id": "t_1", "last_n": 50 }
```

### kanban_diagnostics

| Argument  | Type   | Required | Limits                                                                                                    |
| --------- | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `profile` | string | yes      | as above, must exist                                                                                      |
| `board`   | string | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro |

Hermes command: `hermes -p <profile> kanban diagnostics --json`. Read-only.
Returns: JSON array of per-task diagnostic entries (warnings, errors and critical issues the dispatcher detected); an empty array means nothing is flagged. Hermes' `--severity`/`--task` filters are not exposed — every severity comes back.

```json
{ "profile": "default" }
```

### kanban_assignees

| Argument  | Type   | Required | Limits                                                                                                    |
| --------- | ------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `profile` | string | yes      | as above, must exist                                                                                      |
| `board`   | string | no       | id pattern; selects the board via the global hermes `--board=<slug>` option, see the Tool reference intro |

Hermes command: `hermes -p <profile> kanban assignees --json`. Read-only.
Returns: JSON array of everyone who can work on this board from hermes' point of view — the union of known profiles and current assignees — each with an `on_disk` flag and per-status task counts. Unlike `profiles_list` (a filesystem scan without counts), this is what hermes itself sees, including assignees that have no profile directory.

```json
{ "profile": "default" }
```

### kanban_boards

| Argument  | Type   | Required | Limits                                                                                           |
| --------- | ------ | -------- | ------------------------------------------------------------------------------------------------ |
| `profile` | string | yes      | as above, must exist                                                                             |
| `board`   | string | no       | id pattern; accepted but without effect here — hermes answers `boards` before applying the scope |

Hermes command: `hermes -p <profile> kanban boards list --json`. Read-only. Hermes dispatches `boards` before applying the global `--board` scope, so the listing always covers every board and the `board` argument changes nothing here.
Returns: JSON array of the boards in the profile's Hermes home with per-status task counts and an `is_current` flag; archived boards are hidden (hermes' `--all` is not used). Switching, creating, deleting or renaming boards is deliberately not exposed by this server — and a per-call `board` slug never creates one either: an unknown slug fails the scoped call with `kanban: board '<slug>' does not exist`.

```json
{ "profile": "default" }
```

### sessions_list

| Argument  | Type    | Required | Limits                  |
| --------- | ------- | -------- | ----------------------- |
| `profile` | string  | yes      | as above, must exist    |
| `limit`   | integer | no       | default 20, range 1–200 |

No hermes call: read-only query of the profile's SQLite session store (`state.db`).
Returns: JSON array of `{id, source, started_at, last_activity_at, first_task_line, message_count}`; timestamps are ISO-8601 seconds, `first_task_line` is the first user line capped at 200 characters.

```json
{ "profile": "default", "limit": 5 }
```

```json
[ { "id": "local-3f2a…", "source": "cli", "started_at": "2026-11-28T21:04:11Z",
    "last_activity_at": "2026-11-28T22:31:02Z", "first_task_line": "Summarize the log.",
    "message_count": 42 } ]
```

### session_read

| Argument     | Type    | Required | Limits                                                                   |
| ------------ | ------- | -------- | ------------------------------------------------------------------------ |
| `profile`    | string  | yes      | as above, must exist                                                     |
| `session_id` | string  | yes      | `^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$` (real ids are longer than task ids) |
| `last_n`     | integer | no       | default 5, range 1–100                                                   |

No hermes call: read-only query of the same store.
Returns: `{session_id, messages}` with each message as `{role, text, time}`; each `text` is truncated at 20000 characters with a `[truncated]` marker appended when cut.

```json
{ "profile": "default", "session_id": "local-3f2a…", "last_n": 2 }
```

```json
{
  "session_id": "local-3f2a…",
  "messages": [
    { "role": "user", "text": "Summarize the log.", "time": "2026-11-28T21:04:15Z" },
    { "role": "assistant", "text": "Three findings…", "time": "2026-11-28T21:04:58Z" }
  ]
}
```

### profiles_list

No arguments. No hermes call: read-only listing of the profiles that exist in the configured Hermes home (`default` plus every live `profiles/<name>`). Names that would not pass the `profile` pattern are skipped because they could never be used in a call.
Returns: `{profiles: [...]}`.

```json
{}
```

```json
{ "profiles": ["default", "researcher-a"] }
```

### Argument names

Argument names follow the hermes CLI flags and output keys. Up to 0.2.x they were German; those names are **deprecated but still accepted**, so existing clients and prompts keep working. They no longer appear in the published schemas and will be removed no earlier than 1.0.0.

| Argument              | Deprecated name         |
| --------------------- | ----------------------- |
| `profile`             | `profil`                |
| `title`               | `titel`                 |
| `body`                | `beschreibung`          |
| `assignee`            | `zugewiesen_an`         |
| `parents`             | `eltern`                |
| `initial_status`      | `startstatus`           |
| `reason`              | `grund`                 |
| `workspace`           | `arbeitsbereich`        |
| `path`                | `pfad`                  |
| `priority`            | `prioritaet`            |
| `max_runtime`         | `max_laufzeit`          |
| `max_retries`         | `max_wiederholungen`    |
| `model`               | `modell`                |
| `provider`            | `anbieter`              |
| `completion_contract` | `abschlussvertrag`      |
| `goal`                | `ziel`                  |
| `goal_max_turns`      | `ziel_max_runden`       |
| `project`             | `projekt`               |
| `tenant`              | `mandant`               |
| `idempotency_key`     | `idempotenz_schluessel` |
| `parent_id`           | `eltern_id`             |
| `child_id`            | `kind_id`               |
| `result`              | `ergebnis`              |
| `summary`             | `zusammenfassung`       |
| `metadata`            | `metadaten`             |
| `extra_ids`           | `weitere_ids`           |
| `archived`            | `archiviert`            |
| `sort`                | `sortierung`            |
| `compact`             | `kompakt`               |
| `last_n`              | `letzte_n`              |
| `reclaim_first`       | `vorher_reclaim`        |

camelCase spellings are accepted as well (`session_id` → `sessionId`, `last_n` → `lastN`, …), because some MCP clients rewrite underscore argument names before sending. This works for every tool and also for the deprecated names.

If a call carries several spellings of the same argument, they must agree; a disagreement is refused, not guessed. Validation errors always name the canonical argument.

## Security model

- **Profile exists, per call.** Every tool takes a `profile` argument. The name is checked against the pattern and then against the filesystem: it must be a profile that actually exists in the Hermes home (`default` = the root itself). A name that fails either check returns `invalid argument: unknown profile '<name>'` and hermes is never invoked. There is no allow-list to maintain and nothing to restart when a new profile appears — but equally, no profile can be reached before it exists.
- **Fixed command surface, no generic passthrough.** Every registered tool maps to one hard-coded subcommand string inside one handler, and no tool accepts a hermes command, subcommand name or free flags. The surface is a pure allow-list: only subcommands and flags verified against `hermes kanban --help` are wrapped, everything else the CLI offers (`gc`, `repair`, `init`, board create/switch/delete, dispatcher and daemon control, notification senders) stays unreachable. That bounds what hostile input or a confused model can do to exactly the reviewed set of moves, keeps every argv assembly in one auditable function (`kanbanCall`), and means a reviewer reading `src/tools.js` sees the complete blast radius. New hermes capabilities arrive as new reviewed tools — never as an extra argument on a passthrough.
- **Strict validation.** Profiles and ids match `^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$` (session ids up to 128 characters because real Hermes session ids are longer); statuses are checked against fixed lists; texts are capped (title 200, description/comment 10000 characters). A workspace `path` must be absolute, contain no `..` segment and name an existing directory — all checked before hermes is invoked. A value that starts with `-` (`--help`, `--json`, `-x`) is never a valid id, profile or session id and is rejected before anything is invoked.
- **No option injection.** Values reach the hermes CLI so they can never be mistaken for flags: every option with a value travels as one single argument (`--body=…`, `--assignee=…`, `--status=…`, `--parent=…`), and free text (a task title, a comment body) is placed after a literal `--`, which the parser treats as "end of options". A title such as `--help` therefore arrives as a plain value. Empty titles and comments are rejected.
- **No shell.** Hermes is invoked exclusively via `execFile` with an argv array (`shell: false`). An argument like `"; rm -rf …"` stays a single inert string token.
- **Environment isolation.** Child processes receive only `PATH` and `HOME` — plus `HERMES_HOME` if (and only if) the operator explicitly set `HKM_HERMES_HOME`. No other environment variable ever reaches hermes.
- **No destructive tools.** There is no delete, purge or gc tool, and hermes' permanent-delete mode (`archive --rm`) is deliberately not exposed; `kanban_archive` only hides cards from the active views (they stay readable via `kanban_list` with `status: "archived"`). Writes are limited to create, link/unlink (dependency edges), comment, assign/reassign, reclaim and status transitions. Board management stays out too: `kanban_boards` lists boards only — no switch, create or delete.
- **Read-only sessions.** The session store is opened with `readOnly: true` (`SQLITE_OPEN_READONLY`); nothing else in the code base touches files beyond the profile-existence checks.
- **Bounded output.** Each hermes call is bounded by `HKM_TIMEOUT_MS` (default 30 s) and its stdout/stderr each capped at 50000 characters — a `[truncated]` marker is appended when cutting. The one exception is the internal read of `kanban_list` with `compact: true`, which needs the whole JSON array to trim it and therefore reads with a raised 2 MiB budget; the answer it returns stays small. Session message text is capped at 20000 characters, and heartbeat events are omitted from card reads by default.
- **Sanitized errors.** Hermes error texts are returned unchanged except lines that point at SSH or private-key material (replaced with `[redacted]`); environment values are never echoed.

## Client setup

### Local: Claude Desktop

`claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "hermes-kanban": {
      "command": "npx",
      "args": ["-y", "@monswyk/hermes-agent-kanban-mcp"],
      "env": {
        "HKM_HERMES_BIN": "hermes"
      }
    }
  }
}
```

To run from a clone instead, use `"command": "node"` with `"args": ["/absolute/path/to/hermes-agent-kanban-mcp/src/index.js"]`.

If your Hermes home is not `~/.hermes`, add `"HKM_HERMES_HOME": "/path/to/hermes/home"`.

### Remote: Hermes on another machine, server inside a container

The MCP transport is plain stdio, so the client can start the server through SSH and run it inside a Docker container with `docker exec -i` (no port exposed; stdin/stdout travel over the SSH channel):

```json
{
  "mcpServers": {
    "hermes-kanban-remote": {
      "command": "ssh",
      "args": [
        "-T",
        "user@hermes-host",
        "docker exec -i -e HKM_HERMES_HOME=/path/to/hermes/home container-name node /path/to/hermes-agent-kanban-mcp/src/index.js"
      ]
    }
  }
}
```

`-T` disables pseudo-terminal allocation so the channel stays clean JSON-RPC. The remote command runs through the remote shell, so pass server configuration to the container with `docker exec -e KEY=VALUE …` — a local `"env"` block would only apply to the ssh process itself. All names above are placeholders; substitute your own host, container and paths.

Optionally, one SSH key can serve several servers: in `authorized_keys`, restrict the key line with `command="/path/to/route.sh"` and let that script inspect `$SSH_ORIGINAL_COMMAND` (or a marker argument) to pick which server or container to start. This keeps each client pinned to one entry point while sharing a single key — again, placeholders only; do not reuse names from any real environment in public docs.

## Try it on Glama

The server has a [listing on Glama](https://glama.ai/mcp/servers/monswyk/hermes-agent-kanban-mcp). There you can browse all tools, check the quality score, and start the server in the [MCP Inspector](https://glama.ai/mcp/inspector) before you install it. The sandbox has no Hermes installation, so `profiles_list` returns an empty list there and tools that need a profile fail. For real work, run the server next to your own Hermes install.

## Limitations and honest notes

- `kanban_set_status` cannot set `todo` or `triage`: no hermes subcommand moves an existing card into either column (`promote` only accepts `todo`/`blocked` as sources). The tools refuse them with explanatory errors and name the real paths — release a triage card via `kanban_specify` / `kanban_decompose`, link an unfinished parent so hermes parks the child in `todo` itself, or land on `todo` via `kanban_unblock` while a parent is open.
- `kanban_specify` and `kanban_decompose` drive an auxiliary LLM inside Hermes: they need that model configured in the Hermes install, their runtime is bounded by `HKM_LLM_TIMEOUT_MS` (default 120 s) rather than the normal timeout, and Hermes errors from them (e.g. no auxiliary model configured) are passed through verbatim.
- The optional path form of hermes' workspace flag (`worktree:<path>`) is not exposed: `workspace: "worktree"` always lets hermes choose the worktree location; only `dir` takes a `path`.
- Board switching is not exposed (`kanban_boards` lists boards only), but per-call scoping is: every kanban tool takes the optional `board` slug and hands it to hermes as the global `--board` option without touching the persisted current board. Without it, the hermes child resolves the persisted current board (`kanban/current`, else `default`); the server never forwards `HERMES_KANBAN_BOARD` or `HERMES_KANBAN_DB`, so the server process environment can never select a board. Hermes keeps its boards **in the shared Hermes root** (`kanban/boards`, active slug in `kanban/current`), deliberately not per profile — which is also why the store tools have no board notion — and an unknown slug is an error, never an implicit creation; creating or switching boards (`hermes kanban boards switch`) stays a hermes-CLI action that changes the current board for all profiles at once.
- Profile names are matched exactly as given. The hermes CLI normalizes its `-p` argument to lowercase; this server does not, so `Alpha` is refused unless a profile by that exact name exists (fail closed rather than guessing).
- `complete` is called without `--result/--summary`; use `kanban_comment` to record outcomes before closing a card.
- Session reading depends on the current Hermes store layout (`sessions` and `messages` tables in `profiles/<name>/state.db`, or `state.db` in the root for profile `default`). Missing optional columns are probed, but a future schema redesign may need an update.
- Opening a WAL-mode store read-only requires its `-shm` file to be present — true for any live Hermes install.

## Troubleshooting

- **`invalid argument: unknown profile '<name>'`** — the name is well-formed but no such profile exists in the Hermes home right now. Call `profiles_list` to see what does exist, or set `HKM_HERMES_HOME` if the root was auto-detected wrongly.
- **`invalid argument: …`** — a validation rule rejected the call (pattern, length cap, status list). The message names the offending rule, e.g. `title exceeds 200 characters`.
- **`MCP error -32602: Input validation error: …`** — a required argument is missing or has the wrong type; the message names the canonical argument. Deprecated and camelCase spellings are translated first, see [Argument names](#argument-names).
- **`invalid argument: <a> and <b> disagree; …`** — the call carries two spellings of one argument with different values; send one of them.
- **`hermes timeout: hermes timed out after <N> ms`** — the hermes invocation exceeded `HKM_TIMEOUT_MS`; raise it if the operation is legitimately slow.
- **`hermes spawn: could not start hermes binary: <bin>`** — `HKM_HERMES_BIN` points at a missing binary, or a bare name is not on the child's `PATH`. The child receives only `PATH`, `HOME` (and optionally `HERMES_HOME`).
- **`hermes failed: …`** — hermes exited non-zero; the message carries its sanitized stderr.
- **`no session store found for profile '<name>'`** / **`session '<id>' not found in store of profile '<profile>'`** — sessions tools read `state.db`; check that the profile has one and that the id is complete.
- **Server exits at startup on Node.js < 22.5** — `node:sqlite` does not exist there; upgrade Node. An invalid `HKM_TIMEOUT_MS` likewise exits with its rule text.
- **Startup confirmation line** — a healthy start prints `hermes-agent-kanban-mcp: serving on stdio (profile given per call, hermes bin: …)` on stderr.

## Development

```text
src/index.js       MCP server entry point: registration, result shaping
src/tool-defs.js   the public tool surface: names, descriptions, zod schemas
src/arg-aliases.js deprecated and camelCase argument names, translated before validation
src/config.js      startup configuration from the environment (no profile config)
src/validate.js    shared validation rules: patterns, status lists, length caps
src/profiles.js    read-only profile resolution and existence checks
src/hermes.js      the only place hermes is invoked (execFile, no shell), truncation, error sanitizing
src/tools.js       twenty-eight tool handlers mapping onto hermes subcommands or store queries
src/sessions.js    read-only SQLite access to the session store
test/helpers.mjs   staged stub binaries and a fixture session store for tests
test/fixtures/stub.mjs  single stand-in source; behaviour is chosen by file name
test/arg-aliases.test.mjs  deprecated and camelCase names, conflicts, wire behaviour
test/config.test.mjs    environment parsing, timeout bounds, home auto-detection
test/docs-consistency.test.mjs  registered tools vs README sections, parameters and counts
test/hermes.test.mjs    argv building, truncation, timeouts, sanitizing, no-shell proof
test/profiles.test.mjs  existence rules: markers, tombstones, default = root
test/sessions.test.mjs  store queries against a fixture database
test/tools.test.mjs     every tool's mapping and return shape against the stub
test/validate.test.mjs  each pattern, list and cap in isolation
test/integration.test.mjs end-to-end MCP handshake over stdio
```

Run the suite with `npm test` (`node --test`). Hermes is replaced by a stub binary wired in via `HKM_HERMES_BIN`: one source file (`test/fixtures/stub.mjs`) is copied to mode-specific names such as `stub-kanban.mjs`, and it picks its behaviour from its own file name — so no extra environment variables are needed, which matters because the child process only receives `PATH` and `HOME`. Profiles in tests are plain directories with an identity marker inside a temporary Hermes home. The current suite reports **138 tests, 138 pass**. See [docs/development.md](docs/development.md) for the change log.

## License

MIT — see [LICENSE](LICENSE). Copyright (c) 2026 Monswyk AG.

Release history: [CHANGELOG.md](CHANGELOG.md).
Security policy: [SECURITY.md](SECURITY.md).
