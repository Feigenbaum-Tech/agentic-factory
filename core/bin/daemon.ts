#!/usr/bin/env bun
// The factory as a process of its own: takes tickets that are marked as ready and brings their
// plans to a pull request. Its installed version is called agentic-factory; it is never installed
// into a project. `setup` writes the skills and scripts into one. Older versions install and start
// this file by its path, so it has to stay here.
//
// usage: bun core/bin/daemon.ts setup [folder] [options]
//        bun core/bin/daemon.ts install <version> | update [version] | add <folder> | status | start
//        bun core/bin/daemon.ts example <name> | check [--config <file>] | try <ticket> --config <file>
//        bun core/bin/daemon.ts run <slug> [--json] | implement <slug> [--phase <n>] [--json] | review <slug> [--json]
//        bun core/bin/daemon.ts maintain
// The command of the installation also calls `choose` before `start`: it prints the version to run.
// `choose` calls `self-test` of a newer version before it changes to that one.

import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { setupCommand } from "../../lib/setup/command.ts";
import { TOOLKIT_VERSION } from "../../lib/state/record.ts";
import { BY_HAND, maintainByHand, runByHand } from "./daemon/by-hand.ts";
import { checkDraft, checkWorkspace } from "./daemon/check.ts";
import { SELF_TEST_UNFIT, chooseVersion, interruptedFor, newestText } from "./daemon/choose.ts";
import { DaemonError, DaemonUsageError } from "./daemon/errors.ts";
import { refuseInSession, runsOf } from "./daemon/home.ts";
import { installFactory } from "./daemon/install.ts";
import { runningFactory, takeLock } from "./daemon/lock.ts";
import { runLoop } from "./daemon/loop.ts";
import { maintain } from "./daemon/maintain.ts";
import { readOpenRuns, writeOpenRuns } from "./daemon/open-runs.ts";
import type { OpenRun } from "./daemon/open-runs.ts";
import { portListens } from "./daemon/ports.ts";
import { addWorkspace, documentationRoot, openDraft, openWorkspace, registeredFolders } from "./daemon/registry.ts";
import { mayUpdate, updateSkills } from "./daemon/skills-update.ts";
import { findingText, readState, stateText, writeState } from "./daemon/state-file.ts";
import type { FactoryState } from "./daemon/state-file.ts";
import { exampleConfig, tryTicket } from "./daemon/try-config.ts";
import { updateFactory } from "./daemon/update.ts";
import { markRequest, readRequest, whenText } from "./daemon/update-request.ts";
import { endTrial, noteBegun, noteProblem, passTrial, readVersions } from "./daemon/versions.ts";
import { runTask } from "./factory/run-task.ts";
import { enter } from "./factory/shutdown.ts";
import { systemClock } from "./factory/time-limit.ts";
import { readTurn } from "./factory/turn.ts";
import { ScriptError, errorMessage } from "./shared/errors.ts";
import { nameOf } from "./tracker/tracker.ts";
import type { Finding } from "./tracker/tracker.ts";

/** choose and self-test are called by the installed command and by other versions, not by people. */
export const COMMANDS = ["setup", "install", "update", "add", "check", "example", "try", "status", "start", ...BY_HAND, "maintain", "choose", "self-test"];

const USAGE =
  "usage: agentic-factory setup [folder]     set up the skills in a project, or update them; its options: agentic-factory setup --help\n" +
  "       agentic-factory install <version>  change to this version, for example 2.1.0, also back to an older one\n" +
  "       agentic-factory update [version]   change to the newest version, or to this one, once the running tasks have ended\n" +
  "       agentic-factory add <folder>       work for the Documentation Repo in this folder\n" +
  "       agentic-factory check              what is in order and what is missing; changes nothing\n" +
  "       agentic-factory example <name>     an example of config.json for this ticket tool, github or jira\n" +
  "       agentic-factory check --config <file>  only this config, before it is in the Documentation Repo of this folder\n" +
  "       agentic-factory try <ticket> --config <file>  try its writing calls and every change of a run on an open ticket, which stays assigned to you, gets a comment and ends as merged; without a target for merged it ends as pr_ready or started, and you move it on\n" +
  "       agentic-factory status             what the factory works on and what keeps it from working\n" +
  "       agentic-factory start              implement tickets that are marked as ready, until Ctrl+C\n" +
  "       agentic-factory run <slug>         bring this task to its pull request, in the Documentation Repo of this folder\n" +
  "       agentic-factory implement <slug> [--phase <n>]  implement its open phases, or only this one\n" +
  "       agentic-factory review <slug>      review everything the task has changed\n" +
  "       agentic-factory maintain           take care of the pages below knowledge/ once, in the Documentation Repo of this folder\n" +
  "       run, implement and review take --json; start only one of them at a time\n";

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

