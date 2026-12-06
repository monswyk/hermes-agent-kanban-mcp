// Validation rules shared by every tool. All inputs are checked here before
// they ever reach a child process or the session store.

// Every id-like value must start with a letter, digit or underscore: a leading
// "-" would reach hermes' argv as an option (e.g. "--help", "--json") and be
// parsed as a flag instead of a value. Length limits are unchanged.
export const PROFILE_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;
export const ID_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;
// Real Hermes session ids are longer than task ids (e.g. "local-" + 64 hex).
export const SESSION_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;

// Statuses kanban_set_status may move a card to (fixed list). "todo" and
// "triage" are listed so the handler can reject them with an error that names
// the real hermes path instead of a bare enum mismatch. "scheduled" maps to
// `hermes kanban schedule`.
export const SET_STATUSES = ["todo", "ready", "review", "done", "blocked", "triage", "scheduled"];

// Statuses kanban_create may park a new card in: triage via `--triage`,
// blocked via `--initial-status=blocked`, scheduled via that create followed
// by `schedule` (hermes has no create flag for scheduled). "todo" is listed
// for the same reason as above — hermes has no create flag for it, so the
// handler explains.
export const START_STATUSES = ["triage", "blocked", "scheduled", "todo"];

// Workspace kinds kanban_create accepts (`--workspace scratch|worktree|dir:<path>`).
export const WORKSPACE_KINDS = ["scratch", "worktree", "dir"];

// Sort orders `hermes kanban list --sort` accepts (choices taken from its --help;
// hermes' own default is priority, which the tool leaves to hermes by omitting
// the flag).
export const LIST_SORTS = [
  "assignee",
  "completed-desc",
  "created",
  "created-desc",
  "priority",
  "priority-desc",
  "status",
  "title",
  "updated"
];

// Tail bounds for kanban_log: how many lines of a worker log the tool returns
// at most (default when letzte_n is omitted, and the highest accepted value).
// On top of that hermes' own --tail caps bytes — it gets HERMES_OUT_MAX — so a
// line count beyond what fits in that byte window simply yields fewer lines.
export const LOG_LINES_DEFAULT = 200;
export const LOG_LINES_MAX = 1000;

// Tenant namespaces are free text for hermes (`list --tenant` takes no choices),
// but they still reach argv: keep them short and never starting with "-". The
// idempotency key follows the same shape rules — one bounded option value.
export const TENANT_MAX = 200;
export const KEY_MAX = 200;

// Shared rules for short free-text option values (tenant, idempotency key):
// non-empty, length-capped, never starting with "-" so the value can not be
// parsed back as a flag.
function assertOptionWord(value, label, max) {
  if (typeof value !== "string" || value.length === 0) fail(`${label} must be a non-empty string`);
  if (value.length > max) fail(`${label} exceeds ${max} characters`);
  if (value.startsWith("-")) fail(`${label} must not start with '-'`);
  return value;
}

// --- Dispatch options (kanban_create / kanban_edit / kanban_set_model) ------
// Every rule below mirrors a flag verified in `hermes kanban <sub> --help`;
// values reach argv as single --name=value tokens, so all of them also refuse
// a leading "-".

// Priority tiebreaker: hermes parses --priority as a plain int of any size;
// these generous symmetric bounds only keep the value meaningful.
export const PRIORITY_MIN = -1000000;
export const PRIORITY_MAX = 1000000;

// Skills: repeatable `--skill`, each a skill id, at most SKILLS_MAX entries.
export const SKILLS_MAX = 20;

export function assertSkills(value, label = "skills") {
  if (!Array.isArray(value)) fail(`${label} must be an array of skill names`);
  if (value.length > SKILLS_MAX) fail(`${label} holds at most ${SKILLS_MAX} skills`);
  value.forEach((skill) => assertId(skill, label));
  return value;
}

