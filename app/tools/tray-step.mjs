// The script a Tray step runs is a generated block (build/tray/<block>.js, from lib/validation.js
// by gen-tray-prelude.mjs) followed by a hand-written step (tray/<block>-step.js). This composes
// it the one way it is deployed, and checks a deployed step against it character for character.
//
//   node tools/tray-step.mjs compose <block>[+<step file>]          the script, to stdout
//   node tools/tray-step.mjs verify <get_workflow.json> <step>=<block>[+<step file>] [...]
//
// The step file defaults to tray/<block>-step.js; where it is named otherwise, give it after a
// '+', e.g. script-5=FIN-P.field-boxes+FIN-P.shape-step.js (OPERATIONS.md lists the pairs).
//
// <get_workflow.json> is the saved output of get_workflow view=step (either the MCP shape
// { steps: [{ name, properties }] } or the REST shape { data: [...] }). Exits 1 on any mismatch.
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function compose(spec) {
  const [block, stepFile] = String(spec).split("+");
  const build = join(root, "build/tray", `${block}.js`);
  const step = join(root, "tray", stepFile || `${block}-step.js`);
  if (!existsSync(build)) throw new Error(`no generated block ${build}; run node tools/gen-tray-prelude.mjs`);
  if (!existsSync(step)) throw new Error(`no hand-written step ${step}`);
  return readFileSync(build, "utf8").replace(/\n+$/, "") + "\n\n" + readFileSync(step, "utf8");
}

const [cmd, ...args] = process.argv.slice(2);
const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (!isCli) {
  // imported by tools/drift.mjs
} else if (cmd === "compose" && args[0]) {
  process.stdout.write(compose(args[0]));
} else if (cmd === "verify" && args.length >= 2) {
  const saved = JSON.parse(readFileSync(args[0], "utf8"));
  const steps = saved.steps ?? saved.data ?? [];
  let bad = 0;
  for (const pair of args.slice(1)) {
    const [name, block] = pair.split("=");
    const live = steps.find((s) => s.name === name)?.properties?.script?.value;
    const ok = typeof live === "string" && live === compose(block);
    if (!ok) bad++;
    console.log(`${name} = ${block}: ${ok ? "matches" : live === undefined ? "step not in the saved output" : "DIFFERS"}`
      + (saved.versionId ? ` (version ${saved.versionId})` : ""));
  }
  process.exit(bad ? 1 : 0);
} else {
  console.error("usage: tray-step.mjs compose <block> | verify <get_workflow.json> <step>=<block> ...");
  process.exit(2);
}
