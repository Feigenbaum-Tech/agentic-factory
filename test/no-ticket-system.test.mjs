// Skills and the code that reads and changes tickets know no ticket system: its commands and the
// names of its labels stand in the config, and as data in examples/.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const TOOLKIT = fileURLToPath(new URL("..", import.meta.url));
// describe-pr and the modules for pull requests speak to GitHub about pull requests, not about tickets.
const FORBIDDEN = /\bgh (issue|label)\b|\bacli\b|\btwg\b|\b(factory|step):[a-z]/;

for (const folder of ["core/skills", "core/bin/tracker", "core/bin/daemon"]) {
  test(`${folder} names no command and no label of a ticket system`, () => {
    const files = readdirSync(join(TOOLKIT, folder), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
    assert.ok(files.length);
    const found = files.flatMap((file) => readFileSync(file, "utf8").split("\n").flatMap((line, index) => (FORBIDDEN.test(line) ? [`${file}:${index + 1}: ${line}`] : [])));
    assert.deepEqual(found, []);
  });
}
