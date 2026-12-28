// The versions of the factory on this computer: a folder for each, and versions.json with the
// one that the command starts.

import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { TOOLKIT_VERSION } from "../../../lib/state/record.ts";
import type { Env } from "../factory/command.ts";
import { errorMessage } from "../shared/errors.ts";
import { isObject } from "../shared/files.ts";
import { DaemonError } from "./errors.ts";
import { installFolder, writeJson } from "./home.ts";

/**
 * previous: the one to go back to. commits: of every version that is kept, also of the one on trial.
 * trial: a newer version that has started and not finished its first round yet.
 */
export type Versions = { active: string; previous: string | null; commits: Record<string, string>; trial?: { version: string; since: string } };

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
 * file at every start. Then only the active, the previous and the running version stay, and no
 * version is on trial any more.
 */
export function activate(env: Env, version: string, commit: string, running: string | null): Versions {
  const before = readVersions(env);
  const previous = before && before.active !== version ? before.active : before?.previous ?? null;
  const versions = { active: version, previous, commits: only({ ...before?.commits, [version]: commit }, [version, previous, running]) };
  writeJson(versionsPath(env), versions);
  return versions;
}

/** Note that this version starts now; the active one stays the active one. */
export function beginTrial(env: Env, { active, previous, commits }: Versions, version: string, commit: string) {
  const trial = { version, since: new Date().toISOString() };
  writeJson(versionsPath(env), { active, previous, commits: only({ ...commits, [version]: commit }, [active, previous, version]), trial });
}

/** Make the running version the active one if it is on trial. An installation meanwhile has ended the trial. */
export function passTrial(env: Env) {
  const versions = readVersions(env);
  if (versions?.trial?.version !== TOOLKIT_VERSION) return;
  removeOld(env, activate(env, TOOLKIT_VERSION, versions.commits[TOOLKIT_VERSION], null));
}

/** Delete the folders of the versions that versions.json no longer names. */
export function removeOld(env: Env, { commits }: Versions) {
  for (const name of readdirSync(versionFolder(env, ""))) if (!(name in commits)) rmSync(versionFolder(env, name), { recursive: true, force: true });
}
