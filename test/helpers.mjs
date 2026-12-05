// Shared test helpers: staged stub binaries and a fixture session store.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const here = path.dirname(fileURLToPath(import.meta.url));

// Copy the single stub source to mode-specific names and make them executable.
export function stageStubs() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hkm-stub-"));
  const src = path.join(here, "fixtures", "stub.mjs");
  for (const mode of ["echo", "big", "sleep", "fail", "sanitize", "empty", "kanban", "log", "listfull", "hugelist"]) {
    fs.copyFileSync(src, path.join(dir, `stub-${mode}.mjs`));
    fs.chmodSync(path.join(dir, `stub-${mode}.mjs`), 0o755);
  }
  return dir;
}

export function stubBin(dir, mode) {
  return path.join(dir, `stub-${mode}.mjs`);
}

// Build <root>/profiles/<profile>/state.db with the columns our queries use.
function createStoreIn(dir, rows) {
  const db = new DatabaseSync(path.join(dir, "state.db"));
  db.exec(
    `CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL,` +
      ` started_at REAL NOT NULL, last_activity_at REAL, message_count INTEGER DEFAULT 0,` +
      ` hidden INTEGER DEFAULT 0);` +
      `CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT,` +
      ` role TEXT, content TEXT, timestamp REAL, _compressed_summary INTEGER DEFAULT 0);`
  );
  const insS = db.prepare(
    "INSERT INTO sessions (id, source, started_at, last_activity_at, message_count, hidden) VALUES (?,?,?,?,?,?)"
  );
  for (const s of rows.sessions ?? []) {
    insS.run(s.id, s.source ?? "cli", s.started_at, s.last_activity_at ?? null, s.message_count ?? 0, s.hidden ?? 0);
  }
  const insM = db.prepare(
    "INSERT INTO messages (session_id, role, content, timestamp, _compressed_summary) VALUES (?,?,?,?,?)"
  );
  for (const m of rows.messages ?? []) {
    insM.run(m.session_id, m.role, m.content, m.timestamp ?? 1000, m._compressed_summary ?? 0);
  }
  db.close();
}

export function makeStore(profile = "alpha", rows = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hkm-store-"));
  const dir = path.join(root, "profiles", profile);
  fs.mkdirSync(dir, { recursive: true });
  createStoreIn(dir, rows);
  return root;
}

// The store of profile "default" sits in the Hermes root itself (<root>/state.db).
export function makeRootStore(rows = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hkm-root-store-"));
  createStoreIn(root, rows);
  return root;
}

// A bare Hermes home root: no profiles yet.
export function makeHermesRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "hkm-home-"));
}

// Create <root>/profiles/<name> carrying one identity marker, so it counts as a
// live profile exactly like in hermes. Pass marker=null for a marker-less shell.
export function addProfile(root, name, marker = "config.yaml") {
  const dir = path.join(root, "profiles", name);
  fs.mkdirSync(dir, { recursive: true });
  if (marker) fs.writeFileSync(path.join(dir, marker), "# hkm test marker\n");
  return dir;
}

// The tombstone `hermes profile delete` leaves beside a removed profile.
export function addTombstone(root, name) {
  const file = path.join(root, "profiles", ".deleted", name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "deleted\n");
  return file;
}

export function touchCanary() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hkm-canary-")), "canary.txt");
  fs.writeFileSync(file, "keep me");
  return file;
}
