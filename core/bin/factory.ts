#!/usr/bin/env bun
// Bring an approved plan forward without a person, installed by agentic-toolkit setup as
// .agentic-toolkit/bin/factory.ts with its modules in factory/, task/ and shared/. Node
// standard library only.
//
// usage: bun .agentic-toolkit/bin/factory.ts run <slug> [--json]

import { parseArgs } from "node:util";

import { runTask } from "./factory/run-task.ts";
import { taskExit, taskText } from "./factory/task-text.ts";
import { ScriptError, errorMessage } from "./shared/errors.ts";
import { TaskUsageError } from "./task/errors.ts";

const USAGE =
  "usage: factory.ts run <slug> [--json]\n" +
  "       Start only one run at a time by hand: two processes on the same clones can\n" +
  "       get in each other's way.\n";

/** Parse the command line; null asks for the help. */
function plan(argv: string[]) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { json: { type: "boolean", default: false }, help: { type: "boolean", short: "h", default: false } },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    throw new TaskUsageError(errorMessage(error));
  }
  const { values, positionals: [command, ...rest] } = parsed;
  if (values.help) return null;
  if (command !== "run") throw new TaskUsageError(command ? `unknown command: ${command}` : "a command is required");
  if (rest.length !== 1) throw new TaskUsageError("run requires exactly one task slug");
  return { slug: rest[0], json: values.json };
}

export async function main(argv = process.argv.slice(2), cwd = process.cwd()) {
  try {
    const planned = plan(argv);
    if (!planned) {
      process.stdout.write(USAGE);
      return 0;
    }
    const { slug, json } = planned;
    // With --json, stdout carries the result only and the report goes to stderr.
    const result = await runTask(cwd, slug, {}, { out: (text) => (json ? process.stderr : process.stdout).write(text) });
    process.stdout.write(json ? `${JSON.stringify(result)}\n` : taskText(slug, result));
    return taskExit(result);
  } catch (error) {
    if (error instanceof ScriptError) {
      process.stderr.write(`${error instanceof TaskUsageError ? USAGE : ""}factory: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

if (import.meta.main) process.exitCode = await main();
