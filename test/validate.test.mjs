import test from "node:test";
import assert from "node:assert/strict";
import {
  assertProfile,
  assertId,
  assertSessionId,
  assertStatus,
  assertChoice,
  assertTenant,
  assertKey,
  assertSkills,
  assertDuration,
  assertModelName,
  assertContract,
  assertGitRef,
  assertMetadata,
  assertWorkspacePath,
  assertText,
  assertRequiredText,
  assertInt,
  assertBulkIds,
  BULK_IDS_MAX,
  LIST_SORTS,
  LOG_LINES_DEFAULT,
  LOG_LINES_MAX,
  TENANT_MAX,
  SKILLS_MAX,
  PRIORITY_MIN,
  PRIORITY_MAX,
  RETRIES_MIN,
  RETRIES_MAX,
  GOAL_TURNS_MAX,
  METADATA_MAX,
  SET_STATUSES,
  START_STATUSES,
  WORKSPACE_KINDS,
  ValidationError
} from "../src/validate.js";

test("profile pattern accepts and rejects", () => {
  assert.equal(assertProfile("alpha"), "alpha");
  assert.equal(assertProfile("proj-x_2"), "proj-x_2");
  for (const bad of ["", "a b", "a.b", "../x", "ä", "x".repeat(65), null, 7, "--help", "-x", "-"]) {
    assert.throws(() => assertProfile(bad), ValidationError);
  }
  // A leading underscore is explicitly allowed by the rule set.
  assert.equal(assertProfile("_x"), "_x");
});

test("id pattern accepts and rejects", () => {
  assert.equal(assertId("t_e1a20f13"), "t_e1a20f13");
  for (const bad of ["", "t 1", "t;rm", "t/../x", "x".repeat(65)]) {
    assert.throws(() => assertId(bad), ValidationError);
  }
});

test("ids and profiles must not start with '-' (argv option injection)", () => {
  // A leading '-' would reach hermes as an option: "--help" prints help,
  // "-x" errors out, and a value passed as a separate pair is swallowed.
  for (const bad of ["--help", "--json", "-1", "-", "-x"]) {
    assert.throws(() => assertId(bad), ValidationError);
    assert.throws(() => assertProfile(bad), ValidationError);
    assert.throws(() => assertSessionId(bad), ValidationError);
  }
  // First character must be a letter, digit or underscore; '-' is fine later.
  assert.equal(assertId("t_1"), "t_1");
  assert.equal(assertId("9x-y"), "9x-y");
});

test("session id pattern: leading '_' allowed by rule set, length capped at 128", () => {
  assert.equal(assertSessionId("local-" + "a".repeat(64)).length, 70);
  assert.equal(assertSessionId("_lead").length, 5);
  assert.throws(() => assertSessionId("s".repeat(129)), ValidationError);
});

test("set-status list is exactly the seven fixed statuses", () => {
  assert.deepEqual(SET_STATUSES, ["todo", "ready", "review", "done", "blocked", "triage", "scheduled"]);
  for (const s of SET_STATUSES) assert.equal(assertStatus(s), s);
  for (const bad of ["archived", "running", "TRIAGE", "", "delete"]) {
    assert.throws(() => assertStatus(bad), ValidationError);
  }
});

test("start-status and workspace lists match what hermes create offers", () => {
  assert.deepEqual(START_STATUSES, ["triage", "blocked", "scheduled", "todo"]);
  assert.deepEqual(WORKSPACE_KINDS, ["scratch", "worktree", "dir"]);
  assert.equal(assertChoice("triage", START_STATUSES, "startstatus"), "triage");
  for (const bad of ["ready", "running", "", "TRIAGE"]) {
    assert.throws(() => assertChoice(bad, START_STATUSES, "startstatus"), ValidationError);
  }
});

test("workspace path: absolute only, no '..' segments, length capped", () => {
  assert.equal(assertWorkspacePath("/srv/work/here"), "/srv/work/here");
  for (const bad of ["relative/path", "./x", "", " ", undefined, null, 7, "/a/../b", "..", "/.."]) {
    assert.throws(() => assertWorkspacePath(bad), ValidationError);
  }
  assert.throws(() => assertWorkspacePath("/a".repeat(3000)), /exceeds/);
});

