// `agentic-factory update`: check a version at once and leave a request for it behind. The change
// itself is up to the next start, so no task is cut short.

import { rmSync } from "node:fs";

import type { Env } from "../factory/command.ts";
import type { Out } from "../shared/output.ts";
import { compareVersions } from "../task/check-git.ts";
import { interruptedFor, prepareVersion } from "./choose.ts";
import { DaemonError } from "./errors.ts";
import { versionNumber } from "./install.ts";
import { runningFactory } from "./lock.ts";
import { NEWEST_TIMEOUT_MS, newestVersion } from "./newest.ts";
import { commandChooses } from "./service.ts";
import { readRequest, removeRequest, whenText, writeRequest } from "./update-request.ts";
import { dropTrial, readVersions, saysNothing, versionFolder } from "./versions.ts";

/** Older versions know neither a trial nor `choose`. */
const LEAST = "2.2.0";

async function newest(env: Env): Promise<string> {
  const found = await newestVersion(env, NEWEST_TIMEOUT_MS);
  if ("problem" in found) throw new DaemonError(`the newest version is unknown: ${found.problem}`);
  return found.version;
}

/** wanted: undefined for the newest version. Throws DaemonError when it cannot be used; then nothing is changed. */
export async function updateFactory(wanted: string | undefined, workspaces: string[], env: Env, out: Out): Promise<void> {
  const versions = readVersions(env);
  if (!versions) throw new DaemonError("no version is installed");
  const { active, trial } = versions;
  // Without `choose` nobody would answer the request, and the factory would end after every start.
  if (!commandChooses(env)) throw new DaemonError(`the command agentic-factory is of an older version and cannot update; write it again with: agentic-factory install ${active}`);
  const version = wanted === undefined ? await newest(env) : versionNumber(wanted);
  if (trial && runningFactory(env)?.version === trial.version) {
    if (version !== trial.version) throw new DaemonError(`${trial.version} is on trial until its first round is complete; try again after it`);
    out(`factory: ${version} runs on trial already; nothing to do\n`);
    return;
  }
  if (version === active || (wanted === undefined && compareVersions(version, active) === -1)) {
    // The next start would also answer the request of a trial that has ended before it had begun.
    const lost = trial?.request && saysNothing(trial) ? trial : undefined;
    const before = readRequest(env) ?? lost?.request;
    removeRequest(env);
    if (lost) dropTrial(env, lost.since);
    out(`factory: ${active} is the active version already; ${before ? `the update to ${before.version} is canceled${before.automatic ? " until the next start" : ""}` : "nothing to do"}\n`);
    return;
  }
  if (compareVersions(version, LEAST) === -1) throw new DaemonError(`update only knows versions from ${LEAST} on; use: agentic-factory install ${version}`);
  const prepared = await prepareVersion(env, version, workspaces);
  if ("problem" in prepared) {
    const { problem, fix, defective } = prepared;
    // Fetched again the next time. Only this one: a start can be checking another version right now.
    if (defective && !(version in versions.commits)) rmSync(versionFolder(env, version), { recursive: true, force: true });
    throw new DaemonError(`${version} is not used: ${problem}${fix ? `; ${fix}` : ""}; nothing is changed`);
  }
  const request = { version, at: new Date().toISOString() };
  writeRequest(env, request);
  out(`factory: ${version} follows ${whenText(env, interruptedFor(env, active, request))}\n`);
}
