// The scripts in a project run without the factory: imports lead from the factory to them, never
// back. The files are read as text, so that types and import() count too.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(new URL("../core/bin", import.meta.url));
const CORE = ["knowledge", "shared", "task", "workspace", "worktree"];

/** The entry file and the modules of these scripts, as paths below core/bin. */
const filesOf = (names) => readdirSync(BIN, { recursive: true }).map((path) => path.split(sep).join("/"))
  .filter((path) => path.endsWith(".ts") && names.includes(path.split("/")[0].replace(/\.ts$/, "")));

/** Every import of the file that leads neither to these scripts nor to Node. */
function strayImports(file, names) {
  const found = readFileSync(join(BIN, file), "utf8").matchAll(/(?:\bfrom |\bimport |\bimport\(|\bURL\((?="\.))"([^"\n]+)"/g);
  return [...found].map(([, target]) => target).filter((target) => {
    if (target.startsWith("node:")) return false;
    const [top] = relative(BIN, join(BIN, dirname(file), target)).split(sep);
    return !target.startsWith(".") || !names.includes(top.replace(/\.ts$/, ""));
  }).map((target) => `${file}: ${target}`);
}

for (const [what, names, allowed] of [
  ["the scripts of a project import only each other", CORE, CORE],
  ["the factory imports the scripts of a project, but neither daemon nor tracker", ["factory"], [...CORE, "factory"]],
]) {
  test(what, () => {
    const files = filesOf(names);
    for (const name of names) assert.ok(files.some((file) => file.startsWith(`${name}/`)), name);
    assert.deepEqual(files.flatMap((file) => strayImports(file, allowed)), []);
  });
}
