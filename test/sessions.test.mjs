import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { buildTools } from "../src/tools.js";
import { storePath } from "../src/sessions.js";
import { makeStore, makeRootStore, makeHermesRoot, addProfile } from "./helpers.mjs";

const LONG = "L".repeat(20001);

function fixtureCfg() {
  const root = makeStore("alpha", {
    sessions: [
      { id: "s_old", source: "cli", started_at: 1000, last_activity_at: 2000, message_count: 3 },
      { id: "s_new", source: "local", started_at: 1500, last_activity_at: 3000, message_count: 8 },
      { id: "s_hidden", source: "cli", started_at: 1600, last_activity_at: 4000, hidden: 1 }
    ],
    messages: [
      { session_id: "s_old", role: "user", content: "first line old\nsecond line", timestamp: 1001 },
      { session_id: "s_new", role: "_note", content: "compressed summary", _compressed_summary: 1, timestamp: 1500 },
      { session_id: "s_new", role: "user", content: "task line new\nmore text", timestamp: 1501 },
      { session_id: "s_new", role: "assistant", content: "", timestamp: 1600 },
      { session_id: "s_new", role: "tool", content: LONG, timestamp: 1700 },
      { session_id: "s_new", role: "assistant", content: "m3", timestamp: 1800 },
      { session_id: "s_new", role: "user", content: "m4", timestamp: 1900 },
      { session_id: "s_new", role: "assistant", content: "m5", timestamp: 2000 },
      { session_id: "s_new", role: "tool", content: null, timestamp: 2100 }
    ]
  });
  // gamma exists as a profile (identity marker) but has no session store at all.
  addProfile(root, "gamma");
  return {
    cfg: { hermesBin: "unused", timeoutMs: 5000, hermesRoot: root },
    root
  };
}

test("sessions_list returns id, source, times and first task line (newest first)", async () => {
  const { cfg } = fixtureCfg();
  const tools = buildTools(cfg);
  const res = await tools.sessions_list({ profil: "alpha" });
  assert.equal(res.ok, true);
  assert.deepEqual(res.data.map((s) => s.id), ["s_new", "s_old"]);
  const first = res.data[0];
  assert.equal(first.source, "local");
  assert.equal(first.first_task_line, "task line new");
  assert.equal(first.started_at, new Date(1500 * 1000).toISOString());
  assert.equal(first.last_activity_at, new Date(3000 * 1000).toISOString());
});

test("sessions_list honours limit and excludes hidden sessions", async () => {
  const { cfg } = fixtureCfg();
  const tools = buildTools(cfg);
  const res = await tools.sessions_list({ profil: "alpha", limit: 1 });
  assert.equal(res.data.length, 1);
  assert.ok(!res.data.some((s) => s.id === "s_hidden"));

  const bad = await tools.sessions_list({ profil: "alpha", limit: 999 }).catch((e) => e);
  assert.ok(bad.constructor.name === "ValidationError" || bad instanceof Error);
});

test("session_read returns last N messages chronologically (default 5)", async () => {
  const { cfg } = fixtureCfg();
  const tools = buildTools(cfg);
  const res = await tools.session_read({ profil: "alpha", session_id: "s_new" });
  assert.equal(res.ok, true);
  assert.equal(res.data.messages.length, 5);
  assert.deepEqual(
    res.data.messages.map((m) => m.role),
    ["tool", "assistant", "user", "assistant", "tool"]
  );
  assert.equal(res.data.messages[2].text, "m4");
  assert.equal(res.data.messages[2].time, new Date(1900 * 1000).toISOString());

  const two = await tools.session_read({ profil: "alpha", session_id: "s_new", letzte_n: 2 });
  assert.deepEqual(two.data.messages.map((m) => m.text), ["m5", ""]);
});

test("session message text truncated at 20000 chars with [truncated]", async () => {
  const { cfg } = fixtureCfg();
  const tools = buildTools(cfg);
  const res = await tools.session_read({ profil: "alpha", session_id: "s_new" });
  const toolMsg = res.data.messages.find((m) => m.role === "tool");
  assert.ok(toolMsg.text.startsWith("L".repeat(20000)));
  assert.ok(toolMsg.text.endsWith("[truncated]"));
});

