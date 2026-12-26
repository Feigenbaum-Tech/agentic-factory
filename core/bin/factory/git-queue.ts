// The commits and pushes of the runs. All worktrees of a clone share its refs and lock files,
// so everything that writes to one clone goes through one queue. The queue lives in this
// process: a second process on the same clone is not held back. What goes wrong is returned
// as text, not thrown, because a session may still be working.

import { realOrSelf } from "../shared/files.ts";
import { gitAsync } from "../shared/git.ts";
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

const run = ({ path, token }: Clone, ...args: string[]) => gitAsync(path, args, { token });

/** What Git says about a failure, on one line. */
function messageOf({ status, stdout, stderr }: GitResult) {
  const lines = (stderr || stdout).split("\n").filter((line) => line.trim() && !/^(hint:|To )/.test(line));
  return lines.join(" ").replace(/\s+/g, " ").slice(0, 300) || `exit ${status}`;
}

async function commitOf(clone: Clone, ref: string) {
  const found = await run(clone, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  return found.status === 0 ? found.stdout : null;
}

const contains = async (clone: Clone, ref: string, commit: string) =>
  (await run(clone, "merge-base", "--is-ancestor", commit, ref)).status === 0;

/** Exactly this branch, never with force and never with tags. */
async function push(clone: Clone, branch: string): Promise<string | null> {
  const ref = `refs/heads/${branch}`;
  const pushed = await run(clone, "push", "--quiet", "--no-follow-tags", "origin", `${ref}:${ref}`);
  return pushed.status === 0 ? null : `cannot push ${branch} of ${clone.name}: ${messageOf(pushed)}`;
}

/** Push a task branch if it has commits that origin lacks. Returns the problem or null. */
export function pushBranch(clone: Clone, branch: string): Promise<string | null> {
  return inQueue(clone.path, async () => {
    const head = await commitOf(clone, `refs/heads/${branch}`);
    if (!head) return `${clone.name} has no branch ${branch}`;
    const pushed = await commitOf(clone, `refs/remotes/origin/${branch}`);
    // A branch without work of its own is not published.
    if (pushed === head || (!pushed && await contains(clone, `refs/remotes/origin/${clone.branch}`, head))) return null;
    return push(clone, branch);
  });
}

/** Fetch the default branch and merge it; whatever fails leaves the checkout as it was. */
async function mergeOrigin(clone: Clone): Promise<string | null> {
  const { name, branch } = clone;
  const origin = `refs/remotes/origin/${branch}`;
  // The open merge of a person: the --abort below would throw it away.
  if (await commitOf(clone, "MERGE_HEAD")) return `cannot merge origin/${branch} in ${name}: another merge is not finished there`;
  const fetched = await run(clone, "fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${branch}:${origin}`);
  if (fetched.status !== 0) return `cannot fetch ${branch} of ${name}: ${messageOf(fetched)}`;
  // --no-autostash: open files of the person stay untouched, Git refuses instead.
  const merged = await run(clone, "merge", "--quiet", "--no-edit", "--ff", "--no-autostash", origin);
  if (merged.status === 0) return null;
  if (await commitOf(clone, "MERGE_HEAD")) await run(clone, "merge", "--abort");
  return `cannot merge origin/${branch} in ${name}: ${messageOf(merged)}`;
}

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
      if (unmerged) return unmerged;
      // Origin had nothing new, so the push failed for another reason.
      if (head === await commitOf(clone, "HEAD")) return problem;
    }
  });
}
