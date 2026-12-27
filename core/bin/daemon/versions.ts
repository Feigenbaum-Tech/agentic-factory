// The versions of the factory on this computer: a folder for each, and versions.json with the
// one that the command starts.

import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { Env } from "../factory/command.ts";
import { errorMessage } from "../shared/errors.ts";
import { isObject } from "../shared/files.ts";
import { DaemonError } from "./errors.ts";
import { installFolder, writeJson } from "./home.ts";

/** previous: the one to go back to. commits: of every version that is kept. */
export type Versions = { active: string; previous: string | null; commits: Record<string, string> };

/** The version this code belongs to. */
export const factoryVersion = () => (JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }).version;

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

/**
 * Make the version the active one. This single replacement is the change; the command reads the
 * file at every start. Then only the active, the previous and the running version stay.
 */
export function activate(env: Env, version: string, commit: string, running: string | null): Versions {
  const before = readVersions(env);
  const previous = before && before.active !== version ? before.active : before?.previous ?? null;
  const keep = [version, previous, running];
  const commits = Object.fromEntries(Object.entries({ ...before?.commits, [version]: commit }).filter(([name]) => keep.includes(name)));
  const versions = { active: version, previous, commits };
  writeJson(versionsPath(env), versions);
  return versions;
}

/** Delete the folders of the versions that versions.json no longer names. */
export function removeOld(env: Env, { commits }: Versions) {
  for (const name of readdirSync(versionFolder(env, ""))) if (!(name in commits)) rmSync(versionFolder(env, name), { recursive: true, force: true });
}
