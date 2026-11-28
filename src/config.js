// Startup configuration. There is no profile configuration at startup: the
// client names the profile in every tool call and its existence is checked
// per call against the Hermes home below.

import path from "node:path";
import os from "node:os";

export const DEFAULT_TIMEOUT_MS = 30000;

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
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (env.HKM_TIMEOUT_MS !== undefined && String(env.HKM_TIMEOUT_MS).trim() !== "") {
    const parsed = Number(env.HKM_TIMEOUT_MS);
    if (!Number.isInteger(parsed) || parsed < 100 || parsed > 600000) {
      throw new Error("HKM_TIMEOUT_MS must be an integer between 100 and 600000");
    }
    timeoutMs = parsed;
  }

  const explicitHome = env.HKM_HERMES_HOME && String(env.HKM_HERMES_HOME).trim()
    ? path.resolve(String(env.HKM_HERMES_HOME).trim())
    : null;

  return {
    hermesBin: (env.HKM_HERMES_BIN && String(env.HKM_HERMES_BIN).trim()) || "hermes",
    timeoutMs,
    // Only an explicitly configured home is ever forwarded to the hermes
    // child process; nothing else from this process's environment leaks.
    hermesHome: explicitHome,
    hermesRoot: resolveHermesRoot(env)
  };
}
