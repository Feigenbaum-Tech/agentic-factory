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
import type { RunDeps, RunOptions } from "../task/run.ts";
import { prepareTask } from "../task/start.ts";
import { readFacts } from "./facts.ts";
import { lastCommit, pushBranch, saveTask } from "./git-queue.ts";
import { nextAction } from "./next-action.ts";
import type { Action } from "./next-action.ts";
import { prepare } from "./prepare.ts";
import type { Prepared } from "./prepare.ts";
import { openDraft } from "./pull-request.ts";
import { pullBody, ticketOf, writeTexts } from "./pull-text.ts";
import type { PullText } from "./pull-text.ts";
import { interruptedSession, runLog, runsFolder } from "./run-log.ts";
import { enter } from "./shutdown.ts";
import type { StepResult } from "./task-session.ts";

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
function endOf(result: StepResult, unpublished: string | null, pulls: PullInfo[]): TaskResult | null {
  if (result.outcome === "passed" && !unpublished) return null;
  const reason = [result.outcome === "passed" ? null : result.reason, unpublished].filter(Boolean).join("; ");
  if (result.outcome === "quota") return { outcome: "quota", reason, resetsAt: result.resetsAt };
  return { outcome: "blocked", reason, pulls, ...(result.sessionId && { sessionId: result.sessionId }) };
}

/** Bring the task as far as possible. Throws TaskError when the run does not start. */
export async function runTask(cwd: string, slug: string, options: TaskOptions = {}, deps: Partial<TaskDeps> = {}): Promise<TaskResult> {
  if (!SLUG.test(slug)) throw new TaskUsageError("task slug must be lowercase kebab-case using letters and digits, optionally led by a Jira issue key (KEY-111-short-title)");
  const out: Out = deps.out ?? ((text) => process.stdout.write(text));
  const env = deps.session?.env ?? process.env;
  const folder = runsFolder(env);
  let interrupted = interruptedSession(folder, slug);
  const prepared = await prepare(cwd, slug, { interrupted: interrupted !== null, out, env });
  const { docs, code } = prepared;
  let { task } = prepared;
  let facts = await readFacts(task, code);
  const publish = publisher(prepared);
  const log = runLog(folder, slug);

  /** One session, new or continued, with its lines in the log. The texts are empty unless it wrote some. */
  async function runAction(action: Extract<Action, { do: "session" }>, resume?: string): Promise<{ result: StepResult; texts: PullText[] }> {
    const { step, reason } = action;
    let session: string | undefined;
    const onStart = (id: string) => {
      session = id;
      log({ event: "action", do: "session", step, reason });
      log({ event: "session_start", step, session, ...(action.step === "implement" ? { phases: action.phases } : { repositories: action.repositories }), resumed: resume !== undefined });
    };
    const ended = action.step === "pr"
      ? await writeTexts(task, code, action.repositories, { ...options, resume }, { session: {}, now: new Date(), ...deps, out, onStart })
      : {
        texts: [],
        result: await runImplement(cwd, slug, { ...options, phases: action.phases, resume }, {
          ...deps, out, onStart,
          async onPhases(done) {
            const problem = await publish(`${numbered(done)} done`);
            out(problem ? `  not pushed yet: ${problem}\n` : `  ${numbered(done)} pushed\n`);
          },
        }),
      };
    // Before the push: whatever happens from here on, the session has ended.
    const { result } = ended;
    const { outcome } = result;
    log({ event: "session_end", session, outcome, ...(outcome !== "passed" && { reason: result.reason }), ...(outcome === "session_failed" && { cause: result.cause }) });
    return ended;
  }

  /** Open the drafts one after another; everything is pushed. Returns the opened ones and the first problem. */
  async function openDrafts(texts: PullText[]) {
    const opened: PullInfo[] = [];
    const plan = await lastCommit(docs, `tasks/${slug}/${task.document.name}`);
    const pulls = facts.repositories.filter(({ changed, pull }) => changed || pull.state !== "none").length;
    for (const { repository, title, text } of texts) {
      const clone = code.find((item) => item.name === repository)!;
      const draft = await openDraft(clone, task.binding.branch!, title, pullBody(text, { ticket: ticketOf(task.taskDirectory), pulls, plan }));
      if ("problem" in draft) return { opened, problem: draft.problem };
      log({ event: "action", do: "open-draft", repository, reason: `${repository} has no pull request`, url: draft.url });
      out(`  ${repository}: opened the draft ${draft.url}\n`);
      opened.push(draft);
    }
    return { opened, problem: null };
  }

  const pulls = () => facts.repositories.map(({ pull }) => pull).filter((pull) => pull.state !== "none");
  const blocked = (reason: string, more: PullInfo[] = []) => finish({ outcome: "blocked", reason, pulls: [...pulls(), ...more] });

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
        return blocked(action.reason);
      }
      out(`factory run: ${slug}, ${action.reason}\n`);
      const resume = interrupted?.step === action.step ? interrupted.session : undefined;
      interrupted = null;
      let ended = await runAction(action, resume);
      if (ended.result.outcome === "session_failed" && ended.result.cause === "not_found") {
        const { reason } = ended.result;
        out(`  ${reason}, starting a new one\n`);
        try {
          ended = await runAction(action);
        } catch (error) {
          throw error instanceof TaskError ? new TaskError(`cannot continue the interrupted session: ${reason}; ${error.message}`) : error;
        }
      }
      // Also after a failure: the test protocol explains it.
      const end = endOf(ended.result, await publish("task files after the session"), pulls());
      if (end) return finish(end);
      const { opened, problem } = await openDrafts(ended.texts);
      if (problem) return blocked(problem, opened);
      try {
        task = await prepareTask(cwd, slug, "run");
        facts = await readFacts(task, code);
      } catch (error) {
        if (!(error instanceof ScriptError)) throw error;
        return blocked(error.message, opened);
      }
    }
  } finally {
    leave();
  }
}
