// End-to-end: spawn the real server over stdio with the SDK client.

import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { stageStubs, stubBin, makeHermesRoot, addProfile, makeStore } from "./helpers.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(repoRoot, "src", "index.js");

async function connect(env) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverEntry],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }
  });
  const client = new Client({ name: "hkm-test", version: "0.0.0" });
  await client.connect(transport);
  return client;
}

test("server starts with no profile configuration at all", async () => {
  // No HKM_* variable is set: startup must not depend on a profile allow-list.
  const client = await connect({});
  try {
    const { tools } = await client.listTools();
    assert.ok(tools.some((t) => t.name === "kanban_list"));
  } finally {
    await client.close();
  }
});

test("handshake exposes exactly the twenty-eight tools", async () => {
  const root = makeHermesRoot();
  addProfile(root, "alpha");
  const client = await connect({ HKM_HERMES_HOME: root, HKM_HERMES_BIN: stubBin(stageStubs(), "kanban") });
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((t) => t.name).sort(),
      [
        "kanban_archive",
        "kanban_assign",
        "kanban_assignees",
        "kanban_boards",
        "kanban_comment",
        "kanban_context",
        "kanban_create",
        "kanban_decompose",
        "kanban_diagnostics",
        "kanban_edit",
        "kanban_get",
        "kanban_link",
        "kanban_list",
        "kanban_log",
        "kanban_reassign",
        "kanban_reclaim",
        "kanban_reopen_review",
        "kanban_request_changes",
        "kanban_runs",
        "kanban_set_model",
        "kanban_set_status",
        "kanban_specify",
        "kanban_stats",
        "kanban_unblock",
        "kanban_unlink",
        "profiles_list",
        "session_read",
        "sessions_list"
      ]
    );

    const listed = await client.callTool({ name: "kanban_list", arguments: { profile: "alpha" } });
    assert.notEqual(listed.isError, true);
    assert.match(listed.content[0].text, /t_1/);

    // profiles_list reads the filesystem only — no hermes call.
    const found = await client.callTool({ name: "profiles_list", arguments: {} });
    assert.notEqual(found.isError, true);
    assert.deepEqual(JSON.parse(found.content[0].text).profiles, ["default", "alpha"]);

    // A profile that does not exist is refused with the exact error text.
    const denied = await client.callTool({ name: "kanban_list", arguments: { profile: "beta" } });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /unknown profile 'beta'/);

    // A profile created after the server started is usable without a restart.
    addProfile(root, "gamma");
    const late = await client.callTool({ name: "kanban_list", arguments: { profile: "gamma" } });
    assert.notEqual(late.isError, true);
    assert.match(late.content[0].text, /t_1/);

    // Malformed profile names never reach hermes.
    const malformed = await client.callTool({ name: "kanban_list", arguments: { profile: "-x" } });
    assert.equal(malformed.isError, true);

    const badStatus = await client.callTool({
      name: "kanban_set_status",
      arguments: { profile: "alpha", id: "t_1", status: "archived" }
    });
    assert.equal(badStatus.isError, true);

    // The lifecycle tools are driven end-to-end over stdio as well.
    const noReason = await client.callTool({ name: "kanban_request_changes", arguments: { profile: "alpha", id: "t_1" } });
    assert.equal(noReason.isError, true); // zod requires the reason

    const reopened = await client.callTool({
      name: "kanban_reopen_review",
      arguments: { profile: "alpha", id: "t_1", reason: "- needs work" }
    });
    assert.notEqual(reopened.isError, true);
    assert.match(reopened.content[0].text, /^stub ok /);
    assert.match(reopened.content[0].text, /\nresulting status: ready$/);

    const badAssignee = await client.callTool({
      name: "kanban_reassign",
      arguments: { profile: "alpha", id: "t_1", assignee: "--x" }
    });
    assert.equal(badAssignee.isError, true);

    // Bulk ids: duplicates are refused before hermes runs; a clean bulk call
    // passes the extra ids as repeated positionals (the kanban stub echoes them).
    const dupBulk = await client.callTool({
      name: "kanban_archive",
      arguments: { profile: "alpha", id: "t_1", extra_ids: ["t_2", "t_2"] }
    });
    assert.equal(dupBulk.isError, true);

    const bulk = await client.callTool({
      name: "kanban_archive",
      arguments: { profile: "alpha", id: "t_1", extra_ids: ["t_2"] }
    });
    assert.notEqual(bulk.isError, true);
    assert.match(bulk.content[0].text, /"archive","--","t_1","t_2"/);

    // The read-only views reach hermes over stdio and pass its JSON through.
    const stats = await client.callTool({ name: "kanban_stats", arguments: { profile: "alpha" } });
    assert.notEqual(stats.isError, true);
    assert.match(stats.content[0].text, /by_status/);

    // kanban_log's last_n bounds are enforced by the MCP schema itself.
    const badTail = await client.callTool({ name: "kanban_log", arguments: { profile: "alpha", id: "t_1", last_n: 0 } });
    assert.equal(badTail.isError, true);

    // kanban_list gains filters and a compact mode; the sort enum is enforced
    // by the MCP schema before any hermes call.
    const compact = await client.callTool({ name: "kanban_list", arguments: { profile: "alpha", compact: true } });
    assert.notEqual(compact.isError, true);
    assert.match(compact.content[0].text, /t_1/);
    const badSort = await client.callTool({ name: "kanban_list", arguments: { profile: "alpha", sort: "newest" } });
    assert.equal(badSort.isError, true);
  } finally {
    await client.close();
  }
});

