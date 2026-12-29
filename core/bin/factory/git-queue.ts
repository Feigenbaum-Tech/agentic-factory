// What a run asks and changes at the branches of its clones: the work of a task branch, where it
// stands beside origin, and its conflicts. Everything goes through the queue of the clone.

import { entryExists } from "../shared/files.ts";
import { commitOf, inQueue, messageOf, push, run } from "../shared/git-queue.ts";
import type { Clone } from "../shared/git-queue.ts";
import { worktreeList } from "../shared/git.ts";

const contains = async (clone: Clone, ref: string, commit: string) =>
  (await run(clone, "merge-base", "--is-ancestor", commit, ref)).status === 0;

/** Does this ref have commits that the default branch on origin, as last fetched, lacks? */
export const hasWork = (clone: Clone, ref: string): Promise<boolean> => inQueue(clone.path, async () => {
  const head = await commitOf(clone, ref);
  return head !== null && !await contains(clone, `refs/remotes/origin/${clone.branch}`, head);
});

/** The last commit that changed this path, or null. */
export async function lastCommit(clone: Clone, path: string): Promise<string | null> {
  const found = await run(clone, "log", "-1", "--format=%H", "--", path);
  return found.status === 0 && found.stdout ? found.stdout : null;
}

/** Fetch a commit that is not here; GitHub keeps it when its branch is deleted. Returns the problem or null. */
async function fetchCommit(clone: Clone, commit: string): Promise<string | null> {
  if (await commitOf(clone, commit)) return null;
  const fetched = await run(clone, "fetch", "--quiet", "--no-tags", "origin", commit);
  return fetched.status === 0 ? null : `cannot fetch commit ${commit.slice(0, 7)} of ${clone.name}: ${messageOf(fetched)}`;
}

/** The committed versions of a file, newest first, without the white space around the text. */
export const versionsOf = (clone: Clone, path: string): Promise<string[]> => inQueue(clone.path, async () => {
  const commits = (await run(clone, "log", "--format=%H", "--", path)).stdout.split("\n").filter(Boolean);
  const texts: string[] = [];
  for (const commit of commits) {
    const shown = await run(clone, "show", `${commit}:${path}`);
    // It fails for the commit that deleted the file.
    if (shown.status === 0) texts.push(shown.stdout.replace(/\r\n/g, "\n"));
  }
  return texts;
});

/** Does the default branch on origin, as last fetched, keep files in Git LFS? */
export const usesLfs = (clone: Clone): Promise<boolean> => inQueue(clone.path, async () =>
  (await run(clone, "grep", "--quiet", "filter=lfs", `refs/remotes/origin/${clone.branch}`, "--", ":(glob)**/.gitattributes")).status === 0);

/**
 * Push a task branch if it has commits that origin lacks. `before` runs only then, right before
 * the push, and its problem prevents the push. It can also name the commit that was merged: a
 * branch without later commits is finished and stays deleted. Returns the problem or null.
 */
export function pushBranch(clone: Clone, branch: string, before?: () => Promise<string | { merged: string } | null>): Promise<string | null> {
  return inQueue(clone.path, async () => {
    const head = await commitOf(clone, `refs/heads/${branch}`);
    if (!head) return `${clone.name} has no branch ${branch}`;
    const pushed = await commitOf(clone, `refs/remotes/origin/${branch}`);
    // A branch without work of its own is not published.
    if (pushed === head || (!pushed && await contains(clone, `refs/remotes/origin/${clone.branch}`, head))) return null;
    const found = await before?.() ?? null;
    if (typeof found === "string") return found;
    if (found) {
      const problem = await fetchCommit(clone, found.merged);
      if (problem) return problem;
      if (await contains(clone, found.merged, head)) return null;
    }
    return push(clone, branch);
  });
}

/** The commits of the range, newest first, as "<hash> <subject>". */
async function commitsIn(clone: Clone, range: string) {
  const lines = (await run(clone, "log", "--format=%h %s", range)).stdout.split("\n");
  return lines.length > 5 ? `${lines.slice(0, 5).join(", ")} and ${lines.length - 5} more` : lines.join(", ");
}

