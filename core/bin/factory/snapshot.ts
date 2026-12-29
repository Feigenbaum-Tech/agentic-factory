// The code the document sessions of a run read: one commit of every own repository, checked out
// without a branch beside the worktrees of the tasks. So neither what a person does in repos/ nor
// another run changes the code while a session reads it, and all documents of a run see the same.

import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { inQueue, messageOf } from "../shared/git-queue.ts";
import type { Clone } from "../shared/git-queue.ts";
import { gitAsync } from "../shared/git.ts";
import { TaskError } from "../task/errors.ts";
import type { OpenTask } from "../task/start.ts";
import type { TakenOver } from "./prepare.ts";

export type Snapshot = {
  /** Below the workspace root, as the prompt names it. */
  folder: string;
  /** Every repository is there, as an interrupted run has left it. */
  complete(): boolean;
  /** Fetch every repository and check out its default branch, in place of an older snapshot. Throws TaskError naming what cannot be fetched. */
  take(): Promise<void>;
  remove(): Promise<void>;
};

/** The registration goes too, also of a snapshot that is half checked out. */
async function removeOne(clone: Clone, path: string) {
  await rm(path, { recursive: true, force: true });
  await gitAsync(clone.path, ["worktree", "remove", "--force", "--force", path]);
}

const takeOne = (clone: Clone, path: string) => inQueue(clone.path, async (): Promise<string | null> => {
  const { name, branch, token } = clone;
  const origin = `refs/remotes/origin/${branch}`;
  const fetched = await gitAsync(clone.path, ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${branch}:${origin}`], { token });
  if (fetched.status !== 0) return `cannot fetch ${branch} of ${name}: ${messageOf(fetched)}`;
  await removeOne(clone, path);
  const added = await gitAsync(clone.path, ["worktree", "add", "--quiet", "--detach", path, origin]);
  return added.status === 0 ? null : `cannot check out ${branch} of ${name} in ${path}: ${messageOf(added)}`;
});

/** The snapshot of this task. Throws TaskError when a repository is not cloned or its account has no token. */
export async function snapshotOf({ context, slug }: OpenTask, cloneOf: TakenOver["cloneOf"]): Promise<Snapshot> {
  const folder = `worktrees/.read/${slug}`;
  const root = join(context.workspaceRoot, folder);
  const items: { clone: Clone; path: string }[] = [];
  for (const entry of context.repositories.filter(({ role, self }) => role === "own" && !self)) {
    items.push({ clone: await cloneOf(entry), path: join(root, entry.name) });
  }
  return {
    folder,
    complete: () => items.every(({ path }) => existsSync(path)),
    async take() {
      await mkdir(root, { recursive: true });
      const problems = (await Promise.all(items.map(({ clone, path }) => takeOne(clone, path)))).filter(Boolean);
      if (problems.length) throw new TaskError(problems.join("; "));
    },
    async remove() {
      await Promise.all(items.map(({ clone, path }) => inQueue(clone.path, () => removeOne(clone, path))));
      await rm(root, { recursive: true, force: true });
    },
  };
}
