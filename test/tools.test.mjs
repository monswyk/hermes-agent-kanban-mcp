import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildTools } from "../src/tools.js";
import { ValidationError, HERMES_OUT_MAX, LOG_LINES_DEFAULT, LOG_LINES_MAX } from "../src/validate.js";
import { stageStubs, stubBin, touchCanary, makeHermesRoot, addProfile } from "./helpers.mjs";

const dir = stageStubs();
// The per-call existence check looks at the filesystem: give every fixture a real
// Hermes home whose profiles/<name> directories carry an identity marker.
function homeWith(...names) {
  const root = makeHermesRoot();
  for (const name of names) addProfile(root, name);
  return root;
}

function cfg(mode, hermesRoot = homeWith("alpha")) {
  return {
    hermesBin: stubBin(dir, mode),
    timeoutMs: 5000,
    hermesRoot
  };
}

function parsedText(res) {
  assert.equal(res.ok, true);
  return typeof res.text === "string" ? JSON.parse(res.text) : res.data;
}

test("unknown profile is rejected before any hermes call", async () => {
  // The "fail" stub would answer every call with an error result; a rejection
  // proves the stub was never started for a profile that does not exist.
  const tools = buildTools(cfg("fail"));
  await assert.rejects(() => tools.kanban_list({ profil: "beta" }), /unknown profile 'beta'/);
  await assert.rejects(() => tools.sessions_list({ profil: "beta" }), /unknown profile 'beta'/);
});

test("a profile created after startup is usable without restarting the server", async () => {
  const root = homeWith();
  const echo = buildTools(cfg("echo", root));
  await assert.rejects(() => echo.kanban_list({ profil: "late" }), /unknown profile 'late'/);

  addProfile(root, "late");
  const res = await echo.kanban_list({ profil: "late" });
  assert.deepEqual(res.data.argv, ["-p", "late", "kanban", "list", "--json"]);
});

test("'default' works for kanban calls (it is the Hermes root itself)", async () => {
  const root = homeWith(); // no profiles/default directory exists
  const echo = buildTools(cfg("echo", root));
  const res = await echo.kanban_list({ profil: "default" });
  assert.deepEqual(res.data.argv, ["-p", "default", "kanban", "list", "--json"]);

  const missingRoot = buildTools(cfg("fail", `${root}/absent`));
  await assert.rejects(() => missingRoot.kanban_list({ profil: "default" }), /unknown profile 'default'/);
});

test("invalid profile characters are rejected", async () => {
  const tools = buildTools(cfg("kanban"));
  for (const bad of ["a b", "../x", "", "x".repeat(65), "--help", "-x", "-", "..", "/", "/etc/passwd"]) {
    await assert.rejects(() => tools.kanban_list({ profil: bad }), ValidationError);
  }
});

test("profiles_list reports the existing profiles without calling hermes", async () => {
  const root = homeWith("beta", "alpha");
  addProfile(root, "ghost", null); // marker-less shell: not a profile
  const tools = buildTools(cfg("fail", root)); // any hermes call would error out
  const res = await tools.profiles_list({});
  assert.equal(res.ok, true);
  assert.deepEqual(res.data.profiles, ["default", "alpha", "beta"]);
});

test("kanban_list builds exact argv and parses JSON output", async () => {
  const echo = buildTools(cfg("echo"));
  const res = await echo.kanban_list({ profil: "alpha" });
  assert.deepEqual(res.data.argv, ["-p", "alpha", "kanban", "list", "--json"]);

  const real = buildTools(cfg("kanban"));
  const listed = await real.kanban_list({ profil: "alpha" });
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.data, [{ id: "t_1", title: "One", status: "ready" }]);

  const filtered = await echo.kanban_list({ profil: "alpha", status: "blocked" });
  assert.deepEqual(filtered.data.argv, ["-p", "alpha", "kanban", "list", "--status=blocked", "--json"]);
});

test("kanban_list rejects statuses outside the hermes enum", async () => {
  const tools = buildTools(cfg("kanban"));
  await assert.rejects(() => tools.kanban_list({ profil: "alpha", status: "archived-x" }), ValidationError);
});

// --- kanban_list filters and compact mode (flags verified against `list --help`).

test("kanban_list filters map to --assignee, --tenant, --archived and --sort", async () => {
  const echo = buildTools(cfg("echo"));
  const one = await echo.kanban_list({ profil: "alpha", zugewiesen_an: "worker-a" });
  assert.deepEqual(one.data.argv, ["-p", "alpha", "kanban", "list", "--assignee=worker-a", "--json"]);

  const tenant = await echo.kanban_list({ profil: "alpha", mandant: "acme" });
  assert.deepEqual(tenant.data.argv, ["-p", "alpha", "kanban", "list", "--tenant=acme", "--json"]);

  // --archived is a bare flag: true adds it, false leaves it out.
  const arch = await echo.kanban_list({ profil: "alpha", archiviert: true });
  assert.deepEqual(arch.data.argv, ["-p", "alpha", "kanban", "list", "--archived", "--json"]);
  const noArch = await echo.kanban_list({ profil: "alpha", archiviert: false });
  assert.deepEqual(noArch.data.argv, ["-p", "alpha", "kanban", "list", "--json"]);

  const sorted = await echo.kanban_list({ profil: "alpha", sortierung: "priority" });
  assert.deepEqual(sorted.data.argv, ["-p", "alpha", "kanban", "list", "--sort=priority", "--json"]);

  // All filters together keep the documented order.
  const all = await echo.kanban_list({
    profil: "alpha", status: "ready", zugewiesen_an: "worker-a", mandant: "acme",
    archiviert: true, sortierung: "created-desc"
  });
  assert.deepEqual(all.data.argv, [
    "-p", "alpha", "kanban", "list",
    "--status=ready", "--assignee=worker-a", "--tenant=acme", "--archived", "--sort=created-desc", "--json"
  ]);
});

test("kanban_list filter values are validated before any hermes call", async () => {
  const failing = buildTools(cfg("fail"));
  await assert.rejects(() => failing.kanban_list({ profil: "alpha", zugewiesen_an: "--assignee=x" }), ValidationError);
  await assert.rejects(() => failing.kanban_list({ profil: "alpha", mandant: "" }), ValidationError);
  await assert.rejects(() => failing.kanban_list({ profil: "alpha", mandant: "-x" }), ValidationError);
  await assert.rejects(() => failing.kanban_list({ profil: "alpha", mandant: "t".repeat(201) }), /exceeds/);
  await assert.rejects(() => failing.kanban_list({ profil: "alpha", sortierung: "newest" }), ValidationError);
  await assert.rejects(() => failing.kanban_list({ profil: "alpha", archiviert: "yes" }), ValidationError);
  await assert.rejects(() => failing.kanban_list({ profil: "alpha", kompakt: "no" }), ValidationError);
});

test("kanban_list kompakt=true keeps only the overview fields per card", async () => {
  const real = buildTools(cfg("listfull"));
  const full = await real.kanban_list({ profil: "alpha" });
  assert.equal(full.ok, true);
  // Default (kompakt absent) and kompakt=false keep every field.
  assert.ok(full.data[0].body.includes("long card body"));
  const off = await real.kanban_list({ profil: "alpha", kompakt: false });
  assert.deepEqual(off.data, full.data);

  const compact = await real.kanban_list({ profil: "alpha", kompakt: true });
  assert.equal(compact.ok, true);
  // Full card: only the eight overview keys survive; body/result/etc. are gone.
  assert.deepEqual(compact.data[0], {
    id: "t_full", title: "Full card", status: "done", assignee: "alpha", priority: 3,
    created_at: 100, started_at: 200, completed_at: 300
  });
  // Card missing optional fields: the keys are absent, not null-filled.
  assert.deepEqual(compact.data[1], { id: "t_min", title: "Minimal card", status: "ready" });
  assert.equal("assignee" in compact.data[1], false);
  // The text form matches the trimmed rows.
  assert.deepEqual(JSON.parse(compact.text), compact.data);

  // A non-array JSON answer passes through unchanged even with kompakt=true.
  const echo = buildTools(cfg("echo"));
  const obj = await echo.kanban_list({ profil: "alpha", kompakt: true });
  assert.equal(obj.ok, true);
  assert.deepEqual(obj.data.argv, ["-p", "alpha", "kanban", "list", "--json"]);
});

