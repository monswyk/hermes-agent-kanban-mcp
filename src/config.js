// Startup configuration. There is no profile configuration at startup: the
// client names the profile in every tool call and its existence is checked
// per call against the Hermes home below.

import path from "node:path";
import os from "node:os";

export const DEFAULT_TIMEOUT_MS = 30000;

// `hermes kanban specify`/`decompose` drive an auxiliary LLM inside hermes and
// can plausibly run far longer than the 30 s default. Only those two calls use
// this timeout; every other tool keeps HKM_TIMEOUT_MS / DEFAULT_TIMEOUT_MS.
export const DEFAULT_LLM_TIMEOUT_MS = 120000;

// Shared parsing for the *_TIMEOUT_MS variables: integer within 100..600000,
// anything else exits at startup naming the variable.
function readTimeoutMs(env, name, fallback) {
  if (env[name] === undefined || String(env[name]).trim() === "") return fallback;
  const parsed = Number(env[name]);
  if (!Number.isInteger(parsed) || parsed < 100 || parsed > 600000) {
    throw new Error(`${name} must be an integer between 100 and 600000`);
  }
  return parsed;
}

// Resolve the Hermes home root that holds `state.db` (profile "default", which
// IS this root) and `profiles/<name>/state.db` (named profiles).
function resolveHermesRoot(env) {
  const explicit = env.HKM_HERMES_HOME;
  if (explicit && String(explicit).trim()) return path.resolve(String(explicit).trim());

  const hh = env.HERMES_HOME;
  if (hh && String(hh).trim()) {
    const home = path.resolve(String(hh).trim());
    // A profile's own HERMES_HOME usually is <root>/profiles/<name>.
    if (path.basename(path.dirname(home)) === "profiles") {
      return path.dirname(path.dirname(home));
    }
    return home;
  }
  return path.join(os.homedir(), ".hermes");
}

export function loadConfig(env = process.env) {
  const timeoutMs = readTimeoutMs(env, "HKM_TIMEOUT_MS", DEFAULT_TIMEOUT_MS);
  const llmTimeoutMs = readTimeoutMs(env, "HKM_LLM_TIMEOUT_MS", DEFAULT_LLM_TIMEOUT_MS);

  const explicitHome = env.HKM_HERMES_HOME && String(env.HKM_HERMES_HOME).trim()
    ? path.resolve(String(env.HKM_HERMES_HOME).trim())
    : null;

  return {
    hermesBin: (env.HKM_HERMES_BIN && String(env.HKM_HERMES_BIN).trim()) || "hermes",
    timeoutMs,
    llmTimeoutMs,
    // Only an explicitly configured home is ever forwarded to the hermes
    // child process; nothing else from this process's environment leaks.
    hermesHome: explicitHome,
    hermesRoot: resolveHermesRoot(env)
  };
}
