// Entry-path test. package.json declares `bin: {hermes-agent-kanban-mcp:
// "src/index.js"}`, and npm, npx and `npm link` always launch that bin through
// a symlink in a bin directory. The server must really serve on BOTH launch
// paths: an entry guard that only recognises the real path makes a symlink
// launch exit 0 without ever answering, which is invisible to tests that always
// spawn the real path.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Resolve the entry from the declaration itself, so the test follows package.json
// instead of a path written twice.
function declaredBin() {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const rel = pkg.bin?.["hermes-agent-kanban-mcp"];
  assert.ok(rel, "package.json must declare bin hermes-agent-kanban-mcp");
  return path.join(repoRoot, rel);
}

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "hkm-entry-test", version: "0.0.0" }
  }
};

// One initialize request over stdio; resolves with the parsed answer plus the
// stderr the server printed. A server that exits without answering rejects with
// its exit code and stderr — exactly how a silently dead entry point shows up.
function initialize(entry) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: process.env.PATH, HOME: process.env.HOME }
    });
    let out = "";
    let err = "";
    let settled = false;
    const finish = (failure, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      failure ? reject(failure) : resolve(value);
    };
    const timer = setTimeout(
      () => finish(new Error(`no initialize answer within 20s; stdout=${JSON.stringify(out)} stderr=${JSON.stringify(err)}`)),
      20000
    );
    child.stdout.on("data", (chunk) => {
      out += chunk;
      const line = out.split("\n").find((l) => l.trim());
      if (!line) return;
      try {
        finish(null, { answer: JSON.parse(line), stderr: err });
      } catch {
        finish(new Error(`stdout is not JSON: ${JSON.stringify(out)}`));
      }
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    child.on("error", (e) => finish(e));
    child.on("close", (code) =>
      finish(new Error(`server exited ${code} before answering; stdout=${JSON.stringify(out)} stderr=${JSON.stringify(err.trim())}`))
    );
    child.stdin.write(`${JSON.stringify(INITIALIZE)}\n`);
  });
}

function assertServes({ answer, stderr }, label) {
  assert.equal(answer?.id, 1, `${label}: answer is not the initialize response`);
  assert.equal(answer?.result?.serverInfo?.name, "hermes-agent-kanban-mcp", `${label}: wrong serverInfo`);
  assert.ok(answer?.result?.protocolVersion, `${label}: initialize must state a protocol version`);
  assert.match(stderr, /serving on stdio/, `${label}: startup banner missing`);
}

test("the declared bin entry serves when launched through a symlink (npm/npx install path)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hkm-bin-"));
  const link = path.join(dir, "hermes-agent-kanban-mcp");
  try {
    fs.symlinkSync(declaredBin(), link);
    assertServes(await initialize(link), "symlink launch");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the same file launched by its real path serves identically", async () => {
  assertServes(await initialize(declaredBin()), "direct launch");
});