test("unknown session and missing store produce clean errors", async () => {
  const { cfg } = fixtureCfg();
  const tools = buildTools(cfg);
  const missing = await tools.session_read({ profil: "alpha", session_id: "s_absent" });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /not found/);

  const noStore = await tools.sessions_list({ profil: "gamma" });
  assert.equal(noStore.ok, false);
  assert.match(noStore.error, /no session store/);
});

test("session_read validates the session id", async () => {
  const { cfg } = fixtureCfg();
  const tools = buildTools(cfg);
  await assert.rejects(
    () => tools.session_read({ profil: "alpha", session_id: "../etc/passwd" }),
    /must match/
  );
});

test("real-length session ids (prefix + 64 hex) pass validation", async () => {
  const { cfg } = fixtureCfg();
  const tools = buildTools(cfg);
  const longId = `local-${"a".repeat(64)}`; // 70 chars, like real Hermes ids
  const res = await tools.session_read({ profil: "alpha", session_id: longId });
  assert.equal(res.ok, false); // not found — but no ValidationError
  assert.match(res.error, /not found/);
});

test("storePath resolves 'default' to the root store, named profiles under profiles/", () => {
  const root = makeHermesRoot();
  assert.equal(storePath({ hermesRoot: root }, "default"), path.join(root, "state.db"));
  assert.equal(storePath({ hermesRoot: root }, "alpha"), path.join(root, "profiles", "alpha", "state.db"));
});

test("'default' sessions are read from <root>/state.db", async () => {
  const root = makeRootStore({
    sessions: [{ id: "s_root", source: "cli", started_at: 1000, last_activity_at: 1200, message_count: 1 }],
    messages: [{ session_id: "s_root", role: "user", content: "root line", timestamp: 1001 }]
  });
  const tools = buildTools({ hermesBin: "unused", timeoutMs: 5000, hermesRoot: root });

  const res = await tools.sessions_list({ profil: "default" });
  assert.equal(res.ok, true);
  assert.deepEqual(res.data.map((s) => s.id), ["s_root"]);
  assert.equal(res.data[0].first_task_line, "root line");

  const read = await tools.session_read({ profil: "default", session_id: "s_root" });
  assert.equal(read.ok, true);
  assert.deepEqual(read.data.messages.map((m) => m.text), ["root line"]);
});

// Field report: some MCP clients rewrite snake_case argument names to camelCase
// before sending, so session_id arrives as sessionId and is lost. The handler
// accepts both spellings; the canonical one stays authoritative.

test("session_read accepts the camelCase aliases sessionId and letzteN", async () => {
  const { cfg } = fixtureCfg();
  const tools = buildTools(cfg);
  const res = await tools.session_read({ profil: "alpha", sessionId: "s_new", letzteN: 2 });
  assert.equal(res.ok, true);
  assert.deepEqual(res.data.messages.map((m) => m.text), ["m5", ""]);
  assert.equal(res.data.session_id, "s_new");
});

test("session_read: equal canonical and alias spellings agree", async () => {
  const { cfg } = fixtureCfg();
  const tools = buildTools(cfg);
  const res = await tools.session_read({ profil: "alpha", session_id: "s_new", sessionId: "s_new", letzte_n: 1, letzteN: 1 });
  assert.equal(res.ok, true);
  assert.deepEqual(res.data.messages.map((m) => m.text), [""]);
});

test("session_read: conflicting spellings are refused instead of guessed", async () => {
  const { cfg } = fixtureCfg();
  const tools = buildTools(cfg);
  await assert.rejects(
    () => tools.session_read({ profil: "alpha", session_id: "s_new", sessionId: "s_old" }),
    /session_id and sessionId disagree/
  );
  await assert.rejects(
    () => tools.session_read({ profil: "alpha", session_id: "s_new", letzte_n: 2, letzteN: 3 }),
    /letzte_n and letzteN disagree/
  );
});

test("session_read: a malformed alias still trips the id pattern", async () => {
  const { cfg } = fixtureCfg();
  const tools = buildTools(cfg);
  await assert.rejects(
    () => tools.session_read({ profil: "alpha", sessionId: "../etc/passwd" }),
    /must match/
  );
});

test("session_read with no spelling at all still names session_id", async () => {
  const { cfg } = fixtureCfg();
  const tools = buildTools(cfg);
  await assert.rejects(
    () => tools.session_read({ profil: "alpha" }),
    /session_id must match/
  );
});