test("write tools always return exactly one non-empty text entry over MCP", async () => {
  // Regression: hermes prints nothing for some write subcommands, and the
  // server once sent a content entry without text (client error -32602).
  const root = makeHermesRoot();
  addProfile(root, "alpha");

  // Stub that answers with its own text: normal output passes through unchanged.
  const talking = await connect({ HKM_HERMES_HOME: root, HKM_HERMES_BIN: stubBin(stageStubs(), "kanban") });
  try {
    for (const call of [
      { name: "kanban_comment", arguments: { profile: "alpha", id: "t_1", text: "hello" } },
      { name: "kanban_link", arguments: { profile: "alpha", parent_id: "t_p", child_id: "t_c" } },
      { name: "kanban_set_status", arguments: { profile: "alpha", id: "t_1", status: "done" } },
      { name: "kanban_unblock", arguments: { profile: "alpha", id: "t_1" } }
    ]) {
      const res = await talking.callTool(call);
      assert.notEqual(res.isError, true, `${call.name} errored`);
      assert.equal(res.content.length, 1);
      assert.equal(res.content[0].type, "text");
      assert.match(res.content[0].text, /^stub ok /, `${call.name} altered normal output`);
    }
  } finally {
    await talking.close();
  }

  // Stub that succeeds with completely empty output.
  const silent = await connect({ HKM_HERMES_HOME: root, HKM_HERMES_BIN: stubBin(stageStubs(), "empty") });
  try {
    for (const call of [
      { name: "kanban_comment", arguments: { profile: "alpha", id: "t_1", text: "hello" } },
      { name: "kanban_link", arguments: { profile: "alpha", parent_id: "t_p", child_id: "t_c" } },
      { name: "kanban_assign", arguments: { profile: "alpha", id: "t_1", assignee: "beta" } },
      { name: "kanban_edit", arguments: { profile: "alpha", id: "t_1", title: "new" } },
      { name: "kanban_set_status", arguments: { profile: "alpha", id: "t_1", status: "done" } },
      { name: "kanban_unblock", arguments: { profile: "alpha", id: "t_1" } }
    ]) {
      const res = await silent.callTool(call);
      assert.notEqual(res.isError, true, `${call.name} errored`);
      assert.equal(res.content.length, 1);
      assert.equal(res.content[0].type, "text");
      assert.ok(typeof res.content[0].text === "string" && res.content[0].text.trim().length > 0,
        `${call.name} returned empty text`);
    }
  } finally {
    await silent.close();
  }
});