// Per-task runtime cap, in the two forms hermes' _parse_duration really
// accepts, and no wider. A bare value must be a WHOLE number — hermes parses it
// with `int(s)` and answers "malformed duration" for `1.5` — while a suffixed
// value may be fractional, because hermes computes `int(n * unit)` and so
// floors to whole seconds. That floor is the value the dispatcher stores and
// enforces (`elapsed >= limit` → SIGTERM), so it must reach at least 1:
// `0.5s` would store a 0-second cap and kill the worker on the next dispatcher
// tick, which is exactly what this rule exists to prevent. Returns the string
// form that goes into argv.
export const DURATION_RE = /^(?:[0-9]+|[0-9]+(?:\.[0-9]+)?[smhd])$/;
const DURATION_UNITS = { s: 1, m: 60, h: 3600, d: 86400 };

export function assertDuration(value, label = "max_laufzeit") {
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 1) {
      fail(`${label} as a number must be a positive whole number of seconds`);
    }
    return String(value);
  }
  if (typeof value !== "string" || !DURATION_RE.test(value)) {
    fail(
      `${label} must be whole seconds (300) or a duration like 90s, 30m, 2h, 1d — a fraction needs a unit (1.5h)`
    );
  }
  const unit = DURATION_UNITS[value.slice(-1)] ?? 1; // bare digits: no suffix, always whole
  const seconds = Math.floor(parseFloat(value) * unit);
  if (seconds < 1) {
    fail(
      `${label} '${value}' stores a ${seconds}-second cap (hermes rounds it down to whole seconds); the cap must be at least 1s`
    );
  }
  return value;
}

// Circuit-breaker override (--max-retries) and goal-loop turn budget
// (--goal-max-turns): plain ints. Hermes refuses --max-retries below 1 itself
// ("--max-retries must be >= 1 (got 0); use 1 to trip on the first failure"),
// so 0 is refused here rather than spawning a child that exits 2. The caps keep
// both within sane dispatch config; hermes itself sets no upper bound.
export const RETRIES_MIN = 1;
export const RETRIES_MAX = 1000;
export const GOAL_TURNS_MAX = 1000;

// Model and provider names (--model, --provider): must not start with "-",
// no whitespace, printable safe charset — real ids like "claude-sonnet-4.5",
// "openrouter/qwen/qwen3-235b" or "llama3.2:3b" all match. The clear word
// "none" (set-model) matches as a side effect.
export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,199}$/;

export function assertModelName(value, label) {
  if (typeof value !== "string" || !MODEL_RE.test(value)) {
    fail(`${label} must match ^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,199}$ (no spaces, never starting with '-')`);
  }
  return value;
}

// Hermes clears a card's model override when the model positional is one of
// these, case-insensitively (kanban.py _cmd_set_model). The wrapper accepts
// 'none' and 'null' the same way and never stores them as a model name. Two of
// hermes' clear words are deliberately NOT accepted here: the empty string
// reads as an unfinished argument, and a bare '-' is never a valid value for
// this server — omitting modell is the documented way to clear.
const MODEL_CLEAR_WORDS = new Set(["none", "null"]);

export function isModelClearWord(value) {
  return typeof value === "string" && MODEL_CLEAR_WORDS.has(value.trim().toLowerCase());
}

