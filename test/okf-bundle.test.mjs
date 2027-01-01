// The bundle of a new Documentation Repo, read by the scripts of the OKF skills.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import { bundleFiles } from "../lib/workspace-config.ts";

const SKILLS = fileURLToPath(new URL("../core/skills", import.meta.url));
const VALIDATE = join(SKILLS, "okf-generate", "scripts", "validate.py");
const SCAN = join(SKILLS, "okf-consume", "scripts", "scan.py");

const hasYaml = spawnSync("python3", ["-c", "import yaml"]).status === 0;
// Locally optional; the CI installs PyYAML, so there a missing one fails.
// Bun 1.3.3 ignores the option { skip } of node:test, so the skip is test.skip.
const okfTest = hasYaml || process.env.CI ? test : test.skip;

let root;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agentic-factory-okf-"));
  for (const [path, content] of bundleFiles("team-docs")) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** The output of a skill script on one directory of the bundle; it has to end with 0. */
function run(script, area, ...options) {
  const result = spawnSync("python3", [script, join(root, area), ...options], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
}

okfTest("validate.py finds no error in the bundle of a new workspace", () => {
  for (const area of ["knowledge", "projects"]) {
    const output = run(VALIDATE, area);
    assert.match(output, / 0 errors, 1 warnings, /, "only W125 about the index.md of the area");
    assert.match(output, /W125/);
  }
});

okfTest("a note and a project from the templates are valid and found in their directories", () => {
  mkdirSync(join(root, "projects", "first"));
  copyFileSync(join(root, "templates", "note.md"), join(root, "knowledge", "notes", "first.md"));
  copyFileSync(join(root, "templates", "project.md"), join(root, "projects", "first", "project.md"));
  for (const [area, id, type] of [["knowledge", "notes/first", "note"], ["projects", "first/project", "project"]]) {
    assert.match(run(VALIDATE, area), / 0 errors, /);
    const { concepts } = JSON.parse(run(SCAN, area, "--json"));
    assert.deepEqual(concepts.map((concept) => [concept.id, concept.type]), [[id, type]]);
  }
});

test("the rules of the bundle point to the filter of okf-generate", () => {
  const name = /set by "([^"]+)" in the skill `okf-generate`/.exec(readFileSync(join(root, "templates", "README.md"), "utf8"))?.[1];
  assert.ok(name);
  assert.ok(readFileSync(join(SKILLS, "okf-generate", "SKILL.md"), "utf8").includes(`\n## ${name}\n`));
});