async function update(version?: string) {
  refuseInSession(process.env, "update");
  await updateFactory(version, addedFolders().filter((folder) => existsSync(folder)), process.env, out);
}

/** Print the points of a check; whether all of them are right. */
function show(title: string, findings: Finding[]) {
  out(`${title}\n${findings.map(findingText).join("")}`);
  return findings.every((item) => item.ok);
}

/** Returns the exit code: 1 when something keeps the factory from working in a workspace, or with the config in this file. */
async function check(config?: string) {
  if (config !== undefined) {
    const root = documentationRoot(process.cwd());
    return show(root, await checkDraft(resolve(config), root, process.env)) ? 0 : 1;
  }
  let ready = true;
  for (const folder of addedFolders()) {
    const { findings } = await checkWorkspace(folder, process.env, new Date());
    ready = show(folder, findings) && ready;
  }
  return ready ? 0 : 1;
}

/** Returns the exit code: 1 when a call of the config does not do what it should. */
async function tryConfig(ticket: string, file: string) {
  refuseInSession(process.env, "try");
  const root = documentationRoot(process.cwd());
  const { config, tracker } = openDraft(resolve(file), root);
  const ref = ticket.replace(/^#/, "");
  if (runningFactory(process.env) && registeredFolders(process.env).includes(root)) {
    throw new DaemonError(`the factory runs for ${root} and would start ${nameOf({ ref })}; stop it during the trial: systemctl --user stop agentic-factory`);
  }
  return show(nameOf({ ref }), await tryTicket(tracker, config, ref)) ? 0 : 1;
}

async function status() {
  const running = runningFactory(process.env);
  const versions = readVersions(process.env); // null in a clone, without an installation
  const old = running && ![TOOLKIT_VERSION, versions?.trial?.version].includes(running.version);
  out(`agentic-factory ${TOOLKIT_VERSION}${old ? `, but ${running.version} still runs (PID ${running.pid})` : ""}\n`);
  let folders: string[] | null = null;
  try {
    folders = registeredFolders(process.env);
  } catch (error) {
    if (!(error instanceof DaemonError)) throw error;
    out(`${error.message}\n  -> repair it; until then no start works\n`);
  }
  if (versions) out(await newestText(process.env, versions, running, folders?.length !== 0));
  const request = readRequest(process.env);
  if (request) out(`update to ${request.version} ${whenText(process.env, versions && folders ? interruptedFor(process.env, versions.active, request, folders) : undefined)}\n`);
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
const onTrial = (work: () => void) => writing("how the trial of this version goes", work);
const forUpdate = (how: Parameters<typeof markRequest>[1]) => writing("how far this version is before the update", () => markRequest(process.env, how));
const keep = (runs: OpenRun[]) => writing("which runs are open", () => writeOpenRuns(process.env, runs));

/** Everything but the version goes to stderr, because the command reads stdout. */
async function choose() {
  out(`${await chooseVersion(process.env, (text) => { process.stderr.write(text); })}\n`);
}

/** Returns the exit code: whether this version can work with the settings of every workspace that is there. Starts nothing. */
function selfTest() {
  let code = 0;
  for (const folder of registeredFolders(process.env).filter((item) => existsSync(item))) {
    try {
      openWorkspace(folder);
    } catch (error) {
      if (!(error instanceof ScriptError)) throw error;
      process.stderr.write(`${folder}: ${error.message}\n`);
      code = SELF_TEST_UNFIT;
    }
  }
  return code;
}

/** systemd names the PID of the service to it; a shell inside a service only inherits the variable. */
const isService = () => process.env.SYSTEMD_EXEC_PID === String(process.pid);

async function start() {
  refuseInSession(process.env, "start");
  const folders = addedFolders();
  const release = takeLock(process.env);
  const stopped = new AbortController();
  // A signal ends this process only after leave(): the loop lets the run end and writes down what it knows.
  const stop = (signal: NodeJS.Signals) => {
    // At once: until everything has ended, systemd can lose its patience.
    onTrial(() => endTrial(process.env));
    forUpdate(null);
    stopped.abort(signal);
  };
  const leave = enter({ stop, kill: release });
  try {
    onTrial(() => noteBegun(process.env));
    forUpdate("begun");
    out(`factory: waiting for tickets of ${folders.join(", ")}\n`);
    const version = await runLoop(folders, {
      clock: systemClock, now: () => new Date(), stop: stopped.signal, out, save, keep, firstRound,
      requested: () => readRequest(process.env)?.version ?? null, openRuns: readOpenRuns(process.env), listens: portListens,
      runTask: (folder, slug, options, session, onStep) => runTask(folder, slug, { ...options, runs: runsOf(process.env, folder) }, { out, session, onStep }),
      maintain: (folder, options, session) => maintain(folder, process.env, { out, session, weekly: true }, options), host: hostname(), runsOf: (folder) => runsOf(process.env, folder),
      turn: (folder, slug) => readTurn(folder, slug, runsOf(process.env, folder)),
      check: (folder) => checkWorkspace(folder, process.env, new Date()),
      mayUpdate: () => mayUpdate(process.env), updateSkills: (folder) => updateSkills(folder, process.env, out),
    });
    if (version) {
      // The request can have come in the first round of a trial.
      onTrial(() => endTrial(process.env));
      forUpdate("tried");
      out(`factory: ends for the update to ${version}; ${isService() ? "systemd starts it again" : "start it again with: agentic-factory start"}\n`);
    }
  } catch (error) {
    onTrial(() => noteProblem(process.env, errorMessage(error)));
    forUpdate("tried"); // a task that makes this version fail must not hold up the next one
    throw error;
  } finally {
    release();
    leave();
  }
}

function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      options: { json: { type: "boolean", default: false }, phase: { type: "string" }, config: { type: "string" }, help: { type: "boolean", short: "h", default: false } },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    throw new DaemonUsageError(errorMessage(error));
  }
}

