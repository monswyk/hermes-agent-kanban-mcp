// The only place Hermes is invoked: child_process.execFile, never a shell.

import { execFile } from "node:child_process";
import { HERMES_OUT_MAX, assertId } from "./validate.js";

export function truncate(text, max) {
  if (typeof text !== "string") return "";
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n[truncated]`;
}

// Hermes error texts are returned unchanged, except lines that point at SSH
// or private-key material. Environment values are never included anywhere.
const KEY_PATH_RE = /(\.ssh\b|id_ed25519|identityfile|private key)/i;

export function sanitizeError(text) {
  return truncate(
    String(text ?? "")
      .split("\n")
      .map((line) => (KEY_PATH_RE.test(line) ? "[redacted]" : line))
      .join("\n"),
    HERMES_OUT_MAX
  ).trim();
}

// Env passed to hermes: PATH and HOME only, plus HERMES_HOME when (and only
// when) the operator explicitly configured HKM_HERMES_HOME — some installs
// need it to resolve `-p <profile>`. Nothing else is ever forwarded.
function childEnv(cfg) {
  const env = {};
  if (process.env.PATH !== undefined) env.PATH = process.env.PATH;
  if (process.env.HOME !== undefined) env.HOME = process.env.HOME;
  if (cfg.hermesHome) env.HERMES_HOME = cfg.hermesHome;
  return env;
}

/**
 * Run `hermes -p <profile> <args...>` without a shell.
 * opts.timeoutMs overrides cfg.timeoutMs for one call (used by the two
 * auxiliary-LLM subcommands specify/decompose); otherwise the default applies.
 * opts.outMax raises the stdout budget above HERMES_OUT_MAX for calls whose
 * whole answer must be parsed (kanban_list kompakt=true); stderr always keeps
 * the standard cap. Resolves to { ok, stdout, stderr, code, kind } — never rejects.
 */
export function runHermes(cfg, profile, args, opts = {}) {
  const argv = ["-p", profile, ...args];
  const timeoutMs = opts.timeoutMs ?? cfg.timeoutMs;
  const outMax = opts.outMax ?? HERMES_OUT_MAX;
  return new Promise((resolve) => {
    execFile(
      cfg.hermesBin,
      argv,
      {
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        env: childEnv(cfg),
        shell: false,
        encoding: "utf8"
      },
      (error, stdout, stderr) => {
        const out = truncate(stdout ?? "", outMax);
        const err = truncate(stderr ?? "", HERMES_OUT_MAX);
        if (!error) {
          resolve({ ok: true, stdout: out, stderr: err, code: 0 });
          return;
        }
        if (error.code === "ETIMEDOUT" || (error.killed && error.signal)) {
          resolve({
            ok: false,
            kind: "timeout",
            stdout: out,
            stderr: err,
            message: `hermes timed out after ${timeoutMs} ms`
          });
          return;
        }
        if (error.code === "ENOENT") {
          resolve({
            ok: false,
            kind: "spawn",
            stdout: out,
            stderr: err,
            message: `could not start hermes binary: ${cfg.hermesBin}`
          });
          return;
        }
        if (String(error.code ?? "").includes("MAXBUFFER")) {
          resolve({
            ok: false,
            kind: "too_large",
            stdout: out,
            stderr: err,
            message: "hermes output exceeded the buffer limit"
          });
          return;
        }
        resolve({
          ok: false,
          kind: "exit",
          code: error.code ?? null,
          stdout: out,
          stderr: sanitizeError(stderr || error.message)
        });
      }
    );
  });
}

// Shared helper: run a kanban subcommand and shape the result for tools.
// opts.timeoutMs overrides cfg.timeoutMs for this one call (specify/decompose).
// opts.board is the global board slug. `--board=<slug>` is an option of the
// `kanban` command itself (per `hermes kanban --help` it sits before the
// subcommand list in the usage line), so it is inserted directly after
// "kanban" — never after the subcommand. Without opts.board the argv is
// byte-for-byte what it was before: ["kanban", ...subArgs].
export async function kanbanCall(cfg, profile, subArgs, opts = {}) {
  const args = ["kanban"];
  if (opts.board !== undefined) args.push(`--board=${assertId(opts.board, "board")}`);
  args.push(...subArgs);
  return runHermes(cfg, profile, args, opts);
}
