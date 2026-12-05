#!/usr/bin/env node
// Hermes stand-in for tests. Behaviour is chosen by the file name so no extra
// environment variables are needed (runHermes only forwards PATH and HOME).
import path from "node:path";

const mode = path.basename(process.argv[1]).replace(/^stub-|\.mjs$/g, "");
const args = process.argv.slice(2);

if (mode === "echo") {
  console.log(JSON.stringify({ argv: args, envKeys: Object.keys(process.env).sort() }));
} else if (mode === "big") {
  process.stdout.write("x".repeat(60001));
} else if (mode === "sleep") {
  setTimeout(() => console.log("late"), 5000);
} else if (mode === "fail") {
  console.error("boom: simulated failure");
  process.exit(3);
} else if (mode === "sanitize") {
  console.error("normal error line");
  console.error("IdentityFile /some/secret-dir/id_ed25519 refused");
  console.error("another normal line");
  process.exit(4);
} else if (mode === "empty") {
  // Success with no stdout at all — like `hermes kanban comment`. The server
  // must still return one non-empty text entry to the MCP client.
} else if (mode === "log") {
  // A worker log longer than LOG_LINES_DEFAULT: exactly 250 numbered lines.
  for (let i = 1; i <= 250; i++) console.log(`L${i}`);
} else if (mode === "hugelist") {
  // A valid list answer far above HERMES_OUT_MAX: one card whose body alone is
  // ~60k characters. Only the raised kompakt budget can parse this whole.
  console.log(JSON.stringify([
    { id: "t_big", title: "Huge card", status: "ready", assignee: "alpha", priority: 1,
      created_at: 100, body: "b".repeat(60000) }
  ]));
} else if (mode === "listfull") {
  // Two rows shaped like `hermes kanban list --json`: one full card (with the
  // heavy body/result keys) and one missing every optional field.
  console.log(JSON.stringify([
    {
      id: "t_full", title: "Full card", status: "done", assignee: "alpha", priority: 3,
      created_at: 100, started_at: 200, completed_at: 300, tenant: "acme",
      body: "a very long card body ".repeat(50), result: "shipped",
      workspace_kind: "dir", workspace_path: "/srv/work", session_id: "local-abc"
    },
    { id: "t_min", title: "Minimal card", status: "ready" }
  ]));
} else if (mode === "kanban") {
  if (args.includes("boards")) {
    // Checked before the list branch: `boards list` also contains "list".
    console.log(JSON.stringify([{ slug: "default", name: "Default", is_current: true, total: 3 }]));
  } else if (args.includes("stats")) {
    console.log(JSON.stringify({ by_status: { ready: 1 }, by_assignee: {}, oldest_ready_age_seconds: 5, now: 1000 }));
  } else if (args.includes("runs")) {
    console.log(JSON.stringify([{ id: 7, profile: "alpha", outcome: "completed", summary: "done" }]));
  } else if (args.includes("diagnostics")) {
    console.log(JSON.stringify([{ task_id: null, dispatch_profiles: "any", diagnostics: [] }]));
  } else if (args.includes("assignees")) {
    console.log(JSON.stringify([{ name: "alpha", on_disk: true, counts: { ready: 1 } }]));
  } else if (args.includes("context")) {
    // Text-only in hermes — the server must pass it through as text.
    console.log("# Kanban task t_1\n## Body\nthe worker sees this");
  } else if (args.includes("list")) {
    console.log(JSON.stringify([{ id: "t_1", title: "One", status: "ready" }]));
  } else if (args.includes("show")) {
    const idx = args.indexOf("show");
    // The id is the first non-option token after "show" ("--json", "--" precede it).
    const id = args.slice(idx + 1).find((a) => !a.startsWith("-"));
    // t_noshow models a card whose read-back fails although the write succeeded.
    if (id === "t_noshow") {
      console.error("stub refuses to show t_noshow");
      process.exit(6);
    }
    // t_parented models an unblocked card that stays in todo: a parent is open.
    const status = id === "t_parented" ? "todo" : "ready";
    // Cards named t_hb carry heartbeat events, like long-running real cards.
    const heartbeats = id === "t_hb" ? Array.from({ length: 3 }, () => ({ kind: "heartbeat", payload: null })) : [];
    console.log(
      JSON.stringify({
        task: { id, title: "One", status },
        parents: ["t_p"],
        children: [],
        comments: [{ author: "a", body: "b" }],
        events: [{ kind: "created", payload: null }, ...heartbeats, { kind: "claimed", payload: null }]
      })
    );
  } else if (args.includes("create")) {
    // A card titled 'failsched' is created as t_failsched, whose scheduling
    // then fails — modelling a failing second step of the two-step parking.
    const title = args[args.length - 1];
    const id = title === "failsched" ? "t_failsched" : "t_new";
    console.log(JSON.stringify({ id, argv: args }));
  } else if (args.includes("schedule")) {
    if (args.includes("t_failsched")) {
      console.error("stub refuses to schedule t_failsched");
      process.exit(7);
    }
    console.log(`stub ok ${JSON.stringify(args)}`);
  } else {
    console.log(`stub ok ${JSON.stringify(args)}`);
  }
} else {
  console.error(`unknown stub mode: ${mode}`);
  process.exit(9);
}
