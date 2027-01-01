// The code that a session only reads, for the documents of a run and for the care of the knowledge: one
// commit of every own repository, checked out without a branch beside the worktrees of the tasks. So neither what
// a person does in repos/ nor another run changes the code meanwhile, and all documents of a run see the same.

import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { ScriptError } from "../shared/errors.ts";
import { fetchDefault, inQueue, messageOf } from "../shared/git-queue.ts";
import type { Clone } from "../shared/git-queue.ts";
import { gitAsync } from "../shared/git.ts";
import { TaskError } from "../task/errors.ts";
import type { WorkspaceContext } from "../workspace/context.ts";
import type { TakenOver } from "./prepare.ts";

export type Snapshot = {
  /** Below the workspace root, as the prompt names it. */
  folder: string;
  /** Every repository is there, as an interrupted run has left it. */
  complete(): boolean;
  /** Fetch every repository and check out its default branch, in place of an older snapshot. Throws TaskError naming what cannot be fetched, unless it may be missing. */
  take(): Promise<void>;
  remove(): Promise<void>;
};

/** The registration goes too, also of a snapshot that is half checked out. */
async function removeOne(clone: Clone, path: string) {
  await rm(path, { recursive: true, force: true });
  await gitAsync(clone.path, ["worktree", "remove", "--force", "--force", path]);
}

export const removeWorktree = (clone: Clone, path: string) => inQueue(clone.path, () => removeOne(clone, path));

/** Check out the default branch as origin has it, without a branch, in place of what is there. Returns the problem or null. */
export const checkOut = (clone: Clone, path: string) => inQueue(clone.path, async (): Promise<string | null> => {
  const { name, branch } = clone;
  const unfetched = await fetchDefault(clone);
  if (unfetched) return unfetched.problem;
  await removeOne(clone, path);
  const added = await gitAsync(clone.path, ["worktree", "add", "--quiet", "--detach", path, `refs/remotes/origin/${branch}`]);
  return added.status === 0 ? null : `cannot check out ${branch} of ${name} in ${path}: ${messageOf(added)}`;
});

/**
 * The snapshot with this name, for a task its slug. Throws TaskError when a repository is not cloned or its account
 * has no token. missing: called for each repository that cannot be read; then the snapshot goes on without it.
 */
export async function snapshotOf(context: WorkspaceContext, name: string, cloneOf: TakenOver["cloneOf"], missing?: (name: string, problem: string) => void): Promise<Snapshot> {
  const folder = `worktrees/.read/${name}`;
  const root = join(context.workspaceRoot, folder);
  const items: { clone: Clone; path: string }[] = [];
  for (const entry of context.repositories.filter(({ role, self }) => role === "own" && !self)) {
    try {
      items.push({ clone: await cloneOf(entry), path: join(root, entry.name) });
    } catch (error) {
      if (!missing || !(error instanceof ScriptError)) throw error;
      missing(entry.name, error.message);
    }
  }
  return {
    folder,
    complete: () => items.every(({ path }) => existsSync(path)),
    async take() {
      await mkdir(root, { recursive: true });
      const problems = (await Promise.all(items.map(async ({ clone, path }) => {
        const problem = await checkOut(clone, path);
        return problem === null ? [] : [{ name: clone.name, problem }];
      }))).flat();
      if (problems.length && !missing) throw new TaskError(problems.map(({ problem }) => problem).join("; "));
      for (const { name, problem } of problems) missing!(name, problem);
    },
    async remove() {
      await Promise.all(items.map(({ clone, path }) => removeWorktree(clone, path)));
      await rm(root, { recursive: true, force: true });
    },
  };
}