test("text limits: title 200, body/comment 10000", () => {
  assert.equal(assertRequiredText("x".repeat(200), 200, "titel").length, 200);
  assert.throws(() => assertRequiredText("x".repeat(201), 200, "titel"), ValidationError);
  assert.throws(() => assertRequiredText("", 200, "titel"), ValidationError);
  assert.equal(assertText("y".repeat(10000), 10000, "text").length, 10000);
  assert.throws(() => assertText("y".repeat(10001), 10000, "text"), ValidationError);
  assert.equal(assertText(undefined, 10000, "text"), undefined);
});

test("integer bounds", () => {
  assert.equal(assertInt(undefined, 1, 100, 5, "n"), 5);
  assert.equal(assertInt(7, 1, 100, 5, "n"), 7);
  for (const bad of [0, -1, 101, 1.5, "7"]) {
    assert.throws(() => assertInt(bad, 1, 100, 5, "n"), ValidationError);
  }
});

test("bulk ids: pattern per entry, cap at 50, no duplicates", () => {
  assert.deepEqual(assertBulkIds(["t_2", "t_3"]), ["t_2", "t_3"]);
  assert.deepEqual(assertBulkIds([]), []); // empty list behaves like no bulk call

  // Every entry passes the id pattern; leading-dash entries never reach argv.
  for (const bad of [["--json"], ["t_1", "-x"], ["t 1"], [""], ["x".repeat(65)]]) {
    assert.throws(() => assertBulkIds(bad), ValidationError);
  }

  // Cap: exactly BULK_IDS_MAX entries pass, one more is refused.
  const atCap = Array.from({ length: BULK_IDS_MAX }, (_, i) => `t_${i}`);
  assert.equal(assertBulkIds(atCap).length, BULK_IDS_MAX);
  assert.throws(() => assertBulkIds([...atCap, "t_extra"]), /holds at most 50/);

  // Duplicates inside the list are refused.
  assert.throws(() => assertBulkIds(["t_2", "t_2"]), /duplicate ids/);
});

test("bulk ids: primary-id repeat is refused with the id named", () => {
  assert.deepEqual(assertBulkIds(["t_2", "t_3"], "weitere_ids", "t_1"), ["t_2", "t_3"]);
  assert.throws(() => assertBulkIds(["t_2", "t_1"], "weitere_ids", "t_1"), /must not repeat the primary id 't_1'/);

  // Non-array values are refused, not iterated over.
  for (const bad of ["t_2", { a: 1 }, 7, null]) {
    assert.throws(() => assertBulkIds(bad), /must be an array/);
  }
});

test("list sort enum matches the --sort choices in hermes kanban list --help", () => {
  assert.deepEqual(LIST_SORTS, [
    "assignee", "completed-desc", "created", "created-desc",
    "priority", "priority-desc", "status", "title", "updated"
  ]);
  for (const s of LIST_SORTS) assert.equal(assertChoice(s, LIST_SORTS, "sortierung"), s);
  for (const bad of ["completed", "created-asc", "PRIORITY", "", "id"]) {
    assert.throws(() => assertChoice(bad, LIST_SORTS, "sortierung"), ValidationError);
  }
});

test("log tail bounds: default and maximum are usable integer ranges", () => {
  // The constants themselves must sit inside the pattern every caller enforces.
  assert.ok(Number.isInteger(LOG_LINES_DEFAULT) && LOG_LINES_DEFAULT >= 1);
  assert.ok(Number.isInteger(LOG_LINES_MAX) && LOG_LINES_MAX >= LOG_LINES_DEFAULT);
  // Omitted -> default; at both bounds -> accepted; outside -> refused.
  assert.equal(assertInt(undefined, 1, LOG_LINES_MAX, LOG_LINES_DEFAULT, "letzte_n"), LOG_LINES_DEFAULT);
  assert.equal(assertInt(1, 1, LOG_LINES_MAX, LOG_LINES_DEFAULT, "letzte_n"), 1);
  assert.equal(assertInt(LOG_LINES_MAX, 1, LOG_LINES_MAX, LOG_LINES_DEFAULT, "letzte_n"), LOG_LINES_MAX);
  for (const bad of [0, -5, LOG_LINES_MAX + 1, 1.5, "20"]) {
    assert.throws(() => assertInt(bad, 1, LOG_LINES_MAX, LOG_LINES_DEFAULT, "letzte_n"), ValidationError);
  }
});

