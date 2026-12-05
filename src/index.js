#!/usr/bin/env node
// hermes-agent-kanban-mcp — MCP server (stdio) for Hermes kanban + sessions.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

import { loadConfig } from "./config.js";
import { buildTools } from "./tools.js";
import { ValidationError, PROFILE_RE, ID_RE, SESSION_ID_RE, SET_STATUSES, LIST_STATUSES, LIST_SORTS, WORKSPACE_KINDS, BULK_IDS_MAX, TENANT_MAX, LOG_LINES_DEFAULT, LOG_LINES_MAX, PRIORITY_MIN, PRIORITY_MAX, SKILLS_MAX, RETRIES_MAX, GOAL_TURNS_MAX, DURATION_RE, MODEL_RE, CONTRACT_RE, BRANCH_MAX, KEY_MAX } from "./validate.js";

const profileSchema = z
  .string()
  .regex(PROFILE_RE)
  .describe("Hermes profile for this call; it must exist in the Hermes home (checked per call, 'default' is the root itself)");
const idSchema = z.string().regex(ID_RE);
// Free-text reason for subcommands that record one (schedule, promote, block,
// unblock). Where a target takes no reason the handler rejects it instead of
// silently dropping it.
const grundSchema = z
  .string()
  .min(1)
  .max(10000)
  .optional()
  .describe("reason note recorded by hermes; only accepted where the target subcommand takes one");
// The assignee is only checked against the id pattern (as in tools.js): it names a
// worker/profile inside hermes, and hermes itself decides whether it can be assigned.
const assigneeSchema = z.string().regex(ID_RE).describe("assignee name (id pattern; hermes validates it)");
// Additional task ids for subcommands whose --help shows a native bulk form
// (--ids option or repeated positionals). The handler re-checks the cap and
// duplicates and refuses this parameter where hermes takes only one id.
const weitereIdsSchema = z
  .array(idSchema)
  .max(BULK_IDS_MAX)
  .optional()
  .describe(`additional task ids handled by hermes' own bulk call (at most ${BULK_IDS_MAX}, no duplicates); refused where the target takes a single id`);

// Global board parameter: the slug reaches argv as `--board=<slug>` before the
// subcommand (hermes kanban --help), validated with the id pattern. It is
// offered on every kanban_* tool; profiles_list, sessions_list and session_read
// do not carry it — they read the per-profile session store / filesystem, which
// has no board dimension (boards live per Hermes root, not per profile).
const boardSchema = z
  .string()
  .regex(ID_RE)
  .optional()
  .describe("target board slug (hermes kanban --board); omit for the current board");

