// Alternative spellings of tool arguments, translated to the names the schemas
// publish. Two kinds arrive in practice:
//
//   1. The German argument names of 0.1.x and 0.2.x (`profil`, `titel`, …).
//      They are deprecated but keep working, so existing clients, prompts and
//      cached tool lists do not break.
//   2. camelCase rewrites: some MCP clients turn underscore names into
//      camelCase before sending (`session_id` -> `sessionId`).
//
// The published schemas carry the canonical names only, which keeps the tool
// list small. The SDK validates arguments against those schemas (and strips
// unknown keys) before a handler runs, so the translation has to happen on the
// incoming message — see acceptArgumentAliases.

import { TOOL_DEFS } from "./tool-defs.js";
import { ValidationError } from "./validate.js";

// Deprecated German name -> canonical name.
export const DEPRECATED_NAMES = {
  profil: "profile",
  titel: "title",
  beschreibung: "body",
  zugewiesen_an: "assignee",
  eltern: "parents",
  startstatus: "initial_status",
  grund: "reason",
  arbeitsbereich: "workspace",
  pfad: "path",
  prioritaet: "priority",
  max_laufzeit: "max_runtime",
  max_wiederholungen: "max_retries",
  modell: "model",
  anbieter: "provider",
  abschlussvertrag: "completion_contract",
  ziel: "goal",
  ziel_max_runden: "goal_max_turns",
  projekt: "project",
  mandant: "tenant",
  idempotenz_schluessel: "idempotency_key",
  eltern_id: "parent_id",
  kind_id: "child_id",
  ergebnis: "result",
  zusammenfassung: "summary",
  metadaten: "metadata",
  weitere_ids: "extra_ids",
  archiviert: "archived",
  sortierung: "sort",
  kompakt: "compact",
  letzte_n: "last_n",
  vorher_reclaim: "reclaim_first"
};

const SHAPES = new Map(TOOL_DEFS.map((def) => [def.name, def.shape]));

// Canonical name for one incoming key, or the key itself when this tool knows
// no such argument (zod then treats it like any other unknown key).
function canonicalName(shape, key) {
  if (Object.hasOwn(shape, key)) return key;
  const snake = key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  if (Object.hasOwn(shape, snake)) return snake;
  const renamed = Object.hasOwn(DEPRECATED_NAMES, snake) ? DEPRECATED_NAMES[snake] : undefined;
  return renamed !== undefined && Object.hasOwn(shape, renamed) ? renamed : key;
}

// Translate the arguments of one call. Several spellings of the same argument
// are fine while they agree; a disagreement is refused instead of guessed.
export function normalizeArguments(toolName, args) {
  const shape = SHAPES.get(toolName);
  if (!shape || args === null || typeof args !== "object" || Array.isArray(args)) return args;
  const seen = new Map(); // canonical name -> { key, value }
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined) continue;
    const name = canonicalName(shape, key);
    const earlier = seen.get(name);
    if (earlier && JSON.stringify(earlier.value) !== JSON.stringify(value)) {
      throw new ValidationError(`${earlier.key} and ${key} disagree; both mean ${name} — send one spelling only`);
    }
    if (!earlier) seen.set(name, { key, value });
  }
  return Object.fromEntries([...seen].map(([name, { value }]) => [name, value]));
}

// Put the translation in front of a connected transport's message handler. Call
// it right after `server.connect(transport)`: connect() installs the handler,
// and no input is read before the awaiting code continues.
export function acceptArgumentAliases(transport) {
  const deliver = transport.onmessage;
  transport.onmessage = (message, extra) => {
    if (message?.method !== "tools/call" || message.params?.arguments === undefined) {
      return deliver(message, extra);
    }
    let args;
    try {
      args = normalizeArguments(message.params.name, message.params.arguments);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      if (message.id === undefined) return undefined; // a notification gets no answer
      const result = { isError: true, content: [{ type: "text", text: `invalid argument: ${err.message}` }] };
      return transport
        .send({ jsonrpc: "2.0", id: message.id, result })
        .catch((sendErr) => transport.onerror?.(sendErr));
    }
    return deliver({ ...message, params: { ...message.params, arguments: args } }, extra);
  };
}
