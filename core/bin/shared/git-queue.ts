// The commits and pushes of the scripts and of the runs. All worktrees of a clone share its refs
// and lock files, so everything that writes to one clone goes through one queue. The queue lives
// in this process: a second process on the same clone is not held back. What goes wrong is
// returned as text, not thrown, because a session may still be working.

import { realOrSelf } from "./files.ts";
import { gitAsync } from "./git.ts";
import type { GitResult } from "./git.ts";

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
export const run = ({ path, token }: Clone, ...args: string[]) =>
  gitAsync(path, args, { token: args[0] === "fetch" || args[0] === "push" ? token : undefined });

/** What Git or gh says about a failure, on one line. */
export function messageOf({ status, stdout, stderr }: GitResult) {
  const lines = (stderr || stdout).split("\n").filter((line) => line.trim() && !/^(hint:|To \S+$)/.test(line));
  return lines.join(" ").replace(/\s+/g, " ").slice(0, 300) || `exit ${status}`;
}

/** The commit of this ref, or null without one. For work that is in the queue already. */
export async function commitOf(clone: Clone, ref: string) {
  const found = await run(clone, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  return found.status === 0 ? found.stdout : null;
}

/** Exactly this branch, never with force and never with tags. from: what it gets, by default the local branch of the same name. */
export async function push(clone: Clone, branch: string, from = `refs/heads/${branch}`): Promise<string | null> {
  const pushed = await run(clone, "push", "--quiet", "--no-follow-tags", "origin", `${from}:refs/heads/${branch}`);
  return pushed.status === 0 ? null : `cannot push ${branch} of ${clone.name}: ${messageOf(pushed)}`;
}

/** passing: origin did not answer, so the same call can succeed later. */
type OriginProblem = { problem: string; passing: boolean };

/** Whether Git got no answer from the server: a time limit, no connection, one that broke off, a server error or too many questions. */
const noAnswer = ({ status, stderr }: GitResult) => status === null ||
  /could not resolve (host|proxy)|name resolution|name or service not known|(failed|couldn't|could not) (to )?connect|connection (was )?(reset|refused|closed|timed out|aborted)|(operation|connection) timed out|network is unreachable|no route to host|early EOF|hung up unexpectedly|unexpected disconnect|empty reply|(recv|send) failure|RPC failed|SSL_|gnutls|TLS connect|HTTP\/2 stream|error: (408|429|5\d\d)/i.test(stderr);

/** Fetch the default branch. For work that is in the queue already. Returns the problem or null. */
export async function fetchDefault({ name, path, branch, token }: Clone): Promise<OriginProblem | null> {
  const fetched = await gitAsync(path, ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { token, english: true });
  return fetched.status === 0 ? null : { problem: `cannot fetch ${branch} of ${name}: ${messageOf(fetched)}`, passing: noAnswer(fetched) };
}

/** Merge what origin has on the default branch into the checkout. Returns the problem or null. */
export const mergeDefault = (clone: Clone): Promise<OriginProblem | null> => inQueue(clone.path, () => mergeOrigin(clone));

/** Fetch the default branch and merge it; whatever fails leaves the checkout as it was. */
async function mergeOrigin(clone: Clone): Promise<OriginProblem | null> {
  const { name, branch } = clone;
  const local = (problem: string): OriginProblem => ({ problem, passing: false });
  const origin = `refs/remotes/origin/${branch}`;
  // The open merge of a person: the --abort below would throw it away.
  if (await commitOf(clone, "MERGE_HEAD")) return local(`cannot merge origin/${branch} in ${name}: another merge is not finished there`);
  const unfetched = await fetchDefault(clone);
  if (unfetched) return unfetched;
  // --no-autostash: open files of the person stay untouched, Git refuses instead.
  const merged = await run(clone, "merge", "--quiet", "--no-edit", "--ff", "--no-autostash", origin);
  if (merged.status === 0) return null;
  if (await commitOf(clone, "MERGE_HEAD")) await run(clone, "merge", "--abort");
  return local(`cannot merge origin/${branch} in ${name}: ${messageOf(merged)}`);
}

/** The files with changes that are not committed, also new ones, among these files and folders. */
export async function openFiles(clone: Clone, paths: string[]): Promise<{ files: string[] } | { problem: string }> {
  const found = await run(clone, "status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--", ...paths);
  if (found.status !== 0) return { problem: `cannot see what has changed in ${clone.name}: ${messageOf(found)}` };
  // Two letters and a space before each path; the first entry can have lost a space at its start.
  return { files: found.stdout.split("\0").filter(Boolean).map((entry) => entry.replace(/^(\S\S| \S|\S ?) /, "")) };
}

/** Commit tasks/<slug>/ of the documentation repository, nothing else, and push. Returns the problem or null. */
export const saveTask = (clone: Clone, slug: string, message: string) => savePaths(clone, [`tasks/${slug}`], message);

/**
 * Commit these files and folders of the documentation repository, nothing else, and push its
 * default branch; without a path it only pushes. A rejected push merges origin and tries again.
 * Git has to know each path, or there is something. Returns the problem or null; the problem names
 * only the first line of the message.
 */
export function savePaths(clone: Clone, paths: string[], message: string): Promise<string | null> {
  const [subject] = message.split("\n");
  return inQueue(clone.path, async () => {
    const current = await run(clone, "branch", "--show-current");
    if (current.stdout !== clone.branch) return `${clone.name} is on ${current.stdout || "a detached HEAD"}, not on ${clone.branch}; "${subject}" is not committed`;
    const changes = paths.length ? await run(clone, "status", "--porcelain", "--", ...paths) : null;
    if (changes && (changes.status !== 0 || changes.stdout)) {
      const added = await run(clone, "add", "--all", "--", ...paths);
      // With a path Git commits only that path and leaves what else is staged alone.
      const committed = added.status === 0 ? await run(clone, "commit", "--quiet", "--message", message, "--", ...paths) : added;
      if (committed.status !== 0) return `cannot commit "${subject}": ${messageOf(committed)}`;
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
