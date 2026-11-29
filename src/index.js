#!/usr/bin/env node
// hermes-agent-kanban-mcp — MCP server (stdio) for Hermes kanban + sessions.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { loadConfig } from "./config.js";
import { buildTools } from "./tools.js";
import { ValidationError, PROFILE_RE, ID_RE, SESSION_ID_RE, SET_STATUSES, LIST_STATUSES } from "./validate.js";

const profileSchema = z
  .string()
  .regex(PROFILE_RE)
  .describe("Hermes profile for this call; it must exist in the Hermes home (checked per call, 'default' is the root itself)");
const idSchema = z.string().regex(ID_RE);
// The assignee is only checked against the id pattern (as in tools.js): it names a
// worker/profile inside hermes, and hermes itself decides whether it can be assigned.
const assigneeSchema = z.string().regex(ID_RE).describe("assignee name (id pattern; hermes validates it)");

const TOOL_DEFS = [
  {
    name: "kanban_list",
    description: "List kanban cards of a Hermes profile, optionally filtered by status.",
    shape: {
      profil: profileSchema,
      status: z.enum(LIST_STATUSES).optional()
    }
  },
  {
    name: "kanban_get",
    description:
      "Show one card with its comments, parents/children links and events. Heartbeat events are omitted by default; the answer then carries their count in 'heartbeats_omitted'. Pass heartbeats=true for the complete event list.",
    shape: { profil: profileSchema, id: idSchema, heartbeats: z.boolean().optional() }
  },
  {
    name: "kanban_create",
    description: "Create a kanban card (title required; body, assignee and parents optional).",
    shape: {
      profil: profileSchema,
      titel: z.string().min(1).max(200),
      beschreibung: z.string().max(10000).optional(),
      zugewiesen_an: assigneeSchema.optional(),
      eltern: z.array(idSchema).optional()
    }
  },
  {
    name: "kanban_link",
    description: "Add a parent->child dependency between two cards.",
    shape: { profil: profileSchema, eltern_id: idSchema, kind_id: idSchema }
  },
  {
    name: "kanban_comment",
    description: "Append a comment to a card.",
    shape: { profil: profileSchema, id: idSchema, text: z.string().min(1).max(10000) }
  },
  {
    name: "kanban_set_status",
    description:
      "Move a card to another status. Mapping: ready=promote, review=request-review, done=complete, blocked=block. 'todo' is rejected (no hermes subcommand).",
    shape: { profil: profileSchema, id: idSchema, status: z.enum(SET_STATUSES) }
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

function toResult(result) {
  if (result.ok) {
    const text =
      typeof result.data === "string" ? result.data : JSON.stringify(result.data, null, 2);
    return { content: [{ type: "text", text }] };
  }
  return { isError: true, content: [{ type: "text", text: result.error }] };
}

export function createServer(cfg) {
  const server = new McpServer({ name: "hermes-agent-kanban-mcp", version: "0.1.0" });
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

main().catch((err) => {
  console.error(`hermes-agent-kanban-mcp: fatal: ${err?.stack ?? err}`);
  process.exit(1);
});
