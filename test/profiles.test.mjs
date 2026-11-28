// The existence rule from card HKM 1/3, checked against real directories in a
// temporary Hermes home: <root>/profiles/<name> is a live profile when it exists,
// carries an identity marker and has no tombstone beside it. "default" is the root.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { listProfiles, profileExists, profileHome } from "../src/profiles.js";
import { PROFILE_RE } from "../src/validate.js";
import { makeHermesRoot, addProfile, addTombstone } from "./helpers.mjs";

function cfgAt(root) {
  return { hermesRoot: root };
}

test("named profile needs a directory with an identity marker", () => {
  const root = makeHermesRoot();
  assert.equal(profileExists(cfgAt(root), "alpha"), false, "no profiles dir at all");

  addProfile(root, "alpha", null);
  assert.equal(profileExists(cfgAt(root), "alpha"), false, "marker-less shell is not a profile");

  fs.writeFileSync(path.join(root, "profiles", "alpha", ".env"), "");
  assert.equal(profileExists(cfgAt(root), "alpha"), true, "an .env marker makes it live");
});

test("every hermes identity marker counts", () => {
  const root = makeHermesRoot();
  for (const marker of ["config.yaml", ".env", "SOUL.md", "profile.yaml", "auth.json", "state.db"]) {
    addProfile(root, `p_${marker.replace(/[^a-z]/g, "_")}`, marker);
    assert.equal(profileExists(cfgAt(root), `p_${marker.replace(/[^a-z]/g, "_")}`), true, `${marker} counts`);
  }
});

test("a delete tombstone beside the directory makes it unknown", () => {
  const root = makeHermesRoot();
  addProfile(root, "gone");
  assert.equal(profileExists(cfgAt(root), "gone"), true);
  addTombstone(root, "gone");
  assert.equal(profileExists(cfgAt(root), "gone"), false);
});

test("'default' is the Hermes root itself, not profiles/default", () => {
  const root = makeHermesRoot();
  assert.equal(profileHome(cfgAt(root), "default"), root);
  assert.equal(profileExists(cfgAt(root), "default"), true, "the existing root is the default profile");

  // A root that does not exist has no default profile either.
  assert.equal(profileExists(cfgAt(path.join(root, "absent")), "default"), false);

  // A stray empty profiles/default directory changes nothing: "default" stays the root.
  fs.mkdirSync(path.join(root, "profiles", "default"), { recursive: true });
  assert.equal(profileHome(cfgAt(root), "default"), root);
  assert.equal(profileExists(cfgAt(root), "default"), true);
  assert.equal(profileHome(cfgAt(root), "alpha"), path.join(root, "profiles", "alpha"));
});

test("existence is re-read on every call: a profile created later counts", () => {
  const root = makeHermesRoot();
  const cfg = cfgAt(root);
  assert.equal(profileExists(cfg, "late"), false);
  addProfile(root, "late");
  assert.equal(profileExists(cfg, "late"), true, "no restart needed for a new profile");
});

test("profiles_list reports default plus the live profiles, read-only", () => {
  const root = makeHermesRoot();
  addProfile(root, "beta");
  addProfile(root, "alpha");
  addProfile(root, "shell", null); // side-effect dir: never listed
  addProfile(root, "deleted");
  addTombstone(root, "deleted");

  assert.deepEqual(listProfiles(cfgAt(root), PROFILE_RE), ["default", "alpha", "beta"]);

  const before = fs.readdirSync(path.join(root, "profiles")).sort();
  listProfiles(cfgAt(root), PROFILE_RE);
  assert.deepEqual(fs.readdirSync(path.join(root, "profiles")).sort(), before, "listing changes nothing");
});

test("profiles_list copes with a home that has no profiles directory", () => {
  const root = makeHermesRoot();
  assert.deepEqual(listProfiles(cfgAt(root), PROFILE_RE), ["default"]);
  assert.deepEqual(listProfiles(cfgAt(path.join(root, "absent")), PROFILE_RE), []);
});