test("tenant: free text but non-empty, capped and never option-shaped", () => {
  assert.equal(assertTenant("acme"), "acme");
  assert.equal(assertTenant("proj.sub-x"), "proj.sub-x"); // dots are fine inside
  assert.equal(assertTenant("x".repeat(TENANT_MAX)).length, TENANT_MAX);
  for (const bad of ["", "--tenant", "-", "-x", "x".repeat(TENANT_MAX + 1), 7, null, undefined]) {
    assert.throws(() => assertTenant(bad), ValidationError);
  }
});

test("idempotency key: same shape rules as a tenant value", () => {
  assert.equal(assertKey("sync-2026-12-05"), "sync-2026-12-05");
  assert.throws(() => assertKey(""), ValidationError);
  assert.throws(() => assertKey("--key"), /must not start with '-'/);
  assert.throws(() => assertKey("x".repeat(201)), /exceeds 200 characters/);
});

test("skills: id pattern per entry, at most 20 entries", () => {
  assert.deepEqual(assertSkills(["translation", "github-code-review"]), ["translation", "github-code-review"]);
  for (const bad of [["--json"], ["a b"], [""], ["x".repeat(65)], ["ok", "-x"]]) {
    assert.throws(() => assertSkills(bad), ValidationError);
  }
  // Cap: exactly SKILLS_MAX pass, one more is refused naming the cap.
  const atCap = Array.from({ length: SKILLS_MAX }, (_, i) => `skill_${i}`);
  assert.equal(assertSkills(atCap).length, SKILLS_MAX);
  assert.throws(() => assertSkills([...atCap, "skill_extra"]), /holds at most 20/);
  for (const bad of ["translation", { a: 1 }, 7, null]) {
    assert.throws(() => assertSkills(bad), /must be an array/);
  }
});

test("duration: bare form is whole seconds only; suffixed form must floor to >= 1s", () => {
  // hermes parses a bare value with int() (so bare fractions are malformed to
  // the CLI) and a suffixed value with int(n * unit) — that floored value is
  // the cap the dispatcher enforces, so it must reach at least 1 second.
  for (const ok of ["300", "90s", "30m", "2h", "1d", "1s", "1.5h", "1.9s"]) {
    assert.equal(assertDuration(ok), ok);
  }
  assert.equal(assertDuration(300), "300"); // JSON number -> string seconds
  // Anything malformed, sub-second after hermes' floor, or option-shaped is refused before argv.
  for (const bad of ["", "0", "0s", "0.5s", "0.2s", "0.99s", "0.0h", "1.5", "0.5",
    "-", "-300", "30x", "s", "h30", "3 0m", "1w", "1e3", "300.", ".5h", "30S",
    0, -1, 1.5, null, undefined, {}]) {
    assert.throws(() => assertDuration(bad), ValidationError);
  }
});