export const TOOL_DEFS = [
  {
    name: "kanban_list",
    description:
      "List kanban cards of a Hermes profile. Optional filters: status, zugewiesen_an (assignee), mandant (tenant namespace), archiviert (include archived cards) and sortierung (sort order). For an overview pass kompakt=true: it returns only id, title, status, assignee, priority and the created/started/completed timestamps per card — the full rows contain complete card bodies and become very large on a busy board. Use kanban_get for the details of one card.",
    shape: {
      board: boardSchema,
      profil: profileSchema,
      status: z.enum(LIST_STATUSES).optional(),
      zugewiesen_an: assigneeSchema.optional(),
      mandant: z.string().min(1).max(TENANT_MAX).describe("tenant namespace filter (hermes --tenant)").optional(),
      archiviert: z.boolean().optional().describe("include archived cards (hermes --archived); false/absent shows only active cards"),
      sortierung: z.enum(LIST_SORTS).optional().describe("sort order for the listing (hermes --sort choices)"),
      kompakt: z.boolean().optional().describe("return one compact row per card without body/result and other detail (default false)")
    }
  },
  {
    name: "kanban_get",
    description:
      "Show one card with its comments, parents/children links and events. Heartbeat events are omitted by default; the answer then carries their count in 'heartbeats_omitted'. Pass heartbeats=true for the complete event list.",
    shape: { board: boardSchema, profil: profileSchema, id: idSchema, heartbeats: z.boolean().optional() }
  },
  {
    name: "kanban_create",
    description:
      "Create a kanban card (title required; body, assignee and parents optional). Optional startstatus parks the new card out of the dispatcher's reach; all park options work together with an assignee. The release path depends on the option: 'blocked' (--initial-status=blocked) is released via kanban_set_status ready or kanban_unblock; 'scheduled' creates the card blocked and then parks it with hermes schedule (optional grund becomes hermes' reason comment), and kanban_unblock releases it again; a 'triage' card (--triage) is released by kanban_specify or kanban_decompose. Optional arbeitsbereich scratch|worktree|dir selects the workspace kind; for 'dir' pfad (absolute, existing directory) is required. The remaining hermes dispatch options are exposed one by one: prioritaet, skills, max_laufzeit (seconds or 90s/30m/2h/1d), max_wiederholungen, modell/anbieter (anbieter only with modell), abschlussvertrag (local-only, OWNER/REPO or exact GitHub PR URL), ziel with optional ziel_max_runden, projekt, branch, mandant and idempotenz_schluessel.",
    shape: {
      board: boardSchema,
      profil: profileSchema,
      titel: z.string().min(1).max(200),
      beschreibung: z.string().max(10000).optional(),
      zugewiesen_an: assigneeSchema.optional(),
      eltern: z.array(idSchema).optional(),
      startstatus: z.enum(["triage", "blocked", "scheduled", "todo"]).optional()
        .describe("park the card instead of handing it to the dispatcher; 'todo' is rejected with guidance (hermes has no create flag for it)"),
      grund: grundSchema,
      arbeitsbereich: z.enum(WORKSPACE_KINDS).optional()
        .describe("workspace kind: scratch (throwaway), worktree (git worktree), dir (an existing directory given in pfad)"),
      pfad: z.string().min(1).max(4096).optional()
        .describe("absolute path of an existing directory; only with arbeitsbereich 'dir'"),
      prioritaet: z.number().int().min(PRIORITY_MIN).max(PRIORITY_MAX).optional()
        .describe("dispatch priority tiebreaker (hermes --priority; higher is picked sooner)"),
      skills: z.array(idSchema).max(SKILLS_MAX).optional()
        .describe(`skill names force-loaded into the worker, max ${SKILLS_MAX} (repeatable hermes --skill)`),
      max_laufzeit: z.union([
        z.number().int().min(1).describe("whole seconds"),
        z.string().regex(DURATION_RE).describe("duration like 90s, 30m, 2h, 1d")
      ]).optional().describe("per-task runtime cap (hermes --max-runtime); the worker is SIGTERM'd past it"),
      max_wiederholungen: z.number().int().min(0).max(RETRIES_MAX).optional()
        .describe("failure limit before the card auto-blocks (hermes --max-retries)"),
      modell: z.string().regex(MODEL_RE).optional()
        .describe("model override for dispatched workers (hermes --model)"),
      anbieter: z.string().regex(MODEL_RE).optional()
        .describe("provider of modell (hermes --provider; only together with modell)"),
      abschlussvertrag: z.string().regex(CONTRACT_RE).optional()
        .describe("acceptance contract: 'local-only', OWNER/REPO or an exact https://github.com/OWNER/REPO/pull/N URL (hermes --completion-contract)"),
      ziel: z.boolean().optional()
        .describe("run the worker in a goal loop until the judge agrees the card is done (hermes --goal)"),
      ziel_max_runden: z.number().int().min(1).max(GOAL_TURNS_MAX).optional()
        .describe("turn budget for the goal loop; only with ziel=true (hermes --goal-max-turns)"),
      projekt: idSchema.optional()
        .describe("link the card to a project id (hermes --project; worktrees branch deterministically)"),
      branch: z.string().min(1).max(BRANCH_MAX).optional()
        .describe("branch name for worktree tasks (hermes --branch; validated as a safe git ref)"),
      mandant: z.string().min(1).max(TENANT_MAX).optional()
        .describe("tenant namespace for the card (hermes --tenant)"),
      idempotenz_schluessel: z.string().min(1).max(KEY_MAX).optional()
        .describe("if a non-archived card with this key exists, it is returned instead of creating a duplicate (hermes --idempotency-key)")
    }
  },
  {
    name: "kanban_link",
    description: "Add a parent->child dependency between two cards.",
    shape: { board: boardSchema, profil: profileSchema, eltern_id: idSchema, kind_id: idSchema }
  },
  {
    name: "kanban_unlink",
    description:
      "Remove a parent->child dependency between two cards (mirror of kanban_link; hermes kanban unlink). Hermes' own note about what the removal changes for the child is returned as-is.",
    shape: { board: boardSchema, profil: profileSchema, eltern_id: idSchema, kind_id: idSchema }
  },
  {
    name: "kanban_comment",
    description: "Append a comment to a card.",
    shape: { board: boardSchema, profil: profileSchema, id: idSchema, text: z.string().min(1).max(10000) }
  },
  {
    name: "kanban_assign",
    description:
      "Assign or reassign a card to a profile without changing its status (pass 'none' as zugewiesen_an to unassign); hermes refuses while the card is running under a claim.",
    shape: { board: boardSchema, profil: profileSchema, id: idSchema, zugewiesen_an: assigneeSchema }
  },
  {
    name: "kanban_edit",
    description:
      "Edit an existing card: titel, beschreibung, prioritaet, ergebnis, zusammenfassung and metadaten (hermes edit; at least one field is required). Works in every non-archived status, so a parked card can be fleshed out before release; ergebnis/zusammenfassung also backfill the recovery fields of an already completed card, and metadaten (a plain JSON object) is stored on its latest completed run.",
    shape: {
      board: boardSchema,
      profil: profileSchema,
      id: idSchema,
      titel: z.string().min(1).max(200).optional(),
      beschreibung: z.string().max(10000).optional(),
      prioritaet: z.number().int().min(PRIORITY_MIN).max(PRIORITY_MAX).optional()
        .describe("new dispatch priority tiebreaker (hermes edit --priority)"),
      ergebnis: z.string().max(10000).optional()
        .describe("result text, also backfills a completed card (hermes edit --result)"),
      zusammenfassung: z.string().max(10000).optional()
        .describe("summary of the outcome, also backfills a completed card (hermes edit --summary)"),
      metadaten: z.record(z.unknown()).optional()
        .describe("plain JSON object stored as metadata on the latest completed run (hermes edit --metadata)")
    }
  },

  {
    name: "kanban_set_model",
    description:
      "Set or clear a card's model/provider override (hermes set-model); the change takes effect on the NEXT dispatch, a running worker is unaffected. Omit modell to clear the override (the worker falls back to its profile default); the literal 'none' clears as well, mirroring hermes' clear words. anbieter is only accepted together with modell — hermes refuses a provider without a model.",
    shape: { profil: profileSchema, board: boardSchema, id: idSchema,
      modell: z.string().regex(MODEL_RE).optional()
        .describe("model id the workers of this card use (omit or 'none' to clear)"),
      anbieter: z.string().regex(MODEL_RE).optional()
        .describe("provider the modell belongs to; only together with modell")
    }
  },
  {
    name: "kanban_set_status",
    description:
      "Move a card to another status. Mapping: scheduled=schedule, ready=promote, review=request-review, done=complete, blocked=block. The optional grund is hermes' reason note — accepted for scheduled/ready/blocked, refused for the others. 'todo' and 'triage' are rejected with an error naming the real hermes path (kanban_unblock lands on todo while an unfinished parent remains; kanban_specify / kanban_decompose release a card sitting in triage). The optional weitere_ids applies the same transition to several cards at once where hermes supports it (scheduled/ready/blocked via --ids, done via repeated ids); 'review' refuses it.",
    shape: { board: boardSchema, profil: profileSchema, id: idSchema, status: z.enum(SET_STATUSES), grund: grundSchema, weitere_ids: weitereIdsSchema }
  },
  {
    name: "kanban_unblock",
    description:
      "Release a blocked or scheduled card. Hermes moves it to ready, or keeps it in todo while an unfinished parent remains; the answer reads the card back and states the resulting status. Optional grund is recorded by hermes as a reason comment before unblocking. With weitere_ids several cards are released in one hermes call (repeated ids); the answer then reports hermes' own per-id lines unchanged, without a read-back.",
    shape: { board: boardSchema, profil: profileSchema, id: idSchema, grund: grundSchema, weitere_ids: weitereIdsSchema }
  },
  {
    name: "kanban_specify",
    description:
      "Release a card parked in triage: hermes' auxiliary specifier LLM fleshes out the spec and promotes the card to todo (hermes kanban specify --json). Drives an LLM, so it may run much longer than other calls — bounded by HKM_LLM_TIMEOUT_MS. Hermes errors (e.g. no auxiliary model configured) are passed through verbatim.",
    shape: { board: boardSchema, profil: profileSchema, id: idSchema }
  },
  {
    name: "kanban_decompose",
    description:
      "Release a card parked in triage by decomposition: hermes' auxiliary LLM turns it into a graph of child tasks (hermes kanban decompose --json). Drives an LLM, so it may run much longer than other calls — bounded by HKM_LLM_TIMEOUT_MS. Hermes errors (e.g. no auxiliary model configured) are passed through verbatim.",
    shape: { board: boardSchema, profil: profileSchema, id: idSchema }
  },
  {
    name: "kanban_request_changes",
    description:
      "Reviewer verdict on a card sitting in review: hermes returns the active review run to its implementer and records grund as the required changes (hermes kanban request-changes). grund is mandatory. If the card has no active review run, hermes' refusal line is returned unchanged.",
    shape: {
      board: boardSchema,
      profil: profileSchema,
      id: idSchema,
      grund: z.string().min(1).max(10000).describe("the concrete changes required before re-review; hermes records it")
    }
  },
  {
    name: "kanban_reopen_review",
    description:
      "Send a card sitting in 'review' back for changes without a verdict (hermes kanban reopen-review): it goes to ready, or stays in todo while an unfinished parent remains; the answer reads the card back and states the resulting status. Optional grund is recorded by hermes as a comment before reopening.",
    shape: { board: boardSchema, profil: profileSchema, id: idSchema, grund: grundSchema }
  },
  {
    name: "kanban_reclaim",
    description:
      "Release an active worker claim on a running task (hermes kanban reclaim). Warning: this interrupts the running worker — its claim is released and the card returns to ready. Optional grund is recorded by hermes on the reclaimed event; reclaiming a non-running card yields hermes' own note.",
    shape: { board: boardSchema, profil: profileSchema, id: idSchema, grund: grundSchema }
  },
  {
    name: "kanban_reassign",
    description:
      "Move a card to another profile (pass 'none' as zugewiesen_an to unassign). While the card runs under a live claim hermes requires vorher_reclaim=true — it adds --reclaim, which first releases the active claim and thereby interrupts the running worker; without it hermes refuses. Plain reassignment does not change the status.",
    shape: {
      board: boardSchema,
      profil: profileSchema,
      id: idSchema,
      zugewiesen_an: assigneeSchema,
      vorher_reclaim: z.boolean().optional()
        .describe("release an active claim before reassigning (required while the card runs; interrupts the worker)")
    }
  },
  {
    name: "kanban_archive",
    description:
      "Archive one or more cards (hermes kanban archive): they leave the board's active views but stay on the board, readable with kanban_list status='archived'. The optional weitere_ids archives several cards in one hermes call (repeated ids). Hermes' permanent-delete mode (--rm) is not exposed.",
    shape: { board: boardSchema, profil: profileSchema, id: idSchema, weitere_ids: weitereIdsSchema }
  },
  {
    name: "kanban_stats",
    description:
      "Board statistics of the profile's current board (hermes kanban stats --json): task counts per status, counts per assignee, and how long the oldest ready card has been waiting. Read-only.",
    shape: { board: boardSchema, profil: profileSchema }
  },
  {
    name: "kanban_runs",
    description:
      "Attempt history of one card (hermes kanban runs --json): one entry per run with profile, status/outcome, start and end times, summary and error. Read-only; hermes' optional state-type/state-name run filters are not exposed here.",
    shape: { board: boardSchema, profil: profileSchema, id: idSchema }
  },
  {
    name: "kanban_context",
    description:
      "The full context a dispatched worker sees for a card (hermes kanban context): title, body, parent results and comments. Hermes prints it as plain text — there is no JSON mode — so the answer passes through unchanged; expect it to be large.",
    shape: { board: boardSchema, profil: profileSchema, id: idSchema }
  },
  {
    name: "kanban_log",
    description:
      `Worker log of one card (hermes kanban log). The output is tail-capped twice: hermes' byte-based --tail gets the standard output budget so a long log keeps its real end, then only the last letzte_n lines are returned (default ${LOG_LINES_DEFAULT}, at most ${LOG_LINES_MAX}); when older lines were dropped the answer starts with a marker naming how many. A card that never spawned a worker returns hermes' '(no log …)' line as an error.`,
    shape: { board: boardSchema, profil: profileSchema, id: idSchema, letzte_n: z.number().int().min(1).max(LOG_LINES_MAX).optional() }
  },
  {
    name: "kanban_diagnostics",
    description:
      "Active diagnostics on the profile's current board (hermes kanban diagnostics --json): warnings, errors and critical issues the dispatcher detected, grouped per task; an empty list means nothing is flagged. Read-only — hermes' severity/task filters are not exposed, so every severity comes back.",
    shape: { board: boardSchema, profil: profileSchema }
  },
  {
    name: "kanban_assignees",
    description:
      "Hermes' view of who works on the board (hermes kanban assignees --json): the union of profiles Hermes knows and current assignees on this board, each with per-status task counts and an on_disk flag. Unlike profiles_list — a filesystem scan of the Hermes home without counts — this is what hermes itself sees, including assignees that have no profile directory.",
    shape: { board: boardSchema, profil: profileSchema }
  },
  {
    name: "kanban_boards",
    description:
      "List the kanban boards in the profile's Hermes home with per-status task counts and which one is current (hermes kanban boards list --json). Listing only — switching, creating, deleting or renaming boards is deliberately not exposed by this server; archived boards are hidden (hermes' --all is not used).",
    shape: { board: boardSchema, profil: profileSchema }
  },
  {
    name: "sessions_list",
    description:
      "List recent sessions of a profile from its read-only session store (id, source, start, last activity, first task line).",
    shape: { profil: profileSchema, limit: z.number().int().min(1).max(200).optional() }
  },
  {
    name: "session_read",
    description:
      "Read the last messages of one session (role, text, time). Default 5; each message truncated at 20000 characters.",
    shape: {
      profil: profileSchema,
      session_id: z.string().regex(SESSION_ID_RE),
      letzte_n: z.number().int().min(1).max(100).optional()
    }
  },
  {
    name: "profiles_list",
    description:
      "List the Hermes profiles that currently exist in the configured Hermes home (read-only, no hermes call). 'default' is the Hermes root itself.",
    shape: {}
  }
];