test("kanban_list kompakt=true parses lists far above the standard output cap", async () => {
  // Stub answer: one valid JSON row whose body alone exceeds HERMES_OUT_MAX.
  const real = buildTools(cfg("hugelist"));

  // Without kompakt today's behaviour is unchanged: truncated text at the cap.
  const plain = await real.kanban_list({ profil: "alpha" });
  assert.equal(plain.ok, true);
  assert.equal(plain.data, undefined);
  assert.match(plain.text, /\[truncated\]$/);

  // kompakt=true reads with the raised LIST_JSON_OUT_MAX budget and returns a
  // small trimmed row — compact mode works exactly where full rows are huge.
  const compact = await real.kanban_list({ profil: "alpha", kompakt: true });
  assert.equal(compact.ok, true);
  assert.deepEqual(compact.data, [
    { id: "t_big", title: "Huge card", status: "ready", assignee: "alpha", priority: 1, created_at: 100 }
  ]);
});

test("kanban_get maps to show --json and returns links + comments", async () => {
  const echo = buildTools(cfg("echo"));
  const call = await echo.kanban_get({ profil: "alpha", id: "t_1" });
  assert.deepEqual(call.data.argv, ["-p", "alpha", "kanban", "show", "--json", "--", "t_1"]);

  const real = buildTools(cfg("kanban"));
  const got = await real.kanban_get({ profil: "alpha", id: "t_1" });
  assert.deepEqual(got.data.parents, ["t_p"]);
  assert.equal(got.data.comments[0].body, "b");

  await assert.rejects(() => real.kanban_get({ profil: "alpha", id: "t 1; rm" }), ValidationError);
});

test("kanban_get omits heartbeat events by default and reports their count", async () => {
  const real = buildTools(cfg("kanban"));
  const got = await real.kanban_get({ profil: "alpha", id: "t_hb" });
  assert.equal(got.ok, true);
  assert.deepEqual(got.data.events.map((e) => e.kind), ["created", "claimed"]);
  assert.equal(got.data.heartbeats_omitted, 3);
  // Everything except the heartbeat events stays exactly as hermes returned it.
  assert.deepEqual(got.data.task, { id: "t_hb", title: "One", status: "ready" });
  assert.deepEqual(got.data.parents, ["t_p"]);
  assert.equal(got.data.comments[0].body, "b");

  const full = await real.kanban_get({ profil: "alpha", id: "t_hb", heartbeats: true });
  assert.deepEqual(full.data.events.map((e) => e.kind), ["created", "heartbeat", "heartbeat", "heartbeat", "claimed"]);
  assert.equal(full.data.heartbeats_omitted, undefined);
});

test("kanban_get response without heartbeat events is unchanged", async () => {
  const real = buildTools(cfg("kanban"));
  const got = await real.kanban_get({ profil: "alpha", id: "t_1" });
  assert.equal(got.data.heartbeats_omitted, undefined);
  assert.deepEqual(got.data.events.map((e) => e.kind), ["created", "claimed"]);
});

test("kanban_create maps to create with --body=/--assignee=/--parent= and title after '--'", async () => {
  const echo = buildTools(cfg("echo"));
  const res = await echo.kanban_create({
    profil: "alpha",
    titel: "Do the thing",
    beschreibung: "details here",
    zugewiesen_an: "alpha",
    eltern: ["t_p1", "t_p2"]
  });
  assert.deepEqual(res.data.argv, [
    "-p", "alpha", "kanban", "create",
    "--body=details here", "--assignee=alpha",
    "--parent=t_p1", "--parent=t_p2", "--json", "--", "Do the thing"
  ]);

  await assert.rejects(() => echo.kanban_create({ profil: "alpha", titel: "" }), ValidationError);
  await assert.rejects(
    () => echo.kanban_create({ profil: "alpha", titel: "x".repeat(201) }),
    ValidationError
  );
  await assert.rejects(
    () => echo.kanban_create({ profil: "alpha", titel: "ok", beschreibung: "y".repeat(10001) }),
    ValidationError
  );
  await assert.rejects(
    () => echo.kanban_create({ profil: "alpha", titel: "ok", eltern: ["bad id"] }),
    ValidationError
  );
});

test("kanban_create puts a leading-dash title after '--' and the stub sees it unchanged", async () => {
  const echo = buildTools(cfg("echo"));
  for (const title of ["--help", "-x"]) {
    const res = await echo.kanban_create({ profil: "alpha", titel: title });
    assert.equal(res.ok, true);
    const argv = res.data.argv;
    // '--' sits immediately before the title and nothing else holds it.
    assert.equal(argv[argv.length - 2], "--");
    assert.equal(argv[argv.length - 1], title);
    assert.ok(!argv.includes("--help") || title === "--help");
    assert.ok(!argv.includes("-x") || title === "-x");
  }
});

test("kanban_create passes a flag-like description as one --body= token", async () => {
  const echo = buildTools(cfg("echo"));
  const res = await echo.kanban_create({ profil: "alpha", titel: "ok", beschreibung: "--json" });
  assert.equal(res.ok, true);
  assert.ok(res.data.argv.includes("--body=--json"));
  // The body must not appear as a separate token that argparse could read as an option.
  const idx = res.data.argv.indexOf("--body=--json");
  assert.notEqual(idx, -1);
  assert.equal(res.data.argv[idx + 1], "--json"); // the real --json flag follows
});

test("kanban_create startstatus parks the card with --triage / --initial-status=blocked", async () => {
  const echo = buildTools(cfg("echo"));
  const triage = await echo.kanban_create({ profil: "alpha", titel: "parked", zugewiesen_an: "alpha", startstatus: "triage" });
  assert.deepEqual(triage.data.argv, [
    "-p", "alpha", "kanban", "create", "--assignee=alpha", "--triage", "--json", "--", "parked"
  ]);

  const blocked = await echo.kanban_create({ profil: "alpha", titel: "parked", startstatus: "blocked" });
  assert.ok(blocked.data.argv.includes("--initial-status=blocked"));

  // 'todo' has no create flag: the call is refused with guidance and hermes
  // is never started (the fail stub would produce a different error text).
  const failing = buildTools(cfg("fail"));
  const todo = await failing.kanban_create({ profil: "alpha", titel: "x", startstatus: "todo" });
  assert.equal(todo.ok, false);
  assert.match(todo.error, /'todo'/);

  await assert.rejects(() => echo.kanban_create({ profil: "alpha", titel: "x", startstatus: "ready" }), ValidationError);
});

test("kanban_create startstatus scheduled runs create then schedule", async () => {
  const real = buildTools(cfg("kanban")); // stub create returns id t_new
  const res = await real.kanban_create({
    profil: "alpha", titel: "later", zugewiesen_an: "alpha", startstatus: "scheduled", grund: "- wait for data"
  });
  assert.equal(res.ok, true);
  // Step 2 is visible in the stub's echoed schedule call (reason after the id).
  assert.match(res.text, /\["-p","alpha","kanban","schedule","--","t_new","- wait for data"\]/);
  assert.match(res.text, /resulting status: ready/); // read-back of t_new

  // Without grund no reason token is sent.
  const plain = await real.kanban_create({ profil: "alpha", titel: "later2", startstatus: "scheduled" });
  assert.equal(plain.ok, true);
  assert.match(plain.text, /\["-p","alpha","kanban","schedule","--","t_new"\]/);

  // Step 2 failing (stub refuses to schedule t_failsched): ok:false naming the
  // id and stating that the card exists as blocked.
  const failed = await real.kanban_create({ profil: "alpha", titel: "failsched", startstatus: "scheduled" });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /exists as blocked \(id t_failsched\)/);
  assert.match(failed.error, /stub refuses to schedule t_failsched/);

  // Step 1 failing: the hermes error surfaces unchanged.
  const failing = buildTools(cfg("fail"));
  const noCreate = await failing.kanban_create({ profil: "alpha", titel: "x", startstatus: "scheduled" });
  assert.equal(noCreate.ok, false);
  assert.match(noCreate.error, /boom: simulated failure/);

  // Create succeeded but reported no id: honest error naming the create output.
  const echo = buildTools(cfg("echo"));
  const noId = await echo.kanban_create({ profil: "alpha", titel: "x", startstatus: "scheduled" });
  assert.equal(noId.ok, false);
  assert.match(noId.error, /did not report an id/);

  // grund is only the schedule reason: without startstatus 'scheduled' it is
  // rejected before anything runs instead of being silently dropped.
  await assert.rejects(() => echo.kanban_create({ profil: "alpha", titel: "x", grund: "why" }), /grund/);
  await assert.rejects(() => echo.kanban_create({ profil: "alpha", titel: "x", startstatus: "blocked", grund: "why" }), /grund/);
  await assert.rejects(() => echo.kanban_create({ profil: "alpha", titel: "x", startstatus: "scheduled", grund: "" }), ValidationError);
});

