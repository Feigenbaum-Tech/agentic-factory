// Install a version of the factory into the home folder, or change to one that is there. Until
// versions.json is replaced nothing of the installed version is touched.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { Env } from "../factory/command.ts";
import { messageOf } from "../factory/git-queue.ts";
import { errorMessage } from "../shared/errors.ts";
import { git, gitAsync } from "../shared/git.ts";
import type { Out } from "../shared/output.ts";
import { runProgram } from "../shared/program.ts";
import { DaemonError, DaemonUsageError } from "./errors.ts";
import { hasRealHome, installFolder, refuseInSession } from "./home.ts";
import { runningFactory } from "./lock.ts";
import { source } from "./newest.ts";
import { restartService, writeService } from "./service.ts";
import { readState } from "./state-file.ts";
import { activate, removeOld, versionFolder } from "./versions.ts";

const LOAD_TIMEOUT_MS = 60_000;

/** A task that was interrupted, without a factory that runs, does not count: any version can go on with it. */
function refuseDuringRun(env: Env) {
  const running = runningFactory(env);
  const run = running && readState(env)?.runs[0];
  if (run) {
    throw new DaemonError(`the factory works on ${run.ticket}${run.slug ? ` (tasks/${run.slug})` : ""}; nothing is changed. ` +
      "Wait for its end, or interrupt it with: systemctl --user stop agentic-factory; the next start goes on with it");
  }
  return running?.version ?? null;
}

/** Whether the folder holds this version and it starts with this Bun. Returns the problem or null. */
async function problemOf(folder: string, version: string): Promise<string | null> {
  try {
    const found = (JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { version?: string }).version;
    if (found !== version) return `its package.json names version ${found}`;
    const { status, stdout, stderr } = await runProgram(process.execPath, [join(folder, "core", "bin", "daemon.ts"), "--help"], { cwd: folder, env: process.env, timeout: LOAD_TIMEOUT_MS });
    return status === 0 ? null : `it does not start: ${messageOf({ status, stdout, stderr })}`;
  } catch (error) {
    return errorMessage(error);
  }
}

/** Fetch the tag beside the versions and move it there as a whole, once it is checked. */
async function fetchVersion(env: Env, version: string) {
  const loading = join(installFolder(env), "loading");
  rmSync(loading, { recursive: true, force: true }); // of an installation that was interrupted
  mkdirSync(installFolder(env), { recursive: true });
  try {
    const cloned = await gitAsync(installFolder(env), ["-c", "advice.detachedHead=false", "clone", "--quiet", "--depth", "1", "--branch", `v${version}`, source(), loading]);
    if (cloned.status !== 0) throw new DaemonError(`cannot fetch v${version} from ${source()}: ${messageOf(cloned)}`);
    const problem = await problemOf(loading, version);
    if (problem) throw new DaemonError(`v${version} cannot be used: ${problem}`);
    mkdirSync(versionFolder(env, ""), { recursive: true });
    renameSync(loading, versionFolder(env, version));
  } finally {
    rmSync(loading, { recursive: true, force: true });
  }
}

/** Have the version in its folder, checked, and fetch it when it is not there. Returns its commit; throws DaemonError when it cannot be used. */
export async function provideVersion(env: Env, version: string): Promise<string> {
  const folder = versionFolder(env, version);
  if (existsSync(folder)) {
    const problem = await problemOf(folder, version);
    if (problem) throw new DaemonError(`${version} in ${folder} cannot be used: ${problem}; delete the folder to have it fetched again`);
  } else {
    await fetchVersion(env, version);
  }
  return git(folder, "rev-parse", "HEAD").stdout;
}

/** Throws DaemonError; then the version from before is still the active one, unless the message says otherwise. */
export async function installFactory(wanted: string, env: Env, out: Out): Promise<void> {
  const version = wanted.replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new DaemonUsageError(`not a version: ${wanted}`);
  refuseInSession(env, "install");
  refuseDuringRun(env);
  const commit = await provideVersion(env, version);
  // Fetching takes a while; a task can have begun meanwhile.
  const versions = activate(env, version, commit, refuseDuringRun(env));
  writeService(env);
  out(`factory: ${version} (commit ${commit.slice(0, 7)}) is installed${versions.previous ? `; back to the version before: agentic-factory install ${versions.previous}` : ""}\n`);
  if (hasRealHome(env)) for (const hint of await restartService()) out(`factory: ${hint}\n`);
  else out("factory: HOME is not your home folder, so no service is started\n");
  removeOld(env, versions);
}
