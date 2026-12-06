// Tool handlers: every tool maps onto exactly one real hermes subcommand
// (verified against `hermes kanban --help`) or a read-only store query.

import { statSync } from "node:fs";
import {
  assertProfile,
  assertId,
  resolveSessionId,
  resolveLastN,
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
// reason as positionals after the id, so grund rides along there; complete and
// request-review have no such positional (an extra token would be read as one
// more task id), so grund is refused for them before anything is invoked.
// The third argument carries additional ids for hermes' native bulk forms —
// see BULK_STATUSES below.
const STATUS_COMMANDS = {
  done: (id, grund, extra) => ["complete", "--", id, ...extra],
  blocked: (id, grund, extra) => bulkSub("block", extra, id, ...reasonArgs(grund)),
  review: (id) => ["request-review", "--", id],
  ready: (id, grund, extra) => bulkSub("promote", extra, id, ...reasonArgs(grund)),
  scheduled: (id, grund, extra) => bulkSub("schedule", extra, id, ...reasonArgs(grund))
};

// Targets whose hermes subcommand accepts a free-text reason positional.
const REASON_STATUSES = new Set(["ready", "blocked", "scheduled"]);

// Targets whose hermes subcommand processes several task ids in one call
// (verified per --help): complete/unblock take repeated positionals, while
// block/promote/schedule name the extras through their "--ids" option.
const BULK_STATUSES = new Set(["done", "blocked", "ready", "scheduled"]);

function reasonArgs(grund) {
  return grund === undefined ? [] : [grund];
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

// kompakt=true keeps only these fields per card. The names are exactly the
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
  const profile = checkProfile(cfg, args.profil);
  const id = assertId(args.id, "id");
  const res = await kanbanCall(cfg, profile, [sub, "--json", "--", id], boardOpts(args, { timeoutMs: cfg.llmTimeoutMs }));
  return res.ok ? parseOrText(res.stdout) : hermesError(res);
}

export function buildTools(cfg) {
  return {
    async kanban_list(args) {
      const profile = checkProfile(cfg, args.profil);
      if (args.status !== undefined) assertStatus(args.status, LIST_STATUSES);
      if (args.zugewiesen_an !== undefined) assertId(args.zugewiesen_an, "zugewiesen_an");
      if (args.mandant !== undefined) assertTenant(args.mandant);
      if (args.archiviert !== undefined && typeof args.archiviert !== "boolean") {
        throw new ValidationError("archiviert must be a boolean");
      }
      if (args.sortierung !== undefined) assertChoice(args.sortierung, LIST_SORTS, "sortierung");
      // Absent means false, but anything else is refused rather than ignored.
      if (args.kompakt !== undefined && typeof args.kompakt !== "boolean") {
        throw new ValidationError("kompakt must be a boolean");
      }
      const sub = ["list"];
      if (args.status !== undefined) sub.push(opt("status", args.status));
      if (args.zugewiesen_an !== undefined) sub.push(opt("assignee", args.zugewiesen_an));
      if (args.mandant !== undefined) sub.push(opt("tenant", args.mandant));
      // --archived is a bare flag: only true sets it, false simply omits it.
      if (args.archiviert === true) sub.push("--archived");
      if (args.sortierung !== undefined) sub.push(opt("sort", args.sortierung));
      sub.push("--json");
      // kompakt=true needs the whole array to trim it, so that call reads with
      // the raised LIST_JSON_OUT_MAX budget; without kompakt the standard cap
      // (and today's truncation behaviour) stays exactly as it was.
      const res = await kanbanCall(cfg, profile, sub, boardOpts(args, args.kompakt === true ? { outMax: LIST_JSON_OUT_MAX } : {}));
      if (!res.ok) return hermesError(res);
      // kompakt=true trims each full row down to an overview (the full list
      // carries complete card bodies and gets huge on a busy board). Field
      // names are exactly the keys `list --json` emits; absent optional keys
      // are dropped instead of filled with null. A non-JSON answer stays text.
      const parsed = parseOrText(res.stdout);
      if (args.kompakt !== true) return parsed;
      if (!Array.isArray(parsed.data)) return parsed;
      const rows = parsed.data.map((task) => {
        const row = {};
        for (const field of COMPACT_FIELDS) if (task[field] !== undefined) row[field] = task[field];
        return row;
      });
      return { ok: true, text: JSON.stringify(rows, null, 2), data: rows };
    },

    async kanban_get(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      const res = await kanbanCall(cfg, profile, ["show", "--json", "--", id], boardOpts(args));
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

      // Parking: hermes create offers --triage and --initial-status=blocked;
      // both keep the card out of the dispatcher even with an assignee. There
      // is no flag for a direct 'todo' — cards with an unfinished parent land
      // in todo on their own — so that value explains the real path instead.
      // 'scheduled' has no create flag either: the documented two-step creates
      // the card blocked and parks it with `schedule`. grund is only used as
      // that schedule reason; anywhere else it would be silently dropped, so
      // it is rejected before anything runs.
      let startstatus;
      if (args.startstatus !== undefined) {
        assertChoice(args.startstatus, START_STATUSES, "startstatus");
      }
      const grund = args.grund !== undefined ? assertRequiredText(args.grund, TEXT_MAX, "grund") : undefined;
      if (grund !== undefined && args.startstatus !== "scheduled") {
        throw new ValidationError("grund is only used as the schedule reason of startstatus 'scheduled'");
      }
      if (args.startstatus === "todo") {
        return {
          ok: false,
          error:
            "hermes cannot create a card directly in 'todo'; cards created with an unfinished parent land in todo automatically (pass eltern), and startstatus 'triage', 'blocked' or 'scheduled' park a card for later release"
        };
      }
      startstatus = args.startstatus;

      // Workspace: hermes accepts scratch | worktree | dir:<path> as one token.
      // A path is only expected with 'dir'; with any other kind — or without
      // arbeitsbereich at all — it is refused rather than silently dropped.
      // For 'dir' the path must be absolute, free of '..' segments and an
      // existing directory — checked before the hermes call so a bad path
      // never spawns anything.
      let workspaceToken;
      if (args.pfad !== undefined && args.arbeitsbereich === undefined) {
        throw new ValidationError("pfad is only used with arbeitsbereich 'dir'");
      }
      if (args.arbeitsbereich !== undefined) {
        assertChoice(args.arbeitsbereich, WORKSPACE_KINDS, "arbeitsbereich");
        if (args.pfad !== undefined && args.arbeitsbereich !== "dir") {
          throw new ValidationError("pfad is only used with arbeitsbereich 'dir'");
        }
        if (args.arbeitsbereich === "dir") {
          const p = assertWorkspacePath(args.pfad);
          let st;
          try {
            st = statSync(p);
          } catch {
            throw new ValidationError(`pfad '${p}' does not exist as a directory`);
          }
          if (!st.isDirectory()) throw new ValidationError(`pfad '${p}' is not a directory`);
          workspaceToken = `dir:${p}`;
        } else {
          workspaceToken = args.arbeitsbereich;
        }
      }

      // Remaining dispatch options, all verified in create --help. Each rides
      // into argv as one --name=value token (or a pure flag); inconsistent
      // combinations are refused before anything spawns, never dropped:
      // anbieter needs modell, ziel_max_runden needs ziel=true.
      const prioritaet = assertInt(args.prioritaet, PRIORITY_MIN, PRIORITY_MAX, undefined, "prioritaet");
      const skills = args.skills !== undefined ? assertSkills(args.skills) : undefined;
      const maxLaufzeit = args.max_laufzeit !== undefined ? assertDuration(args.max_laufzeit) : undefined;
      const maxWiederholungen = assertInt(args.max_wiederholungen, RETRIES_MIN, RETRIES_MAX, undefined, "max_wiederholungen");
      const modell = args.modell !== undefined ? assertModelName(args.modell, "modell") : undefined;
      const anbieter = args.anbieter !== undefined ? assertModelName(args.anbieter, "anbieter") : undefined;
      if (anbieter !== undefined && modell === undefined) {
        throw new ValidationError("anbieter requires modell (hermes refuses a provider without a model)");
      }
      const abschlussvertrag =
        args.abschlussvertrag !== undefined ? assertContract(args.abschlussvertrag) : undefined;
      if (args.ziel !== undefined && typeof args.ziel !== "boolean") {
        throw new ValidationError("ziel must be a boolean");
      }
      const ziel = args.ziel === true; // false behaves like the absent flag
      const zielMaxRunden = assertInt(args.ziel_max_runden, 1, GOAL_TURNS_MAX, undefined, "ziel_max_runden");
      if (zielMaxRunden !== undefined && args.ziel !== true) {
        throw new ValidationError("ziel_max_runden is only used with ziel=true");
      }
      const projekt = args.projekt !== undefined ? assertId(args.projekt, "projekt") : undefined;
      const branch = args.branch !== undefined ? assertGitRef(args.branch, "branch") : undefined;
      const mandant = args.mandant !== undefined ? assertTenant(args.mandant, "mandant") : undefined;
      const idempotenz =
        args.idempotenz_schluessel !== undefined ? assertKey(args.idempotenz_schluessel) : undefined;

      const sub = ["create"];
      if (body !== undefined) sub.push(opt("body", body));
      if (args.zugewiesen_an !== undefined) sub.push(opt("assignee", args.zugewiesen_an));
      for (const p of parents) sub.push(opt("parent", p));
      if (workspaceToken !== undefined) sub.push(opt("workspace", workspaceToken));
      if (startstatus === "triage") sub.push("--triage");
      // 'scheduled' has no create flag: park via --initial-status=blocked first,
      // then the schedule step below.
      if (startstatus === "blocked" || startstatus === "scheduled") sub.push(opt("initial-status", "blocked"));
      if (prioritaet !== undefined) sub.push(opt("priority", prioritaet));
      if (mandant !== undefined) sub.push(opt("tenant", mandant));
      if (projekt !== undefined) sub.push(opt("project", projekt));
      if (branch !== undefined) sub.push(opt("branch", branch));
      if (idempotenz !== undefined) sub.push(opt("idempotency-key", idempotenz));
      if (maxLaufzeit !== undefined) sub.push(opt("max-runtime", maxLaufzeit));
      if (maxWiederholungen !== undefined) sub.push(opt("max-retries", maxWiederholungen));
      for (const skill of skills ?? []) sub.push(opt("skill", skill));
      if (modell !== undefined) sub.push(opt("model", modell));
      if (anbieter !== undefined) sub.push(opt("provider", anbieter));
      if (abschlussvertrag !== undefined) sub.push(opt("completion-contract", abschlussvertrag));
      if (ziel) sub.push("--goal");
      if (zielMaxRunden !== undefined) sub.push(opt("goal-max-turns", zielMaxRunden));
      sub.push("--json");
      sub.push("--", title);

      const res = await kanbanCall(cfg, profile, sub, boardOpts(args));
      if (!res.ok) return hermesError(res);
      if (startstatus !== "scheduled") return parseOrText(res.stdout);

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
      const sched = await kanbanCall(cfg, profile, STATUS_COMMANDS.scheduled(newId, grund, []), boardOpts(args));
      if (!sched.ok) {
        return {
          ok: false,
          error: `the card was created and exists as blocked (id ${newId}), but scheduling it failed: ${hermesError(sched).error}`
        };
      }
      return withResultingStatus(cfg, profile, newId, sched, `ok: created ${newId} and scheduled it`, boardOpts(args));
    },

    async kanban_link(args) {
      const profile = checkProfile(cfg, args.profil);
      const parentId = assertId(args.eltern_id, "eltern_id");
      const childId = assertId(args.kind_id, "kind_id");
      const res = await kanbanCall(cfg, profile, ["link", "--", parentId, childId], boardOpts(args));
      return res.ok ? okText(res, `ok: linked ${parentId} -> ${childId}`) : hermesError(res);
    },

    // Mirror of kanban_link (same validation): removes the parent->child edge.
    // Hermes prints what the removal changes for the child; that note is
    // returned as-is.
    async kanban_unlink(args) {
      const profile = checkProfile(cfg, args.profil);
      const parentId = assertId(args.eltern_id, "eltern_id");
      const childId = assertId(args.kind_id, "kind_id");
      const res = await kanbanCall(cfg, profile, ["unlink", "--", parentId, childId], boardOpts(args));
      return res.ok ? okText(res, `ok: unlinked ${parentId} -> ${childId}`) : hermesError(res);
    },

    async kanban_comment(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      const text = assertRequiredText(args.text, TEXT_MAX, "text");
      const res = await kanbanCall(cfg, profile, ["comment", "--", id, text], boardOpts(args));
      return res.ok ? okText(res, `ok: comment added to ${id}`) : hermesError(res);
    },

    // Assign/reassign without touching the status: a parked card keeps its
    // column. 'none' unassigns (hermes convention). Refused while running
    // under a claim — hermes itself raises that, surfaced as a plain error.
    async kanban_assign(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      const assignee = assertId(args.zugewiesen_an, "zugewiesen_an");
      const res = await kanbanCall(cfg, profile, ["assign", "--", id, assignee], boardOpts(args));
      return res.ok ? okText(res, `ok: ${id} assigned to ${assignee}`) : hermesError(res);
    },

    // Title/body of an existing card; works in every non-archived status, so a
    // parked card can be fleshed out before it is released. At least one field
    // must be given — hermes errors on an empty edit, we refuse earlier.
    async kanban_edit(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      const title = args.titel !== undefined ? assertRequiredText(args.titel, TITLE_MAX, "titel") : undefined;
      const body = assertText(args.beschreibung, TEXT_MAX, "beschreibung");
      // edit --help offers --title/--body/--priority/--result/--summary/--metadata;
      // result and summary double as recovery backfill on completed tasks. The
      // at-least-one-field rule now spans all six fields.
      const prioritaet = assertInt(args.prioritaet, PRIORITY_MIN, PRIORITY_MAX, undefined, "prioritaet");
      const ergebnis = assertText(args.ergebnis, TEXT_MAX, "ergebnis");
      const zusammenfassung = assertText(args.zusammenfassung, TEXT_MAX, "zusammenfassung");
      const metadaten = args.metadaten !== undefined ? assertMetadata(args.metadaten) : undefined;
      if (title === undefined && body === undefined && prioritaet === undefined &&
          ergebnis === undefined && zusammenfassung === undefined && metadaten === undefined) {
        throw new ValidationError(
          "kanban_edit needs at least one of titel/beschreibung/prioritaet/ergebnis/zusammenfassung/metadaten"
        );
      }
      const sub = ["edit"];
      if (title !== undefined) sub.push(opt("title", title));
      if (body !== undefined) sub.push(opt("body", body));
      if (prioritaet !== undefined) sub.push(opt("priority", prioritaet));
      if (ergebnis !== undefined) sub.push(opt("result", ergebnis));
      if (zusammenfassung !== undefined) sub.push(opt("summary", zusammenfassung));
      if (metadaten !== undefined) sub.push(opt("metadata", metadaten));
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
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      const modellRaw = args.modell !== undefined ? assertModelName(args.modell, "modell") : undefined;
      // A clear word is not a model name: hermes maps none/-/null/"" to "clear".
      // Normalize it here so the value is never reported as a stored model and
      // argv carries exactly one clear form (no model token at all).
      const clears = modellRaw === undefined || isModelClearWord(modellRaw);
      const anbieter = args.anbieter !== undefined ? assertModelName(args.anbieter, "anbieter") : undefined;
      if (anbieter !== undefined && clears) {
        throw new ValidationError(
          "anbieter requires modell (set-model takes a provider only together with a real model; " +
          "a cleared model clears the provider with it)"
        );
      }
      const sub = ["set-model"];
      if (anbieter !== undefined) sub.push(opt("provider", anbieter));
      sub.push("--", id);
      if (!clears) sub.push(modellRaw);
      const res = await kanbanCall(cfg, profile, sub, boardOpts(args));
      if (!res.ok) return hermesError(res);
      return okText(res, clears
        ? `ok: cleared the model override on ${id} (the worker uses its profile default)`
        : `ok: set the model override on ${id} to ${modellRaw} (applies on the next dispatch)`);
    },

    async kanban_set_status(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      assertStatus(args.status, SET_STATUSES);
      // grund is validated against the target before anything else: a reason
      // for a subcommand that takes none is refused, never silently dropped.
      const grund = args.grund !== undefined ? assertRequiredText(args.grund, TEXT_MAX, "grund") : undefined;
      if (grund !== undefined && !REASON_STATUSES.has(args.status)) {
        throw new ValidationError(
          `grund is only accepted with status 'scheduled', 'ready' or 'blocked' (hermes records a reason there); '${args.status}' has no reason argument`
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
            "hermes has no subcommand to move an existing card into 'triage'; park new cards at creation with kanban_create startstatus='triage' — a card already sitting in triage is released by kanban_specify or kanban_decompose"
        };
      }
      // Additional ids are only meaningful where hermes' subcommand processes
      // several cards per call; 'review' (request-review) takes exactly one.
      const extra = args.weitere_ids !== undefined ? assertBulkIds(args.weitere_ids, "weitere_ids", id) : [];
      if (extra.length > 0 && !BULK_STATUSES.has(args.status)) {
        throw new ValidationError(
          `status '${args.status}' maps to a hermes subcommand that takes a single task id; weitere_ids is only supported for 'scheduled', 'ready', 'blocked' and 'done'`
        );
      }
      const res = await kanbanCall(cfg, profile, STATUS_COMMANDS[args.status](id, grund, extra), boardOpts(args));
      return res.ok ? okText(res, `ok: ${id} -> ${args.status}`) : hermesError(res);
    },

    // Release a blocked or scheduled card. Hermes decides where it lands:
    // ready when nothing else holds it, todo while an unfinished parent
    // remains — so the resulting status is read back and stated in the answer.
    async kanban_unblock(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      const grund = args.grund !== undefined ? assertRequiredText(args.grund, TEXT_MAX, "grund") : undefined;
      // unblock takes repeated positional task_ids (verified via --help).
      const extra = args.weitere_ids !== undefined ? assertBulkIds(args.weitere_ids, "weitere_ids", id) : [];
      const sub = ["unblock"];
      if (grund !== undefined) sub.push(opt("reason", grund));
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
    // is a required positional, so grund is mandatory here too and travels as
    // one token after "--". A card without an active review run gets hermes'
    // refusal line (printed with exit 0), passed through unchanged.
    async kanban_request_changes(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      const grund = assertRequiredText(args.grund, TEXT_MAX, "grund");
      const res = await kanbanCall(cfg, profile, ["request-changes", "--", id, grund], boardOpts(args));
      return res.ok ? okText(res, `ok: requested changes on ${id}`) : hermesError(res);
    },

    // Send a card sitting in review back for changes without a verdict. Hermes
    // moves it to ready — or keeps it in todo while an unfinished parent
    // remains — so the resulting status is read back and stated, exactly as in
    // kanban_unblock. The optional grund is recorded by hermes as a comment
    // before reopening (--reason=<grund>, taken from --help).
    async kanban_reopen_review(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      const grund = args.grund !== undefined ? assertRequiredText(args.grund, TEXT_MAX, "grund") : undefined;
      const sub = ["reopen-review"];
      if (grund !== undefined) sub.push(opt("reason", grund));
      sub.push("--", id);
      const res = await kanbanCall(cfg, profile, sub, boardOpts(args));
      if (!res.ok) return hermesError(res);
      return withResultingStatus(cfg, profile, id, res, `ok: reopened review for ${id}`, boardOpts(args));
    },

    // Release an active worker claim on a running task. This interrupts the
    // dispatched worker: its claim is released and the card returns to ready
    // (verified against hermes). The optional grund is recorded on the
    // reclaimed event; reclaiming a non-running card yields hermes' own note.
    async kanban_reclaim(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      const grund = args.grund !== undefined ? assertRequiredText(args.grund, TEXT_MAX, "grund") : undefined;
      const sub = ["reclaim"];
      if (grund !== undefined) sub.push(opt("reason", grund));
      sub.push("--", id);
      const res = await kanbanCall(cfg, profile, sub, boardOpts(args));
      return res.ok ? okText(res, `ok: reclaimed claim on ${id}`) : hermesError(res);
    },

    // Move a card to another profile ('none' unassigns — hermes convention).
    // While the card runs under a live claim hermes requires --reclaim; that is
    // what vorher_reclaim=true adds, and it interrupts the running worker.
    // Without it hermes itself refuses the reassignment (error passed through).
    async kanban_reassign(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      const assignee = assertId(args.zugewiesen_an, "zugewiesen_an");
      if (args.vorher_reclaim !== undefined && typeof args.vorher_reclaim !== "boolean") {
        throw new ValidationError("vorher_reclaim must be a boolean");
      }
      const sub = ["reassign"];
      if (args.vorher_reclaim === true) sub.push("--reclaim");
      sub.push("--", id, assignee);
      const res = await kanbanCall(cfg, profile, sub, boardOpts(args));
      return res.ok ? okText(res, `ok: ${id} reassigned to ${assignee}`) : hermesError(res);
    },

    // Archive one or more cards. --help shows repeated positional task_ids, so
    // weitere_ids rides as further positionals after "--". Hermes' permanent
    // delete mode (--rm) is deliberately not exposed: archived cards stay
    // readable via kanban_list status='archived'.
    async kanban_archive(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      const extra = args.weitere_ids !== undefined ? assertBulkIds(args.weitere_ids, "weitere_ids", id) : [];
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
      const profile = checkProfile(cfg, args.profil);
      const res = await kanbanCall(cfg, profile, ["stats", "--json"], boardOpts(args));
      return res.ok ? parseOrText(res.stdout) : hermesError(res);
    },

    // Attempt history of one card: one entry per run (profile, outcome, times).
    async kanban_runs(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      const res = await kanbanCall(cfg, profile, ["runs", "--json", "--", id], boardOpts(args));
      return res.ok ? parseOrText(res.stdout) : hermesError(res);
    },

    // The full context a dispatched worker sees: title + body + parent results
    // + comments. Text-only in hermes (no --json), so it passes through as text.
    async kanban_context(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      const res = await kanbanCall(cfg, profile, ["context", "--", id], boardOpts(args));
      return res.ok ? parseOrText(res.stdout) : hermesError(res);
    },

    // Worker log of one card. Two caps stack: hermes' --tail is byte-based
    // (type=int per --help), so it gets the existing HERMES_OUT_MAX budget —
    // that keeps the real end of a long log instead of runHermes' head-cut —
    // and on top of it the answer is line-capped to letzte_n lines. A card
    // without a worker log yields hermes' "(no log …)" error unchanged.
    async kanban_log(args) {
      const profile = checkProfile(cfg, args.profil);
      const id = assertId(args.id, "id");
      const n = assertInt(args.letzte_n, 1, LOG_LINES_MAX, LOG_LINES_DEFAULT, "letzte_n");
      const res = await kanbanCall(cfg, profile, ["log", opt("tail", HERMES_OUT_MAX), "--", id], boardOpts(args));
      if (!res.ok) return hermesError(res);
      return tailLines(res.stdout, n);
    },

    // Active diagnostics the dispatcher recorded on the board.
    async kanban_diagnostics(args) {
      const profile = checkProfile(cfg, args.profil);
      const res = await kanbanCall(cfg, profile, ["diagnostics", "--json"], boardOpts(args));
      return res.ok ? parseOrText(res.stdout) : hermesError(res);
    },

    // Hermes' own view of who works on the board: profiles plus per-profile
    // task counts. Distinct from profiles_list (filesystem scan, no counts).
    async kanban_assignees(args) {
      const profile = checkProfile(cfg, args.profil);
      const res = await kanbanCall(cfg, profile, ["assignees", "--json"], boardOpts(args));
      return res.ok ? parseOrText(res.stdout) : hermesError(res);
    },

    // Boards of the profile's Hermes home with task counts — list only; board
    // switching, creation and deletion are deliberately not wrapped.
    async kanban_boards(args) {
      const profile = checkProfile(cfg, args.profil);
      const res = await kanbanCall(cfg, profile, ["boards", "list", "--json"], boardOpts(args));
      return res.ok ? parseOrText(res.stdout) : hermesError(res);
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
      const sessionId = resolveSessionId(args);
      try {
        return { ok: true, data: readSession(cfg, profile, sessionId, resolveLastN(args)) };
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
