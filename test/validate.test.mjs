import test from "node:test";
import assert from "node:assert/strict";
import {
  assertProfile,
  assertId,
  assertStatus,
  assertText,
  assertRequiredText,
  assertInt,
  SET_STATUSES,
  ValidationError
} from "../src/validate.js";

test("profile pattern accepts and rejects", () => {
  assert.equal(assertProfile("alpha"), "alpha");
  assert.equal(assertProfile("proj-x_2"), "proj-x_2");
  for (const bad of ["", "a b", "a.b", "../x", "ä", "x".repeat(65), null, 7]) {
    assert.throws(() => assertProfile(bad), ValidationError);
  }
});

test("id pattern accepts and rejects", () => {
  assert.equal(assertId("t_e1a20f13"), "t_e1a20f13");
  for (const bad of ["", "t 1", "t;rm", "t/../x", "x".repeat(65)]) {
    assert.throws(() => assertId(bad), ValidationError);
  }
});

test("set-status list is exactly the five fixed statuses", () => {
  assert.deepEqual(SET_STATUSES, ["todo", "ready", "review", "done", "blocked"]);
  for (const s of SET_STATUSES) assert.equal(assertStatus(s), s);
  for (const bad of ["archived", "running", "TRIAGE", "", "delete"]) {
    assert.throws(() => assertStatus(bad), ValidationError);
  }
});

test("text limits: title 200, body/comment 10000", () => {
  assert.equal(assertRequiredText("x".repeat(200), 200, "titel").length, 200);
  assert.throws(() => assertRequiredText("x".repeat(201), 200, "titel"), ValidationError);
  assert.throws(() => assertRequiredText("", 200, "titel"), ValidationError);
  assert.equal(assertText("y".repeat(10000), 10000, "text").length, 10000);
  assert.throws(() => assertText("y".repeat(10001), 10000, "text"), ValidationError);
  assert.equal(assertText(undefined, 10000, "text"), undefined);
});

test("integer bounds", () => {
  assert.equal(assertInt(undefined, 1, 100, 5, "n"), 5);
  assert.equal(assertInt(7, 1, 100, 5, "n"), 7);
  for (const bad of [0, -1, 101, 1.5, "7"]) {
    assert.throws(() => assertInt(bad, 1, 100, 5, "n"), ValidationError);
  }
});
