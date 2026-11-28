// End-to-end: spawn the real server over stdio with the SDK client.

import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { stageStubs, stubBin } from "./helpers.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(repoRoot, "src", "index.js");

test("server refuses to start when HKM_PROFILES is missing", async () => {
  const res = await new Promise((resolve) => {
    execFile(
      process.execPath,
      [serverEntry],
      { env: { PATH: process.env.PATH, HOME: process.env.HOME } },
      (err, stdout, stderr) => resolve({ code: err ? err.code ?? 1 : 0, stderr })
    );
  });
  assert.equal(res.code, 1);
  assert.match(res.stderr, /HKM_PROFILES/);
});

test("full MCP handshake exposes exactly the eight tools", async () => {
  const dir = stageStubs();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverEntry],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      HKM_PROFILES: "alpha",
      HKM_HERMES_BIN: stubBin(dir, "kanban")
    }
  });
  const client = new Client({ name: "hkm-test", version: "0.0.0" });
  await client.connect(transport);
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
        "session_read",
        "sessions_list"
      ]
    );

    const listed = await client.callTool({ name: "kanban_list", arguments: { profil: "alpha" } });
    assert.notEqual(listed.isError, true);
    assert.match(listed.content[0].text, /t_1/);

    const denied = await client.callTool({ name: "kanban_list", arguments: { profil: "beta" } });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /allow-list/);

    const badStatus = await client.callTool({
      name: "kanban_set_status",
      arguments: { profil: "alpha", id: "t_1", status: "archived" }
    });
    assert.equal(badStatus.isError, true);
  } finally {
    await client.close();
  }
});