// A tools result carries either `data` or `text`; a content entry whose text is
// undefined or empty makes MCP clients reject the whole call (-32602), so this
// always emits exactly one text entry with non-empty text.
function toResult(result) {
  if (result.ok) {
    let text;
    if (result.data !== undefined) {
      text = typeof result.data === "string" ? result.data : JSON.stringify(result.data, null, 2);
    } else {
      text = String(result.text ?? "");
    }
    return { content: [{ type: "text", text: text.trim() ? text : "ok" }] };
  }
  return { isError: true, content: [{ type: "text", text: result.error }] };
}

export function createServer(cfg) {
  const server = new McpServer({ name: "hermes-agent-kanban-mcp", version: "0.2.0" });
  const tools = buildTools(cfg);
  for (const def of TOOL_DEFS) {
    server.registerTool(
      def.name,
      { description: def.description, inputSchema: def.shape },
      async (args) => {
        try {
          return toResult(await tools[def.name](args ?? {}));
        } catch (err) {
          if (err instanceof ValidationError) {
            return { isError: true, content: [{ type: "text", text: `invalid argument: ${err.message}` }] };
          }
          throw err;
        }
      }
    );
  }
  return server;
}

async function main() {
  let cfg;
  try {
    cfg = loadConfig(process.env);
  } catch (err) {
    console.error(`hermes-agent-kanban-mcp: ${err.message}`);
    process.exit(1);
  }
  const server = createServer(cfg);
  await server.connect(new StdioServerTransport());
  console.error(
    `hermes-agent-kanban-mcp: serving on stdio (profile given per call, hermes bin: ${cfg.hermesBin})`
  );
}

// Only start serving when run as the entry script: importing this module
// (the docs-consistency test does) must not grab stdio.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`hermes-agent-kanban-mcp: fatal: ${err?.stack ?? err}`);
    process.exit(1);
  });
}