test("kanban_create arbeitsbereich builds the exact --workspace token", async () => {
  const echo = buildTools(cfg("echo"));
  const scratch = await echo.kanban_create({ profil: "alpha", titel: "t", arbeitsbereich: "scratch" });
  assert.ok(scratch.data.argv.includes("--workspace=scratch"));

  // Hermes expects no path for worktree, so none is ever sent.
  const wt = await echo.kanban_create({ profil: "alpha", titel: "t", arbeitsbereich: "worktree" });
  assert.ok(wt.data.argv.includes("--workspace=worktree"));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hkm-ws-"));
  const asDir = await echo.kanban_create({ profil: "alpha", titel: "t", arbeitsbereich: "dir", pfad: dir });
  assert.ok(asDir.data.argv.includes(`--workspace=dir:${dir}`));

  // A path is only expected with 'dir' — with any other kind it is refused.
  await assert.rejects(() => echo.kanban_create({ profil: "alpha", titel: "t", arbeitsbereich: "worktree", pfad: dir }), ValidationError);
  await assert.rejects(() => echo.kanban_create({ profil: "alpha", titel: "t", arbeitsbereich: "scratch", pfad: dir }), ValidationError);

  // Every 'dir' rejection happens before any hermes call (fail stub errors).
  const failing = buildTools(cfg("fail"));
  await assert.rejects(() => failing.kanban_create({ profil: "alpha", titel: "t", arbeitsbereich: "dir" }), ValidationError);
  // pfad without arbeitsbereich at all is refused, not silently ignored.
  await assert.rejects(() => failing.kanban_create({ profil: "alpha", titel: "t", pfad: dir }), /only used with arbeitsbereich/);
  await assert.rejects(() => failing.kanban_create({ profil: "alpha", titel: "t", arbeitsbereich: "dir", pfad: "relative/path" }), /absolute path/);
  await assert.rejects(() => failing.kanban_create({ profil: "alpha", titel: "t", arbeitsbereich: "dir", pfad: "/path/to/hermes-home/../etc" }), /\.\./);
  await assert.rejects(() => failing.kanban_create({ profil: "alpha", titel: "t", arbeitsbereich: "dir", pfad: `${dir}/does-not-exist` }), /does not exist/);
  const file = path.join(dir, "afile");
  fs.writeFileSync(file, "x");
  await assert.rejects(() => failing.kanban_create({ profil: "alpha", titel: "t", arbeitsbereich: "dir", pfad: file }), /not a directory/);

  // A real path with spaces stays one argv token.
  const spaced = fs.mkdtempSync(path.join(os.tmpdir(), "hkm ws-"));
  const res = await echo.kanban_create({ profil: "alpha", titel: "t", arbeitsbereich: "dir", pfad: spaced });
  assert.ok(res.data.argv.includes(`--workspace=dir:${spaced}`));
});

test("kanban_assign maps to assign -- <id> <profile>", async () => {
  const echo = buildTools(cfg("echo"));
  const res = await echo.kanban_assign({ profil: "alpha", id: "t_1", zugewiesen_an: "beta" });
  assert.deepEqual(parsedText(res).argv, ["-p", "alpha", "kanban", "assign", "--", "t_1", "beta"]);

  const failing = buildTools(cfg("fail"));
  for (const bad of ["--help", "-x", "", "bad id"]) {
    await assert.rejects(() => failing.kanban_assign({ profil: "alpha", id: "t_1", zugewiesen_an: bad }), ValidationError);
    await assert.rejects(() => failing.kanban_assign({ profil: "alpha", id: bad, zugewiesen_an: "beta" }), ValidationError);
  }
});

test("kanban_edit maps to edit --title=/--body= with the id after '--'", async () => {
  const echo = buildTools(cfg("echo"));
  const both = await echo.kanban_edit({ profil: "alpha", id: "t_1", titel: "new title", beschreibung: "new body" });
  assert.deepEqual(parsedText(both).argv, ["-p", "alpha", "kanban", "edit", "--title=new title", "--body=new body", "--", "t_1"]);

  // A flag-like body travels as one --body= token.
  const onlyBody = await echo.kanban_edit({ profil: "alpha", id: "t_1", beschreibung: "--json" });
  assert.ok(parsedText(onlyBody).argv.includes("--body=--json"));

  const failing = buildTools(cfg("fail"));
  await assert.rejects(() => failing.kanban_edit({ profil: "alpha", id: "t_1" }), ValidationError);
  await assert.rejects(() => failing.kanban_edit({ profil: "alpha", id: "t_1", titel: "" }), ValidationError);
  await assert.rejects(() => failing.kanban_edit({ profil: "alpha", id: "t_1", titel: "x".repeat(201) }), ValidationError);
  await assert.rejects(() => failing.kanban_edit({ profil: "alpha", id: "t_1", beschreibung: "y".repeat(10001) }), ValidationError);
});

test("kanban_set_status rejects triage with the real path named, without calling hermes", async () => {
  const failing = buildTools(cfg("fail"));
  const res = await failing.kanban_set_status({ profil: "alpha", id: "t_1", status: "triage" });
  assert.equal(res.ok, false);
  assert.match(res.error, /'triage'/);
  assert.match(res.error, /startstatus/);
  assert.match(res.error, /kanban_specify or kanban_decompose/);
});

test("kanban_set_status rejects todo with the real paths named, without calling hermes", async () => {
  const failing = buildTools(cfg("fail"));
  const res = await failing.kanban_set_status({ profil: "alpha", id: "t_1", status: "todo" });
  assert.equal(res.ok, false);
  assert.match(res.error, /'todo'/);
  assert.match(res.error, /kanban_unblock lands on todo/);
});

test("write tools answer with a non-empty text when hermes prints nothing", async () => {
  const tools = buildTools(cfg("empty"));
  const cases = [
    ["kanban_comment", { profil: "alpha", id: "t_1", text: "hi" }, /^ok: comment added to t_1$/],
    ["kanban_link", { profil: "alpha", eltern_id: "t_p", kind_id: "t_c" }, /^ok: linked t_p -> t_c$/],
    ["kanban_assign", { profil: "alpha", id: "t_1", zugewiesen_an: "beta" }, /^ok: t_1 assigned to beta$/],
    ["kanban_edit", { profil: "alpha", id: "t_1", titel: "x" }, /^ok: edited t_1$/],
    ["kanban_set_status", { profil: "alpha", id: "t_1", status: "done" }, /^ok: t_1 -> done$/],
    ["kanban_request_changes", { profil: "alpha", id: "t_1", grund: "x" }, /^ok: requested changes on t_1$/],
    ["kanban_reclaim", { profil: "alpha", id: "t_1" }, /^ok: reclaimed claim on t_1$/],
    ["kanban_reassign", { profil: "alpha", id: "t_1", zugewiesen_an: "beta" }, /^ok: t_1 reassigned to beta$/],
    ["kanban_unlink", { profil: "alpha", eltern_id: "t_p", kind_id: "t_c" }, /^ok: unlinked t_p -> t_c$/],
    ["kanban_archive", { profil: "alpha", id: "t_1" }, /^ok: archived t_1$/]
  ];
  for (const [name, args, re] of cases) {
    const res = await tools[name](args);
    assert.equal(res.ok, true);
    assert.match(res.text, re);
  }
});

test("kanban_link maps to link <parent> <child>", async () => {
  const echo = buildTools(cfg("echo"));
  const res = await echo.kanban_link({ profil: "alpha", eltern_id: "t_p", kind_id: "t_c" });
  assert.deepEqual(parsedText(res).argv, ["-p", "alpha", "kanban", "link", "--", "t_p", "t_c"]);
});

test("kanban_comment passes text as one token; injection stays inert", async () => {
  const echo = buildTools(cfg("echo"));
  const canary = touchCanary();
  const res = await echo.kanban_comment({ profil: "alpha", id: "t_1", text: `hi; rm -rf ${canary}` });
  assert.deepEqual(parsedText(res).argv, ["-p", "alpha", "kanban", "comment", "--", "t_1", `hi; rm -rf ${canary}`]);
  assert.ok(fs.existsSync(canary));

  await assert.rejects(
    () => echo.kanban_comment({ profil: "alpha", id: "t_1", text: "z".repeat(10001) }),
    ValidationError
  );
});

test("kanban_comment puts a leading-dash text after '--' unchanged", async () => {
  const echo = buildTools(cfg("echo"));
  const res = await echo.kanban_comment({ profil: "alpha", id: "t_1", text: "- Punkt 1" });
  assert.equal(res.ok, true);
  const argv = parsedText(res).argv;
  assert.deepEqual(argv, ["-p", "alpha", "kanban", "comment", "--", "t_1", "- Punkt 1"]);
});