test("parked creation and release build the expected hermes calls over MCP", async () => {
  const root = makeHermesRoot();
  addProfile(root, "alpha");
  const client = await connect({ HKM_HERMES_HOME: root, HKM_HERMES_BIN: stubBin(stageStubs(), "echo") });
  try {
    // Parked with an assignee: triage keeps the dispatcher away.
    const parked = await client.callTool({
      name: "kanban_create",
      arguments: { profile: "alpha", title: "later", assignee: "alpha", initial_status: "triage" }
    });
    assert.notEqual(parked.isError, true);
    const argv = JSON.parse(parked.content[0].text).argv;
    assert.ok(argv.includes("--triage"));

    // Flesh out, then release via promote.
    const edited = await client.callTool({
      name: "kanban_edit",
      arguments: { profile: "alpha", id: "t_new", body: "full spec" }
    });
    assert.notEqual(edited.isError, true);

    const released = await client.callTool({
      name: "kanban_set_status",
      arguments: { profile: "alpha", id: "t_new", status: "ready" }
    });
    assert.notEqual(released.isError, true);

    // A 'dir' workspace with a non-existent path is refused before hermes runs.
    const badDir = await client.callTool({
      name: "kanban_create",
      arguments: { profile: "alpha", title: "t", workspace: "dir", path: "/definitely/not/here" }
    });
    assert.equal(badDir.isError, true);
    assert.match(badDir.content[0].text, /does not exist/);

    // initial_status 'todo' is refused with guidance.
    const badTodo = await client.callTool({
      name: "kanban_create",
      arguments: { profile: "alpha", title: "t", initial_status: "todo" }
    });
    assert.equal(badTodo.isError, true);
    assert.match(badTodo.content[0].text, /'todo'/);
  } finally {
    await client.close();
  }
});

test("scheduled parking and triage release work over MCP", async () => {
  const root = makeHermesRoot();
  addProfile(root, "alpha");
  const client = await connect({ HKM_HERMES_HOME: root, HKM_HERMES_BIN: stubBin(stageStubs(), "kanban") });
  try {
    // Two-step parking lands ok and reports the read-back status.
    const parked = await client.callTool({
      name: "kanban_create",
      arguments: { profile: "alpha", title: "later", initial_status: "scheduled", reason: "wait" }
    });
    assert.notEqual(parked.isError, true);
    assert.match(parked.content[0].text, /resulting status/);

    // reason without initial_status 'scheduled' is rejected at the MCP level.
    const badReason = await client.callTool({
      name: "kanban_create",
      arguments: { profile: "alpha", title: "t", reason: "why" }
    });
    assert.equal(badReason.isError, true);

    // The triage release tools reach hermes and pass its answer through.
    for (const name of ["kanban_specify", "kanban_decompose"]) {
      const res = await client.callTool({ name, arguments: { profile: "alpha", id: "t_1" } });
      assert.notEqual(res.isError, true);
      assert.match(res.content[0].text, /^stub ok /);
    }
  } finally {
    await client.close();
  }
});

// --- hkm 5/5: global board parameter and kanban_set_model over the wire ---

test("the board parameter reaches the CLI before the subcommand", async () => {
  const root = makeHermesRoot();
  addProfile(root, "alpha");
  const client = await connect({ HKM_HERMES_HOME: root, HKM_HERMES_BIN: stubBin(stageStubs(), "echo") });
  try {
    const res = await client.callTool({
      name: "kanban_comment",
      arguments: { profile: "alpha", id: "t_1", text: "hallo", board: "proj-x" }
    });
    assert.notEqual(res.isError, true);
    const argv = JSON.parse(res.content[0].text).argv;
    assert.deepEqual(argv,
      ["-p", "alpha", "kanban", "--board=proj-x", "comment", "--", "t_1", "hallo"]);

    // Without board the argv stays exactly as it was.
    const plain = await client.callTool({
      name: "kanban_comment", arguments: { profile: "alpha", id: "t_1", text: "hallo" }
    });
    assert.deepEqual(JSON.parse(plain.content[0].text).argv,
      ["-p", "alpha", "kanban", "comment", "--", "t_1", "hallo"]);

    // A malformed slug is blocked by the schema before anything spawns.
    const bad = await client.callTool({
      name: "kanban_stats", arguments: { profile: "alpha", board: "../evil" }
    });
    assert.equal(bad.isError, true);

    // The store tools have no board dimension at all (sessions live per
    // profile, boards per Hermes root): their published schema carries no
    // board key, and zod strips the unknown key so a stray one is ignored.
    const { tools } = await client.listTools();
    for (const name of ["profiles_list", "sessions_list", "session_read"]) {
      const def = tools.find((t) => t.name === name);
      const props = def.inputSchema?.properties ?? {};
      assert.equal(props.board, undefined, name);
    }
    const withBoard = await client.callTool({ name: "sessions_list", arguments: { profile: "alpha", board: "x" } });
    const withoutBoard = await client.callTool({ name: "sessions_list", arguments: { profile: "alpha" } });
    assert.deepEqual(withBoard, withoutBoard); // the stray key changes nothing
  } finally {
    await client.close();
  }
});