// Completion contract: exactly the three forms hermes' own validator accepts
// (kanban_pr_acceptance.py): local-only, OWNER/REPO, or an exact GitHub PR URL.
export const CONTRACT_RE =
  /^(local-only|[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+|https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*)$/;

export function assertContract(value, label = "abschlussvertrag") {
  if (typeof value !== "string" || !CONTRACT_RE.test(value)) {
    fail(`${label} must be 'local-only', OWNER/REPO, or an exact https://github.com/OWNER/REPO/pull/N URL`);
  }
  return value; // every CONTRACT_RE alternative starts with a letter or digit
}

// Branch names (--branch) reach git as a ref, so the rules of
// `git check-ref-format` apply, in the argv-safe form: no leading "-" (option
// injection), no spaces/control/format characters, no "..", "//", "@{", no
// leading or trailing "/", and per-component rules (no leading ".", no
// trailing "." or ".lock", component not exactly "@").
export const BRANCH_MAX = 255;

export function assertGitRef(value, label = "branch") {
  if (typeof value !== "string" || value.length === 0) fail(`${label} must be a non-empty string`);
  if (value.length > BRANCH_MAX) fail(`${label} exceeds ${BRANCH_MAX} characters`);
  if (value.startsWith("-")) fail(`${label} must not start with '-'`);
  if (/[\s~^:?*[\]]/.test(value) || /[\x00-\x1f\x7f\\]/.test(value)) {
    fail(`${label} must not contain spaces, control characters or any of ~ ^ : ? * [ ] \\`);
  }
  if (value.startsWith("/")) fail(`${label} must not start with '/'`);
  if (value.endsWith("/")) fail(`${label} must not end with '/'`);
  if (value.includes("..")) fail(`${label} must not contain '..'`);
  if (value.includes("//")) fail(`${label} must not contain '//'`);
  if (value.includes("@{")) fail(`${label} must not contain '@{'`);
  for (const seg of value.split("/")) {
    if (seg === "@") fail(`${label} must not contain a path component '@'`);
    if (seg.startsWith(".")) fail(`${label} path components must not start with '.'`);
    if (seg.endsWith(".") || seg.endsWith(".lock")) {
      fail(`${label} path components must not end with '.' or '.lock'`);
    }
  }
  return value;
}

// metadaten for kanban_edit (hermes edit --metadata): a plain JSON object
// stored on the latest completed run. It travels as ONE argv token, so its
// serialized form is size-capped. Returns the JSON string that goes into argv.
export const METADATA_MAX = 20000;

export function assertMetadata(value, label = "metadaten") {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail(`${label} must be a plain JSON object`);
  }
  let json;
  try {
    json = JSON.stringify(value);
  } catch {
    fail(`${label} must be JSON-serializable`);
  }
  if (json === undefined || json === "{}") fail(`${label} must be a non-empty plain JSON object`);
  if (json.length > METADATA_MAX) fail(`${label} exceeds ${METADATA_MAX} characters when serialized`);
  return json;
}

// Statuses `hermes kanban list --status` accepts (taken from its --help).
export const LIST_STATUSES = [
  "archived",
  "blocked",
  "done",
  "ready",
  "review",
  "running",
  "scheduled",
  "todo",
  "triage"
];

export const TITLE_MAX = 200;
export const TEXT_MAX = 10000; // description / comment body
export const PATH_MAX = 4096; // workspace directory path
export const HERMES_OUT_MAX = 50000; // per hermes call, stdout and stderr each
// kanban_list kompakt=true needs the whole JSON array in memory to trim it —
// full rows with card bodies routinely exceed HERMES_OUT_MAX on a busy board.
// The compact answer itself stays small, so only the internal read budget is
// raised for that one call; it must stay below runHermes' 8 MiB maxBuffer.
export const LIST_JSON_OUT_MAX = 2 * 1024 * 1024;
export const MSG_TEXT_MAX = 20000; // per session message

export class ValidationError extends Error {}

function fail(message) {
  throw new ValidationError(message);
}

// Generic fixed-list check; assertStatus is the status-shaped case of it.
export function assertChoice(value, allowed, label) {
  if (typeof value !== "string" || !allowed.includes(value)) {
    fail(`${label} must be one of: ${allowed.join(", ")}`);
  }
  return value;
}

export function assertProfile(value) {
  if (typeof value !== "string" || !PROFILE_RE.test(value)) {
    fail("profil must match ^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$");
  }
  return value;
}

export function assertId(value, label = "id") {
  if (typeof value !== "string" || !ID_RE.test(value)) {
    fail(`${label} must match ^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$`);
  }
  return value;
}

