#!/usr/bin/env bun
// The factory as a process of its own: takes tickets that are marked as ready and brings their
// plans to a pull request. It runs from the toolkit and is never installed into a project.
//
// usage: bun core/bin/daemon.ts add <folder> | start

import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { DaemonError, DaemonUsageError } from "./daemon/errors.ts";
import { runLoop } from "./daemon/loop.ts";
import { addWorkspace, openWorkspace, registeredFolders } from "./daemon/registry.ts";
import { runTask } from "./factory/run-task.ts";
import { systemClock } from "./factory/time-limit.ts";
import { ScriptError, errorMessage } from "./shared/errors.ts";

const USAGE =
  "usage: daemon.ts add <folder>   work for the Documentation Repo in this folder\n" +
  "       daemon.ts start          implement tickets that are marked as ready, until Ctrl+C\n";

const out = (text: string) => { process.stdout.write(text); };

function add(folder: string) {
  const { root, known } = addWorkspace(resolve(folder), process.env);
  out(`factory: ${root} ${known ? "was already added" : "added"}\n`);
}

async function start() {
  const workspaces = registeredFolders(process.env).map(openWorkspace);
  if (!workspaces.length) throw new DaemonError("no workspace yet; add one with: daemon.ts add <folder>");
  out(`factory: waiting for tickets of ${workspaces.map(({ folder }) => folder).join(", ")}\n`);
  await runLoop(workspaces, { clock: systemClock, out, runTask: (folder, slug, options) => runTask(folder, slug, options, { out }) });
}

function parse(argv: string[]) {
  try {
    return parseArgs({ args: argv, options: { help: { type: "boolean", short: "h", default: false } }, allowPositionals: true, strict: true });
  } catch (error) {
    throw new DaemonUsageError(errorMessage(error));
  }
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const { values, positionals: [command, ...rest] } = parse(argv);
    if (values.help) out(USAGE);
    else if (command === "add" && rest.length === 1) add(rest[0]);
    else if (command === "start" && !rest.length) await start();
    else throw new DaemonUsageError("a command is required: add with exactly one folder, or start");
    return 0;
  } catch (error) {
    if (!(error instanceof ScriptError)) throw error;
    process.stderr.write(`${error instanceof DaemonUsageError ? USAGE : ""}factory: ${error.message}\n`);
    return 2;
  }
}

if (import.meta.main) process.exitCode = await main();
