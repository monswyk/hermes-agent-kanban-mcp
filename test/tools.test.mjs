import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildTools } from "../src/tools.js";
import { ValidationError } from "../src/validate.js";
import { stageStubs, stubBin, touchCanary } from "./helpers.mjs";

const dir = stageStubs();

function cfg(mode) {
  return {
    profiles: new Set(["alpha"]),
    hermesBin: stubBin(dir, mode),
    timeoutMs: 5000,
    hermesRoot: "/nonexistent-root"
  };
}

function parsedText(res) {
  assert.equal(res.ok, true);
  return typeof res.text === "string" ? JSON.parse(res.text) : res.data;
}

test("allow-list: unknown profile is rejected before any call", async () => {
  const tools = buildTools(cfg("kanban"));
  await assert.rejects(() => tools.kanban_list({ profil: "beta" }), ValidationError);
});

test("invalid profile characters are rejected", async () => {
  const tools = buildTools(cfg("kanban"));
  for (const bad of ["a b", "../x", "", "x".repeat(65)]) {
    await assert.rejects(() => tools.kanban_list({ profil: bad }), ValidationError);
  }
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
  assert.deepEqual(filtered.data.argv, ["-p", "alpha", "kanban", "list", "--json", "--status", "blocked"]);
});

test("kanban_list rejects statuses outside the hermes enum", async () => {
  const tools = buildTools(cfg("kanban"));
  await assert.rejects(() => tools.kanban_list({ profil: "alpha", status: "archived-x" }), ValidationError);
});

test("kanban_get maps to show --json and returns links + comments", async () => {
  const echo = buildTools(cfg("echo"));
  const call = await echo.kanban_get({ profil: "alpha", id: "t_1" });
  assert.deepEqual(call.data.argv, ["-p", "alpha", "kanban", "show", "t_1", "--json"]);

  const real = buildTools(cfg("kanban"));
  const got = await real.kanban_get({ profil: "alpha", id: "t_1" });
  assert.deepEqual(got.data.parents, ["t_p"]);
  assert.equal(got.data.comments[0].body, "b");

  await assert.rejects(() => real.kanban_get({ profil: "alpha", id: "t 1; rm" }), ValidationError);
});

test("kanban_create maps to create with --body/--assignee/--parent/--json", async () => {
  const echo = buildTools(cfg("echo"));
  const res = await echo.kanban_create({
    profil: "alpha",
    titel: "Do the thing",
    beschreibung: "details here",
    zugewiesen_an: "alpha",
    eltern: ["t_p1", "t_p2"]
  });
  assert.deepEqual(res.data.argv, [
    "-p", "alpha", "kanban", "create", "Do the thing",
    "--body", "details here", "--assignee", "alpha",
    "--parent", "t_p1", "--parent", "t_p2", "--json"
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

test("kanban_link maps to link <parent> <child>", async () => {
  const echo = buildTools(cfg("echo"));
  const res = await echo.kanban_link({ profil: "alpha", eltern_id: "t_p", kind_id: "t_c" });
  assert.deepEqual(parsedText(res).argv, ["-p", "alpha", "kanban", "link", "t_p", "t_c"]);
});

test("kanban_comment passes text as one token; injection stays inert", async () => {
  const echo = buildTools(cfg("echo"));
  const canary = touchCanary();
  const res = await echo.kanban_comment({ profil: "alpha", id: "t_1", text: `hi; rm -rf ${canary}` });
  assert.deepEqual(parsedText(res).argv, ["-p", "alpha", "kanban", "comment", "t_1", `hi; rm -rf ${canary}`]);
  assert.ok(fs.existsSync(canary));

  await assert.rejects(
    () => echo.kanban_comment({ profil: "alpha", id: "t_1", text: "z".repeat(10001) }),
    ValidationError
  );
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
    assert.deepEqual(parsedText(res).argv, ["-p", "alpha", "kanban", sub, "t_1"]);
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

test("hermes errors are surfaced with unchanged stderr text", async () => {
  const tools = buildTools(cfg("fail"));
  const res = await tools.kanban_list({ profil: "alpha" });
  assert.equal(res.ok, false);
  assert.match(res.error, /boom: simulated failure/);
});
