// Tool handlers: every tool maps onto exactly one real hermes subcommand
// (verified against `hermes kanban --help`) or a read-only store query.

import { statSync } from "node:fs";
import {
  assertProfile,
  assertId,
  assertSessionId,
  assertStatus,
  assertChoice,
  assertWorkspacePath,
  assertText,
  assertRequiredText,
  assertInt,
  assertBulkIds,
  assertTenant,
  assertKey,
  assertSkills,
  assertDuration,
  assertModelName,
  isModelClearWord,
  assertContract,
  assertGitRef,
  assertMetadata,
  START_STATUSES,
  WORKSPACE_KINDS,
  SET_STATUSES,
  LIST_STATUSES,
  LIST_SORTS,
  LOG_LINES_DEFAULT,
  LOG_LINES_MAX,
  HERMES_OUT_MAX,
  LIST_JSON_OUT_MAX,
  TITLE_MAX,
  TEXT_MAX,
  PRIORITY_MIN,
  PRIORITY_MAX,
  RETRIES_MIN,
  RETRIES_MAX,
  GOAL_TURNS_MAX,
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

// The global `board` parameter: validated on every call (even when the handler
// fails for other reasons) and handed to kanbanCall as opts.board, which places
// `--board=<slug>` at the position the CLI requires. When the parameter is not
// set, the returned opts contain no board key and the argv stays unchanged.
// Extra keys (timeoutMs, outMax) are passed through unchanged.
function boardOpts(args, extra = {}) {
  const opts = { ...extra };
  if (args.board !== undefined) opts.board = assertId(args.board, "board");
  return opts;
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

// Several hermes write subcommands print nothing on success. Returning an empty
// string would reach the MCP client as a content entry without usable text
// (client error -32602), so every write tool falls back to its own "ok" line.
function okText(res, fallback) {
  const trimmed = String(res.stdout ?? "").trim();
  return { ok: true, text: trimmed || fallback };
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

// kanban_log line cap on top of hermes' byte tail: keep the last N lines and
// name how many older ones were dropped so the answer never looks complete
// when it is not. Output without more than N lines comes back unchanged; an
// empty log stays an empty ok (toResult turns a blank text into "ok").
function tailLines(text, n) {
  const trimmed = String(text ?? "").trimEnd();
  const lines = trimmed ? trimmed.split("\n") : [];
  if (lines.length <= n) return { ok: true, text: trimmed };
  return { ok: true, text: `[last ${n} of ${lines.length} lines]\n${lines.slice(-n).join("\n")}` };
}

// kanban_set_status -> real subcommands (each shape taken from its --help).
// There is no hermes subcommand that moves an arbitrary card back to 'todo';
// that case errors out explicitly. schedule, promote and block take a free-text
// reason as positionals after the id, so reason rides along there; complete and
// request-review have no such positional (an extra token would be read as one
// more task id), so reason is refused for them before anything is invoked.
// The third argument carries additional ids for hermes' native bulk forms —
// see BULK_STATUSES below.
const STATUS_COMMANDS = {
  done: (id, reason, extra) => ["complete", "--", id, ...extra],
  blocked: (id, reason, extra) => bulkSub("block", extra, id, ...reasonArgs(reason)),
  review: (id) => ["request-review", "--", id],
  ready: (id, reason, extra) => bulkSub("promote", extra, id, ...reasonArgs(reason)),
  scheduled: (id, reason, extra) => bulkSub("schedule", extra, id, ...reasonArgs(reason))
};

// Targets whose hermes subcommand accepts a free-text reason positional.
const REASON_STATUSES = new Set(["ready", "blocked", "scheduled"]);

// Targets whose hermes subcommand processes several task ids in one call
// (verified per --help): complete/unblock take repeated positionals, while
// block/promote/schedule name the extras through their "--ids" option.
const BULK_STATUSES = new Set(["done", "blocked", "ready", "scheduled"]);

function reasonArgs(reason) {
  return reason === undefined ? [] : [reason];
}

// Bulk form of block/promote/schedule: `sub --ids <extra...> -- <id> [reason]`
// (verified live). "--ids" takes a list, so its values must be separate tokens;
// that is safe here because every id passed was checked against ID_RE and can
// never start with "-". The primary id and the reason stay positionals.
function bulkSub(sub, extra, ...positionals) {
  const args = [sub];
  if (extra.length > 0) args.push("--ids", ...extra);
  return args.concat(["--"], positionals);
}

// Options are always passed as a single token "--name=value": with a separate
// pair, a value that starts with "-" is read by argparse as an option
// ("expected one argument") instead of as the value. Free-text positionals
// (title, comment body) go after a literal "--", which argparse treats as the
// end of options and strips — verified against `hermes kanban show --help`
// and the parser tree in hermes_cli/kanban_parser.py.
function opt(name, value) {
  return `--${name}=${value}`;
}

// compact=true keeps only these fields per card. The names are exactly the
// keys `hermes kanban list --json` emits (verified live); everything else —
// body, result, workspace details — is dropped for the overview.
const COMPACT_FIELDS = ["id", "title", "status", "assignee", "priority", "created_at", "started_at", "completed_at"];

// Read a card back after a status change so the answer can state where it
// actually landed (hermes' unblock, for example, goes to ready — or stays in
// todo while an unfinished parent remains). A failed read-back never turns a
// successful change into an error; it only adds a note naming the problem.
async function withResultingStatus(cfg, profile, id, res, fallback, callOpts = {}) {
  const base = String(res.stdout ?? "").trim() || fallback;
  const shown = await kanbanCall(cfg, profile, ["show", "--json", "--", id], callOpts);
  if (!shown.ok) {
    return { ok: true, text: `${base}\nnote: the card was changed, but its new status could not be read back (${hermesError(shown).error})` };
  }
  const parsed = parseOrText(shown.stdout);
  const status = parsed.data?.task?.status ?? parsed.data?.status;
  if (status === undefined) {
    return { ok: true, text: `${base}\nnote: the card was changed, but the read-back did not report a status.` };
  }
  return { ok: true, text: `${base}\nresulting status: ${status}` };
}

// Release a card parked in triage via hermes' auxiliary-LLM automation. Both
// subcommands take the task id as a positional (verified against --help) and
// print one JSON object per task with --json. They drive an auxiliary model, so
// they run under cfg.llmTimeoutMs instead of the normal timeout; hermes errors
// (e.g. no auxiliary model configured) are passed through verbatim.
async function llmTriageCall(cfg, sub, args) {
  const profile = checkProfile(cfg, args.profile);
  const id = assertId(args.id, "id");
  const res = await kanbanCall(cfg, profile, [sub, "--json", "--", id], boardOpts(args, { timeoutMs: cfg.llmTimeoutMs }));
  return res.ok ? parseOrText(res.stdout) : hermesError(res);
}

export function buildTools(cfg) {
  return {
    async kanban_list(args) {
      const profile = checkProfile(cfg, args.profile);
      if (args.status !== undefined) assertStatus(args.status, LIST_STATUSES);
      if (args.assignee !== undefined) assertId(args.assignee, "assignee");
      if (args.tenant !== undefined) assertTenant(args.tenant);
      if (args.archived !== undefined && typeof args.archived !== "boolean") {
        throw new ValidationError("archived must be a boolean");
      }
      if (args.sort !== undefined) assertChoice(args.sort, LIST_SORTS, "sort");
      // Absent means false, but anything else is refused rather than ignored.
      if (args.compact !== undefined && typeof args.compact !== "boolean") {
        throw new ValidationError("compact must be a boolean");
      }
      const sub = ["list"];
      if (args.status !== undefined) sub.push(opt("status", args.status));
      if (args.assignee !== undefined) sub.push(opt("assignee", args.assignee));
      if (args.tenant !== undefined) sub.push(opt("tenant", args.tenant));
      // --archived is a bare flag: only true sets it, false simply omits it.
      if (args.archived === true) sub.push("--archived");
      if (args.sort !== undefined) sub.push(opt("sort", args.sort));
      sub.push("--json");
      // compact=true needs the whole array to trim it, so that call reads with
      // the raised LIST_JSON_OUT_MAX budget; without compact the standard cap
      // (and today's truncation behaviour) stays exactly as it was.
      const res = await kanbanCall(cfg, profile, sub, boardOpts(args, args.compact === true ? { outMax: LIST_JSON_OUT_MAX } : {}));
      if (!res.ok) return hermesError(res);
      // compact=true trims each full row down to an overview (the full list
      // carries complete card bodies and gets huge on a busy board). Field
      // names are exactly the keys `list --json` emits; absent optional keys
      // are dropped instead of filled with null. A non-JSON answer stays text.
      const parsed = parseOrText(res.stdout);
      if (args.compact !== true) return parsed;
      if (!Array.isArray(parsed.data)) return parsed;
      const rows = parsed.data.map((task) => {
        const row = {};
        for (const field of COMPACT_FIELDS) if (task[field] !== undefined) row[field] = task[field];
        return row;
      });
      return { ok: true, text: JSON.stringify(rows, null, 2), data: rows };
    },

    async kanban_get(args) {
      const profile = checkProfile(cfg, args.profile);
      const id = assertId(args.id, "id");
      const res = await kanbanCall(cfg, profile, ["show", "--json", "--", id], boardOpts(args));
      if (!res.ok) return hermesError(res);
      const parsed = parseOrText(res.stdout);
      if (parsed.data !== undefined) parsed.data = omitHeartbeats(parsed.data, args.heartbeats === true);
      return parsed;
    },

    async kanban_create(args) {
      const profile = checkProfile(cfg, args.profile);
      const title = assertRequiredText(args.title, TITLE_MAX, "title");
      const body = assertText(args.body, TEXT_MAX, "body");
      if (args.assignee !== undefined) assertId(args.assignee, "assignee");
      const parents = args.parents ?? [];
      if (!Array.isArray(parents)) throw new ValidationError("parents must be an array of task ids");
      parents.forEach((p) => assertId(p, "parents"));

      // Parking: hermes create offers --triage and --initial-status=blocked;
      // both keep the card out of the dispatcher even with an assignee. There
      // is no flag for a direct 'todo' — cards with an unfinished parent land
      // in todo on their own — so that value explains the real path instead.
      // 'scheduled' has no create flag either: the documented two-step creates
      // the card blocked and parks it with `schedule`. reason is only used as
      // that schedule reason; anywhere else it would be silently dropped, so
      // it is rejected before anything runs.
      let initialStatus;
      if (args.initial_status !== undefined) {
        assertChoice(args.initial_status, START_STATUSES, "initial_status");
      }
      const reason = args.reason !== undefined ? assertRequiredText(args.reason, TEXT_MAX, "reason") : undefined;
      if (reason !== undefined && args.initial_status !== "scheduled") {
        throw new ValidationError("reason is only used as the schedule reason of initial_status 'scheduled'");
      }
      if (args.initial_status === "todo") {
        return {
          ok: false,
          error:
            "hermes cannot create a card directly in 'todo'; cards created with an unfinished parent land in todo automatically (pass parents), and initial_status 'triage', 'blocked' or 'scheduled' park a card for later release"
        };
      }
      initialStatus = args.initial_status;

      // Workspace: hermes accepts scratch | worktree | dir:<path> as one token.
      // A path is only expected with 'dir'; with any other kind — or without
      // workspace at all — it is refused rather than silently dropped.
      // For 'dir' the path must be absolute, free of '..' segments and an
      // existing directory — checked before the hermes call so a bad path
      // never spawns anything.
      let workspaceToken;
      if (args.path !== undefined && args.workspace === undefined) {
        throw new ValidationError("path is only used with workspace 'dir'");
      }
      if (args.workspace !== undefined) {
        assertChoice(args.workspace, WORKSPACE_KINDS, "workspace");
        if (args.path !== undefined && args.workspace !== "dir") {
          throw new ValidationError("path is only used with workspace 'dir'");
        }
        if (args.workspace === "dir") {
          const p = assertWorkspacePath(args.path);
          let st;
          try {
            st = statSync(p);
          } catch {
            throw new ValidationError(`path '${p}' does not exist as a directory`);
          }
          if (!st.isDirectory()) throw new ValidationError(`path '${p}' is not a directory`);
          workspaceToken = `dir:${p}`;
        } else {
          workspaceToken = args.workspace;
        }
      }

      // Remaining dispatch options, all verified in create --help. Each rides
      // into argv as one --name=value token (or a pure flag); inconsistent
      // combinations are refused before anything spawns, never dropped:
      // provider needs model, goal_max_turns needs goal=true.
      const priority = assertInt(args.priority, PRIORITY_MIN, PRIORITY_MAX, undefined, "priority");
      const skills = args.skills !== undefined ? assertSkills(args.skills) : undefined;
      const maxRuntime = args.max_runtime !== undefined ? assertDuration(args.max_runtime) : undefined;
      const maxRetries = assertInt(args.max_retries, RETRIES_MIN, RETRIES_MAX, undefined, "max_retries");
      const model = args.model !== undefined ? assertModelName(args.model, "model") : undefined;
      const provider = args.provider !== undefined ? assertModelName(args.provider, "provider") : undefined;
      if (provider !== undefined && model === undefined) {
        throw new ValidationError("provider requires model (hermes refuses a provider without a model)");
      }
      const completionContract =
        args.completion_contract !== undefined ? assertContract(args.completion_contract) : undefined;
      if (args.goal !== undefined && typeof args.goal !== "boolean") {
        throw new ValidationError("goal must be a boolean");
      }
      const goal = args.goal === true; // false behaves like the absent flag
      const goalMaxTurns = assertInt(args.goal_max_turns, 1, GOAL_TURNS_MAX, undefined, "goal_max_turns");
      if (goalMaxTurns !== undefined && args.goal !== true) {
        throw new ValidationError("goal_max_turns is only used with goal=true");
      }
      const project = args.project !== undefined ? assertId(args.project, "project") : undefined;
      const branch = args.branch !== undefined ? assertGitRef(args.branch, "branch") : undefined;
      const tenant = args.tenant !== undefined ? assertTenant(args.tenant, "tenant") : undefined;
      const idempotencyKey =
        args.idempotency_key !== undefined ? assertKey(args.idempotency_key) : undefined;

      const sub = ["create"];
      if (body !== undefined) sub.push(opt("body", body));
      if (args.assignee !== undefined) sub.push(opt("assignee", args.assignee));
      for (const p of parents) sub.push(opt("parent", p));
      if (workspaceToken !== undefined) sub.push(opt("workspace", workspaceToken));
      if (initialStatus === "triage") sub.push("--triage");
      // 'scheduled' has no create flag: park via --initial-status=blocked first,
      // then the schedule step below.
      if (initialStatus === "blocked" || initialStatus === "scheduled") sub.push(opt("initial-status", "blocked"));
      if (priority !== undefined) sub.push(opt("priority", priority));
      if (tenant !== undefined) sub.push(opt("tenant", tenant));
      if (project !== undefined) sub.push(opt("project", project));
      if (branch !== undefined) sub.push(opt("branch", branch));
      if (idempotencyKey !== undefined) sub.push(opt("idempotency-key", idempotencyKey));
      if (maxRuntime !== undefined) sub.push(opt("max-runtime", maxRuntime));
      if (maxRetries !== undefined) sub.push(opt("max-retries", maxRetries));
      for (const skill of skills ?? []) sub.push(opt("skill", skill));
      if (model !== undefined) sub.push(opt("model", model));
      if (provider !== undefined) sub.push(opt("provider", provider));
      if (completionContract !== undefined) sub.push(opt("completion-contract", completionContract));
      if (goal) sub.push("--goal");
      if (goalMaxTurns !== undefined) sub.push(opt("goal-max-turns", goalMaxTurns));
      sub.push("--json");
      sub.push("--", title);

      const res = await kanbanCall(cfg, profile, sub, boardOpts(args));
      if (!res.ok) return hermesError(res);
      if (initialStatus !== "scheduled") return parseOrText(res.stdout);

      // Second step of the documented two-step: schedule the freshly created card.
      // A failure here is never silent — the error names the id and states that
      // the card exists as blocked.
      const created = parseOrText(res.stdout);
      const newId = created.data?.id ?? created.data?.task?.id;
      if (newId === undefined) {
        return {
          ok: false,
          error: `hermes created the card but did not report an id, so it could not be scheduled; create output: ${res.stdout.trim()}`
        };
      }
      const sched = await kanbanCall(cfg, profile, STATUS_COMMANDS.scheduled(newId, reason, []), boardOpts(args));
      if (!sched.ok) {
        return {
          ok: false,
          error: `the card was created and exists as blocked (id ${newId}), but scheduling it failed: ${hermesError(sched).error}`
        };
      }
      return withResultingStatus(cfg, profile, newId, sched, `ok: created ${newId} and scheduled it`, boardOpts(args));
    },

    async kanban_link(args) {
      const profile = checkProfile(cfg, args.profile);
      const parentId = assertId(args.parent_id, "parent_id");
      const childId = assertId(args.child_id, "child_id");
      const res = await kanbanCall(cfg, profile, ["link", "--", parentId, childId], boardOpts(args));
      return res.ok ? okText(res, `ok: linked ${parentId} -> ${childId}`) : hermesError(res);
    },

    // Mirror of kanban_link (same validation): removes the parent->child edge.
    // Hermes prints what the removal changes for the child; that note is
    // returned as-is.
    async kanban_unlink(args) {
      const profile = checkProfile(cfg, args.profile);
      const parentId = assertId(args.parent_id, "parent_id");
      const childId = assertId(args.child_id, "child_id");
      const res = await kanbanCall(cfg, profile, ["unlink", "--", parentId, childId], boardOpts(args));
      return res.ok ? okText(res, `ok: unlinked ${parentId} -> ${childId}`) : hermesError(res);
    },

    async kanban_comment(args) {
      const profile = checkProfile(cfg, args.profile);
      const id = assertId(args.id, "id");
      const text = assertRequiredText(args.text, TEXT_MAX, "text");
      const res = await kanbanCall(cfg, profile, ["comment", "--", id, text], boardOpts(args));
      return res.ok ? okText(res, `ok: comment added to ${id}`) : hermesError(res);
    },

    // Assign/reassign without touching the status: a parked card keeps its
    // column. 'none' unassigns (hermes convention). Refused while running
    // under a claim — hermes itself raises that, surfaced as a plain error.
    async kanban_assign(args) {
      const profile = checkProfile(cfg, args.profile);
      const id = assertId(args.id, "id");
      const assignee = assertId(args.assignee, "assignee");
      const res = await kanbanCall(cfg, profile, ["assign", "--", id, assignee], boardOpts(args));
      return res.ok ? okText(res, `ok: ${id} assigned to ${assignee}`) : hermesError(res);
    },

    // Title/body of an existing card; works in every non-archived status, so a
    // parked card can be fleshed out before it is released. At least one field
    // must be given — hermes errors on an empty edit, we refuse earlier.
    async kanban_edit(args) {
      const profile = checkProfile(cfg, args.profile);
      const id = assertId(args.id, "id");
      const title = args.title !== undefined ? assertRequiredText(args.title, TITLE_MAX, "title") : undefined;
      const body = assertText(args.body, TEXT_MAX, "body");
      // edit --help offers --title/--body/--priority/--result/--summary/--metadata;
      // result and summary double as recovery backfill on completed tasks. The
      // at-least-one-field rule now spans all six fields.
      const priority = assertInt(args.priority, PRIORITY_MIN, PRIORITY_MAX, undefined, "priority");
      const result = assertText(args.result, TEXT_MAX, "result");
      const summary = assertText(args.summary, TEXT_MAX, "summary");
      const metadata = args.metadata !== undefined ? assertMetadata(args.metadata) : undefined;
      if (title === undefined && body === undefined && priority === undefined &&
          result === undefined && summary === undefined && metadata === undefined) {
        throw new ValidationError(
          "kanban_edit needs at least one of title/body/priority/result/summary/metadata"
        );
      }
      const sub = ["edit"];
      if (title !== undefined) sub.push(opt("title", title));
      if (body !== undefined) sub.push(opt("body", body));
      if (priority !== undefined) sub.push(opt("priority", priority));
      if (result !== undefined) sub.push(opt("result", result));
      if (summary !== undefined) sub.push(opt("summary", summary));
      if (metadata !== undefined) sub.push(opt("metadata", metadata));
      sub.push("--", id);
      const res = await kanbanCall(cfg, profile, sub, boardOpts(args));
      return res.ok ? okText(res, `ok: edited ${id}`) : hermesError(res);
    },

    // set-model --help: `set-model [--provider PROVIDER] task_id [model]`.
    // The model is an optional positional: omitting it (or passing the clear
    // word "none") clears the override and the worker falls back to its
    // profile default; the change applies on the NEXT dispatch. A provider
    // without a model is refused by hermes ("provider_override requires a
    // model_override"), so it is refused here with a readable message.
    async kanban_set_model(args) {
      const profile = checkProfile(cfg, args.profile);
      const id = assertId(args.id, "id");
      const modelRaw = args.model !== undefined ? assertModelName(args.model, "model") : undefined;
      // A clear word is not a model name: hermes maps none/-/null/"" to "clear".
      // Normalize it here so the value is never reported as a stored model and
      // argv carries exactly one clear form (no model token at all).
      const clears = modelRaw === undefined || isModelClearWord(modelRaw);
      const provider = args.provider !== undefined ? assertModelName(args.provider, "provider") : undefined;
      if (provider !== undefined && clears) {
        throw new ValidationError(
          "provider requires model (set-model takes a provider only together with a real model; " +
          "a cleared model clears the provider with it)"
        );
      }
      const sub = ["set-model"];
      if (provider !== undefined) sub.push(opt("provider", provider));
      sub.push("--", id);
      if (!clears) sub.push(modelRaw);
      const res = await kanbanCall(cfg, profile, sub, boardOpts(args));
      if (!res.ok) return hermesError(res);
      return okText(res, clears
        ? `ok: cleared the model override on ${id} (the worker uses its profile default)`
        : `ok: set the model override on ${id} to ${modelRaw} (applies on the next dispatch)`);
    },

    async kanban_set_status(args) {
      const profile = checkProfile(cfg, args.profile);
      const id = assertId(args.id, "id");
      assertStatus(args.status, SET_STATUSES);
      // reason is validated against the target before anything else: a reason
      // for a subcommand that takes none is refused, never silently dropped.
      const reason = args.reason !== undefined ? assertRequiredText(args.reason, TEXT_MAX, "reason") : undefined;
      if (reason !== undefined && !REASON_STATUSES.has(args.status)) {
        throw new ValidationError(
          `reason is only accepted with status 'scheduled', 'ready' or 'blocked' (hermes records a reason there); '${args.status}' has no reason argument`
        );
      }
      if (args.status === "todo") {
        return {
          ok: false,
          error:
            "hermes has no subcommand to move a card back to 'todo'; kanban_unblock lands on todo while an unfinished parent remains, and cards created with unfinished parents start in todo — supported targets here: scheduled (schedule), ready (promote), review (request-review), done (complete), blocked (block)"
        };
      }
      if (args.status === "triage") {
        return {
          ok: false,
          error:
            "hermes has no subcommand to move an existing card into 'triage'; park new cards at creation with kanban_create initial_status='triage' — a card already sitting in triage is released by kanban_specify or kanban_decompose"
        };
      }
      // Additional ids are only meaningful where hermes' subcommand processes
      // several cards per call; 'review' (request-review) takes exactly one.
      const extra = args.extra_ids !== undefined ? assertBulkIds(args.extra_ids, "extra_ids", id) : [];
      if (extra.length > 0 && !BULK_STATUSES.has(args.status)) {
        throw new ValidationError(
          `status '${args.status}' maps to a hermes subcommand that takes a single task id; extra_ids is only supported for 'scheduled', 'ready', 'blocked' and 'done'`
        );
      }
      const res = await kanbanCall(cfg, profile, STATUS_COMMANDS[args.status](id, reason, extra), boardOpts(args));
      return res.ok ? okText(res, `ok: ${id} -> ${args.status}`) : hermesError(res);
    },

    // Release a blocked or scheduled card. Hermes decides where it lands:
    // ready when nothing else holds it, todo while an unfinished parent
    // remains — so the resulting status is read back and stated in the answer.
    async kanban_unblock(args) {
      const profile = checkProfile(cfg, args.profile);
      const id = assertId(args.id, "id");
      const reason = args.reason !== undefined ? assertRequiredText(args.reason, TEXT_MAX, "reason") : undefined;
      // unblock takes repeated positional task_ids (verified via --help).
      const extra = args.extra_ids !== undefined ? assertBulkIds(args.extra_ids, "extra_ids", id) : [];
      const sub = ["unblock"];
      if (reason !== undefined) sub.push(opt("reason", reason));
      sub.push("--", id, ...extra);
      const res = await kanbanCall(cfg, profile, sub, boardOpts(args));
      if (!res.ok) return hermesError(res);
      // For one card the resulting status is read back and stated. In bulk mode
      // the answer stays exactly hermes' own per-id lines — reading back every
      // card would rewrite what hermes reported.
      if (extra.length > 0) return okText(res, `ok: unblocked ${id} and ${extra.length} more`);
      return withResultingStatus(cfg, profile, id, res, `ok: unblocked ${id}`, boardOpts(args));
    },

    // Flesh out a triage card and promote it to todo (hermes specifier LLM).
    async kanban_specify(args) {
      return llmTriageCall(cfg, "specify", args);
    },

    // Turn a triage card into a child-task graph (hermes decomposer LLM).
    async kanban_decompose(args) {
      return llmTriageCall(cfg, "decompose", args);
    },

    // Reviewer verdict: hermes returns the active review run to its implementer.
    // --help shows `request-changes <task_id> reason [reason ...]` — the reason
    // is a required positional, so reason is mandatory here too and travels as
    // one token after "--". A card without an active review run gets hermes'
    // refusal line (printed with exit 0), passed through unchanged.
    async kanban_request_changes(args) {
      const profile = checkProfile(cfg, args.profile);
      const id = assertId(args.id, "id");
      const reason = assertRequiredText(args.reason, TEXT_MAX, "reason");
      const res = await kanbanCall(cfg, profile, ["request-changes", "--", id, reason], boardOpts(args));
      return res.ok ? okText(res, `ok: requested changes on ${id}`) : hermesError(res);
    },

    // Send a card sitting in review back for changes without a verdict. Hermes
    // moves it to ready — or keeps it in todo while an unfinished parent
    // remains — so the resulting status is read back and stated, exactly as in
    // kanban_unblock. The optional reason is recorded by hermes as a comment
    // before reopening (--reason=<reason>, taken from --help).
    async kanban_reopen_review(args) {
      const profile = checkProfile(cfg, args.profile);
      const id = assertId(args.id, "id");
      const reason = args.reason !== undefined ? assertRequiredText(args.reason, TEXT_MAX, "reason") : undefined;
      const sub = ["reopen-review"];
      if (reason !== undefined) sub.push(opt("reason", reason));
      sub.push("--", id);
      const res = await kanbanCall(cfg, profile, sub, boardOpts(args));
      if (!res.ok) return hermesError(res);
      return withResultingStatus(cfg, profile, id, res, `ok: reopened review for ${id}`, boardOpts(args));
    },

    // Release an active worker claim on a running task. This interrupts the
    // dispatched worker: its claim is released and the card returns to ready
    // (verified against hermes). The optional reason is recorded on the
    // reclaimed event; reclaiming a non-running card yields hermes' own note.
    async kanban_reclaim(args) {
      const profile = checkProfile(cfg, args.profile);
      const id = assertId(args.id, "id");
      const reason = args.reason !== undefined ? assertRequiredText(args.reason, TEXT_MAX, "reason") : undefined;
      const sub = ["reclaim"];
      if (reason !== undefined) sub.push(opt("reason", reason));
      sub.push("--", id);
      const res = await kanbanCall(cfg, profile, sub, boardOpts(args));
      return res.ok ? okText(res, `ok: reclaimed claim on ${id}`) : hermesError(res);
    },

    // Move a card to another profile ('none' unassigns — hermes convention).
    // While the card runs under a live claim hermes requires --reclaim; that is
    // what reclaim_first=true adds, and it interrupts the running worker.
    // Without it hermes itself refuses the reassignment (error passed through).
    async kanban_reassign(args) {
      const profile = checkProfile(cfg, args.profile);
      const id = assertId(args.id, "id");
      const assignee = assertId(args.assignee, "assignee");
      if (args.reclaim_first !== undefined && typeof args.reclaim_first !== "boolean") {
        throw new ValidationError("reclaim_first must be a boolean");
      }
      const sub = ["reassign"];
      if (args.reclaim_first === true) sub.push("--reclaim");
      sub.push("--", id, assignee);
      const res = await kanbanCall(cfg, profile, sub, boardOpts(args));
      return res.ok ? okText(res, `ok: ${id} reassigned to ${assignee}`) : hermesError(res);
    },

    // Archive one or more cards. --help shows repeated positional task_ids, so
    // extra_ids rides as further positionals after "--". Hermes' permanent
    // delete mode (--rm) is deliberately not exposed: archived cards stay
    // readable via kanban_list status='archived'.
    async kanban_archive(args) {
      const profile = checkProfile(cfg, args.profile);
      const id = assertId(args.id, "id");
      const extra = args.extra_ids !== undefined ? assertBulkIds(args.extra_ids, "extra_ids", id) : [];
      const res = await kanbanCall(cfg, profile, ["archive", "--", id, ...extra], boardOpts(args));
      return res.ok ? okText(res, `ok: archived ${id}`) : hermesError(res);
    },

    // --- Read-only board views (each subcommand verified against its --help).
    // stats/assignees take no arguments beyond the profile; runs/diagnostics
    // offer --json, context and log are text-only in hermes — parseOrText keeps
    // those as plain text. hermes' extra filters (runs --state-type/--state-name,
    // diagnostics --severity/--task, boards list --all) are not exposed here.

    // Per-status and per-assignee counts plus oldest-ready age of the board.
    async kanban_stats(args) {
      const profile = checkProfile(cfg, args.profile);
      const res = await kanbanCall(cfg, profile, ["stats", "--json"], boardOpts(args));
      return res.ok ? parseOrText(res.stdout) : hermesError(res);
    },

    // Attempt history of one card: one entry per run (profile, outcome, times).
    async kanban_runs(args) {
      const profile = checkProfile(cfg, args.profile);
      const id = assertId(args.id, "id");
      const res = await kanbanCall(cfg, profile, ["runs", "--json", "--", id], boardOpts(args));
      return res.ok ? parseOrText(res.stdout) : hermesError(res);
    },

    // The full context a dispatched worker sees: title + body + parent results
    // + comments. Text-only in hermes (no --json), so it passes through as text.
    async kanban_context(args) {
      const profile = checkProfile(cfg, args.profile);
      const id = assertId(args.id, "id");
      const res = await kanbanCall(cfg, profile, ["context", "--", id], boardOpts(args));
      return res.ok ? parseOrText(res.stdout) : hermesError(res);
    },

    // Worker log of one card. Two caps stack: hermes' --tail is byte-based
    // (type=int per --help), so it gets the existing HERMES_OUT_MAX budget —
    // that keeps the real end of a long log instead of runHermes' head-cut —
    // and on top of it the answer is line-capped to last_n lines. A card
    // without a worker log yields hermes' "(no log …)" error unchanged.
    async kanban_log(args) {
      const profile = checkProfile(cfg, args.profile);
      const id = assertId(args.id, "id");
      const n = assertInt(args.last_n, 1, LOG_LINES_MAX, LOG_LINES_DEFAULT, "last_n");
      const res = await kanbanCall(cfg, profile, ["log", opt("tail", HERMES_OUT_MAX), "--", id], boardOpts(args));
      if (!res.ok) return hermesError(res);
      return tailLines(res.stdout, n);
    },

    // Active diagnostics the dispatcher recorded on the board.
    async kanban_diagnostics(args) {
      const profile = checkProfile(cfg, args.profile);
      const res = await kanbanCall(cfg, profile, ["diagnostics", "--json"], boardOpts(args));
      return res.ok ? parseOrText(res.stdout) : hermesError(res);
    },

    // Hermes' own view of who works on the board: profiles plus per-profile
    // task counts. Distinct from profiles_list (filesystem scan, no counts).
    async kanban_assignees(args) {
      const profile = checkProfile(cfg, args.profile);
      const res = await kanbanCall(cfg, profile, ["assignees", "--json"], boardOpts(args));
      return res.ok ? parseOrText(res.stdout) : hermesError(res);
    },

    // Boards of the profile's Hermes home with task counts — list only; board
    // switching, creation and deletion are deliberately not wrapped.
    async kanban_boards(args) {
      const profile = checkProfile(cfg, args.profile);
      const res = await kanbanCall(cfg, profile, ["boards", "list", "--json"], boardOpts(args));
      return res.ok ? parseOrText(res.stdout) : hermesError(res);
    },

    async sessions_list(args) {
      const profile = checkProfile(cfg, args.profile);
      try {
        return { ok: true, data: listSessions(cfg, profile, args.limit) };
      } catch (err) {
        if (err instanceof ValidationError) throw err;
        return { ok: false, error: String(err.message ?? err) };
      }
    },

    async session_read(args) {
      const profile = checkProfile(cfg, args.profile);
      const sessionId = assertSessionId(args.session_id);
      try {
        return { ok: true, data: readSession(cfg, profile, sessionId, args.last_n) };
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
