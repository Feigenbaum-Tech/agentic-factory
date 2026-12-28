// Which versions of the factory there are: the tags of the repository of this package.

import { readFileSync } from "node:fs";

import type { Env } from "../factory/command.ts";
import { messageOf } from "../factory/git-queue.ts";
import { ScriptError } from "../shared/errors.ts";
import { gitAsync } from "../shared/git.ts";
import { compareVersions } from "../task/check-git.ts";
import { installFolder } from "./home.ts";

/** For a start or an installation, which go on without an answer. */
export const NEWEST_TIMEOUT_MS = 20_000;

/** The address of that repository. */
export const source = () => (JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { repository: { url: string } })
  .repository.url.replace(/^git\+/, "");

/** Whether the text has the form X.Y.Z; only then it can name a tag and a folder. */
export const isVersion = (text: string) => /^\d+\.\d+\.\d+$/.test(text);

/** undefined for an empty list. */
export const highest = (versions: string[]) => [...versions].sort((left, right) => compareVersions(left, right)!).at(-1);

/** The highest tag of the form vX.Y.Z, without the v, or why it is unknown. */
export async function newestVersion(env: Env, timeout: number): Promise<{ version: string } | { problem: string }> {
  let listed;
  try {
    listed = await gitAsync(installFolder(env), ["ls-remote", "--tags", "--refs", source()], { timeout });
  } catch (error) {
    if (!(error instanceof ScriptError)) throw error;
    return { problem: error.message }; // there is no git
  }
  if (listed.status !== 0) return { problem: messageOf(listed) };
  const versions = [...listed.stdout.matchAll(/\trefs\/tags\/v(\d+\.\d+\.\d+)$/gm)].map(([, version]) => version);
  const newest = highest(versions);
  return newest ? { version: newest } : { problem: `${source()} has no tag of a version` };
}
