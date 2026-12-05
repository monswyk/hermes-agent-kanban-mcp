import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { runHermes, truncate, kanbanCall } from "../src/hermes.js";
import { stageStubs, stubBin, touchCanary } from "./helpers.mjs";

const dir = stageStubs();
const cfgEcho = { hermesBin: stubBin(dir, "echo"), timeoutMs: 5000 };

test("execFile without shell: arguments arrive verbatim as single tokens", async () => {
  const canary = touchCanary();
  const res = await runHermes(cfgEcho, "alpha", [
    "kanban",
    "comment",
    "--",
    "t_1",
    "; rm -rf /tmp/hkm-canary"
  ]);
  assert.equal(res.ok, true);
  const parsed = JSON.parse(res.stdout);
  assert.deepEqual(parsed.argv, ["-p", "alpha", "kanban", "comment", "--", "t_1", "; rm -rf /tmp/hkm-canary"]);
  assert.ok(fs.existsSync(canary), "canary file must survive the injection attempt");
});

test("a leading-dash value survives as one token after '--'", async () => {
  const res = await runHermes(cfgEcho, "alpha", [
    "kanban",
    "create",
    "--body=--json",
    "--json",
    "--",
    "--help"
  ]);
  assert.equal(res.ok, true);
  const parsed = JSON.parse(res.stdout);
  assert.deepEqual(parsed.argv, ["-p", "alpha", "kanban", "create", "--body=--json", "--json", "--", "--help"]);
});

test("only PATH and HOME are forwarded to hermes", async () => {
  process.env.HKM_LEAK_CANARY = "leak-me";
  process.env.HERMES_HOME = "/leak/home";
  try {
    const res = await runHermes(cfgEcho, "alpha", ["kanban", "list"]);
    const parsed = JSON.parse(res.stdout);
    assert.ok(parsed.envKeys.includes("PATH"));
    assert.ok(parsed.envKeys.includes("HOME"));
    for (const leaked of ["HKM_LEAK_CANARY", "HERMES_HOME"]) {
      assert.ok(!parsed.envKeys.includes(leaked), `${leaked} must not be forwarded`);
    }
  } finally {
    delete process.env.HKM_LEAK_CANARY;
    delete process.env.HERMES_HOME;
  }
});

test("output truncated at 50000 chars with [truncated] marker", async () => {
  const res = await runHermes({ hermesBin: stubBin(dir, "big"), timeoutMs: 5000 }, "alpha", ["kanban", "list"]);
  assert.equal(res.ok, true);
  assert.ok(res.stdout.startsWith("x".repeat(50000)));
  assert.ok(res.stdout.endsWith("[truncated]"));
  assert.equal(res.stdout.length, 50000 + "\n[truncated]".length);
});

test("opts.outMax raises the stdout budget above HERMES_OUT_MAX", async () => {
  // Same big stub (60001 chars): with a higher per-call budget nothing is cut.
  const res = await runHermes({ hermesBin: stubBin(dir, "big"), timeoutMs: 5000 }, "alpha", ["kanban", "list"], { outMax: 70000 });
  assert.equal(res.ok, true);
  assert.doesNotMatch(res.stdout, /truncated/);
  assert.equal(res.stdout.length, 60001);
});

test("truncate helper keeps short text untouched", () => {
  assert.equal(truncate("short", 10), "short");
  assert.ok(truncate("abcdefghij", 4).endsWith("[truncated]"));
});

test("timeout aborts the call", async () => {
  const res = await runHermes({ hermesBin: stubBin(dir, "sleep"), timeoutMs: 300 }, "alpha", ["kanban", "list"]);
  assert.equal(res.ok, false);
  assert.equal(res.kind, "timeout");
  assert.match(res.message, /timed out after 300 ms/);
});

test("opts.timeoutMs overrides the config timeout for one call", async () => {
  const sleepBin = stubBin(dir, "sleep"); // prints after ~5 s
  // A long override beats a short config timeout: the call completes.
  const long = await runHermes({ hermesBin: sleepBin, timeoutMs: 300 }, "alpha", ["kanban", "list"], { timeoutMs: 8000 });
  assert.equal(long.ok, true);
  assert.equal(long.stdout.trim(), "late");
  // A short override beats a long config timeout and names the used value.
  const short = await runHermes({ hermesBin: sleepBin, timeoutMs: 8000 }, "alpha", ["kanban", "list"], { timeoutMs: 300 });
  assert.equal(short.ok, false);
  assert.equal(short.kind, "timeout");
  assert.match(short.message, /timed out after 300 ms/);
});

test("hermes failure returns stderr unchanged", async () => {
  const res = await runHermes({ hermesBin: stubBin(dir, "fail"), timeoutMs: 5000 }, "alpha", ["kanban", "list"]);
  assert.equal(res.ok, false);
  assert.equal(res.kind, "exit");
  assert.equal(res.stderr, "boom: simulated failure");
});

test("error lines pointing at key material are redacted", async () => {
  const res = await runHermes({ hermesBin: stubBin(dir, "sanitize"), timeoutMs: 5000 }, "alpha", ["kanban", "list"]);
  assert.equal(res.ok, false);
  assert.ok(res.stderr.includes("normal error line"));
  assert.ok(!res.stderr.includes("id_ed25519"));
  assert.ok(res.stderr.includes("[redacted]"));
});

test("HERMES_HOME is forwarded only when explicitly configured", async () => {
  const res = await runHermes({ ...cfgEcho, hermesHome: "/configured/home" }, "alpha", ["kanban", "list"]);
  const parsed = JSON.parse(res.stdout);
  assert.ok(parsed.envKeys.includes("HERMES_HOME"));

  const plain = await runHermes(cfgEcho, "alpha", ["kanban", "list"]);
  assert.ok(!JSON.parse(plain.stdout).envKeys.includes("HERMES_HOME"));
});

test("missing hermes binary yields a spawn error", async () => {
  const res = await runHermes({ hermesBin: "/nonexistent/hermes-xyz", timeoutMs: 5000 }, "alpha", ["kanban", "list"]);
  assert.equal(res.ok, false);
  assert.equal(res.kind, "spawn");
});

test("kanbanCall inserts --board before the subcommand, omitted means unchanged argv", async () => {
  // Position is CLI-mandated: --board is an option of `kanban` itself, not of
  // the subcommand (hermes kanban --help). Without the option the argv must be
  // exactly what it was before the board parameter existed.
  const plain = await kanbanCall(cfgEcho, "alpha", ["list", "--json"]);
  assert.deepEqual(JSON.parse(plain.stdout).argv, ["-p", "alpha", "kanban", "list", "--json"]);

  const scoped = await kanbanCall(cfgEcho, "alpha", ["list", "--json"], { board: "proj-x" });
  assert.deepEqual(JSON.parse(scoped.stdout).argv,
    ["-p", "alpha", "kanban", "--board=proj-x", "list", "--json"]);

  // Exec-level opts keep working next to board; a rejected slug never spawns.
  const both = await kanbanCall(cfgEcho, "alpha", ["stats", "--json"], { board: "b1", timeoutMs: 4000 });
  assert.equal(both.ok, true);
  assert.match(JSON.parse(both.stdout).argv.join(" "), /kanban --board=b1 stats/);
});