test("kanban_set_model over the wire: set, clear, and provider-only refusal", async () => {
  const root = makeHermesRoot();
  addProfile(root, "alpha");
  const client = await connect({ HKM_HERMES_HOME: root, HKM_HERMES_BIN: stubBin(stageStubs(), "kanban") });
  try {
    const set = await client.callTool({
      name: "kanban_set_model", arguments: { profile: "alpha", id: "t_1", model: "gpt-5", provider: "openrouter" }
    });
    assert.notEqual(set.isError, true);
    assert.match(set.content[0].text, /^stub ok .*set-model/);

    const cleared = await client.callTool({ name: "kanban_set_model", arguments: { profile: "alpha", id: "t_1" } });
    assert.notEqual(cleared.isError, true);

    // hermes refuses a provider without a model — the server rejects it first.
    const providerOnly = await client.callTool({
      name: "kanban_set_model", arguments: { profile: "alpha", id: "t_1", provider: "openrouter" }
    });
    assert.equal(providerOnly.isError, true);
    assert.match(providerOnly.content[0].text, /provider requires model/);
  } finally {
    await client.close();
  }
});

// --- Wire regression: session_read with a valid session_id over the registered
// tool schema (card t_6763e7b7). Some MCP clients rewrite snake_case argument
// names to camelCase before sending; the canonical spelling must keep working
// and the camelCase spelling must no longer lose the session id. ---

const WIRE_SESSION_ID = "local-" + "0123456789abcdef".repeat(4); // 70 chars, like real ids

async function connectWithSessionStore() {
  const root = makeStore("alpha", {
    sessions: [{ id: WIRE_SESSION_ID, source: "local", started_at: 1500, last_activity_at: 3000, message_count: 10 }],
    messages: Array.from({ length: 10 }, (_, i) => ({
      session_id: WIRE_SESSION_ID,
      role: i % 2 ? "assistant" : "user",
      content: `wire message ${i + 1}`,
      timestamp: 1500 + i
    }))
  });
  return connect({ HKM_HERMES_HOME: root, HKM_HERMES_BIN: stubBin(stageStubs(), "kanban") });
}

test("session_read over the wire returns the last n messages for a valid session_id", async () => {
  const client = await connectWithSessionStore();
  try {
    const res = await client.callTool({
      name: "session_read",
      arguments: { profile: "alpha", session_id: WIRE_SESSION_ID, last_n: 8 }
    });
    assert.notEqual(res.isError, true);
    const data = JSON.parse(res.content[0].text);
    assert.equal(data.session_id, WIRE_SESSION_ID);
    assert.equal(data.messages.length, 8);
    assert.equal(data.messages[0].text, "wire message 3");
    assert.equal(data.messages[7].text, "wire message 10");
  } finally {
    await client.close();
  }
});

test("session_read over the wire accepts the camelCase alias payload", async () => {
  const client = await connectWithSessionStore();
  try {
    const res = await client.callTool({
      name: "session_read",
      arguments: { profile: "alpha", sessionId: WIRE_SESSION_ID, lastN: 8 }
    });
    assert.notEqual(res.isError, true);
    const data = JSON.parse(res.content[0].text);
    assert.equal(data.session_id, WIRE_SESSION_ID);
    assert.equal(data.messages.length, 8);
  } finally {
    await client.close();
  }
});

test("session_read without any session id spelling still fails on session_id", async () => {
  const client = await connectWithSessionStore();
  try {
    // Before the alias keys existed this call failed with the SDK's -32602
    // naming session_id; the handler-side rule must keep naming it.
    const res = await client.callTool({ name: "session_read", arguments: { profile: "alpha" } });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /session_id/);
  } finally {
    await client.close();
  }
});
