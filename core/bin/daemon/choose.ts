// Which version a start runs. The command asks the active version right before `start`; when that
// fails, the active one starts. A newer version is checked, starts on trial and becomes active
// after its first round (passTrial). One that fails leaves its reason in versions.json for
// `status`; whether the next start tries it again depends on the kind of failure.

import { existsSync } from "node:fs";

import type { Env } from "../factory/command.ts";
import { messageOf } from "../factory/git-queue.ts";
import type { Out } from "../shared/output.ts";
import type { ProgramResult } from "../shared/program.ts";
import { compareVersions } from "../task/check-git.ts";
import { skillsProblem } from "./contract.ts";
import { DaemonError } from "./errors.ts";
import { refuseInSession } from "./home.ts";
import { crashOf, provideVersion, runVersion } from "./install.ts";
import type { Unusable } from "./install.ts";
import { runningFactory } from "./lock.ts";
import { NEWEST_TIMEOUT_MS, newestVersion } from "./newest.ts";
import { registeredFolders } from "./registry.ts";
import { beginTrial, noteFailure, readVersions, versionFolder } from "./versions.ts";
import type { Versions } from "./versions.ts";

const STATUS_TIMEOUT_MS = 10_000;

/** The exit code of `self-test` when the settings of a workspace do not fit. Bun itself ends with 1 after a crash. */
export const SELF_TEST_UNFIT = 3;

type Failure = Unusable & { fix?: string };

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
async function prepare(env: Env, version: string, workspaces: string[]): Promise<{ commit: string } | (Failure & { commit?: string })> {
  const provided = await provideVersion(env, version);
  if ("problem" in provided) return provided;
  const folder = versionFolder(env, version);
  const unfit = skillsProblem(version, folder, workspaces);
  return { ...provided, ...(unfit ? { ...unfit, defective: false } : selfTestFailure(await runVersion(folder, "self-test"))) };
}

/** Returns the version to start. log gets everything a person should know. Throws ScriptError; then the active one is to start. */
export async function chooseVersion(env: Env, log: Out): Promise<string> {
  refuseInSession(env, "choose");
  const installed = readVersions(env);
  if (!installed) throw new DaemonError("no version is installed");
  const { active, trial } = installed;
  // `start` says itself that it cannot run; on trial that would look like a defect of the new version.
  if (runningFactory(env)) return active;
  if (trial) {
    const { version, since, problem = "it ended before its first round was complete; the reason is in: journalctl --user -u agentic-factory" } = trial;
    noteFailure(env, installed, { version, at: since, problem }, true);
    log(`factory: ${version} has failed its trial: ${problem}; ${active} starts\n`);
    return active;
  }
  const folders = registeredFolders(env);
  if (!folders.length) return active;
  const newest = await newestVersion(env, NEWEST_TIMEOUT_MS);
  if ("problem" in newest) {
    log(`factory: the newest version is unknown: ${newest.problem}\n`);
    return active;
  }
  const next = nextVersion(installed, newest.version);
  if (!next) return active;
  const prepared = await prepare(env, next, folders.filter((folder) => existsSync(folder)));
  // That takes a while; a person can have installed a version or started the factory meanwhile.
  const now = readVersions(env);
  if (now?.active !== active || !nextVersion(now, next) || runningFactory(env)) return now?.active ?? active;
  if ("problem" in prepared) {
    const { problem, fix, defective, commit } = prepared;
    noteFailure(env, now, { version: next, at: new Date().toISOString(), problem, ...(fix && { fix }) }, defective, commit);
    log(`factory: ${next} is not used: ${problem}; ${active} starts\n`);
    return active;
  }
  beginTrial(env, now, next, prepared.commit);
  log(`factory: ${next} starts on trial; ${active} stays the active version until the first round is complete\n`);
  return next;
}

/** Why the last attempt was given up, and what brings the next one. */
function attemptText(versions: Versions): string {
  const { version, at, problem, fix } = versions.last_attempt!;
  const next = nextVersion(versions, version)
    ? `${fix ? `${fix}; ` : ""}every start tries again`
    : "a newer version is tried by itself; try this one again with: agentic-factory update";
  return `${version}, not used: ${problem} (tried ${at})\n  -> ${next}\n`;
}

/** What `status` says about the newest version. added: whether there is a workspace, without which a start changes nothing. */
export function newestLine(versions: Versions, newest: { version: string } | { problem: string }, added: boolean): string {
  const { active, trial, last_attempt: last } = versions;
  if ("problem" in newest) return `newest: unknown: ${newest.problem}\n${last ? `last attempt: ${attemptText(versions)}` : ""}`;
  const { version } = newest;
  if (version === trial?.version || compareVersions(version, active) !== 1) return `newest: ${version}\n`;
  if (last?.version === version) return `newest: ${attemptText(versions)}`;
  if (!nextVersion(versions, version)) return `newest: ${version}, not used since ${active} was installed by hand\n  -> change to it with: agentic-factory update\n`;
  return `newest: ${version}; ${added ? "the next start changes to it" : "a start changes to it once a workspace is added"}\n`;
}

/** What `status` says about other versions; running: the version that runs now. Asks the repository. */
export async function newestText(env: Env, versions: Versions, running: { pid: number; version: string } | null): Promise<string> {
  const { trial } = versions;
  const line = newestLine(versions, await newestVersion(env, STATUS_TIMEOUT_MS), registeredFolders(env).length > 0);
  if (!trial) return line;
  return line + (running
    ? `${trial.version} is on trial since ${trial.since}${running.version === trial.version ? ` (PID ${running.pid})` : ""}\n`
    : `${trial.version} was started on trial at ${trial.since} and does not run${trial.problem ? `: ${trial.problem}` : ""}; the next start goes back to ${versions.active}\n`);
}
