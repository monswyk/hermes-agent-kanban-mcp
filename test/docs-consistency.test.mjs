// The README is the public contract; this test is the "small script" that
// keeps it honest: registered tools vs README sections, every schema
// parameter documented, and the stated tool count actually true.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
// Imported from the schema module, not from src/index.js: that module is the
// entry point and starts serving the moment it is imported.
import { TOOL_DEFS } from "../src/tool-defs.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readme = fs.readFileSync(path.join(repoRoot, "README.md"), "utf8");

const refStart = readme.indexOf("## Tool reference");
const refEnd = readme.indexOf("### Argument names");
assert.ok(refStart >= 0 && refEnd > refStart, "README must have a Tool reference ending in Argument names");
const reference = readme.slice(refStart, refEnd);

const sections = [...reference.matchAll(/^### (.+)$/gm)]
  .map((m, i, all) => ({
    name: m[1].trim(),
    body: reference.slice(m.index + m[0].length, i + 1 < all.length ? all[i + 1].index : reference.length)
  }));

test("every registered tool has exactly one README section and vice versa", () => {
  const names = TOOL_DEFS.map((d) => d.name);
  assert.equal(new Set(names).size, names.length, "duplicate tool names in TOOL_DEFS");
  assert.equal(new Set(sections.map((s) => s.name)).size, sections.length, "duplicate README sections");
  assert.deepEqual(sections.map((s) => s.name).sort(), names.slice().sort());
});

test("the stated tool count in the README matches the registered tools", () => {
  const spelledOut = { 28: "Twenty-eight" }; // extend when the count changes
  const spelled = spelledOut[TOOL_DEFS.length];
  assert.ok(spelled, `no README wording mapping for ${TOOL_DEFS.length} tools — add it here and in the README`);
  assert.match(readme, new RegExp(`${spelled} tools are exposed\\.`));
  for (const [n, word] of Object.entries(spelledOut)) {
    if (Number(n) !== TOOL_DEFS.length) assert.ok(!readme.includes(`${word} tools are exposed.`), `stale count ${word}`);
  }
});

test("every documented tool names its hermes command or store source", () => {
  for (const s of sections) {
    if (s.name.startsWith("kanban_")) {
      assert.match(s.body, /Hermes command/, `${s.name}: no hermes command line`);
    } else {
      assert.match(s.body, /store|Hermes home/i, `${s.name}: no store source stated`);
    }
  }
});

test("every schema parameter of every tool appears in its README section", () => {
  const byName = new Map(sections.map((s) => [s.name, s.body]));
  for (const def of TOOL_DEFS) {
    const body = byName.get(def.name);
    const inherited = /Same arguments as/.test(body);
    for (const key of Object.keys(def.shape)) {
      if (inherited && !["profile"].includes(key)) continue; // body defers to the sibling section
      assert.ok(body.includes(`\`${key}\``) || key === "profile", `${def.name}: parameter \`${key}\` undocumented`);
    }
    // The board rule is structural: kanban tools all carry it, store tools none.
    assert.equal("board" in def.shape, def.name.startsWith("kanban_"), `${def.name}: board/boardless rule`);
  }
});

test("version and registry name agree in every place that states them", () => {
  const read = (file) => fs.readFileSync(path.join(repoRoot, file), "utf8");
  const pkg = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  const server = JSON.parse(read("server.json"));
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  assert.equal(server.version, pkg.version);
  assert.equal(server.packages[0].version, pkg.version);
  assert.ok(read("src/index.js").includes(`version: "${pkg.version}"`), "src/index.js states another version");
  assert.equal(server.name, pkg.mcpName);
  assert.equal(server.packages[0].identifier, pkg.name);
  assert.ok(server.description.length <= 100, "the registry caps descriptions at 100 characters");
});