/** The commit of this ref, or null without one. */
export const headOf = (clone: Clone, ref: string) => inQueue(clone.path, () => commitOf(clone, ref));

/**
 * The commits of this ref that this commit lacks, as text; "" when it has them all.
 * The commit is fetched if it is not here.
 */
export function commitsBeyond(clone: Clone, ref: string, commit: string): Promise<{ commits: string } | { problem: string }> {
  return inQueue(clone.path, async () => {
    const problem = await fetchCommit(clone, commit);
    if (problem) return { problem };
    return { commits: await contains(clone, commit, (await commitOf(clone, ref))!) ? "" : await commitsIn(clone, `${commit}..${ref}`) || "unknown" };
  });
}

/** The files in which the task branch conflicts with the newest default branch; none when Git finds no conflict. */
export function conflictFiles(clone: Clone, branch: string): Promise<string[]> {
  return inQueue(clone.path, async () => {
    const base = `refs/remotes/origin/${clone.branch}`;
    // If this fails, the last fetched state has to do.
    await run(clone, "fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${clone.branch}:${base}`);
    // Merges in memory; no worktree and no branch changes. Status 1 is a conflict: the tree, then the files.
    const merged = await run(clone, "-c", "core.quotePath=false", "merge-tree", "--write-tree", "--name-only", "--no-messages", base, `refs/heads/${branch}`);
    return merged.status === 1 ? merged.stdout.split("\n").slice(1).filter(Boolean) : [];
  });
}

/** Where the commits of a task branch are; "here" is the local branch. */
export type BranchPlace = "equal" | "here_ahead" | "here_behind" | "only_here" | "only_on_origin" | "nowhere";

/**
 * Fetch the default branch and a task branch and compare the task branch with origin. No
 * local branch changes. Diverged branches are a problem: which side counts only a person knows.
 */
export function compareBranch(clone: Clone, branch: string): Promise<{ place: BranchPlace } | { problem: string }> {
  return inQueue(clone.path, async () => {
    // With * a branch that origin does not have is no error, and --prune forgets one deleted there.
    const fetched = await run(clone, "fetch", "--quiet", "--no-tags", "--prune", "origin",
      `+refs/heads/${clone.branch}:refs/remotes/origin/${clone.branch}`, `+refs/heads/${branch}*:refs/remotes/origin/${branch}*`);
    if (fetched.status !== 0) return { problem: `cannot fetch ${branch} of ${clone.name}: ${messageOf(fetched)}` };
    const here = await commitOf(clone, `refs/heads/${branch}`);
    const there = await commitOf(clone, `refs/remotes/origin/${branch}`);
    if (!here) return { place: there ? "only_on_origin" : "nowhere" };
    if (!there) return { place: "only_here" };
    if (here === there) return { place: "equal" };
    if (await contains(clone, here, there)) return { place: "here_ahead" };
    if (await contains(clone, there, here)) return { place: "here_behind" };
    return {
      problem: `${branch} of ${clone.name} has diverged from origin; only here: ${await commitsIn(clone, `${there}..${here}`)}; ` +
        `only on origin: ${await commitsIn(clone, `${here}..${there}`)}`,
    };
  });
}

/**
 * Bring a task branch that is behind up to origin as compareBranch fetched it. Uncommitted
 * files in its worktree stay; Git refuses when the new commits touch them. Returns the problem or null.
 */
export function fastForward(clone: Clone, branch: string): Promise<string | null> {
  return inQueue(clone.path, async () => {
    const origin = `refs/remotes/origin/${branch}`;
    const worktree = worktreeList(clone.path).find((item) => item.branch === branch && entryExists(item.path));
    const moved = worktree
      ? await run({ ...clone, path: worktree.path }, "merge", "--quiet", "--ff-only", "--no-autostash", origin)
      : await run(clone, "update-ref", `refs/heads/${branch}`, origin);
    return moved.status === 0 ? null : `cannot bring ${branch} of ${clone.name} up to origin: ${messageOf(moved)}`;
  });
}
