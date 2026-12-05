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
// but they still reach argv: keep them short and never starting with "-".
export const TENANT_MAX = 200;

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

export function assertStatus(value, allowed = SET_STATUSES) {
  return assertChoice(value, allowed, "status");
}

// Tenant namespace for list filtering: free text in hermes, but it still rides
// into argv as an option value — non-empty, length-capped, no leading "-" so it
// can never be parsed back as a flag.
export function assertTenant(value, label = "mandant") {
  if (typeof value !== "string" || value.length === 0) fail(`${label} must be a non-empty string`);
  if (value.length > TENANT_MAX) fail(`${label} exceeds ${TENANT_MAX} characters`);
  if (value.startsWith("-")) fail(`${label} must not start with '-'`);
  return value;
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
