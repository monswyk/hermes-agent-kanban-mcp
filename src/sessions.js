// Read-only access to the Hermes session store (SQLite, opened mode=ro).
// The hermes CLI offers no machine-readable listing with the fields required
// here (`hermes sessions list` prints a truncated human table), so the store
// is read directly — strictly without any write access.

import path from "node:path";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { MSG_TEXT_MAX, assertInt } from "./validate.js";
import { truncate } from "./hermes.js";
import { profileHome } from "./profiles.js";

export const DEFAULT_LIST_LIMIT = 20;
export const MAX_LIST_LIMIT = 200;
export const DEFAULT_LAST_N = 5;
export const MAX_LAST_N = 100;

// Same resolution as the per-call profile check: "default" is the Hermes root
// itself (its store is <root>/state.db), named profiles live under profiles/.
export function storePath(cfg, profile) {
  return path.join(profileHome(cfg, profile), "state.db");
}

function columnsOf(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
}

export function openStoreRo(cfg, profile) {
  const file = storePath(cfg, profile);
  if (!fs.existsSync(file)) {
    throw new Error(`no session store found for profile '${profile}'`);
  }
  // readOnly: true -> SQLITE_OPEN_READONLY; the file is never modified.
  return new DatabaseSync(file, { readOnly: true });
}

function isoSeconds(value) {
  if (value === null || value === undefined) return null;
  const ms = Number(value) * 1000;
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function firstLine(text, cap = 200) {
  if (typeof text !== "string") return null;
  const line = text.split("\n").find((l) => l.trim().length > 0);
  if (!line) return null;
  const trimmed = line.trim();
  return trimmed.length > cap ? `${trimmed.slice(0, cap)}…` : trimmed;
}

export function listSessions(cfg, profile, limitRaw) {
  const limit = assertInt(limitRaw, 1, MAX_LIST_LIMIT, DEFAULT_LIST_LIMIT, "limit");
  const db = openStoreRo(cfg, profile);
  try {
    const sCols = columnsOf(db, "sessions");
    const mCols = columnsOf(db, "messages");
    const hiddenFilter = sCols.has("hidden") ? "WHERE s.hidden=0" : "";
    const summaryFilter = mCols.has("_compressed_summary")
      ? "AND m._compressed_summary=0"
      : "";
    const orderExpr = sCols.has("last_activity_at")
      ? "COALESCE(s.last_activity_at, s.started_at)"
      : "s.started_at";

    const rows = db
      .prepare(
        `SELECT s.id AS id, s.source AS source, s.started_at AS started_at,` +
          ` s.last_activity_at AS last_activity_at, s.message_count AS message_count,` +
          ` (SELECT m.content FROM messages m` +
          `   WHERE m.session_id = s.id AND m.role = 'user' AND m.content IS NOT NULL ${summaryFilter}` +
          `   ORDER BY m.id LIMIT 1) AS first_task` +
          ` FROM sessions s ${hiddenFilter}` +
          ` ORDER BY ${orderExpr} DESC LIMIT ?`
      )
      .all(limit);

    return rows.map((r) => ({
      id: r.id,
      source: r.source ?? null,
      started_at: isoSeconds(r.started_at),
      last_activity_at: sCols.has("last_activity_at")
        ? isoSeconds(r.last_activity_at)
        : null,
      first_task_line: firstLine(r.first_task),
      message_count: r.message_count ?? 0
    }));
  } finally {
    db.close();
  }
}

export function readSession(cfg, profile, sessionId, lastNRaw) {
  const lastN = assertInt(lastNRaw, 1, MAX_LAST_N, DEFAULT_LAST_N, "letzte_n");
  const db = openStoreRo(cfg, profile);
  try {
    const found = db.prepare("SELECT id FROM sessions WHERE id=?").get(sessionId);
    if (!found) {
      throw new Error(`session '${sessionId}' not found in store of profile '${profile}'`);
    }
    const rows = db
      .prepare(
        `SELECT role, content, timestamp FROM messages` +
          ` WHERE session_id=? ORDER BY id DESC LIMIT ?`
      )
      .all(sessionId, lastN);

    return {
      session_id: sessionId,
      messages: rows
        .reverse()
        .map((r) => ({
          role: r.role,
          text: truncate(r.content ?? "", MSG_TEXT_MAX),
          time: isoSeconds(r.timestamp)
        }))
    };
  } finally {
    db.close();
  }
}