export async function main(argv = process.argv.slice(2)) {
  if (argv[0] === "setup") return setupCommand(argv.slice(1)); // it has options of its own
  try {
    const { values, positionals: [command, ...rest] } = parse(argv);
    if (values.help) {
      out(USAGE);
      return 0;
    }
    const byHand = BY_HAND.find((name) => name === command);
    const { json, config } = values;
    if (config !== undefined && command !== "check" && command !== "try") throw new DaemonUsageError("--config applies only to check and try");
    if (command === "try" && config === undefined) throw new DaemonUsageError("try requires --config with the file to try");
    if (json && !byHand) throw new DaemonUsageError("--json applies only to run, implement and review");
    if (values.phase !== undefined && command !== "implement") throw new DaemonUsageError("--phase applies only to implement");
    if (values.phase !== undefined && !/^[1-9]\d*$/.test(values.phase)) throw new DaemonUsageError("--phase requires a phase number");
    const phase = values.phase === undefined ? undefined : Number(values.phase);
    if (byHand && rest.length === 1) return await runByHand(byHand, rest[0], { phase, json }, process.cwd(), process.env);
    if (command === "install" && rest.length === 1) await installFactory(rest[0], process.env, out);
    else if (command === "update" && rest.length <= 1) await update(rest[0]);
    else if (command === "add" && rest.length === 1) add(rest[0]);
    else if (command === "check" && !rest.length) return await check(config);
    else if (command === "try" && rest.length === 1 && config !== undefined) return await tryConfig(rest[0], config);
    else if (command === "example" && rest.length === 1) out(exampleConfig(rest[0]));
    else if (command === "status" && !rest.length) await status();
    else if (command === "maintain" && !rest.length) return await maintainByHand(process.cwd(), process.env);
    else if (command === "choose" && !rest.length) await choose();
    else if (command === "self-test" && !rest.length) return selfTest();
    else if (command === "start" && !rest.length) await start();
    else throw new DaemonUsageError("a command is required: setup, install with a version, update, add with exactly one folder, example with a name, check, try with exactly one ticket, status, start, maintain, or run, implement or review with exactly one task slug");
    return 0;
  } catch (error) {
    if (!(error instanceof ScriptError)) throw error;
    process.stderr.write(`${error instanceof DaemonUsageError ? USAGE : ""}factory: ${error.message}\n`);
    return 2;
  }
}

if (import.meta.main) process.exitCode = await main();