test("priority, retries and goal turns are plain bounded integers", () => {
  // Bounds are constants; the handlers apply them via assertInt.
  assert.ok(PRIORITY_MIN < 0 && PRIORITY_MAX > 0);
  assert.equal(assertInt(3, PRIORITY_MIN, PRIORITY_MAX, undefined, "prioritaet"), 3);
  assert.throws(() => assertInt(PRIORITY_MAX + 1, PRIORITY_MIN, PRIORITY_MAX, undefined, "prioritaet"), ValidationError);
  assert.throws(() => assertInt(1.5, PRIORITY_MIN, PRIORITY_MAX, undefined, "prioritaet"), ValidationError);
  // hermes refuses --max-retries below 1 itself; RETRIES_MIN mirrors that.
  assert.equal(RETRIES_MIN, 1);
  assert.equal(assertInt(RETRIES_MIN, RETRIES_MIN, RETRIES_MAX, undefined, "max_wiederholungen"), 1);
  assert.throws(() => assertInt(0, RETRIES_MIN, RETRIES_MAX, undefined, "max_wiederholungen"), ValidationError);
  assert.throws(() => assertInt(-1, RETRIES_MIN, RETRIES_MAX, undefined, "max_wiederholungen"), ValidationError);
  assert.equal(assertInt(1, 1, GOAL_TURNS_MAX, undefined, "ziel_max_runden"), 1);
  assert.throws(() => assertInt(0, 1, GOAL_TURNS_MAX, undefined, "ziel_max_runden"), ValidationError);
});

test("model and provider names: no leading dash, no spaces, real ids pass", () => {
  for (const ok of ["claude-sonnet-4.5", "gpt-5", "openrouter/qwen/qwen3-235b", "llama3.2:3b", "none", "provider-x"]) {
    assert.equal(assertModelName(ok, "modell"), ok);
  }
  for (const bad of ["", "-x", "--model", "a b", "x".repeat(201), 7, null, undefined]) {
    assert.throws(() => assertModelName(bad, "modell"), ValidationError);
  }
});

test("completion contract: local-only, OWNER/REPO or exact GitHub PR URL", () => {
  assert.equal(assertContract("local-only"), "local-only");
  assert.equal(assertContract("acme/hermes-agent-kanban-mcp"), "acme/hermes-agent-kanban-mcp");
  assert.equal(assertContract("https://github.com/acme/repo/pull/42"), "https://github.com/acme/repo/pull/42");
  for (const bad of [
    "Local-Only", "OWNER/REPO/extra", "acme", "acme/", "/repo",
    "http://github.com/acme/repo/pull/42",           // not https
    "https://github.com/acme/repo/pull/0",           // PR numbers start at 1
    "https://github.com/acme/repo/pull/42/files",    // not the exact URL
    "https://gitlab.com/acme/repo/pull/42",
    "", "-x", null, 7
  ]) {
    assert.throws(() => assertContract(bad), ValidationError);
  }
});

test("git ref: the check-ref-format rules an argv-safe branch must satisfy", () => {
  for (const ok of ["main", "wt/t6-wire", "feature/2026-12_release", "v1.2.3-rc_1", "a/b/c"]) {
    assert.equal(assertGitRef(ok), ok);
  }
  for (const bad of [
    "", "-x", "--branch", "a b", "a~1", "a^2", "a:b", "a?b", "a*b", "a[b]", "a\\b",
    "/abs/ref", "trailing/", "a..b", "a//b", "a@{1}", "@", "a/@/b", ".hidden", "a.", "a.lock", "a/.lock",
    "x".repeat(256), "a\tb", "a\nb", 7, null, undefined
  ]) {
    assert.throws(() => assertGitRef(bad), ValidationError);
  }
});

test("metadaten: plain non-empty JSON object, serialized-size capped", () => {
  assert.equal(assertMetadata({ a: 1 }), '{"a":1}');
  assert.equal(assertMetadata({ nested: { list: [1, "two", null] } }), '{"nested":{"list":[1,"two",null]}}');
  // Not an object, an array, null, or empty: refused with a clear message.
  for (const bad of [null, [], [1], "text", 7, true, {}, undefined]) {
    assert.throws(() => assertMetadata(bad), ValidationError);
  }
  // JSON.stringify already rejects circular structures — must not escape as TypeError.
  const circular = {};
  circular.self = circular;
  assert.throws(() => assertMetadata(circular), ValidationError);
  // Cap applies to the serialized form, not the property count.
  assert.equal(assertMetadata({ k: "v".repeat(19_992) }).length, METADATA_MAX); // {"k":"<19992>"}} = exactly 20000
  assert.throws(() => assertMetadata({ k: "v".repeat(19_993) }), /exceeds 20000 characters when serialized/);
});