test("kanban_set_status maps each status to its real subcommand", async () => {
  const echo = buildTools(cfg("echo"));
  const expected = {
    done: "complete",
    blocked: "block",
    review: "request-review",
    ready: "promote",
    scheduled: "schedule"
  };
  for (const [status, sub] of Object.entries(expected)) {
    const res = await echo.kanban_set_status({ profil: "alpha", id: "t_1", status });
    assert.deepEqual(parsedText(res).argv, ["-p", "alpha", "kanban", sub, "--", "t_1"]);
  }

  const todo = await echo.kanban_set_status({ profil: "alpha", id: "t_1", status: "todo" });
  assert.equal(todo.ok, false);
  assert.match(todo.error, /'todo'/);

  for (const bad of ["archived", "running", "delete"]) {
    await assert.rejects(
      () => echo.kanban_set_status({ profil: "alpha", id: "t_1", status: bad }),
      ValidationError
    );
  }
});

test("kanban_set_status grund rides as the reason for schedule/promote/block only", async () => {
  const echo = buildTools(cfg("echo"));
  for (const [status, sub] of [["scheduled", "schedule"], ["ready", "promote"], ["blocked", "block"]]) {
    const res = await echo.kanban_set_status({ profil: "alpha", id: "t_1", status, grund: "wait for API keys" });
    assert.deepEqual(parsedText(res).argv, ["-p", "alpha", "kanban", sub, "--", "t_1", "wait for API keys"]);
  }

  // A leading-dash reason stays one inert token after '--'.
  const dashed = await echo.kanban_set_status({ profil: "alpha", id: "t_1", status: "scheduled", grund: "- blocked on review" });
  assert.deepEqual(parsedText(dashed).argv, ["-p", "alpha", "kanban", "schedule", "--", "t_1", "- blocked on review"]);

  // Targets whose subcommand takes no reason refuse grund before hermes starts
  // (the fail stub would produce a different error if anything were invoked).
  const failing = buildTools(cfg("fail"));
  for (const status of ["done", "review", "todo", "triage"]) {
    await assert.rejects(
      () => failing.kanban_set_status({ profil: "alpha", id: "t_1", status, grund: "x" }),
      /grund is only accepted/
    );
  }

  // Empty and oversized reasons are rejected by validation.
  await assert.rejects(() => echo.kanban_set_status({ profil: "alpha", id: "t_1", status: "scheduled", grund: "" }), ValidationError);
  await assert.rejects(() => echo.kanban_set_status({ profil: "alpha", id: "t_1", status: "ready", grund: "z".repeat(10001) }), ValidationError);
});

test("kanban_unblock maps to unblock [--reason=] -- <id>", async () => {
  const echo = buildTools(cfg("echo"));
  // The tool makes a second call (the read-back show); the first line of the
  // answer is the unblock call's own echoed output.
  const plain = await echo.kanban_unblock({ profil: "alpha", id: "t_1" });
  assert.equal(plain.ok, true);
  assert.deepEqual(JSON.parse(plain.text.split("\n")[0]).argv, ["-p", "alpha", "kanban", "unblock", "--", "t_1"]);

  const withReason = await echo.kanban_unblock({ profil: "alpha", id: "t_1", grund: "- keys arrived" });
  assert.deepEqual(JSON.parse(withReason.text.split("\n")[0]).argv, [
    "-p", "alpha", "kanban", "unblock", "--reason=- keys arrived", "--", "t_1"
  ]);

  const failing = buildTools(cfg("fail"));
  await assert.rejects(() => failing.kanban_unblock({ profil: "alpha", id: "bad id" }), ValidationError);
  await assert.rejects(() => failing.kanban_unblock({ profil: "alpha", id: "--json" }), ValidationError);
  await assert.rejects(() => failing.kanban_unblock({ profil: "alpha", id: "t_1", grund: "" }), ValidationError);
  await assert.rejects(() => failing.kanban_unblock({ profil: "alpha", id: "t_1", grund: "z".repeat(10001) }), ValidationError);

  // A hermes-side failure is surfaced, and no read-back note is appended.
  const failed = await failing.kanban_unblock({ profil: "alpha", id: "t_1" });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /boom: simulated failure/);
});

test("kanban_unblock states the resulting status read back from the card", async () => {
  const real = buildTools(cfg("kanban"));
  // Stub t_1 shows ready; stub t_parented models a still-open parent.
  const released = await real.kanban_unblock({ profil: "alpha", id: "t_1" });
  assert.equal(released.ok, true);
  assert.match(released.text, /^stub ok /); // hermes' own line passes through first
  assert.match(released.text, /\nresulting status: ready$/);

  const parented = await real.kanban_unblock({ profil: "alpha", id: "t_parented" });
  assert.equal(parented.ok, true);
  assert.match(parented.text, /\nresulting status: todo$/);
});

test("kanban_unblock read-back failure still returns ok with a note", async () => {
  const real = buildTools(cfg("kanban")); // stub refuses to show t_noshow
  const res = await real.kanban_unblock({ profil: "alpha", id: "t_noshow" });
  assert.equal(res.ok, true);
  assert.match(res.text, /^stub ok /);
  assert.match(res.text, /could not be read back/);
  assert.match(res.text, /stub refuses to show t_noshow/); // hermes error text verbatim

  // Silent success with a silent read-back: fallback line plus honest note.
  const silent = buildTools(cfg("empty"));
  const quiet = await silent.kanban_unblock({ profil: "alpha", id: "t_1" });
  assert.equal(quiet.ok, true);
  assert.match(quiet.text, /^ok: unblocked t_1$/m);
  assert.match(quiet.text, /did not report a status/);
});

test("kanban_request_changes maps to request-changes -- <id> <grund>", async () => {
  const echo = buildTools(cfg("echo"));
  const res = await echo.kanban_request_changes({ profil: "alpha", id: "t_1", grund: "add tests" });
  assert.deepEqual(JSON.parse(res.text).argv, ["-p", "alpha", "kanban", "request-changes", "--", "t_1", "add tests"]);

  // The reason is one positional token after '--'; a leading dash stays inert.
  const dash = await echo.kanban_request_changes({ profil: "alpha", id: "t_1", grund: "- not good" });
  assert.deepEqual(JSON.parse(dash.text).argv, ["-p", "alpha", "kanban", "request-changes", "--", "t_1", "- not good"]);

  // hermes requires the reason (nargs '+'), so the tool does too.
  const failing = buildTools(cfg("fail"));
  await assert.rejects(() => failing.kanban_request_changes({ profil: "alpha", id: "t_1" }), ValidationError);
  await assert.rejects(() => failing.kanban_request_changes({ profil: "alpha", id: "t_1", grund: "" }), ValidationError);
  await assert.rejects(() => failing.kanban_request_changes({ profil: "alpha", id: "--json", grund: "x" }), ValidationError);

  const failed = await failing.kanban_request_changes({ profil: "alpha", id: "t_1", grund: "x" });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /boom: simulated failure/);
});

test("kanban_reopen_review maps to reopen-review [--reason=] -- <id> and reads back the status", async () => {
  const echo = buildTools(cfg("echo"));
  // The tool makes a second call (the read-back show); the first line of the
  // answer is the reopen-review call's own echoed output.
  const plain = await echo.kanban_reopen_review({ profil: "alpha", id: "t_1" });
  assert.deepEqual(JSON.parse(plain.text.split("\n")[0]).argv, ["-p", "alpha", "kanban", "reopen-review", "--", "t_1"]);

  const withReason = await echo.kanban_reopen_review({ profil: "alpha", id: "t_1", grund: "- not good" });
  assert.deepEqual(JSON.parse(withReason.text.split("\n")[0]).argv, [
    "-p", "alpha", "kanban", "reopen-review", "--reason=- not good", "--", "t_1"
  ]);

  // Where the card lands is hermes' decision (ready, or todo with an open
  // parent) — so it is read back and stated, exactly as in kanban_unblock.
  const real = buildTools(cfg("kanban"));
  const reopened = await real.kanban_reopen_review({ profil: "alpha", id: "t_1" });
  assert.equal(reopened.ok, true);
  assert.match(reopened.text, /^stub ok /);
  assert.match(reopened.text, /\nresulting status: ready$/);

  // Silent success still answers with the fallback line plus read-back note.
  const silent = buildTools(cfg("empty"));
  const quiet = await silent.kanban_reopen_review({ profil: "alpha", id: "t_1" });
  assert.match(quiet.text, /^ok: reopened review for t_1$/m);

  const failing = buildTools(cfg("fail"));
  await assert.rejects(() => failing.kanban_reopen_review({ profil: "alpha", id: "--json" }), ValidationError);
  await assert.rejects(() => failing.kanban_reopen_review({ profil: "alpha", id: "t_1", grund: "" }), ValidationError);
  const failed = await failing.kanban_reopen_review({ profil: "alpha", id: "t_1" });
  assert.equal(failed.ok, false);
});

