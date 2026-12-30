import { join } from "node:path";

import { entryExists, isObject, realOrSelf } from "../shared/files.ts";
import { git, gitAsync } from "../shared/git.ts";
import { STATE_DIR } from "../shared/state-dir.ts";

export const REMOTE_TIMEOUT_MS = 20000;

export type RemoteBranch =
  | { reachable: true; commit: string | null; reason?: undefined }
  | { reachable: false; reason: string; commit?: undefined };

/** True when path is the root of a working tree whose Git common dir is <mainPath>/.git. */
export function worktreeOf(path: string, mainPath: string) {
  if (!entryExists(path)) return false;
  const top = git(path, "rev-parse", "--show-toplevel");
  if (top.status !== 0 || realOrSelf(top.stdout) !== realOrSelf(path)) return false;
  const common = git(path, "rev-parse", "--path-format=absolute", "--git-common-dir");
  return common.status === 0 && realOrSelf(common.stdout) === realOrSelf(join(mainPath, ".git"));
}

export function currentBranch(path: string) {
  return git(path, "branch", "--show-current").stdout;
}

export function count(cwd: string, range: string) {
  const result = git(cwd, "rev-list", "--count", range);
  return result.status === 0 ? Number(result.stdout) : null;
}

export function hasCommit(cwd: string, commit: string) {
  return git(cwd, "cat-file", "-e", `${commit}^{commit}`).status === 0;
}

/**
 * The commit of refs/heads/<branch> on origin, read with `git ls-remote` (changes no
 * local state) without blocking the process. { reachable, commit } or { reachable: false, reason }.
 */
export async function lsRemote(cwd: string, branch: string): Promise<RemoteBranch> {
  if (git(cwd, "config", "--get", "remote.origin.url").status !== 0) return { reachable: false, reason: "no origin remote" };
  const result = await gitAsync(cwd, ["ls-remote", "--heads", "origin", `refs/heads/${branch}`], { timeout: REMOTE_TIMEOUT_MS });
  if (result.status !== 0) {
    return { reachable: false, reason: `origin not reachable: ${result.stderr.split("\n").at(-1) || `exit ${result.status}`}` };
  }
  const line = result.stdout.split("\n").find((entry) => entry.endsWith(`\trefs/heads/${branch}`));
  return { reachable: true, commit: line ? line.split("\t")[0] : null };
}

export const VERSION = /^(\d+)\.(\d+)\.(\d+)/;

/** -1, 0 or 1 by major.minor.patch; null when either version is not of that form. */
export function compareVersions(left: string | null | undefined, right: string | null | undefined) {
  const a = VERSION.exec(left ?? "");
  const b = VERSION.exec(right ?? "");
  if (!a || !b) return null;
  for (let index = 1; index <= 3; index += 1) {
    const difference = Number(a[index]) - Number(b[index]);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

/** toolkit_version of .agentic-factory/managed.json at a commit, else null. */
export function managedVersionAt(cwd: string, commit: string) {
  const shown = git(cwd, "show", `${commit}:${STATE_DIR}/managed.json`);
  if (shown.status !== 0) return null;
  try {
    const managed: unknown = JSON.parse(shown.stdout);
    const version = isObject(managed) ? managed.toolkit_version : undefined;
    return typeof version === "string" ? version : null;
  } catch {
    return null;
  }
}
