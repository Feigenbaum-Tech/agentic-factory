// Which version a start runs. The command asks the active version right before `start`; when that
// fails, the active one starts. A newer version starts on trial and becomes active after its
// first round (passTrial).

import type { Env } from "../factory/command.ts";
import type { Out } from "../shared/output.ts";
import { compareVersions } from "../task/check-git.ts";
import { DaemonError } from "./errors.ts";
import { refuseInSession } from "./home.ts";
import { provideVersion } from "./install.ts";
import { runningFactory } from "./lock.ts";
import { newestVersion } from "./newest.ts";
import { registeredFolders } from "./registry.ts";
import { beginTrial, readVersions } from "./versions.ts";
import type { Versions } from "./versions.ts";

const START_TIMEOUT_MS = 20_000;
const STATUS_TIMEOUT_MS = 10_000;

/** The version the next start changes to, or null when it stays with the active one. */
export const nextVersion = ({ active }: Versions, newest: string): string | null => (compareVersions(newest, active) === 1 ? newest : null);

/** Returns the version to start. log gets everything a person should know. Throws ScriptError; then the active one is to start. */
export async function chooseVersion(env: Env, log: Out): Promise<string> {
  refuseInSession(env, "choose");
  const installed = readVersions(env);
  if (!installed) throw new DaemonError("no version is installed");
  const { active } = installed;
  // `start` says itself that it cannot run; on trial that would look like a defect of the new version.
  if (runningFactory(env) || !registeredFolders(env).length) return active;
  const newest = await newestVersion(env, START_TIMEOUT_MS);
  if ("problem" in newest) {
    log(`factory: the newest version is unknown: ${newest.problem}\n`);
    return active;
  }
  const next = nextVersion(installed, newest.version);
  if (!next) return active;
  const commit = await provideVersion(env, next);
  // Fetching takes a while; a person can have installed a version or started the factory meanwhile.
  const now = readVersions(env);
  if (now?.active !== active || runningFactory(env)) return now?.active ?? active;
  beginTrial(env, now, next, commit);
  log(`factory: ${next} starts on trial; ${active} stays the active version until the first round is complete\n`);
  return next;
}

/** What `status` says about newer versions; running: the version that runs now. Asks the repository. */
export async function newestText(env: Env, versions: Versions, running: { pid: number; version: string } | null): Promise<string> {
  const { trial } = versions;
  const newest = await newestVersion(env, STATUS_TIMEOUT_MS);
  const known = "version" in newest ? newest.version : `unknown: ${newest.problem}`;
  const changes = "version" in newest && newest.version !== trial?.version && nextVersion(versions, newest.version);
  return `newest: ${known}${changes ? "; the next start changes to it" : ""}\n` +
    (trial ? `${trial.version} is on trial since ${trial.since}${running?.version === trial.version ? ` (PID ${running.pid})` : ""}\n` : "");
}
