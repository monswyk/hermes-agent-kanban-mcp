// Validation rules shared by every tool. All inputs are checked here before
// they ever reach a child process or the session store.

// Every id-like value must start with a letter, digit or underscore: a leading
// "-" would reach hermes' argv as an option (e.g. "--help", "--json") and be
// parsed as a flag instead of a value. Length limits are unchanged.
export const PROFILE_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;
export const ID_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;
// Real Hermes session ids are longer than task ids (e.g. "local-" + 64 hex).
export const SESSION_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;

// Statuses kanban_set_status may move a card to (fixed list).
export const SET_STATUSES = ["todo", "ready", "review", "done", "blocked"];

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
export const HERMES_OUT_MAX = 50000; // per hermes call, stdout and stderr each
export const MSG_TEXT_MAX = 20000; // per session message

export class ValidationError extends Error {}

function fail(message) {
  throw new ValidationError(message);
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
  if (typeof value !== "string" || !allowed.includes(value)) {
    fail(`status must be one of: ${allowed.join(", ")}`);
  }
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
