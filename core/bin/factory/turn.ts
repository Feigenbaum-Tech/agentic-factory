// Whose turn it is: what a run does with a task as it stands. The factory asks before it takes a
// ticket and runTask when it begins, so both give the same answer.

import { isDocument } from "../task/plan-phases.ts";
import type { DocumentState } from "../task/plan-phases.ts";
import { readTask } from "../task/start.ts";
import type { OpenTask } from "../task/start.ts";
import { readEntries } from "../task/session-map.ts";
import type { TaskState } from "../task/status.ts";
import { nextStep, nextText } from "../task/workflow.ts";
import type { Step } from "../task/workflow.ts";
import { interruptedSession, waitingDocument } from "./run-log.ts";
import type { LoggedSession } from "./run-log.ts";

export type Turn =
  | { do: "document"; state: DocumentState; skill: string }
  /** Implement, review and open the pull requests. */
  | { do: "deliver" }
  /** Nothing for the factory. written: the last thing it could do for this person is done. */
  | { do: "person"; written: boolean; next: string; reason: string };

const documentOf = (step: Step | null) => (step?.by === "factory" && step.skill && isDocument(step.state) ? { state: step.state, skill: step.skill } : null);

/** interrupted: the step of a session that waits to be continued; a skill sets the state before it is finished. */
export function turnOf({ slug, workflow, state }: Pick<OpenTask, "slug" | "workflow" | "state">, interrupted: string | null = null): Turn {
  if (workflow === "freestyle") {
    return {
      do: "person", written: false, next: "",
      reason: `tasks/${slug} has the workflow freestyle, as every task without one: the factory starts nothing there. ` +
        `Choose one with: bun .agentic-toolkit/bin/task.ts status ${slug} --workflow rpi (or prd); push it and release the task again`,
    };
  }
  const next = nextStep(workflow, state);
  // The step that has set this state, for the documents the factory writes in this workflow.
  const before: Partial<Record<TaskState, TaskState>> = { questions: "captured", research: "questions", design: "research" };
  const from = before[state];
  const last = from ? documentOf(nextStep(workflow, from)) : null;
  if (last && last.state === interrupted) return { do: "document", ...last };
  const document = documentOf(next);
  if (document) return { do: "document", ...document };
  if (next?.by === "factory") return { do: "deliver" };
  const text = nextText(workflow, state);
  return { do: "person", written: last !== null, next: text, reason: `tasks/${slug} is at ${state}, and the next step is yours${text ? `: ${text}` : ""}` };
}

/**
 * The task as it stands now and whose turn it is. runs: the folder of the logs. unfinished: it is a
 * person's turn, but the last document was not handed over yet, for example because its push failed.
 */
export async function readTurn(cwd: string, slug: string, runs: string): Promise<{ task: OpenTask; interrupted: LoggedSession | null; turn: Turn; unfinished: boolean }> {
  const task = await readTask(cwd, slug, "run");
  const interrupted = interruptedSession(runs, slug, readEntries(task.main));
  const turn = turnOf(task, interrupted?.step);
  return { task, interrupted, turn, unfinished: turn.do === "person" && turn.written && waitingDocument(runs, slug) === task.state };
}
