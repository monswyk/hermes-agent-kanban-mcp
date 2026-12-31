#!/usr/bin/env node
// hermes-agent-kanban-mcp — MCP server (stdio) for Hermes kanban + sessions.
//
// This file IS the entry point: it starts serving unconditionally, through
// every launch path — a direct file path, or the symlink a bin directory holds
// (npm/npx/`npm link` always launch the declared `bin` that way). The tool
// schemas live in src/tool-defs.js so the docs test can read them without
// importing (and therefore starting) this module.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { loadConfig } from "./config.js";
import { buildTools } from "./tools.js";
import { ValidationError } from "./validate.js";
import { TOOL_DEFS } from "./tool-defs.js";
import { acceptArgumentAliases } from "./arg-aliases.js";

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
  const server = new McpServer({ name: "hermes-agent-kanban-mcp", version: "0.3.1" });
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
  const transport = new StdioServerTransport();
  await server.connect(transport);
  acceptArgumentAliases(transport);
  console.error(
    `hermes-agent-kanban-mcp: serving on stdio (profile given per call, hermes bin: ${cfg.hermesBin})`
  );
}

main().catch((err) => {
  console.error(`hermes-agent-kanban-mcp: fatal: ${err?.stack ?? err}`);
  process.exit(1);
});