test("kanban_reclaim maps to reclaim [--reason=] -- <id>", async () => {
  const echo = buildTools(cfg("echo"));
  assert.deepEqual(
    JSON.parse((await echo.kanban_reclaim({ profil: "alpha", id: "t_1" })).text).argv,
    ["-p", "alpha", "kanban", "reclaim", "--", "t_1"]
  );
  assert.deepEqual(
    JSON.parse((await echo.kanban_reclaim({ profil: "alpha", id: "t_1", grund: "- worker died" })).text).argv,
    ["-p", "alpha", "kanban", "reclaim", "--reason=- worker died", "--", "t_1"]
  );

  const failing = buildTools(cfg("fail"));
  await assert.rejects(() => failing.kanban_reclaim({ profil: "alpha", id: "bad id" }), ValidationError);
  await assert.rejects(() => failing.kanban_reclaim({ profil: "alpha", id: "t_1", grund: "" }), ValidationError);
});

test("kanban_reassign maps to reassign [--reclaim] -- <id> <profile>", async () => {
  const echo = buildTools(cfg("echo"));
  assert.deepEqual(
    JSON.parse((await echo.kanban_reassign({ profil: "alpha", id: "t_1", zugewiesen_an: "beta" })).text).argv,
    ["-p", "alpha", "kanban", "reassign", "--", "t_1", "beta"]
  );
  // 'none' unassigns — hermes convention, and it passes the id pattern.
  assert.deepEqual(
    JSON.parse((await echo.kanban_reassign({ profil: "alpha", id: "t_1", zugewiesen_an: "none" })).text).argv,
    ["-p", "alpha", "kanban", "reassign", "--", "t_1", "none"]
  );
  assert.deepEqual(
    JSON.parse((await echo.kanban_reassign({ profil: "alpha", id: "t_1", zugewiesen_an: "beta", vorher_reclaim: true })).text).argv,
    ["-p", "alpha", "kanban", "reassign", "--reclaim", "--", "t_1", "beta"]
  );

  const failing = buildTools(cfg("fail"));
  await assert.rejects(() => failing.kanban_reassign({ profil: "alpha", id: "t_1", zugewiesen_an: "--x" }), ValidationError);
  await assert.rejects(() => failing.kanban_reassign({ profil: "alpha", id: "t_1", zugewiesen_an: "" }), ValidationError);
  await assert.rejects(
    () => failing.kanban_reassign({ profil: "alpha", id: "t_1", zugewiesen_an: "beta", vorher_reclaim: "yes" }),
    /vorher_reclaim must be a boolean/
  );

  // hermes' own refusal for a claimed card without --reclaim passes through.
  const failed = await failing.kanban_reassign({ profil: "alpha", id: "t_1", zugewiesen_an: "beta" });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /boom: simulated failure/);
});

test("kanban_unlink maps to unlink -- <parent> <child>", async () => {
  const echo = buildTools(cfg("echo"));
  const res = await echo.kanban_unlink({ profil: "alpha", eltern_id: "t_p", kind_id: "t_c" });
  assert.deepEqual(JSON.parse(res.text).argv, ["-p", "alpha", "kanban", "unlink", "--", "t_p", "t_c"]);

  // Same validation as kanban_link.
  const failing = buildTools(cfg("fail"));
  await assert.rejects(() => failing.kanban_unlink({ profil: "alpha", eltern_id: "--json", kind_id: "t_c" }), ValidationError);
  await assert.rejects(() => failing.kanban_unlink({ profil: "alpha", eltern_id: "t_p", kind_id: "bad id" }), ValidationError);

  const failed = await failing.kanban_unlink({ profil: "alpha", eltern_id: "t_p", kind_id: "t_c" });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /boom: simulated failure/);
});

test("kanban_archive maps to archive -- <id> [further ids]", async () => {
  const echo = buildTools(cfg("echo"));
  const single = await echo.kanban_archive({ profil: "alpha", id: "t_1" });
  assert.deepEqual(JSON.parse(single.text).argv, ["-p", "alpha", "kanban", "archive", "--", "t_1"]);

  // Bulk form: repeated positional ids after '--' (as --help shows).
  const bulk = await echo.kanban_archive({ profil: "alpha", id: "t_1", weitere_ids: ["t_2", "t_3"] });
  assert.deepEqual(JSON.parse(bulk.text).argv, ["-p", "alpha", "kanban", "archive", "--", "t_1", "t_2", "t_3"]);

  // Bulk rules are enforced before any hermes call.
  const failing = buildTools(cfg("fail"));
  await assert.rejects(() => failing.kanban_archive({ profil: "alpha", id: "t_1", weitere_ids: ["t_2", "t_2"] }), /duplicate ids/);
  await assert.rejects(() => failing.kanban_archive({ profil: "alpha", id: "t_1", weitere_ids: ["t_1"] }), /must not repeat the primary id/);
  await assert.rejects(() => failing.kanban_archive({ profil: "alpha", id: "t_1", weitere_ids: ["--rm"] }), ValidationError);

  const failed = await failing.kanban_archive({ profil: "alpha", id: "t_1" });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /boom: simulated failure/);
});

test("kanban_set_status bulk uses each subcommand's own hermes form", async () => {
  const echo = buildTools(cfg("echo"));

  // complete takes repeated positional ids.
  const done = await echo.kanban_set_status({ profil: "alpha", id: "t_1", status: "done", weitere_ids: ["t_2"] });
  assert.deepEqual(JSON.parse(done.text).argv, ["-p", "alpha", "kanban", "complete", "--", "t_1", "t_2"]);

  // block/promote/schedule name the extras through --ids; grund stays a positional.
  const blocked = await echo.kanban_set_status({ profil: "alpha", id: "t_1", status: "blocked", grund: "- why not", weitere_ids: ["t_2", "t_3"] });
  assert.deepEqual(JSON.parse(blocked.text).argv, [
    "-p", "alpha", "kanban", "block", "--ids", "t_2", "t_3", "--", "t_1", "- why not"
  ]);
  const ready = await echo.kanban_set_status({ profil: "alpha", id: "t_1", status: "ready", weitere_ids: ["t_2"] });
  assert.deepEqual(JSON.parse(ready.text).argv, ["-p", "alpha", "kanban", "promote", "--ids", "t_2", "--", "t_1"]);
  const sched = await echo.kanban_set_status({ profil: "alpha", id: "t_1", status: "scheduled", weitere_ids: ["t_2"] });
  assert.deepEqual(JSON.parse(sched.text).argv, ["-p", "alpha", "kanban", "schedule", "--ids", "t_2", "--", "t_1"]);

  // request-review takes a single id: weitere_ids is refused before any call.
  const failing = buildTools(cfg("fail"));
  await assert.rejects(
    () => failing.kanban_set_status({ profil: "alpha", id: "t_1", status: "review", weitere_ids: ["t_2"] }),
    /weitere_ids is only supported for 'scheduled', 'ready', 'blocked' and 'done'/
  );

  // Without weitere_ids the single-id argv is unchanged.
  const plain = await echo.kanban_set_status({ profil: "alpha", id: "t_1", status: "blocked" });
  assert.deepEqual(JSON.parse(plain.text).argv, ["-p", "alpha", "kanban", "block", "--", "t_1"]);
});

test("kanban_unblock bulk releases several cards and keeps hermes' lines", async () => {
  const echo = buildTools(cfg("echo"));
  // The first line is the unblock call itself; no read-back follows in bulk mode.
  const bulk = await echo.kanban_unblock({ profil: "alpha", id: "t_1", grund: "- keys arrived", weitere_ids: ["t_2"] });
  assert.deepEqual(JSON.parse(bulk.text.split("\n")[0]).argv, [
    "-p", "alpha", "kanban", "unblock", "--reason=- keys arrived", "--", "t_1", "t_2"
  ]);

  const real = buildTools(cfg("kanban"));
  const released = await real.kanban_unblock({ profil: "alpha", id: "t_1", weitere_ids: ["t_2"] });
  assert.equal(released.ok, true);
  assert.match(released.text, /^stub ok /); // hermes' own lines pass through unchanged
  assert.doesNotMatch(released.text, /resulting status/);

  // Single-id behaviour keeps the read-back.
  const single = await real.kanban_unblock({ profil: "alpha", id: "t_1" });
  assert.match(single.text, /\nresulting status: ready$/);

  const failing = buildTools(cfg("fail"));
  await assert.rejects(() => failing.kanban_unblock({ profil: "alpha", id: "t_1", weitere_ids: ["t_2", "t_2"] }), /duplicate ids/);
  await assert.rejects(() => failing.kanban_unblock({ profil: "alpha", id: "t_1", weitere_ids: ["t_1"] }), /must not repeat the primary id/);
});

