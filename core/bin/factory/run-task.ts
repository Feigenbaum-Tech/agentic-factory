// runTask brings a task forward without a person: read the facts, decide, act, and again.
// next-action.ts holds every decision about the order. What keeps a run from starting is a
// TaskError, everything after that is a result. Claude commits code, only this process pushes.

import { ScriptError } from "../shared/errors.ts";
import type { Out } from "../shared/output.ts";
import { SLUG } from "../shared/task-slug.ts";
import { TaskError, TaskUsageError } from "../task/errors.ts";
import { numbered } from "../task/plan-phases.ts";
import type { PullInfo } from "../task/pull-requests.ts";
import { runImplement } from "../task/run.ts";
import type { RunDeps, RunOptions, RunResult } from "../task/run.ts";
import { prepareTask } from "../task/start.ts";
import { readFacts } from "./facts.ts";
import { pushBranch, saveTask } from "./git-queue.ts";
import { nextAction } from "./next-action.ts";
import type { Action } from "./next-action.ts";
import { prepare } from "./prepare.ts";
import type { Prepared } from "./prepare.ts";
import { interruptedSession, runLog, runsFolder } from "./run-log.ts";
import { enter } from "./shutdown.ts";

export type TaskResult =
  /** openForHuman: the open phases without a code repository. */
  | { outcome: "handed_over"; pulls: PullInfo[]; openForHuman: number[] }
  | { outcome: "blocked"; reason: string; pulls: PullInfo[]; sessionId?: string }
  | { outcome: "quota"; reason: string; resetsAt: Date | null };

export type TaskOptions = Omit<RunOptions, "phase" | "phases" | "resume">;
export type TaskDeps = Omit<RunDeps, "onStart" | "onPhases">;

/**
 * Push the code, then commit and push the task folder. Returns the problems or null. While
 * code is not pushed the task folder waits too: a check mark on origin without its code would
 * let another computer build on work that it does not have.
 */
function publisher({ task: { slug, binding }, docs, code }: Prepared) {
  return async (what: string) => {
    const problems: (string | null)[] = [];
    for (const clone of code) problems.push(await pushBranch(clone, binding.branch!));
    return problems.filter(Boolean).join("; ") || saveTask(docs, slug, `${slug}: ${what}`);
  };
}

/** The end of the run after a session, or null when it goes on. */
function endOf(result: RunResult, unpublished: string | null): TaskResult | null {
  if (result.outcome === "passed" && !unpublished) return null;
  const reason = [result.outcome === "passed" ? null : result.reason, unpublished].filter(Boolean).join("; ");
  if (result.outcome === "quota") return { outcome: "quota", reason, resetsAt: result.resetsAt };
  return { outcome: "blocked", reason, pulls: [], ...(result.sessionId && { sessionId: result.sessionId }) };
}

/** Bring the task as far as possible. Throws TaskError when the run does not start. */
export async function runTask(cwd: string, slug: string, options: TaskOptions = {}, deps: Partial<TaskDeps> = {}): Promise<TaskResult> {
  if (!SLUG.test(slug)) throw new TaskUsageError("task slug must be lowercase kebab-case using letters and digits, optionally led by a Jira issue key (KEY-111-short-title)");
  const out: Out = deps.out ?? ((text) => process.stdout.write(text));
  const env = deps.session?.env ?? process.env;
  const folder = runsFolder(env);
  let interrupted = interruptedSession(folder, slug);
  const prepared = await prepare(cwd, slug, { interrupted: interrupted !== null, out, env });
  let facts = readFacts(prepared.task);
  const publish = publisher(prepared);
  const log = runLog(folder, slug);

  /** One implement session, new or continued, with its lines in the log. */
  async function implement({ step, phases, reason }: Extract<Action, { do: "session" }>, resume?: string) {
    let session: string | undefined;
    const result = await runImplement(cwd, slug, { ...options, phases, resume }, {
      ...deps, out,
      onStart(id) {
        session = id;
        log({ event: "action", do: "session", step, reason });
        log({ event: "session_start", step, session, phases, resumed: resume !== undefined });
      },
      async onPhases(done) {
        const problem = await publish(`${numbered(done)} done`);
        out(problem ? `  not pushed yet: ${problem}\n` : `  ${numbered(done)} pushed\n`);
      },
    });
    // Before the push: whatever happens from here on, the session has ended.
    const { outcome } = result;
    log({ event: "session_end", session, outcome, ...(outcome !== "passed" && { reason: result.reason }), ...(outcome === "session_failed" && { cause: result.cause }) });
    return result;
  }

  function finish(result: TaskResult) {
    log({ event: "run_end", outcome: result.outcome, ...(result.outcome !== "handed_over" && { reason: result.reason }) });
    return result;
  }

  // Ctrl+C ends the session, but this process only after the last push of the run.
  const leave = enter({
    stop(signal) {
      // After SIGHUP nobody reads this, and writing to the closed terminal could end the run.
      if (signal === "SIGINT") out("factory run: stopping, the same command goes on later; press Ctrl+C again to end at once\n");
    },
    kill() {},
  });
  try {
    for (;;) {
      const action = nextAction(facts);
      if (action.do === "block") {
        log({ event: "action", do: "block", reason: action.reason });
        return finish({ outcome: "blocked", reason: action.reason, pulls: [] });
      }
      out(`factory run: ${slug}, ${action.reason}\n`);
      const resume = interrupted?.step === action.step ? interrupted.session : undefined;
      interrupted = null;
      let result = await implement(action, resume);
      if (result.outcome === "session_failed" && result.cause === "not_found") {
        const { reason } = result;
        out(`  ${reason}, starting a new one\n`);
        try {
          result = await implement(action);
        } catch (error) {
          throw error instanceof TaskError ? new TaskError(`cannot continue the interrupted session: ${reason}; ${error.message}`) : error;
        }
      }
      // Also after a failure: the test protocol explains it.
      const end = endOf(result, await publish("task files after the session"));
      if (end) return finish(end);
      try {
        facts = readFacts(await prepareTask(cwd, slug, "run"));
      } catch (error) {
        if (!(error instanceof ScriptError)) throw error;
        return finish({ outcome: "blocked", reason: error.message, pulls: [] });
      }
    }
  } finally {
    leave();
  }
}
