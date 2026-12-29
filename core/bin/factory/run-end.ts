// How a run ends, for the documents and for the implementation: its result, the end after a
// session, and a signal or a person that ends the run only after its last push.

import { ScriptError } from "../shared/errors.ts";
import type { Out } from "../shared/output.ts";
import type { PullInfo } from "../task/pull-requests.ts";
import type { TaskState } from "../task/status.ts";
import { enter, stoppedBy } from "./shutdown.ts";
import type { StepResult } from "./task-session.ts";

export type TaskResult =
  /**
   * openForHuman: the open phases without a code repository. documents: after a run that has
   * written documents, their names in the task folder; next: what a person does with them; summary: of the last one,
   * when this run has written it.
   */
  | { outcome: "handed_over"; pulls: PullInfo[]; openForHuman: number[]; documents?: string[]; next?: string; summary?: string }
  | { outcome: "blocked"; reason: string; pulls: PullInfo[]; sessionId?: string }
  | { outcome: "quota"; reason: string; resetsAt: Date | null }
  /** By a signal to this process or by the stop of this run; the next run goes on. sessionId: of the session that was ended. */
  | { outcome: "stopped"; reason: string; sessionId?: string };

/** A new state of the task that is on origin. document: only when another one of this run follows; the last one is in the result. */
export type StepNews = { state: TaskState; document?: { name: string; summary: string; next: TaskState } };
export type OnStep = (news: StepNews) => Promise<void>;

/** The run has begun, so what a script cannot do ends it with a reason instead of an error. */
export function asProblem(error: unknown) {
  if (error instanceof ScriptError) return error.message;
  throw error;
}

/** What a script cannot do as a value, where the others go on without it. */
export const orProblem = <T>(work: Promise<T>): Promise<T | { problem: string }> => work.catch((error: unknown) => ({ problem: asProblem(error) }));

/** The end of the run after a session, or null when it goes on. */
export function endOf(result: StepResult, unpublished: string | null, pulls: PullInfo[]): TaskResult | null {
  if (result.outcome === "passed" && !unpublished) return null;
  const reason = [result.outcome === "passed" ? null : result.reason, unpublished].filter(Boolean).join("; ");
  if (result.outcome === "quota") return { outcome: "quota", reason, resetsAt: result.resetsAt };
  const session = result.sessionId ? { sessionId: result.sessionId } : {};
  if (result.outcome === "session_failed" && result.cause === "signal") return { outcome: "stopped", reason, ...session };
  return { outcome: "blocked", reason, pulls, ...session };
}

/** Ctrl+C ends the session or the wait, but this process only after the last push: call leave() then. stop: ends this run alone. */
export function untilSignal(out: Out, stop?: AbortSignal): { stopped: AbortController; leave: () => void } {
  const stopped = new AbortController();
  const leave = enter({
    stop(by) {
      stopped.abort(by); // the first reason stays
      // After SIGHUP nobody reads this, and writing to the closed terminal could end the run.
      if (by === "SIGINT") out("factory run: stopping, the same command goes on later; press Ctrl+C again to end at once\n");
    },
    kill() {},
  }, stop);
  // The factory goes on after a signal, so it can have come before enter(), and so can the stop.
  const early = stoppedBy(stop);
  if (early) stopped.abort(early);
  return { stopped, leave };
}
