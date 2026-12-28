#!/usr/bin/env bun
// The factory as a process of its own: takes tickets that are marked as ready and brings their
// plans to a pull request. Its installed version is called agentic-factory; it is never installed
// into a project.
//
// usage: bun core/bin/daemon.ts install <version> | add <folder> | check | status | start
// The command of the installation also calls `choose` before `start`: it prints the version to run.

import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { TOOLKIT_VERSION } from "../../lib/state/record.ts";
import { checkWorkspace } from "./daemon/check.ts";
import { chooseVersion, newestText } from "./daemon/choose.ts";
import { DaemonError, DaemonUsageError } from "./daemon/errors.ts";
import { refuseInSession, runsOf } from "./daemon/home.ts";
import { installFactory } from "./daemon/install.ts";
import { runningFactory, takeLock } from "./daemon/lock.ts";
import { runLoop } from "./daemon/loop.ts";
import { readOpenRuns, writeOpenRuns } from "./daemon/open-runs.ts";
import type { OpenRun } from "./daemon/open-runs.ts";
import { addWorkspace, registeredFolders } from "./daemon/registry.ts";
import { findingText, readState, stateText, writeState } from "./daemon/state-file.ts";
import type { FactoryState } from "./daemon/state-file.ts";
import { passTrial, readVersions } from "./daemon/versions.ts";
import { runTask } from "./factory/run-task.ts";
import { enter } from "./factory/shutdown.ts";
import { systemClock } from "./factory/time-limit.ts";
import { ScriptError, errorMessage } from "./shared/errors.ts";

const USAGE =
  "usage: agentic-factory install <version>  change to this version, for example 2.1.0, also back to an older one\n" +
  "       agentic-factory add <folder>       work for the Documentation Repo in this folder\n" +
  "       agentic-factory check              what is in order and what is missing; changes nothing\n" +
  "       agentic-factory status             what the factory works on and what keeps it from working\n" +
  "       agentic-factory start              implement tickets that are marked as ready, until Ctrl+C\n";

const out = (text: string) => { process.stdout.write(text); };

function add(folder: string) {
  refuseInSession(process.env, "add");
  const { root, known } = addWorkspace(resolve(folder), process.env);
  out(`factory: ${root} ${known ? "was already added" : "added"}\n`);
}

function addedFolders() {
  const folders = registeredFolders(process.env);
  if (!folders.length) throw new DaemonError("no workspace yet; add one with: agentic-factory add <folder>");
  return folders;
}

/** Returns the exit code: 1 when something keeps the factory from working in a workspace. */
async function check() {
  let ready = true;
  for (const folder of addedFolders()) {
    const { findings } = await checkWorkspace(folder, process.env, new Date());
    out(`${folder}\n${findings.map(findingText).join("")}`);
    ready &&= findings.every((item) => item.ok);
  }
  return ready ? 0 : 1;
}

async function status() {
  const running = runningFactory(process.env);
  const versions = readVersions(process.env); // null in a clone, without an installation
  const old = running && ![TOOLKIT_VERSION, versions?.trial?.version].includes(running.version);
  out(`agentic-factory ${TOOLKIT_VERSION}${old ? `, but ${running.version} still runs (PID ${running.pid})` : ""}\n`);
  if (versions) out(await newestText(process.env, versions, running));
  const state = readState(process.env);
  out(state ? stateText(state, running !== null, new Date()) : "the factory has not run here yet\n");
}

/** A full disk must not end the factory. */
function writing(what: string, write: () => void) {
  try {
    write();
  } catch (error) {
    out(`factory: cannot write ${what}: ${errorMessage(error)}\n`);
  }
}
const save = (state: FactoryState) => writing("what status shows", () => writeState(process.env, state));
const firstRound = () => writing("that this version has passed its trial", () => passTrial(process.env));
const keep = (runs: OpenRun[]) => writing("which runs are open", () => writeOpenRuns(process.env, runs));

/** Everything but the version goes to stderr, because the command reads stdout. */
async function choose() {
  out(`${await chooseVersion(process.env, (text) => { process.stderr.write(text); })}\n`);
}

async function start() {
  refuseInSession(process.env, "start");
  const folders = addedFolders();
  const release = takeLock(process.env);
  const stopped = new AbortController();
  // A signal ends this process only after leave(): the loop lets the run end and writes down what it knows.
  const leave = enter({ stop: (signal) => stopped.abort(signal), kill: release });
  try {
    out(`factory: waiting for tickets of ${folders.join(", ")}\n`);
    await runLoop(folders, {
      clock: systemClock, now: () => new Date(), stop: stopped.signal, out, save, keep, firstRound, openRuns: readOpenRuns(process.env),
      runTask: (folder, slug, options) => runTask(folder, slug, { ...options, runs: runsOf(process.env, folder) }, { out }),
      check: (folder) => checkWorkspace(folder, process.env, new Date()),
    });
  } finally {
    release();
    leave();
  }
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
    else if (command === "install" && rest.length === 1) await installFactory(rest[0], process.env, out);
    else if (command === "add" && rest.length === 1) add(rest[0]);
    else if (command === "check" && !rest.length) return await check();
    else if (command === "status" && !rest.length) await status();
    else if (command === "choose" && !rest.length) await choose();
    else if (command === "start" && !rest.length) await start();
    else throw new DaemonUsageError("a command is required: install with a version, add with exactly one folder, check, status or start");
    return 0;
  } catch (error) {
    if (!(error instanceof ScriptError)) throw error;
    process.stderr.write(`${error instanceof DaemonUsageError ? USAGE : ""}factory: ${error.message}\n`);
    return 2;
  }
}

if (import.meta.main) process.exitCode = await main();
