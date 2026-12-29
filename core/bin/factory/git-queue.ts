// The commits and pushes of the runs. All worktrees of a clone share its refs and lock files,
// so everything that writes to one clone goes through one queue. The queue lives in this
// process: a second process on the same clone is not held back. What goes wrong is returned
// as text, not thrown, because a session may still be working.

import { entryExists, realOrSelf } from "../shared/files.ts";
import { gitAsync, worktreeList } from "../shared/git.ts";
import type { GitResult } from "../shared/git.ts";

export type Clone = {
  /** As in workspace.json. */
  name: string;
  path: string;
  /** The default branch. */
  branch: string;
  /** Of the account the repository belongs to; without it Git logs in as configured. */
  token?: string;
};

/** Another push can come first again while this one merges. */
const PUSH_ATTEMPTS = 3;

/** The last piece of work of each clone; never rejects. */
const queues = new Map<string, Promise<unknown>>();

/** Run the work when everything queued for this clone before it has ended. */
export function inQueue<T>(path: string, work: () => Promise<T>): Promise<T> {
  const key = realOrSelf(path);
  const result = (queues.get(key) ?? Promise.resolve()).then(work);
  queues.set(key, result.catch(() => {}));
  return result;
}

/** Only what asks the server gets the token: the other commands can start programs of the clone's configuration. */
const run = ({ path, token }: Clone, ...args: string[]) =>
  gitAsync(path, args, { token: args[0] === "fetch" || args[0] === "push" ? token : undefined });

/** What Git or gh says about a failure, on one line. */
export function messageOf({ status, stdout, stderr }: GitResult) {
  const lines = (stderr || stdout).split("\n").filter((line) => line.trim() && !/^(hint:|To \S+$)/.test(line));
  return lines.join(" ").replace(/\s+/g, " ").slice(0, 300) || `exit ${status}`;
}

