// Deprecated German and camelCase argument names: translation rules in
// isolation, then the same names against the real server over stdio.

import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { DEPRECATED_NAMES, normalizeArguments } from "../src/arg-aliases.js";
import { TOOL_DEFS } from "../src/tool-defs.js";
import { stageStubs, stubBin, makeHermesRoot, addProfile } from "./helpers.mjs";

const camel = (name) => name.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

test("every deprecated name maps to a published argument and is itself unpublished", () => {
  const published = new Set(TOOL_DEFS.flatMap((def) => Object.keys(def.shape)));
  for (const [old, name] of Object.entries(DEPRECATED_NAMES)) {
    assert.ok(published.has(name), `${old} -> ${name}: no tool has this argument`);
    assert.ok(!published.has(old), `${old} is still published`);
  }
  const targets = Object.values(DEPRECATED_NAMES);
  assert.equal(new Set(targets).size, targets.length, "two deprecated names share a target");
});

test("every argument of every tool accepts its deprecated and camelCase spellings", () => {
  const oldNames = new Map(Object.entries(DEPRECATED_NAMES).map(([old, name]) => [name, old]));
  for (const def of TOOL_DEFS) {
    for (const name of Object.keys(def.shape)) {
      const spellings = [name, camel(name)];
      if (oldNames.has(name)) spellings.push(oldNames.get(name), camel(oldNames.get(name)));
      for (const key of spellings) {
        assert.deepEqual(normalizeArguments(def.name, { [key]: "v" }), { [name]: "v" }, `${def.name}: ${key}`);
      }
    }
  }
});

test("agreeing spellings collapse, disagreeing ones are refused", () => {
  assert.deepEqual(
    normalizeArguments("kanban_create", { parents: ["t_1"], eltern: ["t_1"] }),
    { parents: ["t_1"] }
  );
  assert.throws(
    () => normalizeArguments("session_read", { session_id: "a", sessionId: "b" }),
    /session_id and sessionId disagree/
  );
  assert.throws(
    () => normalizeArguments("kanban_get", { profil: "a", profile: "b" }),
    /profil and profile disagree/
  );
});

test("unknown keys, unknown tools and nested values are left alone", () => {
  assert.deepEqual(normalizeArguments("kanban_get", { titel: "x" }), { titel: "x" }); // no title argument there
  assert.deepEqual(normalizeArguments("nope", { profil: "a" }), { profil: "a" });
  assert.deepEqual(
    normalizeArguments("kanban_edit", { metadaten: { titel: "inner" } }),
    { metadata: { titel: "inner" } }
  );
  assert.equal(normalizeArguments("kanban_get", undefined), undefined);
  const hostile = normalizeArguments("kanban_get", JSON.parse('{"__proto__":{"id":"t_1"},"constructor":1}'));
  assert.equal(hostile.id, undefined);
});

test("over the wire: deprecated, camelCase and canonical calls build the same argv", async () => {
  const root = makeHermesRoot();
  addProfile(root, "alpha");
  const entry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "index.js");
  const client = new Client({ name: "hkm-test", version: "0.0.0" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, HKM_HERMES_HOME: root, HKM_HERMES_BIN: stubBin(stageStubs(), "echo") }
  }));
  const call = async (name, args) => client.callTool({ name, arguments: args });
  try {
    const canonical = await call("kanban_create", {
      profile: "alpha", title: "t", body: "b", assignee: "alpha", parents: ["t_1"], max_runtime: "30m", goal: true, goal_max_turns: 3
    });
    assert.notEqual(canonical.isError, true);
    const { argv } = JSON.parse(canonical.content[0].text);
    assert.ok(argv.includes("--goal-max-turns=3") && argv.includes("--parent=t_1"));

    const deprecated = await call("kanban_create", {
      profil: "alpha", titel: "t", beschreibung: "b", zugewiesen_an: "alpha", eltern: ["t_1"], max_laufzeit: "30m", ziel: true, ziel_max_runden: 3
    });
    assert.deepEqual(JSON.parse(deprecated.content[0].text).argv, argv);

    const camelCase = await call("kanban_create", {
      profile: "alpha", title: "t", body: "b", assignee: "alpha", parents: ["t_1"], maxRuntime: "30m", goal: true, goalMaxTurns: 3
    });
    assert.deepEqual(JSON.parse(camelCase.content[0].text).argv, argv);

    // metadata is a free-form object: its own keys must survive untouched.
    const edited = await call("kanban_edit", { profil: "alpha", id: "t_1", metadaten: { titel: "inner" } });
    assert.notEqual(edited.isError, true, edited.content[0].text);
    assert.ok(JSON.parse(edited.content[0].text).argv.includes('--metadata={"titel":"inner"}'));

    // Limits still apply to translated names, and conflicts never reach hermes.
    assert.equal((await call("kanban_log", { profil: "alpha", id: "t_1", letzte_n: 0 })).isError, true);
    const conflict = await call("kanban_get", { profil: "alpha", profile: "beta", id: "t_1" });
    assert.equal(conflict.isError, true);
    assert.match(conflict.content[0].text, /^invalid argument: profil and profile disagree/);

    // The connection stays usable, and only canonical names are published.
    const { tools } = await client.listTools();
    const names = new Set(tools.flatMap((t) => Object.keys(t.inputSchema.properties ?? {})));
    for (const old of [...Object.keys(DEPRECATED_NAMES), "sessionId"]) assert.ok(!names.has(old), old);
    assert.ok(tools.find((t) => t.name === "session_read").inputSchema.required.includes("session_id"));
  } finally {
    await client.close();
  }
});
