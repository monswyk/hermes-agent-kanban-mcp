# hermes-agent-kanban-mcp

An MCP (Model Context Protocol) server over **stdio** that makes the
[hermes-agent](https://github.com/nousresearch/hermes-agent) kanban board and
session history controllable from any MCP client — for example Claude Desktop.
The built-in `hermes mcp serve` does not expose these; this bridge fills the
gap:

- **Kanban**: every write goes through the official `hermes` CLI
  (`hermes -p <profile> kanban …`) via `child_process.execFile` — never a
  shell, never direct database writes.
- **Sessions**: read-only. The profile's SQLite session store is opened with
  `SQLITE_OPEN_READONLY`; nothing is ever written.

## Requirements

- Node.js **>= 22.5** (uses the built-in `node:sqlite` module)
- Hermes Agent CLI installed and working (`hermes --version`)
- The Hermes profiles you want to drive must exist in the Hermes home — that is
  the only gate; there is no list of profiles to configure up front

## Installation

```bash
git clone https://github.com/monswyk/hermes-agent-kanban-mcp.git
cd hermes-agent-kanban-mcp
npm install
```

The only runtime dependency is `@modelcontextprotocol/sdk` (plus `zod`, which
the SDK requires for tool schemas).

## Configuration

All configuration happens through environment variables:

| Variable          | Required | Default    | Meaning                                                                                   |
| ----------------- | -------- | ---------- | ----------------------------------------------------------------------------------------- |
| `HKM_HERMES_BIN`  | no       | `hermes`   | Path to the hermes binary.                                                                 |
| `HKM_HERMES_HOME` | no       | auto-detect | Hermes home root: it holds `state.db` (profile `default`) and `profiles/<name>/state.db` (named profiles). Used for session reads; when set, it is also passed to hermes child processes as `HERMES_HOME` (some installs need this to resolve `-p <profile>`). |
| `HKM_TIMEOUT_MS`  | no       | `30000`    | Timeout per hermes invocation (100–600000 ms).                                             |

Auto-detection order for the Hermes home: `HKM_HERMES_HOME` → a plausible
`HERMES_HOME` of the running process → `~/.hermes`.

**The profile is not configured at all.** Every tool call carries a `profil`
argument and the server acts on that profile's kanban. On each call it checks
that the name is well-formed and that the profile really exists in the Hermes
home, exactly as hermes itself decides (`profiles/<name>` directory with an
identity marker and no delete tombstone; `default` is the root itself). A profile
created after the server started is usable immediately — no restart, no
reconfiguration. `profiles_list` shows what currently exists.

## Tools

| Tool                | Arguments                                              | Maps to                                        |
| ------------------- | ------------------------------------------------------ | ---------------------------------------------- |
| `kanban_list`       | `profil`, `status?`                                    | `kanban list [--status=…] --json`              |
| `kanban_get`        | `profil`, `id`, `heartbeats?`                          | `kanban show --json -- <id>` (task, comments, parents/children, events; heartbeat events are omitted by default and their count reported as `heartbeats_omitted`, `heartbeats: true` keeps them) |
| `kanban_create`     | `profil`, `titel`, `beschreibung?`, `zugewiesen_an?`, `eltern?` | `kanban create [--body=…] [--assignee=…] [--parent=…]* --json -- <title>` |
| `kanban_link`       | `profil`, `eltern_id`, `kind_id`                       | `kanban link -- <parent> <child>`              |
| `kanban_comment`    | `profil`, `id`, `text`                                 | `kanban comment -- <id> <text>`                |
| `kanban_set_status` | `profil`, `id`, `status` (`todo`,`ready`,`review`,`done`,`blocked`) | ready→`promote`, review→`request-review`, done→`complete`, blocked→`block`; **`todo` is rejected** (hermes has no subcommand for it) |
| `sessions_list`     | `profil`, `limit?` (default 20, max 200)               | read-only query of the profile's session store: id, source, start, last activity, first task line |
| `session_read`      | `profil`, `session_id`, `letzte_n?` (default 5, max 100) | read-only query: last N messages as `{role, text, time}`; each message truncated at 20 000 characters |
| `profiles_list`     | –                                                      | read-only listing of the profiles that exist in the Hermes home (`default` plus every live `profiles/<name>`); no hermes call |

## Security model

- **Profile exists, per call.** Every tool takes a `profil` argument. The name is
  checked against the pattern below and then against the filesystem: it must be a
  profile that actually exists in the Hermes home (`default` = the root itself).
  A name that fails either check returns `unknown profile '<name>'` and hermes is
  never invoked. There is no allow-list to maintain and nothing to restart when a
  new profile appears — but equally, no profile can be reached before it exists.
- **Strict validation.** Profiles and ids match
  `^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$` (session ids up to 128 characters because
  real Hermes session ids are longer); statuses are checked against fixed lists;
  texts are capped (title 200, description/comment 10 000 characters). A value
  that starts with `-` (`--help`, `--json`, `-x`) is never a valid id, profile or
  session id and is rejected before anything is invoked.
- **No option injection.** Values are handed to the hermes CLI so that they can
  never be mistaken for flags: every option with a value travels as one single
  argument (`--body=…`, `--assignee=…`, `--status=…`, `--parent=…`), and free
  text (a task title, a comment body) is placed after a literal `--`, which the
  parser treats as "end of options". A title such as `--help` therefore arrives
  as a plain value. Empty titles/comments are rejected.
- **No shell.** Hermes is invoked exclusively via `execFile` with an argv
  array. An argument like `"; rm -rf …"` stays a single inert string token.
- **Environment isolation.** Child processes receive only `PATH` and `HOME` —
  plus `HERMES_HOME` if (and only if) the operator explicitly set
  `HKM_HERMES_HOME`. No other environment variable ever reaches hermes.
- **No destructive tools.** There is no delete, unlink, archive or gc tool;
  writes are limited to create, link, comment and the four supported status
  transitions.
- **Read-only sessions.** The session store is opened `mode=ro`; there is no
  file access anywhere else in the code base.
- **Bounded output.** Each hermes call is capped at 30 s and its stdout/stderr
  at 50 000 characters (a `[truncated]` marker is appended when cutting).
  Session message text is capped at 20 000 characters.
- **Sanitized errors.** Hermes error texts are returned unchanged except lines
  that point at SSH or private-key material; environment values are never
  echoed.

## Claude Desktop example

`claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "hermes-kanban": {
      "command": "node",
      "args": ["/absolute/path/to/hermes-agent-kanban-mcp/src/index.js"],
      "env": {
        "HKM_HERMES_BIN": "hermes"
      }
    }
  }
}
```

If your Hermes home is not `~/.hermes`, add `"HKM_HERMES_HOME": "/path/to/hermes/home"`.

## Limitations and honest notes

- `kanban_set_status` cannot set `todo`: no hermes subcommand moves an existing
  card back to todo. The tool rejects it with an explanatory error instead of
  inventing a workaround.
- Board selection is not exposed, and there is nothing to expose: hermes keeps
  its boards **in the shared Hermes root** (`kanban/boards`, active slug in
  `kanban/current`), deliberately not per profile. Every tool call therefore
  works on the one currently active board, whichever profile it names — switching
  a board (`hermes kanban boards switch`) changes it for all profiles at once.
- Profile names are matched exactly as given. The hermes CLI lower-cases its
  `-p` argument; this server does not, so `Alpha` is refused unless a profile by
  that exact name exists (fail closed rather than guessing).
- `complete` is called without `--result/--summary`; use `kanban_comment` to
  record outcomes before closing a card.
- Session reading depends on the current Hermes store layout (`sessions` and
  `messages` tables in `profiles/<name>/state.db`, or `state.db` in the root for
  profile `default`). Missing optional columns are probed, but a future schema
  redesign may need an update.
- Opening a WAL-mode store read-only requires its `-shm` file to be present —
  true for any live Hermes install.

## Tests

```bash
npm test
```

Uses `node:test`; hermes is replaced by a stub binary wired in via
`HKM_HERMES_BIN`, and profiles are plain directories with an identity marker
inside a temporary Hermes home. The suite covers startup without any profile
configuration, the per-call existence rule (marker required, tombstone excluded,
`default` = the root itself, a profile created after startup usable immediately),
every validation rule (including ids that try to start with `-`), the exact argv
each tool builds (options as `--name=value`, free text after `--`), the status
mapping, output truncation at 50 000 characters, timeouts, proof that `execFile`
without a shell neutralizes injection attempts, each tool against stubbed output,
and an end-to-end MCP handshake over stdio.

## License

MIT — see [LICENSE](LICENSE).
