// Install a version of the factory into the home folder, or change to one that is there. Until
// versions.json is replaced nothing of the installed version is touched.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { Env } from "../factory/command.ts";
import { messageOf } from "../factory/git-queue.ts";
import { startOf } from "../factory/processes.ts";
import { errorMessage } from "../shared/errors.ts";
import { git, gitAsync } from "../shared/git.ts";
import type { Out } from "../shared/output.ts";
import { runProgram } from "../shared/program.ts";
import type { ProgramResult } from "../shared/program.ts";
import { compareVersions } from "../task/check-git.ts";
import { DaemonError, DaemonUsageError } from "./errors.ts";
import { hasRealHome, installFolder, refuseInSession } from "./home.ts";
import { runningFactory } from "./lock.ts";
import { NEWEST_TIMEOUT_MS, highest, isVersion, newestVersion, source } from "./newest.ts";
import { restartService, writeService } from "./service.ts";
import { readState } from "./state-file.ts";
import { removeRequest } from "./update-request.ts";
import { activate, readVersions, removeOld, versionFolder } from "./versions.ts";
import type { Versions } from "./versions.ts";

const RUN_TIMEOUT_MS = 60_000;

/** Why a version cannot be used. defective: it would fail again; otherwise only this attempt failed. */
export type Unusable = { problem: string; defective: boolean };

/** A task that was interrupted, without a factory that runs, does not count: any version can go on with it. */
function refuseDuringRun(env: Env) {
  const running = runningFactory(env);
  const runs = running && readState(env)?.runs;
  if (runs?.length) {
    const what = runs.map(({ ticket, slug }) => `${ticket}${slug ? ` (tasks/${slug})` : ""}`).join(", ");
    throw new DaemonError(`the factory works on ${what}; nothing is changed. ` +
      "Wait for its end, or interrupt it with: systemctl --user stop agentic-factory; the next start goes on with it");
  }
  return running?.version ?? null;
}

/** Let the version in this folder do something that ends by itself. */
export const runVersion = (folder: string, argument: string) =>
  runProgram(process.execPath, [join(folder, "core", "bin", "daemon.ts"), argument], { cwd: folder, env: process.env, timeout: RUN_TIMEOUT_MS, name: argument });

/** The error with its place; Bun prints some lines of the source before it. */
export function crashOf(result: ProgramResult): string {
  const error = /^\w*error: .*(?:\n\s+at .*)?/im.exec(result.stderr)?.[0];
  return messageOf(error ? { ...result, stderr: error } : result);
}

/** Whether the folder holds this version and it starts with this Bun. Returns the problem or null. */
async function problemOf(folder: string, version: string): Promise<string | null> {
  try {
    const found = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { version?: string; engines?: { bun?: string } };
    if (found.version !== version) return `its package.json names version ${found.version}`;
    const least = /^>=(\d+\.\d+\.\d+)$/.exec(found.engines?.bun ?? "")?.[1];
    if (compareVersions(process.versions.bun, least) === -1) return `it needs Bun ${least} or newer, and this is ${process.versions.bun}`;
    const started = await runVersion(folder, "--help");
    return started.status === 0 ? null : `it does not start: ${crashOf(started)}`;
  } catch (error) {
    return errorMessage(error);
  }
}

/** Fetch the tag beside the versions and move it there as a whole, once it is checked. */
async function fetchVersion(env: Env, version: string): Promise<Unusable | null> {
  const folder = installFolder(env);
  // `update` can fetch while a start does, so each process has a folder of its own.
  const loading = join(folder, `loading-${process.pid}`);
  mkdirSync(folder, { recursive: true });
  // Of a process that was interrupted; 2.1.0 calls it `loading`, without a pid.
  for (const name of readdirSync(folder).filter((item) => /^loading(-\d+)?$/.test(item))) {
    const pid = Number(name.split("-")[1]);
    if (pid === process.pid || startOf(pid) === null) rmSync(join(folder, name), { recursive: true, force: true });
  }
  try {
    const cloned = await gitAsync(folder, ["-c", "advice.detachedHead=false", "clone", "--quiet", "--depth", "1", "--branch", `v${version}`, source(), loading]);
    if (cloned.status !== 0) return { problem: `cannot fetch v${version} from ${source()}: ${messageOf(cloned)}`, defective: false };
    const problem = await problemOf(loading, version);
    if (problem) return { problem, defective: true };
    mkdirSync(versionFolder(env, ""), { recursive: true });
    try {
      renameSync(loading, versionFolder(env, version));
    } catch (error) {
      if (!existsSync(versionFolder(env, version))) throw error; // else another process was faster
    }
    return null;
  } finally {
    rmSync(loading, { recursive: true, force: true });
  }
}

/** Have the version in its folder, checked, and fetch it when it is not there. Returns its commit. */
export async function provideVersion(env: Env, version: string): Promise<{ commit: string } | Unusable> {
  const folder = versionFolder(env, version);
  if (existsSync(folder)) {
    const problem = await problemOf(folder, version);
    if (problem) return { problem, defective: true };
  } else {
    const unusable = await fetchVersion(env, version);
    if (unusable) return unusable;
  }
  return { commit: git(folder, "rev-parse", "HEAD").stdout };
}

/**
 * Up to which version a start changes nothing after this installation: the newest one, so that it
 * stays with the older version a person has chosen. Without a network the highest one known here
 * counts. undefined: nothing newer is known.
 */
export function skipAfterInstall(version: string, before: Versions | null, newest: string | null): string | undefined {
  const known = newest ? [newest] : [before?.active, before?.trial?.version, before?.skip, before?.last_attempt?.version].filter((item) => item !== undefined);
  const skip = highest(known);
  return compareVersions(skip, version) === 1 ? skip : undefined;
}

/** The version in the form X.Y.Z that a person has named, also with a v before it. */
export function versionNumber(wanted: string): string {
  const version = wanted.replace(/^v/, "");
  if (!isVersion(version)) throw new DaemonUsageError(`not a version: ${wanted}`);
  return version;
}

/** Throws DaemonError; then the version from before is still the active one, unless the message says otherwise. */
export async function installFactory(wanted: string, env: Env, out: Out): Promise<void> {
  const version = versionNumber(wanted);
  refuseInSession(env, "install");
  refuseDuringRun(env);
  const provided = await provideVersion(env, version);
  if ("problem" in provided) {
    // What was fetched just now and cannot be used is gone already.
    const folder = versionFolder(env, version);
    throw new DaemonError(!provided.defective ? provided.problem
      : `v${version} cannot be used: ${provided.problem}${existsSync(folder) ? `; delete ${folder} to have it fetched again` : ""}`);
  }
  const { commit } = provided;
  const newest = await newestVersion(env, NEWEST_TIMEOUT_MS);
  // Fetching takes a while; a task can have begun meanwhile.
  const running = refuseDuringRun(env);
  const versions = activate(env, version, commit, running, skipAfterInstall(version, readVersions(env), "version" in newest ? newest.version : null));
  removeRequest(env); // the person has decided anew
  writeService(env);
  out(`factory: ${version} (commit ${commit.slice(0, 7)}) is installed${versions.previous ? `; back to the version before: agentic-factory install ${versions.previous}` : ""}\n`);
  if (versions.skip) out(`factory: a start only changes to a version newer than ${versions.skip}\n`);
  if (hasRealHome(env)) for (const hint of await restartService()) out(`factory: ${hint}\n`);
  else out("factory: HOME is not your home folder, so no service is started\n");
  removeOld(env, versions);
}
