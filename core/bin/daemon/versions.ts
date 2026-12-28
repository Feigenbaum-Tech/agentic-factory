// The versions of the factory on this computer: a folder for each, and versions.json with the
// one that the command starts.

import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { TOOLKIT_VERSION } from "../../../lib/state/record.ts";
import type { Env } from "../factory/command.ts";
import { errorMessage } from "../shared/errors.ts";
import { isObject } from "../shared/files.ts";
import { compareVersions } from "../task/check-git.ts";
import { DaemonError } from "./errors.ts";
import { installFolder, writeJson } from "./home.ts";
import { highest } from "./newest.ts";

/** Why a version was not used, and what a person can do about it. */
export type Attempt = { version: string; at: string; problem: string; fix?: string };
/**
 * previous: the one to go back to. commits: of every version that is kept, also of the one on trial.
 * trial: a newer version that has started and not finished its first round yet; problem: what ended it.
 * skip: a start changes only to something newer than this; a failure never lowers it.
 * last_attempt: the last change that a start has given up.
 */
export type Versions = {
  active: string; previous: string | null; commits: Record<string, string>;
  trial?: { version: string; since: string; problem?: string }; skip?: string; last_attempt?: Attempt;
};

export const versionsPath = (env: Env) => join(installFolder(env), "versions.json");
export const versionFolder = (env: Env, version: string) => join(installFolder(env), "versions", version);

/** null: nothing is installed here. */
export function readVersions(env: Env): Versions | null {
  const path = versionsPath(env);
  if (!existsSync(path)) return null;
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new DaemonError(`cannot read ${path}: ${errorMessage(error)}`);
  }
  if (!isObject(value) || typeof value.active !== "string" || !isObject(value.commits)) throw new DaemonError(`${path} names no active version; delete it to install from scratch`);
  return value as Versions;
}

const only = (commits: Record<string, string>, keep: (string | null)[]) => Object.fromEntries(Object.entries(commits).filter(([name]) => keep.includes(name)));

/**
 * Make the version the active one. This single replacement is the change; the command reads the
 * file at every start. Then only the active, the previous and the running version stay, no
 * version is on trial any more, and skip counts only while it is newer than the active version.
 */
export function activate(env: Env, version: string, commit: string, running: string | null, skip?: string): Versions {
  const before = readVersions(env);
  const previous = before && before.active !== version ? before.active : before?.previous ?? null;
  const versions = {
    active: version, previous, commits: only({ ...before?.commits, [version]: commit }, [version, previous, running]),
    ...(compareVersions(skip, version) === 1 && { skip }),
  };
  writeJson(versionsPath(env), versions);
  return versions;
}

/** Note that this version starts now; the active one stays the active one. The last attempt stays only as the reason of skip. */
export function beginTrial(env: Env, { active, previous, commits, skip, last_attempt }: Versions, version: string, commit: string) {
  const trial = { version, since: new Date().toISOString() };
  writeJson(versionsPath(env), {
    active, previous, commits: only({ ...commits, [version]: commit }, [active, previous, version]), trial,
    ...(skip && { skip }), ...(skip && last_attempt?.version === skip && { last_attempt }),
  });
}

/** A signal ends the running version during its trial: that says nothing about it, so the next start tries it again. */
export function endTrial(env: Env) {
  const { trial, ...rest } = readVersions(env) ?? {};
  if (trial?.version === TOOLKIT_VERSION) writeJson(versionsPath(env), rest);
}

/** Leave the reason behind when the running version fails during its trial; the next start reads it. */
export function noteProblem(env: Env, problem: string) {
  const versions = readVersions(env);
  if (versions?.trial?.version === TOOLKIT_VERSION) writeJson(versionsPath(env), { ...versions, trial: { ...versions.trial, problem } });
}

/**
 * What versions.json holds after a change that failed. defective: only a newer version is tried by
 * itself then. commit: of the version if it is on the disk; it stays there for the next start unless it is defective.
 */
export function afterFailure({ active, previous, commits, skip }: Versions, attempt: Attempt, defective: boolean, commit?: string): Versions {
  const skipped = defective ? highest([attempt.version, ...(skip ? [skip] : [])]) : skip;
  return {
    active, previous, commits: { ...only(commits, [active, previous]), ...(commit && !defective && { [attempt.version]: commit }) },
    ...(skipped && { skip: skipped }), last_attempt: attempt,
  };
}

export function noteFailure(env: Env, ...failure: Parameters<typeof afterFailure>) {
  const versions = afterFailure(...failure);
  writeJson(versionsPath(env), versions);
  removeOld(env, versions);
}

/** Make the running version the active one if it is on trial. An installation meanwhile has ended the trial. */
export function passTrial(env: Env) {
  const versions = readVersions(env);
  if (versions?.trial?.version !== TOOLKIT_VERSION) return;
  removeOld(env, activate(env, TOOLKIT_VERSION, versions.commits[TOOLKIT_VERSION], null, versions.skip));
}

/** Delete the folders of the versions that versions.json no longer names. */
export function removeOld(env: Env, { commits }: Versions) {
  for (const name of readdirSync(versionFolder(env, ""))) if (!(name in commits)) rmSync(versionFolder(env, name), { recursive: true, force: true });
}
