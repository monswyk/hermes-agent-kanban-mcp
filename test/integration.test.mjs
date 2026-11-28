// End-to-end: spawn the real server over stdio with the SDK client.

import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { stageStubs, stubBin, makeHermesRoot, addProfile } from "./helpers.mjs";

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

test("handshake exposes exactly the nine tools", async () => {
  const root = makeHermesRoot();
  addProfile(root, "alpha");
  const client = await connect({ HKM_HERMES_HOME: root, HKM_HERMES_BIN: stubBin(stageStubs(), "kanban") });
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((t) => t.name).sort(),
      [
        "kanban_comment",
        "kanban_create",
        "kanban_get",
        "kanban_link",
        "kanban_list",
        "kanban_set_status",
        "profiles_list",
        "session_read",
        "sessions_list"
      ]
    );

    const listed = await client.callTool({ name: "kanban_list", arguments: { profil: "alpha" } });
    assert.notEqual(listed.isError, true);
    assert.match(listed.content[0].text, /t_1/);

    // profiles_list reads the filesystem only — no hermes call.
    const found = await client.callTool({ name: "profiles_list", arguments: {} });
    assert.notEqual(found.isError, true);
    assert.deepEqual(JSON.parse(found.content[0].text).profiles, ["default", "alpha"]);

    // A profile that does not exist is refused with the exact error text.
    const denied = await client.callTool({ name: "kanban_list", arguments: { profil: "beta" } });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /unknown profile 'beta'/);

    // A profile created after the server started is usable without a restart.
    addProfile(root, "gamma");
    const late = await client.callTool({ name: "kanban_list", arguments: { profil: "gamma" } });
    assert.notEqual(late.isError, true);
    assert.match(late.content[0].text, /t_1/);

    // Malformed profile names never reach hermes.
    const malformed = await client.callTool({ name: "kanban_list", arguments: { profil: "-x" } });
    assert.equal(malformed.isError, true);

    const badStatus = await client.callTool({
      name: "kanban_set_status",
      arguments: { profil: "alpha", id: "t_1", status: "archived" }
    });
    assert.equal(badStatus.isError, true);
  } finally {
    await client.close();
  }
});
