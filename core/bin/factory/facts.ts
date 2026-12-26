// What a run decides on, read anew before every decision: from the plan or outline of the
// task, from Git and from GitHub, never from what an earlier step remembers.

import type { PullInfo } from "../task/pull-requests.ts";
import { choosePhase, phaseRepositories } from "../task/start.ts";
import type { Task } from "../task/start.ts";
import { hasWork } from "./git-queue.ts";
import { findPull } from "./pull-request.ts";
import type { CodeClone } from "./pull-request.ts";

export type RepositoryFacts = {
  name: string;
  /** The task branch has commits that the default branch lacks. */
  changed: boolean;
  /** The pull request of the task branch; state "none" without one. */
  pull: PullInfo;
};

export type Facts = {
  /** Open phases that change a code repository, in document order. */
  openPhases: number[];
  /** Open phases with `Repositories: none`: a person does them. */
  openForHuman: number[];
  repositories: RepositoryFacts[];
};

/** Throws TaskError when an open phase cannot be implemented as it stands or GitHub does not answer. */
export async function readFacts(task: Task, code: CodeClone[]): Promise<Facts> {
  // Throws: the document has no phase.
  if (!task.phases.length) choosePhase(task);
  const facts: Facts = { openPhases: [], openForHuman: [], repositories: [] };
  for (const phase of task.phases.filter((item) => !item.done)) {
    (phaseRepositories(task, phase).length ? facts.openPhases : facts.openForHuman).push(phase.number);
  }
  const branch = task.binding.branch!; // prepare bound every repository
  facts.repositories = await Promise.all(code.map(async (clone) => (
    { name: clone.name, changed: await hasWork(clone, branch), pull: await findPull(clone, branch) })));
  return facts;
}
