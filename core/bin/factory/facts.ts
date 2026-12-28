// What a run decides on, read anew before every decision: from the plan or outline of the
// task, from Git and from GitHub, never from what an earlier step remembers.

import { TaskError } from "../task/errors.ts";
import type { PullInfo } from "../task/pull-requests.ts";
import { hasDiff } from "../task/review.ts";
import { choosePhase, phaseRepositories } from "../task/start.ts";
import type { Task } from "../task/start.ts";
import { branchHead, commitsBeyond, hasWork } from "./git-queue.ts";
import { findPull } from "./pull-request.ts";
import type { CodeClone } from "./pull-request.ts";

export type RepositoryFacts = {
  name: string;
  /** The task branch has commits that the default branch lacks. */
  changed: boolean;
  /** They change something outside the task folder; without that there is nothing to review. */
  reviewable: boolean;
  /** The commit of the task branch; null without one. */
  head: string | null;
  /** The pull request of the task branch; state "none" without one. */
  pull: PullInfo;
  /**
   * The commits that came after the merge of the pull request, as text, else null. They are
   * told by its head: after a squash the default branch lacks every commit of the branch.
   */
  unmerged: string | null;
};

export type Facts = {
  /** Open phases that change a code repository, in document order. */
  openPhases: number[];
  /** The repositories the open phases change. */
  openIn: string[];
  /** Open phases with `Repositories: none`: a person does them. */
  openForHuman: number[];
  repositories: RepositoryFacts[];
};

/** Throws TaskError when an open phase cannot be implemented as it stands or GitHub does not answer. */
export async function readFacts(task: Task, code: CodeClone[]): Promise<Facts> {
  // Throws: the document has no phase.
  if (!task.phases.length) choosePhase(task);
  const facts: Facts = { openPhases: [], openIn: [], openForHuman: [], repositories: [] };
  const openIn = new Set<string>();
  for (const phase of task.phases.filter((item) => !item.done)) {
    const names = phaseRepositories(task, phase);
    for (const name of names) openIn.add(name);
    (names.length ? facts.openPhases : facts.openForHuman).push(phase.number);
  }
  facts.openIn = [...openIn];
  const branch = task.binding.branch!; // prepare bound every repository
  facts.repositories = await Promise.all(code.map((clone) => repositoryFacts(clone, branch, task.slug)));
  return facts;
}

async function repositoryFacts(clone: CodeClone, branch: string, slug: string): Promise<RepositoryFacts> {
  const changed = await hasWork(clone, branch);
  const { pull, head: merged } = await findPull(clone, branch);
  const reviewable = changed && hasDiff(clone.path, `refs/remotes/origin/${clone.branch}`, `refs/heads/${branch}`, slug);
  const facts = { name: clone.name, changed, reviewable, head: await branchHead(clone, branch), pull, unmerged: null };
  if (!changed || pull.state !== "merged" || !merged || merged === facts.head) return facts;
  const later = await commitsBeyond(clone, branch, merged);
  if ("problem" in later) throw new TaskError(`cannot tell whether the merged pull request #${pull.number} of ${clone.name} holds every commit: ${later.problem}`);
  return { ...facts, unmerged: later.commits || null };
}
