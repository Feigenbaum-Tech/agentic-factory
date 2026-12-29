// Which version a start runs. The command asks the active version right before `start`; when that
// fails, the active one starts. A newer version is checked, starts on trial and becomes active
// after its first round (passTrial). A version that a person has requested with `update` goes
// before the newest one, also when it is older or was given up before. A task that was interrupted
// goes first: then the active version starts once more, with a request for the other one in
// update.json, and ends when it has gone on with what it can. A version that fails leaves its
// reason in versions.json for `status`; whether the next start tries it again depends on the kind
// of failure.

import { existsSync } from "node:fs";

import type { Env } from "../factory/command.ts";
import { messageOf } from "../factory/git-queue.ts";
import type { Out } from "../shared/output.ts";
import type { ProgramResult } from "../shared/program.ts";
import { compareVersions } from "../task/check-git.ts";
import { nameOf } from "../tracker/tracker.ts";
import { fits, skillsProblem } from "./contract.ts";
import { DaemonError } from "./errors.ts";
import { refuseInSession } from "./home.ts";
import { crashOf, provideVersion, runVersion, skipAfterInstall } from "./install.ts";
import type { Unusable } from "./install.ts";
import { runningFactory } from "./lock.ts";
import { NEWEST_TIMEOUT_MS, newestVersion } from "./newest.ts";
import { interruptedIn, readOpenRuns } from "./open-runs.ts";
import type { OpenRun } from "./open-runs.ts";
import { registeredFolders } from "./registry.ts";
import { readRequest, removeRequest, writeRequest } from "./update-request.ts";
import type { UpdateRequest } from "./update-request.ts";
import { beginTrial, dropTrial, noteFailure, readVersions, saysNothing, versionFolder } from "./versions.ts";
import type { Versions } from "./versions.ts";

const STATUS_TIMEOUT_MS = 10_000;

/** The exit code of `self-test` when the settings of a workspace do not fit. Bun itself ends with 1 after a crash. */
export const SELF_TEST_UNFIT = 3;

type Failure = Unusable & { fix?: string };
/** waits: update.json stays, because the version it names comes after an interrupted task. */
type Choice = { start: string; waits?: true };

/** The version the next start changes to, or null when it stays with the active one. */
export const nextVersion = ({ active, skip }: Versions, newest: string): string | null =>
  (compareVersions(newest, active) === 1 && (!skip || compareVersions(newest, skip) === 1) ? newest : null);

/** What the end of `self-test` says about a version, or null when it can be used. */
export function selfTestFailure(result: ProgramResult): Failure | null {
  if (result.status === 0) return null;
  if (result.status === SELF_TEST_UNFIT) return { problem: `it does not fit to the settings in ${messageOf(result)}`, fix: "repair them", defective: false };
  return { problem: `its self-test fails: ${crashOf(result)}`, defective: true };
}

/** Have the version on the disk and check whether it can work with these workspaces. */
export async function prepareVersion(env: Env, version: string, workspaces: string[]): Promise<{ commit: string } | (Failure & { commit?: string })> {
  const provided = await provideVersion(env, version);
  if ("problem" in provided) return provided;
  const folder = versionFolder(env, version);
  const unfit = skillsProblem(folder, workspaces);
  return { ...provided, ...(unfit ? { problem: unfit, defective: false } : selfTestFailure(await runVersion(folder, "self-test"))) };
}

/**
 * The interrupted run that goes before a change, if there is one: the active version must be able to go on
 * with it. Once that version has tried, none goes first any more. able: whether it fits to the skills there.
 */
export const goesFirst = (request: UpdateRequest | null, runs: OpenRun[], folders: string[], able: (folder: string) => boolean): OpenRun | undefined =>
  (request?.tried ? undefined : interruptedIn(runs, folders).find(({ folder }) => able(folder)));

/** folders: of the workspaces. */
export const interruptedFor = (env: Env, active: string, request: UpdateRequest | null, folders: string[]): OpenRun | undefined =>
  goesFirst(request, readOpenRuns(env), folders, (folder) => fits(versionFolder(env, active), folder));

/** Returns the version to start. log gets everything a person should know. Throws ScriptError; then the active one is to start. */
export async function chooseVersion(env: Env, log: Out): Promise<string> {
  refuseInSession(env, "choose");
  const installed = readVersions(env);
  if (!installed) throw new DaemonError("no version is installed");
  // `start` says itself that it cannot run; on trial that would look like a defect of the new version.
  if (runningFactory(env)) return installed.active;
  const request = readRequest(env);
  let choice: Choice | null = null;
  try {
    choice = await decide(env, installed, request, log);
    // One that says nothing about its version is still there.
    if (installed.trial && choice.start !== installed.trial.version && !runningFactory(env)) dropTrial(env, installed.trial.since);
    return choice.start;
  } finally {
    // Also after a failure: the factory would end for it again after every start. A newer request
    // stays, and so does this one for a factory that a person has started meanwhile.
    if (!choice?.waits && request && !runningFactory(env) && readRequest(env)?.at === request.at) removeRequest(env);
  }
}