test("kanban_specify and kanban_decompose map to --json with the id after '--'", async () => {
  const echo = buildTools(cfg("echo"));
  const spec = await echo.kanban_specify({ profil: "alpha", id: "t_1" });
  assert.deepEqual(spec.data.argv, ["-p", "alpha", "kanban", "specify", "--json", "--", "t_1"]);
  const dec = await echo.kanban_decompose({ profil: "alpha", id: "t_1" });
  assert.deepEqual(dec.data.argv, ["-p", "alpha", "kanban", "decompose", "--json", "--", "t_1"]);

  // hermes errors (e.g. no auxiliary model configured) pass through verbatim.
  const failing = buildTools(cfg("fail"));
  for (const name of ["kanban_specify", "kanban_decompose"]) {
    const res = await failing[name]({ profil: "alpha", id: "t_1" });
    assert.equal(res.ok, false);
    assert.match(res.error, /boom: simulated failure/);
    // Malformed ids are refused before any hermes call.
    await assert.rejects(() => failing[name]({ profil: "alpha", id: "--json" }), ValidationError);
  }
});

test("specify/decompose run under the LLM timeout, other tools keep the normal one", async () => {
  const root = homeWith("alpha"); // sleep stub answers after ~5 s
  // Short normal timeout + long LLM budget: only specify/decompose survive.
  const tools1 = buildTools({ hermesBin: stubBin(dir, "sleep"), timeoutMs: 300, llmTimeoutMs: 8000, hermesRoot: root });
  const spec = await tools1.kanban_specify({ profil: "alpha", id: "t_1" });
  assert.equal(spec.ok, true);
  assert.equal(spec.text, "late");
  const listed = await tools1.kanban_list({ profil: "alpha" });
  assert.equal(listed.ok, false);
  assert.match(listed.error, /timed out after 300 ms/);

  // Short LLM budget + long normal timeout: decompose times out at the LLM value.
  const tools2 = buildTools({ hermesBin: stubBin(dir, "sleep"), timeoutMs: 8000, llmTimeoutMs: 300, hermesRoot: root });
  const dec = await tools2.kanban_decompose({ profil: "alpha", id: "t_1" });
  assert.equal(dec.ok, false);
  assert.match(dec.error, /timed out after 300 ms/);

  // A config without llmTimeoutMs falls back to the normal timeout.
  const tools3 = buildTools({ hermesBin: stubBin(dir, "sleep"), timeoutMs: 300, hermesRoot: root });
  const spec3 = await tools3.kanban_specify({ profil: "alpha", id: "t_1" });
  assert.equal(spec3.ok, false);
  assert.match(spec3.error, /timed out after 300 ms/);
});

test("ids starting with '-' are rejected by validation, never reaching hermes", async () => {
  // The "fail" stub exits non-zero: if any call were made the tool would
  // resolve to { ok: false } instead of rejecting with a ValidationError.
  const tools = buildTools(cfg("fail"));
  for (const bad of ["--help", "--json", "-1", "-"]) {
    await assert.rejects(() => tools.kanban_get({ profil: "alpha", id: bad }), ValidationError);
    await assert.rejects(
      () => tools.kanban_comment({ profil: "alpha", id: bad, text: "x" }),
      ValidationError
    );
    await assert.rejects(
      () => tools.kanban_link({ profil: "alpha", eltern_id: bad, kind_id: "t_c" }),
      ValidationError
    );
    await assert.rejects(
      () => tools.kanban_link({ profil: "alpha", eltern_id: "t_p", kind_id: bad }),
      ValidationError
    );
    await assert.rejects(
      () => tools.kanban_create({ profil: "alpha", titel: "ok", eltern: [bad] }),
      ValidationError
    );
    await assert.rejects(
      () => tools.kanban_create({ profil: "alpha", titel: "ok", zugewiesen_an: bad }),
      ValidationError
    );
    await assert.rejects(
      () => tools.kanban_set_status({ profil: "alpha", id: bad, status: "done" }),
      ValidationError
    );
    await assert.rejects(
      () => tools.session_read({ profil: "alpha", session_id: bad }),
      ValidationError
    );
  }
});

test("hermes errors are surfaced with unchanged stderr text", async () => {
  const tools = buildTools(cfg("fail"));
  const res = await tools.kanban_list({ profil: "alpha" });
  assert.equal(res.ok, false);
  assert.match(res.error, /boom: simulated failure/);
});

// --- Read-only board views (each argv verified against `hermes kanban <sub> --help`).

test("kanban_stats maps to stats --json and parses the JSON answer", async () => {
  const echo = buildTools(cfg("echo"));
  const call = await echo.kanban_stats({ profil: "alpha" });
  assert.deepEqual(call.data.argv, ["-p", "alpha", "kanban", "stats", "--json"]);

  const real = buildTools(cfg("kanban"));
  const stats = await real.kanban_stats({ profil: "alpha" });
  assert.equal(stats.ok, true);
  assert.deepEqual(stats.data.by_status, { ready: 1 });
  assert.equal(stats.data.oldest_ready_age_seconds, 5);

  const failing = buildTools(cfg("fail"));
  const res = await failing.kanban_stats({ profil: "alpha" });
  assert.equal(res.ok, false);
  assert.match(res.error, /boom: simulated failure/);
});

test("kanban_runs maps to runs --json with the id after '--'", async () => {
  const echo = buildTools(cfg("echo"));
  const call = await echo.kanban_runs({ profil: "alpha", id: "t_1" });
  assert.deepEqual(call.data.argv, ["-p", "alpha", "kanban", "runs", "--json", "--", "t_1"]);

  const real = buildTools(cfg("kanban"));
  const runs = await real.kanban_runs({ profil: "alpha", id: "t_1" });
  assert.equal(runs.ok, true);
  assert.deepEqual(runs.data, [{ id: 7, profile: "alpha", outcome: "completed", summary: "done" }]);

  // Malformed ids never reach hermes; hermes errors pass through.
  const failing = buildTools(cfg("fail"));
  await assert.rejects(() => failing.kanban_runs({ profil: "alpha", id: "--json" }), ValidationError);
  const res = await failing.kanban_runs({ profil: "alpha", id: "t_1" });
  assert.equal(res.ok, false);
  assert.match(res.error, /boom: simulated failure/);
});

