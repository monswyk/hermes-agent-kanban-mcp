import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildTools } from "../src/tools.js";
import { ValidationError } from "../src/validate.js";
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
    ready: "promote"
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