async function decide(env: Env, before: Versions, inFile: UpdateRequest | null, log: Out): Promise<Choice> {
  const { active, trial } = before;
  // It stays in versions.json until this start has decided: its own start can still be about to take the lock.
  const lost = trial && saysNothing(trial) ? trial : null;
  const left = inFile ?? lost?.request ?? null;
  const stay: Choice = { start: active };
  /** Only a person can ask for a version that a start would not choose. */
  const wanted = left?.automatic ? null : left;
  if (trial && !lost) {
    const { version, since, begun = false } = trial;
    const problem = trial.problem ?? `it ended ${begun ? "before its first round was complete" : "twice before its first round had begun"}; the reason is in: journalctl --user -u agentic-factory`;
    noteFailure(env, before, { version, at: since, problem, ...(trial.request && !trial.request.automatic && { requested: true }) }, true);
    log(`factory: ${version} has failed its trial: ${problem}${wanted ? "" : `; ${active} starts`}\n`);
    if (!wanted) return stay;
  }
  const folders = registeredFolders(env);
  if (!folders.length) return stay;
  const installed = readVersions(env)!;
  const request = wanted?.version === active ? null : wanted;
  const newest = await newestVersion(env, NEWEST_TIMEOUT_MS);
  if (!request && "problem" in newest) log(`factory: the newest version is unknown: ${newest.problem}\n`);
  const known = "version" in newest ? newest.version : null;
  const next = request ? request.version : nextVersion(installed, known ?? left?.version ?? active);
  if (!next) return stay;
  const prepared = await prepareVersion(env, next, folders.filter((folder) => existsSync(folder)));
  // That takes a while; a person can have installed a version or started the factory meanwhile.
  const now = readVersions(env);
  const stillWanted = request ? (inFile ? readRequest(env) : now?.trial) : now && nextVersion(now, next);
  if (now?.active !== active || !stillWanted || runningFactory(env)) return { start: now?.active ?? active };
  if ("problem" in prepared) {
    const { problem, fix, defective, commit } = prepared;
    noteFailure(env, now, { version: next, at: new Date().toISOString(), problem, ...(fix && { fix }), ...(request && { requested: true }) }, defective, commit);
    log(`factory: ${next} is not used: ${problem}; ${active} starts\n`);
    return stay;
  }
  const interrupted = interruptedFor(env, active, left, folders);
  if (interrupted) {
    const present = readRequest(env); // that of a person counts, also one that came just now
    if (!present || present.automatic) writeRequest(env, wanted ?? { version: next, at: new Date().toISOString(), automatic: true });
    log(`factory: ${next} follows once ${nameOf(interrupted.ticket)}, which was interrupted, has ended or cannot go on; ${active} starts\n`);
    return { ...stay, waits: true };
  }
  // A signal during the trial brings it back: what the new version has begun by then is up to the new version.
  const answered = request ?? (left?.automatic ? { ...left, version: next } : null);
  const skip = request ? skipAfterInstall(next, now, known) : undefined;
  beginTrial(env, now, next, prepared.commit, { ...(lost?.version === next && { again: true }), ...(answered && { request: answered }), ...(skip && { skip }) });
  log(`factory: ${next} starts on trial; ${active} stays the active version until the first round is complete\n`);
  return { start: next };
}

/** Why the last attempt was given up, and what brings the next one. newest: null when it is unknown. */
function attemptText(versions: Versions, newest: string | null): string {
  const { version, at, problem, fix, requested } = versions.last_attempt!;
  // A start only tries the newest version, and what a person has asked for need not be that one.
  const again = nextVersion(versions, version) && (!requested || version === newest);
  const hint = fix ?? (again || requested ? null : "a newer version is tried by itself");
  const next = `${hint ? `${hint}; ` : ""}${again ? "every start tries again" : `try this one again with: agentic-factory update${requested ? ` ${version}` : ""}`}`;
  return `${version}, not used: ${problem} (tried ${at})\n  -> ${next}\n`;
}

/** What `status` says about the newest version. added: whether there is a workspace, without which a start changes nothing. */
export function newestLine(versions: Versions, newest: { version: string } | { problem: string }, added: boolean): string {
  const { active, trial, last_attempt: last } = versions;
  if ("problem" in newest) return `newest: unknown: ${newest.problem}\n${last ? `last attempt: ${attemptText(versions, null)}` : ""}`;
  const { version } = newest;
  // Any other attempt than that of the newest version is only of interest to the person who asked for it.
  if (last?.requested && last.version !== version) {
    const { last_attempt: _last, ...rest } = versions;
    return `${newestLine(rest, newest, added)}last attempt: ${attemptText(versions, version)}`;
  }
  if (version === trial?.version || compareVersions(version, active) !== 1) return `newest: ${version}\n`;
  if (last?.version === version) return `newest: ${attemptText(versions, version)}`;
  if (!nextVersion(versions, version)) return `newest: ${version}, not used: a start only changes to a version newer than ${versions.skip}\n  -> change to it with: agentic-factory update\n`;
  return `newest: ${version}; ${added ? "the next start changes to it" : "a start changes to it once a workspace is added"}\n`;
}

/** What `status` says about other versions; running: the version that runs now; added: see newestLine. Asks the repository. */
export async function newestText(env: Env, versions: Versions, running: { pid: number; version: string } | null, added: boolean): Promise<string> {
  const { trial } = versions;
  const line = newestLine(versions, await newestVersion(env, STATUS_TIMEOUT_MS), added);
  if (!trial) return line;
  return line + (running
    ? `${trial.version} is on trial since ${trial.since}${running.version === trial.version ? ` (PID ${running.pid})` : ""}\n`
    : `${trial.version} was started on trial at ${trial.since} and does not run${trial.problem ? `: ${trial.problem}` : ""}; the next start ${saysNothing(trial) ? "tries it again" : `goes back to ${versions.active}`}\n`);
}
