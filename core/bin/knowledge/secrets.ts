// Secrets in the new lines of a file, found by gitleaks. What it finds is never printed or
// returned, only the rule and the line.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { ScriptError } from "../shared/errors.ts";
import { isObject } from "../shared/files.ts";
import { gitAsync } from "../shared/git.ts";
import { messageOf } from "../shared/git-queue.ts";
import { runProgram } from "../shared/program.ts";

/** gitleaks ends with 1 for its own errors. */
const FOUND = 9;

/** The text with every line emptied that the base has already, so that the lines keep their numbers; without a base all of it. */
async function newLines(root: string, base: string | null, file: string) {
  const text = readFileSync(join(root, file), "utf8");
  if (base === null) return text;
  const diff = await gitAsync(root, ["diff", "--unified=0", "--text", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", base, "--", file]);
  if (diff.status !== 0) throw new ScriptError(`cannot see what is new in ${file}: ${messageOf(diff)}`);
  const lines = text.split("\n");
  const fresh = new Set<number>();
  for (const [, start, count = "1"] of diff.stdout.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) {
    for (let line = Number(start); line < Number(start) + Number(count); line += 1) fresh.add(line);
  }
  return lines.map((line, index) => (fresh.has(index + 1) ? line : "")).join("\n");
}

/** Where the new lines of this file hold a secret; base: null for a new file. */
export async function secretsIn(root: string, base: string | null, file: string): Promise<{ line: number; rule: string }[]> {
  const input = await newLines(root, base, file);
  if (!input.trim()) return [];
  const config = join(root, ".gitleaks.toml");
  const done = await runProgram("gitleaks", [
    "stdin", "--redact", "--no-banner", "--no-color", "--log-level", "error", "--exit-code", String(FOUND),
    "--report-format", "json", "--report-path", "-", ...(existsSync(config) ? ["--config", config] : []),
  ], { env: process.env, cwd: root, input });
  if (done.status === 0) return [];
  if (done.status !== FOUND) throw new ScriptError(`gitleaks cannot check ${file}: ${stripVTControlCharacters(messageOf({ ...done, stdout: "" }))}`);
  const report: unknown = JSON.parse(done.stdout);
  return (Array.isArray(report) ? report : []).filter(isObject).map(({ StartLine, RuleID }) => ({ line: Number(StartLine), rule: String(RuleID) }));
}
