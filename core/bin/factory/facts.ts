// What a run decides on, read anew before every decision: from the plan or outline of the
// task, never from what an earlier step remembers.

import { choosePhase, phaseRepositories } from "../task/start.ts";
import type { Task } from "../task/start.ts";

export type Facts = {
  /** Open phases that change a code repository, in document order. */
  openPhases: number[];
  /** Open phases with `Repositories: none`: a person does them. */
  openForHuman: number[];
};

/** Throws TaskError when an open phase cannot be implemented as it stands. */
export function readFacts(task: Task): Facts {
  // Throws: the document has no phase.
  if (!task.phases.length) choosePhase(task);
  const facts: Facts = { openPhases: [], openForHuman: [] };
  for (const phase of task.phases.filter((item) => !item.done)) {
    (phaseRepositories(task, phase).length ? facts.openPhases : facts.openForHuman).push(phase.number);
  }
  return facts;
}