test("kanban_context maps to context and keeps hermes' plain text", async () => {
  const echo = buildTools(cfg("echo"));
  const call = await echo.kanban_context({ profil: "alpha", id: "t_1" });
  assert.deepEqual(call.data.argv, ["-p", "alpha", "kanban", "context", "--", "t_1"]);

  // hermes has no --json for context: the text answer must not be forced into data.
  const real = buildTools(cfg("kanban"));
  const ctx = await real.kanban_context({ profil: "alpha", id: "t_1" });
  assert.equal(ctx.ok, true);
  assert.equal(ctx.data, undefined);
  assert.match(ctx.text, /^# Kanban task t_1\n## Body\nthe worker sees this$/);

  const failing = buildTools(cfg("fail"));
  await assert.rejects(() => failing.kanban_context({ profil: "alpha", id: "-x" }), ValidationError);
});

test("kanban_log passes hermes' byte --tail and caps the answer to letzte_n lines", async () => {
  const echo = buildTools(cfg("echo"));
  // Log output is always handled as text (hermes has no --json for it), so the
  // echoed argv comes back inside .text.
  const call = await echo.kanban_log({ profil: "alpha", id: "t_1" });
  // The byte budget is exactly HERMES_OUT_MAX so runHermes' own cap never bites.
  assert.deepEqual(JSON.parse(call.text).argv, ["-p", "alpha", "kanban", "log", `--tail=${HERMES_OUT_MAX}`, "--", "t_1"]);

  // Stub log: 250 numbered lines. Explicit letzte_n keeps exactly the tail and
  // names how many older lines were dropped.
  const real = buildTools(cfg("log"));
  const three = await real.kanban_log({ profil: "alpha", id: "t_1", letzte_n: 3 });
  assert.equal(three.ok, true);
  assert.equal(three.text, "[last 3 of 250 lines]\nL248\nL249\nL250");

  // Omitted letzte_n applies LOG_LINES_DEFAULT.
  const dflt = await real.kanban_log({ profil: "alpha", id: "t_1" });
  assert.match(dflt.text, new RegExp(`^\\[last ${LOG_LINES_DEFAULT} of 250 lines\\]\\nL${250 - LOG_LINES_DEFAULT + 1}\\b`));

  // Within the cap the output is unchanged — no marker.
  const all = await real.kanban_log({ profil: "alpha", id: "t_1", letzte_n: 250 });
  assert.equal(all.text.split("\n").length, 250);
  assert.doesNotMatch(all.text, /^\[last /);

  // Bounds are enforced before any hermes call; malformed ids likewise.
  const failing = buildTools(cfg("fail"));
  for (const bad of [0, -1, LOG_LINES_MAX + 1, 1.5]) {
    await assert.rejects(() => failing.kanban_log({ profil: "alpha", id: "t_1", letzte_n: bad }), ValidationError);
  }
  await assert.rejects(() => failing.kanban_log({ profil: "alpha", id: "--tail=1" }), ValidationError);

  // A card without a worker log: hermes' error line passes through unchanged.
  const res = await failing.kanban_log({ profil: "alpha", id: "t_1" });
  assert.equal(res.ok, false);
  assert.match(res.error, /boom: simulated failure/);
});

test("kanban_diagnostics maps to diagnostics --json (all severities)", async () => {
  const echo = buildTools(cfg("echo"));
  const call = await echo.kanban_diagnostics({ profil: "alpha" });
  assert.deepEqual(call.data.argv, ["-p", "alpha", "kanban", "diagnostics", "--json"]);

  const real = buildTools(cfg("kanban"));
  const diag = await real.kanban_diagnostics({ profil: "alpha" });
  assert.equal(diag.ok, true);
  assert.deepEqual(diag.data, [{ task_id: null, dispatch_profiles: "any", diagnostics: [] }]);

  const failing = buildTools(cfg("fail"));
  const res = await failing.kanban_diagnostics({ profil: "alpha" });
  assert.equal(res.ok, false);
  assert.match(res.error, /boom: simulated failure/);
});

test("kanban_assignees maps to assignees --json", async () => {
  const echo = buildTools(cfg("echo"));
  const call = await echo.kanban_assignees({ profil: "alpha" });
  assert.deepEqual(call.data.argv, ["-p", "alpha", "kanban", "assignees", "--json"]);

  const real = buildTools(cfg("kanban"));
  const who = await real.kanban_assignees({ profil: "alpha" });
  assert.equal(who.ok, true);
  assert.deepEqual(who.data, [{ name: "alpha", on_disk: true, counts: { ready: 1 } }]);

  const failing = buildTools(cfg("fail"));
  await assert.rejects(() => failing.kanban_assignees({ profil: "beta" }), /unknown profile 'beta'/);
});

test("kanban_boards maps to boards list --json and never to the write forms", async () => {
  const echo = buildTools(cfg("echo"));
  const call = await echo.kanban_boards({ profil: "alpha" });
  assert.deepEqual(call.data.argv, ["-p", "alpha", "kanban", "boards", "list", "--json"]);

  const real = buildTools(cfg("kanban"));
  const boards = await real.kanban_boards({ profil: "alpha" });
  assert.equal(boards.ok, true);
  assert.deepEqual(boards.data, [{ slug: "default", name: "Default", is_current: true, total: 3 }]);

  const failing = buildTools(cfg("fail"));
  const res = await failing.kanban_boards({ profil: "alpha" });
  assert.equal(res.ok, false);
  assert.match(res.error, /boom: simulated failure/);
});

// ---------------------------------------------------------------------------
// hkm 5/5: global board parameter, remaining create/edit options, set-model

function argvOfToolResult(res, tool) {
  // echo mode: either data.argv, or — when the handler folded the result into
  // a text (two-step/read-back paths) — the echoed JSON at the start of the
  // text, before any '\nnote:' suffix that withResultingStatus appends.
  if (res.data && Array.isArray(res.data.argv)) return res.data.argv;
  const text = String(res.text ?? "");
  const base = text.split("\nnote:")[0].trim();
  try {
    const parsed = JSON.parse(base);
    if (Array.isArray(parsed.argv)) return parsed.argv;
  } catch { /* fall through to the assertion below */ }
  throw new Error(`${tool}: no argv visible in ${JSON.stringify(text.slice(0, 160))}`);
}

test("the global board option rides before the subcommand on every kanban tool", async () => {
  const tools = buildTools(cfg("echo"));
  const calls = [
    ["kanban_list", { profil: "alpha" }],
    ["kanban_get", { profil: "alpha", id: "t_1" }],
    ["kanban_create", { profil: "alpha", titel: "T" }],
    ["kanban_link", { profil: "alpha", eltern_id: "t_p", kind_id: "t_c" }],
    ["kanban_unlink", { profil: "alpha", eltern_id: "t_p", kind_id: "t_c" }],
    ["kanban_comment", { profil: "alpha", id: "t_1", text: "hi" }],
    ["kanban_assign", { profil: "alpha", id: "t_1", zugewiesen_an: "w" }],
    ["kanban_edit", { profil: "alpha", id: "t_1", titel: "T2" }],
    ["kanban_set_status", { profil: "alpha", id: "t_1", status: "ready" }],
    ["kanban_set_model", { profil: "alpha", id: "t_1", modell: "m-x" }],
    ["kanban_unblock", { profil: "alpha", id: "t_1" }],
    ["kanban_specify", { profil: "alpha", id: "t_1" }],
    ["kanban_decompose", { profil: "alpha", id: "t_1" }],
    ["kanban_request_changes", { profil: "alpha", id: "t_1", grund: "g" }],
    ["kanban_reopen_review", { profil: "alpha", id: "t_1" }],
    ["kanban_reclaim", { profil: "alpha", id: "t_1" }],
    ["kanban_reassign", { profil: "alpha", id: "t_1", zugewiesen_an: "w" }],
    ["kanban_archive", { profil: "alpha", id: "t_1" }],
    ["kanban_stats", { profil: "alpha" }],
    ["kanban_runs", { profil: "alpha", id: "t_1" }],
    ["kanban_context", { profil: "alpha", id: "t_1" }],
    ["kanban_log", { profil: "alpha", id: "t_1" }],
    ["kanban_diagnostics", { profil: "alpha" }],
    ["kanban_assignees", { profil: "alpha" }],
    ["kanban_boards", { profil: "alpha" }]
  ];
  const seen = new Set();
  for (const [tool, args] of calls) {
    seen.add(tool);
    const bare = argvOfToolResult(await tools[tool](args), tool);
    const built = argvOfToolResult(await tools[tool]({ ...args, board: "proj-x" }), tool);
    // Unset board leaves the argv exactly as before: subcommand right after
    // "kanban", and no board token anywhere. (The whole pre-existing suite
    // re-asserts the same shapes tool by tool.)
    assert.ok(!bare.some((t) => t.startsWith("--board=")), `${tool}: bare argv carries a board token`);
    assert.ok(!bare[3].startsWith("-"), `${tool}: subcommand directly after "kanban"`);
    // Set board inserts exactly one token, directly after "kanban" — the
    // global-option position the CLI requires. For the read-back paths this
    // asserts the first call; kanbanCall itself is covered in hermes.test.mjs.
    assert.deepEqual(built, [...bare.slice(0, 3), "--board=proj-x", ...bare.slice(3)], tool);
    assert.ok(!built[4].startsWith("-"), `${tool}: subcommand follows the global option`);
  }
  assert.equal(seen.size, 25, "every kanban_* handler is covered");
});

test("the scheduled two-step keeps the board on the schedule call too", async () => {
  const kanban = buildTools(cfg("kanban"));
  const res = await kanban.kanban_create({
    profil: "alpha", titel: "later", startstatus: "scheduled", board: "proj-x"
  });
  assert.equal(res.ok, true);
  assert.match(res.text, /"kanban","--board=proj-x","schedule"/);
  assert.match(res.text, /resulting status: ready/);
});

test("kanban_create dispatch options map to the exact hermes flags", async () => {
  const echo = buildTools(cfg("echo"));
  const res = await echo.kanban_create({
    profil: "alpha", titel: "Full card", beschreibung: "body text",
    prioritaet: 7, skills: ["translation", "github"], max_laufzeit: "2h",
    max_wiederholungen: 1, modell: "openrouter/qwen/qwen3-235b", anbieter: "openrouter",
    abschlussvertrag: "acme/repo", ziel: true, ziel_max_runden: 5,
    projekt: "proj-1", branch: "wt/t6-wire", mandant: "acme", idempotenz_schluessel: "sync-1"
  });
  assert.deepEqual(res.data.argv, [
    "-p", "alpha", "kanban", "create",
    "--body=body text",
    "--priority=7", "--tenant=acme", "--project=proj-1", "--branch=wt/t6-wire",
    "--idempotency-key=sync-1", "--max-runtime=2h", "--max-retries=1",
    "--skill=translation", "--skill=github",
    "--model=openrouter/qwen/qwen3-235b", "--provider=openrouter",
    "--completion-contract=acme/repo",
    "--goal", "--goal-max-turns=5",
    "--json", "--", "Full card"
  ]);

  // A plain number is seconds; the unit spellings pass through verbatim.
  const secs = await echo.kanban_create({ profil: "alpha", titel: "T", max_laufzeit: 300 });
  assert.ok(secs.data.argv.includes("--max-runtime=300"), JSON.stringify(secs.data.argv));
  // ziel=false means "no goal loop": the flag is absent, not negated.
  const noGoal = await echo.kanban_create({ profil: "alpha", titel: "T", ziel: false });
  assert.ok(!noGoal.data.argv.includes("--goal"), JSON.stringify(noGoal.data.argv));
  // An unset option must not leave even an empty token behind.
  const bare = await echo.kanban_create({ profil: "alpha", titel: "T" });
  assert.deepEqual(bare.data.argv, ["-p", "alpha", "kanban", "create", "--json", "--", "T"]);
});

test("kanban_create refuses inconsistent dispatch combinations", async () => {
  const tools = buildTools(cfg("fail")); // any real spawn would surface loudly
  const base = { profil: "alpha", titel: "T" };
  await assert.rejects(() => tools.kanban_create({ ...base, anbieter: "openrouter" }),
    /anbieter requires modell/);
  await assert.rejects(() => tools.kanban_create({ ...base, ziel_max_runden: 5 }),
    /ziel_max_runden is only used with ziel=true/);
  await assert.rejects(() => tools.kanban_create({ ...base, ziel: false, ziel_max_runden: 5 }),
    /ziel_max_runden is only used with ziel=true/);
  await assert.rejects(() => tools.kanban_create({ ...base, max_laufzeit: "1w" }), ValidationError);
  await assert.rejects(() => tools.kanban_create({ ...base, max_laufzeit: -5 }), ValidationError);
  // 0.5s floors to a 0-second cap (SIGTERM on the next tick); bare 1.5 is
  // malformed for the CLI, which parses a bare value with int().
  await assert.rejects(() => tools.kanban_create({ ...base, max_laufzeit: "0.5s" }), ValidationError);
  await assert.rejects(() => tools.kanban_create({ ...base, max_laufzeit: "1.5" }), ValidationError);
  await assert.rejects(() => tools.kanban_create({ ...base, max_wiederholungen: 0 }), ValidationError);
  await assert.rejects(() => tools.kanban_create({ ...base, abschlussvertrag: "https://gitlab.com/a/b/pull/1" }), ValidationError);
  await assert.rejects(() => tools.kanban_create({ ...base, branch: "release..2" }), ValidationError);
  await assert.rejects(() => tools.kanban_create({ ...base, skills: ["ok", "-x"] }), ValidationError);
  await assert.rejects(() => tools.kanban_create({ ...base, prioritaet: 1.5 }), ValidationError);
  await assert.rejects(() => tools.kanban_create({ ...base, modell: "-x" }), ValidationError);
});

test("kanban_edit maps priority, result, summary and metadata to the exact flags", async () => {
  const echo = buildTools(cfg("echo"));
  const res = await echo.kanban_edit({
    profil: "alpha", id: "t_1", prioritaet: -2, ergebnis: "shipped",
    zusammenfassung: "done: shipped", metadaten: { pr: 42, files: ["a"] }
  });
  assert.deepEqual(argvOfToolResult(res, "kanban_edit"), [
    "-p", "alpha", "kanban", "edit",
    "--priority=-2", "--result=shipped", "--summary=done: shipped",
    '--metadata={"pr":42,"files":["a"]}',
    "--", "t_1"
  ]);
  // One of the six fields is enough now — metadaten alone satisfies the rule.
  const onlyMeta = await echo.kanban_edit({ profil: "alpha", id: "t_1", metadaten: { a: 1 } });
  assert.ok(argvOfToolResult(onlyMeta, "kanban_edit").includes('--metadata={"a":1}'));
  // Old behaviour untouched: title-only edit argv is unchanged.
  const titleOnly = await echo.kanban_edit({ profil: "alpha", id: "t_1", titel: "New" });
  assert.deepEqual(argvOfToolResult(titleOnly, "kanban_edit"),
    ["-p", "alpha", "kanban", "edit", "--title=New", "--", "t_1"]);
});

test("kanban_edit still demands a field and validates metadaten before spawning", async () => {
  const tools = buildTools(cfg("fail"));
  await assert.rejects(() => tools.kanban_edit({ profil: "alpha", id: "t_1" }),
    /at least one of titel\/beschreibung\/prioritaet\/ergebnis\/zusammenfassung\/metadaten/);
  await assert.rejects(() => tools.kanban_edit({ profil: "alpha", id: "t_1", metadaten: [] }), ValidationError);
  await assert.rejects(() => tools.kanban_edit({ profil: "alpha", id: "t_1", metadaten: {} }), ValidationError);
  await assert.rejects(() => tools.kanban_edit({ profil: "alpha", id: "t_1", metadaten: "not json" }), ValidationError);
  await assert.rejects(() => tools.kanban_edit({ profil: "alpha", id: "t_1", prioritaet: "7" }), ValidationError);
});

test("kanban_set_model sets, provider-qualifies, clears; anbieter needs modell", async () => {
  const echo = buildTools(cfg("echo"));
  const set = await echo.kanban_set_model({ profil: "alpha", id: "t_1", modell: "claude-sonnet-4.5" });
  assert.deepEqual(argvOfToolResult(set, "kanban_set_model"), ["-p", "alpha", "kanban", "set-model", "--", "t_1", "claude-sonnet-4.5"]);

  const provider = await echo.kanban_set_model({ profil: "alpha", id: "t_1", modell: "qwen3", anbieter: "lmstudio" });
  assert.deepEqual(argvOfToolResult(provider, "kanban_set_model"),
    ["-p", "alpha", "kanban", "set-model", "--provider=lmstudio", "--", "t_1", "qwen3"]);

  // Omitting modell is the hermes way to CLEAR the override (no model token).
  const cleared = await echo.kanban_set_model({ profil: "alpha", id: "t_1" });
  assert.deepEqual(argvOfToolResult(cleared, "kanban_set_model"), ["-p", "alpha", "kanban", "set-model", "--", "t_1"]);
  // Hermes' clear words (none/null, any case) normalize to the same argv:
  // never carried as a model token, so a clear word is never stored as a model.
  for (const word of ["none", "None", "NONE", "null", "NULL"]) {
    const clearWord = await echo.kanban_set_model({ profil: "alpha", id: "t_1", modell: word });
    assert.deepEqual(argvOfToolResult(clearWord, "kanban_set_model"),
      ["-p", "alpha", "kanban", "set-model", "--", "t_1"],
      `clear word ${word} must emit no model token`);
  }

  const tools = buildTools(cfg("fail"));
  await assert.rejects(() => tools.kanban_set_model({ profil: "alpha", id: "t_1", anbieter: "openrouter" }),
    /anbieter requires modell/);
  // A clear word is not a model: provider + clear word is the provider-only case.
  await assert.rejects(() => tools.kanban_set_model({ profil: "alpha", id: "t_1", modell: "none", anbieter: "openrouter" }),
    /anbieter requires modell/);
  await assert.rejects(() => tools.kanban_set_model({ profil: "alpha", id: "t_1", modell: "-x" }), ValidationError);

  // hermes' answer is surfaced as text; empty stdout falls back to a message.
  const kanban = buildTools(cfg("kanban")); // generic branch echoes the argv
  const res = await kanban.kanban_set_model({ profil: "alpha", id: "t_1", modell: "gpt-5" });
  assert.match(res.text, /^stub ok .*set-model/);
  const empty = buildTools(cfg("empty"));
  const fb = await empty.kanban_set_model({ profil: "alpha", id: "t_1", modell: "gpt-5" });
  assert.match(fb.text, /^ok: set the model override on t_1/);
  // A clear word reports a clear, never "set the model … to null".
  const clearedFb = await empty.kanban_set_model({ profil: "alpha", id: "t_1", modell: "None" });
  assert.match(clearedFb.text, /^ok: cleared the model override on t_1/);
});
