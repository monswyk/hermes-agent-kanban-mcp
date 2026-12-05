import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig, DEFAULT_TIMEOUT_MS, DEFAULT_LLM_TIMEOUT_MS } from "../src/config.js";

test("starts without any profile configuration", () => {
  const cfg = loadConfig({});
  assert.equal(cfg.hermesBin, "hermes");
  assert.equal(cfg.timeoutMs, DEFAULT_TIMEOUT_MS);
  // There is no allow-list field left to consult.
  assert.equal(cfg.profiles, undefined);
});

test("hermes binary defaults to 'hermes', overridable via HKM_HERMES_BIN", () => {
  assert.equal(loadConfig({}).hermesBin, "hermes");
  assert.equal(loadConfig({ HKM_HERMES_BIN: "/tmp/stub-echo.mjs" }).hermesBin, "/tmp/stub-echo.mjs");
});

test("timeout defaults to 30s, overridable and validated", () => {
  assert.equal(loadConfig({}).timeoutMs, DEFAULT_TIMEOUT_MS);
  assert.equal(DEFAULT_TIMEOUT_MS, 30000);
  assert.equal(loadConfig({ HKM_TIMEOUT_MS: "500" }).timeoutMs, 500);
  assert.throws(() => loadConfig({ HKM_TIMEOUT_MS: "nope" }), /HKM_TIMEOUT_MS/);
});

test("LLM timeout defaults to 120s, is independent and validated the same way", () => {
  assert.equal(loadConfig({}).llmTimeoutMs, DEFAULT_LLM_TIMEOUT_MS);
  assert.equal(DEFAULT_LLM_TIMEOUT_MS, 120000);
  // Setting one never moves the other: specify/decompose get their own budget.
  const both = loadConfig({ HKM_LLM_TIMEOUT_MS: "45000" });
  assert.equal(both.llmTimeoutMs, 45000);
  assert.equal(both.timeoutMs, DEFAULT_TIMEOUT_MS);
  const normal = loadConfig({ HKM_TIMEOUT_MS: "500" });
  assert.equal(normal.timeoutMs, 500);
  assert.equal(normal.llmTimeoutMs, DEFAULT_LLM_TIMEOUT_MS);
  // Same bounds and error style as HKM_TIMEOUT_MS; the empty value falls back.
  for (const bad of ["nope", "99", "600001", "1.5"]) {
    assert.throws(() => loadConfig({ HKM_LLM_TIMEOUT_MS: bad }), /HKM_LLM_TIMEOUT_MS/);
  }
  assert.equal(loadConfig({ HKM_LLM_TIMEOUT_MS: "" }).llmTimeoutMs, DEFAULT_LLM_TIMEOUT_MS);
});

test("hermes root resolution", () => {
  assert.equal(loadConfig({ HKM_HERMES_HOME: "/srv/homes" }).hermesRoot, "/srv/homes");
  // A profile's own HERMES_HOME like <root>/profiles/<name> resolves to <root>.
  assert.equal(loadConfig({ HERMES_HOME: "/base/profiles/alpha" }).hermesRoot, "/base");
  assert.equal(loadConfig({ HERMES_HOME: "/plain/home" }).hermesRoot, "/plain/home");
});
