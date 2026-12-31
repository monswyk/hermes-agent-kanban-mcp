// Profile resolution and existence checks — strictly read-only.
//
// The rules mirror the installed Hermes code (hermes_cli/profiles.py,
// hermes_constants.py): `-p <name>` sets HERMES_HOME to <root>/profiles/<name>.
// Such a directory is a live profile when it (a) exists, (b) carries an identity
// marker file, and (c) has no delete tombstone beside it at
// <root>/profiles/.deleted/<name>. The profile "default" is not a directory under
// profiles/ — it IS the Hermes root itself, and its state.db sits at
// <root>/state.db. Kanban boards are deliberately shared across profiles in the
// root (<root>/kanban/boards, active board slug in <root>/kanban/current).

import fs from "node:fs";
import path from "node:path";

// The very markers Hermes uses to decide whether a directory under profiles/ is a
// profile at all; side-effect directories (cron, logs, caches) carry none of them.
export const IDENTITY_MARKERS = ["config.yaml", ".env", "SOUL.md", "profile.yaml", "auth.json", "state.db"];

// Where `hermes profile delete` leaves its tombstone: beside the profile dir.
export const DELETED_DIR = ".deleted";
export const DEFAULT_PROFILE = "default";

function isDirectory(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

// A marker counts as an identity claim when it is a regular file — or a symlink,
// even one pointing nowhere, exactly as in Hermes.
function markerPresent(candidate) {
  try {
    if (fs.statSync(candidate).isFile()) return true;
  } catch {
    /* not a readable file: maybe a dangling symlink */
  }
  try {
    return fs.lstatSync(candidate).isSymbolicLink();
  } catch {
    return false;
  }
}

function isTombstoned(root, name) {
  try {
    fs.lstatSync(path.join(root, "profiles", DELETED_DIR, name));
    return true;
  } catch {
    return false;
  }
}

// Home of a profile: "default" is the root itself, otherwise <root>/profiles/<name>.
export function profileHome(cfg, name) {
  return name === DEFAULT_PROFILE ? cfg.hermesRoot : path.join(cfg.hermesRoot, "profiles", name);
}

/**
 * Does this profile exist right now? Asked again on every tool call, so a profile
 * created after the server started works without restarting anything.
 */
export function profileExists(cfg, name) {
  const root = cfg.hermesRoot;
  if (name === DEFAULT_PROFILE) return isDirectory(root);

  const home = path.join(root, "profiles", name);
  if (!isDirectory(home)) return false;
  if (isTombstoned(root, name)) return false;
  return IDENTITY_MARKERS.some((marker) => markerPresent(path.join(home, marker)));
}

// Read-only listing of every profile that exists in the configured Hermes root.
// Names that would not pass the `profile` parameter's own pattern are skipped (they
// could never be used in a call), and so is a directory named "default" under
// profiles/, which Hermes does not serve.
export function listProfiles(cfg, nameRe) {
  const root = cfg.hermesRoot;
  const found = [];
  if (isDirectory(root)) found.push(DEFAULT_PROFILE);

  let entries = [];
  try {
    entries = fs.readdirSync(path.join(root, "profiles")).sort();
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    if (entry === DEFAULT_PROFILE || !nameRe.test(entry)) continue;
    if (profileExists(cfg, entry)) found.push(entry);
  }
  return found;
}