export function assertSessionId(value) {
  if (typeof value !== "string" || !SESSION_ID_RE.test(value)) {
    fail("session_id must match ^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$");
  }
  return value;
}

// Some MCP clients rewrite snake_case argument names to camelCase before
// sending; the rewritten key then arrives instead of the canonical one.
// The underscore spelling stays authoritative, the camelCase spelling is
// accepted as an alias, and two spellings that disagree are refused instead
// of guessed. (Card t_6763e7b7: session_id lost as sessionId -> -32602.)
function pickSpelling(canonical, alias, canonicalName, aliasName) {
  if (canonical !== undefined && alias !== undefined && canonical !== alias) {
    fail(`${canonicalName} and ${aliasName} disagree; send one spelling only`);
  }
  return canonical !== undefined ? canonical : alias;
}

export function resolveSessionId(args) {
  return assertSessionId(pickSpelling(args.session_id, args.sessionId, "session_id", "sessionId"));
}

export function resolveLastN(args) {
  return pickSpelling(args.letzte_n, args.letzteN, "letzte_n", "letzteN");
}

export function assertStatus(value, allowed = SET_STATUSES) {
  return assertChoice(value, allowed, "status");
}

// Tenant namespace for list filtering: free text in hermes, but it still rides
// into argv as an option value — the shared option-word rules apply.
export function assertTenant(value, label = "mandant") {
  return assertOptionWord(value, label, TENANT_MAX);
}

// Idempotency key for kanban_create: same shape rules as a tenant value.
export function assertKey(value, label = "idempotenz_schluessel") {
  return assertOptionWord(value, label, KEY_MAX);
}

// String-shape checks for a workspace directory path; the existence check runs
// in tools.js right before the call. Absolute only, no ".." segment anywhere:
// hermes would otherwise accept paths that climb out of any intended root.
export function assertWorkspacePath(value, label = "pfad") {
  if (typeof value !== "string" || value.length === 0) fail(`${label} must be a non-empty string`);
  if (value.length > PATH_MAX) fail(`${label} exceeds ${PATH_MAX} characters`);
  if (!value.startsWith("/")) fail(`${label} must be an absolute path`);
  if (value.split("/").includes("..")) fail(`${label} must not contain '..' segments`);
  return value;
}

export function assertText(value, max, label) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") fail(`${label} must be a string`);
  if (value.length > max) fail(`${label} exceeds ${max} characters`);
  return value;
}

export function assertRequiredText(value, max, label) {
  if (typeof value !== "string" || value.length === 0) {
    fail(`${label} must be a non-empty string`);
  }
  if (value.length > max) fail(`${label} exceeds ${max} characters`);
  return value;
}

export function assertInt(value, min, max, fallback, label) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value)) fail(`${label} must be an integer`);
  if (value < min || value > max) fail(`${label} must be between ${min} and ${max}`);
  return value;
}

// Cap for the additional task ids of hermes' native bulk forms (--ids option or
// repeated positionals, verified per subcommand via --help).
export const BULK_IDS_MAX = 50;

// Additional task ids for a bulk-capable subcommand: every entry must pass the
// id pattern (so none can reach argv as an option), the list is capped at
// BULK_IDS_MAX entries and free of duplicates — including a repeat of
// primaryId, which would make hermes process the same card twice in one call.
export function assertBulkIds(value, label = "weitere_ids", primaryId = undefined) {
  if (!Array.isArray(value)) fail(`${label} must be an array of task ids`);
  if (value.length > BULK_IDS_MAX) fail(`${label} holds at most ${BULK_IDS_MAX} ids`);
  const seen = new Set();
  for (const entry of value) {
    assertId(entry, label);
    if (primaryId !== undefined && entry === primaryId) {
      fail(`${label} must not repeat the primary id '${primaryId}'`);
    }
    if (seen.has(entry)) fail(`${label} must not contain duplicate ids`);
    seen.add(entry);
  }
  return value;
}
