import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig, DEFAULT_TIMEOUT_MS } from "../src/config.js";

test("refuses to start without HKM_PROFILES", () => {
  assert.throws(() => loadConfig({}), /HKM_PROFILES/);
  assert.throws(() => loadConfig({ HKM_PROFILES: "" }), /HKM_PROFILES/);
  assert.throws(() => loadConfig({ HKM_PROFILES: " , , " }), /HKM_PROFILES/);
});

test("parses comma-separated allow-list", () => {
  const cfg = loadConfig({ HKM_PROFILES: "alpha, beta ,gamma" });
  assert.deepEqual([...cfg.profiles], ["alpha", "beta", "gamma"]);
});

test("hermes binary defaults to 'hermes', overridable via HKM_HERMES_BIN", () => {
  assert.equal(loadConfig({ HKM_PROFILES: "a" }).hermesBin, "hermes");
  assert.equal(
    loadConfig({ HKM_PROFILES: "a", HKM_HERMES_BIN: "/tmp/stub-echo.mjs" }).hermesBin,
    "/tmp/stub-echo.mjs"
  );
});

test("timeout defaults to 30s, overridable and validated", () => {
  assert.equal(loadConfig({ HKM_PROFILES: "a" }).timeoutMs, DEFAULT_TIMEOUT_MS);
  assert.equal(DEFAULT_TIMEOUT_MS, 30000);
  assert.equal(loadConfig({ HKM_PROFILES: "a", HKM_TIMEOUT_MS: "500" }).timeoutMs, 500);
  assert.throws(() => loadConfig({ HKM_PROFILES: "a", HKM_TIMEOUT_MS: "nope" }), /HKM_TIMEOUT_MS/);
});

test("hermes root resolution", () => {
  assert.equal(loadConfig({ HKM_PROFILES: "a", HKM_HERMES_HOME: "/srv/homes" }).hermesRoot, "/srv/homes");
  // A profile's own HERMES_HOME like <root>/profiles/<name> resolves to <root>.
  assert.equal(
    loadConfig({ HKM_PROFILES: "a", HERMES_HOME: "/base/profiles/alpha" }).hermesRoot,
    "/base"
  );
  assert.equal(loadConfig({ HKM_PROFILES: "a", HERMES_HOME: "/plain/home" }).hermesRoot, "/plain/home");
});
