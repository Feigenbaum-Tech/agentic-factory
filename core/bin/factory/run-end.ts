// How a run ends, for the documents and for the implementation: its result, the end after a
// session, and a signal that ends the run only after its last push.

import { ScriptError } from "../shared/errors.ts";
import type { Out } from "../shared/output.ts";
import type { PullInfo } from "../task/pull-requests.ts";
import { enter, stoppedBy } from "./shutdown.ts";
import type { StepResult } from "./task-session.ts";

export type TaskResult =
  /**
   * openForHuman: the open phases without a code repository. documents: after a run that has
   * written documents, their names in the task folder; next: what a person does with them.
   */
  | { outcome: "handed_over"; pulls: PullInfo[]; openForHuman: number[]; documents?: string[]; next?: string }
  | { outcome: "blocked"; reason: string; pulls: PullInfo[]; sessionId?: string }
  | { outcome: "quota"; reason: string; resetsAt: Date | null }
  /** A signal to this process; the next run goes on. */
  | { outcome: "stopped"; reason: string };

/** The run has begun, so what a script cannot do ends it with a reason instead of an error. */
export function asProblem(error: unknown) {
  if (error instanceof ScriptError) return error.message;
  throw error;
}

/** The end of the run after a session, or null when it goes on. */
export function endOf(result: StepResult, unpublished: string | null, pulls: PullInfo[]): TaskResult | null {
  if (result.outcome === "passed" && !unpublished) return null;
  const reason = [result.outcome === "passed" ? null : result.reason, unpublished].filter(Boolean).join("; ");
  if (result.outcome === "quota") return { outcome: "quota", reason, resetsAt: result.resetsAt };
  if (result.outcome === "session_failed" && result.cause === "signal") return { outcome: "stopped", reason };
  return { outcome: "blocked", reason, pulls, ...(result.sessionId && { sessionId: result.sessionId }) };
}

/** Ctrl+C ends the session or the wait, but this process only after the last push: call leave() then. */
export function untilSignal(out: Out): { stopped: AbortController; leave: () => void } {
  const stopped = new AbortController();
  const leave = enter({
    stop(signal) {
      stopped.abort(signal);
      // After SIGHUP nobody reads this, and writing to the closed terminal could end the run.
      if (signal === "SIGINT") out("factory run: stopping, the same command goes on later; press Ctrl+C again to end at once\n");
    },
    kill() {},
  });
  // The factory goes on after a signal, so it can have come before enter().
  const early = stoppedBy();
  if (early) stopped.abort(early);
  return { stopped, leave };
}