async function commitOf(clone: Clone, ref: string) {
  const found = await run(clone, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  return found.status === 0 ? found.stdout : null;
}

const contains = async (clone: Clone, ref: string, commit: string) =>
  (await run(clone, "merge-base", "--is-ancestor", commit, ref)).status === 0;

/** Does the task branch have commits that the default branch on origin, as last fetched, lacks? */
export const hasWork = (clone: Clone, branch: string): Promise<boolean> => inQueue(clone.path, async () => {
  const head = await commitOf(clone, `refs/heads/${branch}`);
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

/** Exactly this branch, never with force and never with tags. */
async function push(clone: Clone, branch: string): Promise<string | null> {
  const ref = `refs/heads/${branch}`;
  const pushed = await run(clone, "push", "--quiet", "--no-follow-tags", "origin", `${ref}:${ref}`);
  return pushed.status === 0 ? null : `cannot push ${branch} of ${clone.name}: ${messageOf(pushed)}`;
}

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

/** The commit of the task branch, or null without one. */
export const branchHead = (clone: Clone, branch: string) => inQueue(clone.path, () => commitOf(clone, `refs/heads/${branch}`));

/**
 * The commits of the task branch that this commit lacks, as text; "" when it has them all.
 * The commit is fetched if it is not here.
 */
export function commitsBeyond(clone: Clone, branch: string, commit: string): Promise<{ commits: string } | { problem: string }> {
  return inQueue(clone.path, async () => {
    const problem = await fetchCommit(clone, commit);
    if (problem) return { problem };
    const ref = `refs/heads/${branch}`;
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
 * files in its worktree stay; Git refuses when the new commits touch them. from: the branch on
 * origin; another one than its own only when the task branch has a worktree, where Git refuses
 * to lose commits. Returns the problem or null.
 */
export function fastForward(clone: Clone, branch: string, from = branch): Promise<string | null> {
  return inQueue(clone.path, async () => {
    const origin = `refs/remotes/origin/${from}`;
    const worktree = worktreeList(clone.path).find((item) => item.branch === branch && entryExists(item.path));
    const moved = worktree
      ? await run({ ...clone, path: worktree.path }, "merge", "--quiet", "--ff-only", "--no-autostash", origin)
      : await run(clone, "update-ref", `refs/heads/${branch}`, origin);
    return moved.status === 0 ? null : `cannot bring ${branch} of ${clone.name} up to origin${from === branch ? "" : `/${from}`}: ${messageOf(moved)}`;
  });
}

/** passing: origin did not answer, so the same call can succeed later. */
type OriginProblem = { problem: string; passing: boolean };

/** Whether Git got no answer from the server: a time limit, no connection, one that broke off, a server error or too many questions. */
const noAnswer = ({ status, stderr }: GitResult) => status === null ||
  /could not resolve (host|proxy)|name resolution|name or service not known|(failed|couldn't|could not) (to )?connect|connection (was )?(reset|refused|closed|timed out|aborted)|(operation|connection) timed out|network is unreachable|no route to host|early EOF|hung up unexpectedly|unexpected disconnect|empty reply|(recv|send) failure|RPC failed|SSL_|gnutls|TLS connect|HTTP\/2 stream|error: (408|429|5\d\d)/i.test(stderr);

/** Merge what origin has on the default branch into the checkout. Returns the problem or null. */
export const mergeDefault = (clone: Clone): Promise<OriginProblem | null> => inQueue(clone.path, () => mergeOrigin(clone));

/** Fetch the default branch and merge it; whatever fails leaves the checkout as it was. */
async function mergeOrigin(clone: Clone): Promise<OriginProblem | null> {
  const { name, path, branch, token } = clone;
  const local = (problem: string): OriginProblem => ({ problem, passing: false });
  const origin = `refs/remotes/origin/${branch}`;
  // The open merge of a person: the --abort below would throw it away.
  if (await commitOf(clone, "MERGE_HEAD")) return local(`cannot merge origin/${branch} in ${name}: another merge is not finished there`);
  const fetched = await gitAsync(path, ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${branch}:${origin}`], { token, english: true });
  if (fetched.status !== 0) return { problem: `cannot fetch ${branch} of ${name}: ${messageOf(fetched)}`, passing: noAnswer(fetched) };
  // --no-autostash: open files of the person stay untouched, Git refuses instead.
  const merged = await run(clone, "merge", "--quiet", "--no-edit", "--ff", "--no-autostash", origin);
  if (merged.status === 0) return null;
  if (await commitOf(clone, "MERGE_HEAD")) await run(clone, "merge", "--abort");
  return local(`cannot merge origin/${branch} in ${name}: ${messageOf(merged)}`);
}

/**
 * Bring the checkout of a code repository up to origin, only by fast-forward, for whoever reads it.
 * Returns the problem or null; with one nothing has changed. A checkout that is ahead stays.
 */
export const updateClone = (clone: Clone): Promise<string | null> => inQueue(clone.path, async () => {
  const { name, path, branch } = clone;
  const current = (await run(clone, "branch", "--show-current")).stdout;
  if (current !== branch) return `${name} is on ${current || "a detached HEAD"}, not on ${branch} (${path})`;
  const changes = await run(clone, "status", "--porcelain");
  if (changes.status !== 0 || changes.stdout) return `${name} has local changes in ${path}; commit or discard them`;
  const origin = `refs/remotes/origin/${branch}`;
  const fetched = await run(clone, "fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${branch}:${origin}`);
  if (fetched.status !== 0) return `cannot fetch ${branch} of ${name}: ${messageOf(fetched)}`;
  const moved = await run(clone, "merge", "--quiet", "--ff-only", "--no-autostash", origin);
  return moved.status === 0 ? null : `cannot bring ${branch} of ${name} up to origin (${path}): ${messageOf(moved)}`;
});

/**
 * Commit tasks/<slug>/ of the documentation repository, nothing else, and push its default
 * branch. A rejected push merges origin and tries again. Returns the problem or null.
 */
export function saveTask(clone: Clone, slug: string, message: string): Promise<string | null> {
  const folder = `tasks/${slug}`;
  return inQueue(clone.path, async () => {
    const current = await run(clone, "branch", "--show-current");
    if (current.stdout !== clone.branch) return `${clone.name} is on ${current.stdout || "a detached HEAD"}, not on ${clone.branch}; ${folder} is not committed`;
    const changes = await run(clone, "status", "--porcelain", "--", folder);
    if (changes.status !== 0 || changes.stdout) {
      const added = await run(clone, "add", "--all", "--", folder);
      // With a path Git commits only that path and leaves what else is staged alone.
      const committed = added.status === 0 ? await run(clone, "commit", "--quiet", "--message", message, "--", folder) : added;
      if (committed.status !== 0) return `cannot commit ${folder}: ${messageOf(committed)}`;
    }
    for (let attempt = 1; ; attempt += 1) {
      const head = await commitOf(clone, "HEAD");
      if (head && head === await commitOf(clone, `refs/remotes/origin/${clone.branch}`)) return null;
      const problem = await push(clone, clone.branch);
      if (!problem || attempt === PUSH_ATTEMPTS) return problem;
      const unmerged = await mergeOrigin(clone);
      if (unmerged) return unmerged.problem;
      // Origin had nothing new, so the push failed for another reason.
      if (head === await commitOf(clone, "HEAD")) return problem;
    }
  });
}
