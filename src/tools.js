// Tool handlers: every tool maps onto exactly one real hermes subcommand
// (verified against `hermes kanban --help`) or a read-only store query.

import {
  assertProfile,
  assertId,
  assertSessionId,
  assertStatus,
  assertText,
  assertRequiredText,
  SET_STATUSES,
  LIST_STATUSES,
  TITLE_MAX,
  TEXT_MAX,
  PROFILE_RE,
  ValidationError
} from "./validate.js";
import { kanbanCall } from "./hermes.js";
import { listSessions, readSession } from "./sessions.js";
import { listProfiles, profileExists } from "./profiles.js";

// Profile gate for every tool call: the name must pass the pattern (so it can
// never reach hermes' argv as an option) and the profile must exist right now in
// the configured Hermes home. There is no allow-list and nothing cached at start:
// a profile created later is usable without restarting the server.
function checkProfile(cfg, profile) {
  assertProfile(profile);
  if (!profileExists(cfg, profile)) {
    throw new ValidationError(`unknown profile '${profile}'`);
  }
  return profile;
}

function hermesError(res) {
  const detail = res.kind === "exit" ? res.stderr : res.message;
  return { ok: false, error: `hermes ${res.kind === "exit" ? "failed" : res.kind}: ${detail}` };
}

function parseOrText(stdout) {
  const trimmed = String(stdout ?? "").trim();
  try {
    return { ok: true, data: JSON.parse(trimmed) };
  } catch {
    return { ok: true, text: trimmed };
  }
}

// kanban_get post-processing: long-running cards accumulate hundreds of
// "heartbeat" events and they bloat the answer for an MCP client. By default
// those events are dropped from `events` and their count is reported as
// `heartbeats_omitted`; passing heartbeats=true keeps the hermes output exactly
// as it is. A card without heartbeat events gets an unchanged response.
function omitHeartbeats(data, keep) {
  if (keep || !data || typeof data !== "object" || !Array.isArray(data.events)) return data;
  const kept = data.events.filter((e) => e?.kind !== "heartbeat");
  const omitted = data.events.length - kept.length;
  if (omitted === 0) return data;
  return { ...data, events: kept, heartbeats_omitted: omitted };
}

// kanban_set_status -> real subcommands. There is no hermes subcommand that
// moves an arbitrary card back to 'todo'; that case errors out explicitly.
const STATUS_COMMANDS = {
  done: (id) => ["complete", "--", id],
  blocked: (id) => ["block", "--", id],
  review: (id) => ["request-review", "--", id],
  ready: (id) => ["promote", "--", id]
};

// Options are always passed as a single token "--name=value": with a separate
// pair, a value that starts with "-" is read by argparse as an option
// ("expected one argument") instead of as the value. Free-text positionals
// (title, comment body) go after a literal "--", which argparse treats as the
// end of options and strips — verified against `hermes kanban show --help`
// and the parser tree in hermes_cli/kanban_parser.py.
function opt(name, value) {
  return `--${name}=${value}`;
}

export function buildTools(cfg) {
  return {
    async kanban_list(args) {
      const profile = checkProfile(cfg, args.profil);
      if (args.status !== undefined) assertStatus(args.status, LIST_STATUSES);
      const sub = ["list"];
      if (args.status !== undefined) sub.push(opt("status", args.status));
      sub.push("--json");
      const res = await kanbanCall(cfg, profile, sub);
      return res.ok ? parseOrText(res.stdout) : hermesError(res);
    },

    async kanban_get(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      const res = await kanbanCall(cfg, profile, ["show", "--json", "--", id]);
      if (!res.ok) return hermesError(res);
      const parsed = parseOrText(res.stdout);
      if (parsed.data !== undefined) parsed.data = omitHeartbeats(parsed.data, args.heartbeats === true);
      return parsed;
    },

    async kanban_create(args) {
      const profile = checkProfile(cfg, args.profil);
      const title = assertRequiredText(args.titel, TITLE_MAX, "titel");
      const body = assertText(args.beschreibung, TEXT_MAX, "beschreibung");
      if (args.zugewiesen_an !== undefined) assertId(args.zugewiesen_an, "zugewiesen_an");
      const parents = args.eltern ?? [];
      if (!Array.isArray(parents)) throw new ValidationError("eltern must be an array of task ids");
      parents.forEach((p) => assertId(p, "eltern"));

      const sub = ["create"];
      if (body !== undefined) sub.push(opt("body", body));
      if (args.zugewiesen_an !== undefined) sub.push(opt("assignee", args.zugewiesen_an));
      for (const p of parents) sub.push(opt("parent", p));
      sub.push("--json");
      sub.push("--", title);

      const res = await kanbanCall(cfg, profile, sub);
      return res.ok ? parseOrText(res.stdout) : hermesError(res);
    },

    async kanban_link(args) {
      const profile = checkProfile(cfg, args.profil);
      const parentId = assertId(args.eltern_id, "eltern_id");
      const childId = assertId(args.kind_id, "kind_id");
      const res = await kanbanCall(cfg, profile, ["link", "--", parentId, childId]);
      return res.ok ? { ok: true, text: String(res.stdout).trim() } : hermesError(res);
    },

    async kanban_comment(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      const text = assertRequiredText(args.text, TEXT_MAX, "text");
      const res = await kanbanCall(cfg, profile, ["comment", "--", id, text]);
      return res.ok ? { ok: true, text: String(res.stdout).trim() } : hermesError(res);
    },

    async kanban_set_status(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      assertStatus(args.status, SET_STATUSES);
      if (args.status === "todo") {
        return {
          ok: false,
          error:
            "hermes has no subcommand to move a card back to 'todo'; supported targets: ready (promote), review (request-review), done (complete), blocked (block)"
        };
      }
      const res = await kanbanCall(cfg, profile, STATUS_COMMANDS[args.status](id));
      return res.ok ? { ok: true, text: String(res.stdout).trim() } : hermesError(res);
    },

    async sessions_list(args) {
      const profile = checkProfile(cfg, args.profil);
      try {
        return { ok: true, data: listSessions(cfg, profile, args.limit) };
      } catch (err) {
        if (err instanceof ValidationError) throw err;
        return { ok: false, error: String(err.message ?? err) };
      }
    },

    async session_read(args) {
      const profile = checkProfile(cfg, args.profil);
      const sessionId = assertSessionId(args.session_id);
      try {
        return { ok: true, data: readSession(cfg, profile, sessionId, args.letzte_n) };
      } catch (err) {
        if (err instanceof ValidationError) throw err;
        return { ok: false, error: String(err.message ?? err) };
      }
    },

    // Read-only discovery: which profiles exist right now. No hermes call.
    async profiles_list() {
      return { ok: true, data: { profiles: listProfiles(cfg, PROFILE_RE) } };
    }
  };
}
