// runTask brings a task forward without a person: read the facts, decide, act, and again.
// next-action.ts holds every decision about the order. What keeps a run from starting is a
// TaskError, everything after that is a result. Claude commits code, only this process pushes.

import { ScriptError } from "../shared/errors.ts";
import type { Out } from "../shared/output.ts";
import { SLUG } from "../shared/task-slug.ts";
import { TaskError, TaskUsageError } from "../task/errors.ts";
import { numbered } from "../task/plan-phases.ts";
import type { PullInfo } from "../task/pull-requests.ts";
import { runReview } from "../task/review.ts";
import { refuseChanges, runImplement } from "../task/run.ts";
import type { RunDeps, RunOptions } from "../task/run.ts";
import { readEntries } from "../task/session-map.ts";
import { documentationWorkspace, prepareTask, taskWorktrees } from "../task/start.ts";
import { changeStatus } from "../task/status-command.ts";
import { waitForChecks } from "./checks.ts";
import { readFacts } from "./facts.ts";
import { conflictFiles, lastCommit, saveTask, versionsOf } from "./git-queue.ts";
import { nextAction } from "./next-action.ts";
import type { Action, RunMemory } from "./next-action.ts";
import { prepare } from "./prepare.ts";
import type { Prepared } from "./prepare.ts";
import { markReady, openDraft, publishBranch, rerunFailed, updateText, viewPull } from "./pull-request.ts";
import { fileOf, pullBody, ticketOf, writeTexts } from "./pull-text.ts";
import type { PullText } from "./pull-text.ts";
import { repairChecks } from "./repair.ts";
import { interruptedSession, passedCommits, runLog, runsFolder, sessionLog } from "./run-log.ts";
import { removeRest } from "./session.ts";
import { enter, stoppedBy } from "./shutdown.ts";
import type { StepResult } from "./task-session.ts";
import { systemClock } from "./time-limit.ts";

export type TaskResult =
  /** openForHuman: the open phases without a code repository. */
  | { outcome: "handed_over"; pulls: PullInfo[]; openForHuman: number[] }
  | { outcome: "blocked"; reason: string; pulls: PullInfo[]; sessionId?: string }
  | { outcome: "quota"; reason: string; resetsAt: Date | null }
  /** A signal to this process; the next run goes on. */
  | { outcome: "stopped"; reason: string };

export type TaskOptions = Omit<RunOptions, "phase" | "phases" | "resume">;
export type TaskDeps = Omit<RunDeps, "onStart" | "onPhases">;

/**
 * Push the code, then commit and push the task folder. Returns the problems or null. While
 * code is not pushed the task folder waits too: a check mark on origin without its code would
 * let another computer build on work that it does not have.
 */
function publisher({ task: { slug, binding }, docs, code }: Prepared, out: Out) {
  return async (what: string) => {
    const problems: (string | null)[] = [];
    for (const clone of code) problems.push(await publishBranch(clone, binding.branch!, out));
    return problems.filter(Boolean).join("; ") || saveTask(docs, slug, `${slug}: ${what}`);
  };
}

/** The run has begun, so what a script cannot do ends it with a reason instead of an error. */
function asProblem(error: unknown) {
  if (error instanceof ScriptError) return error.message;
  throw error;
}
const problemOf = (work: Promise<string | null>) => work.catch(asProblem);

/** The end of the run after a session, or null when it goes on. */
function endOf(result: StepResult, unpublished: string | null, pulls: PullInfo[]): TaskResult | null {
  if (result.outcome === "passed" && !unpublished) return null;
  const reason = [result.outcome === "passed" ? null : result.reason, unpublished].filter(Boolean).join("; ");
  if (result.outcome === "quota") return { outcome: "quota", reason, resetsAt: result.resetsAt };
  if (result.outcome === "session_failed" && result.cause === "signal") return { outcome: "stopped", reason };
  return { outcome: "blocked", reason, pulls, ...(result.sessionId && { sessionId: result.sessionId }) };
}

/** The end of a session and the texts it wrote, or why it did not start. */
type Ended = { result: StepResult; texts: PullText[] } | { problem: string };

/** Bring the task as far as possible. Throws TaskError when the run does not start. */
export async function runTask(cwd: string, slug: string, options: TaskOptions = {}, deps: Partial<TaskDeps> = {}): Promise<TaskResult> {
  if (!SLUG.test(slug)) throw new TaskUsageError("task slug must be lowercase kebab-case using letters and digits, optionally led by a Jira issue key (KEY-111-short-title)");
  const out: Out = deps.out ?? ((text) => process.stdout.write(text));
  const env = deps.session?.env ?? process.env;
  const folder = options.runs ?? runsFolder(env);
  const { main } = await documentationWorkspace(cwd, "run");
  const interrupted = interruptedSession(folder, slug, readEntries(main));
  const clock = deps.session?.clock ?? systemClock;
  /** Also for a session that is not continued: its containers would keep their ports. */
  async function clearLast() {
    const last = interruptedSession(folder, slug);
    const left = last && await removeRest(sessionLog(folder, slug, last.session), `${slug}: `, env, clock);
    if (left) out(`warning: session ${last.session} was killed; ${left}\n`);
  }
  // Only the one factory of this computer writes to a folder of its own, so a Claude that still
  // runs there has lost it. By hand another process can be at work: prepare() refuses then.
  if (options.runs) await clearLast();
  const prepared = await prepare(cwd, slug, { interrupted: interrupted !== null, out, env });
  const { docs, code } = prepared;
  let { task } = prepared;
  let facts = await readFacts(task, code);
  const publish = publisher(prepared, out);
  const log = runLog(folder, slug);
  const run: RunMemory = { reran: false, repairs: 0, waited: {}, reviewed: passedCommits(folder, slug), interrupted };
  /** The failed attempts of checks that were restarted. */
  const old = new Set<string>();
  const stopped = new AbortController();
  if (!options.runs) await clearLast();

  /** A repair of the failed checks, new or continued. */
  async function repair(repositories: string[], resume: string | undefined, onStart: (id: string) => void): Promise<Ended> {
    const failed = resume ? [] : repositories.flatMap((name) => {
      const result = run.waited[name];
      return result?.checks === "red" ? [{ clone: code.find((item) => item.name === name)!, checks: result.failed }] : [];
    });
    const result = await repairChecks(task, failed, { ...options, resume }, { session: {}, now: new Date(), ...deps, out, onStart, clock, stop: stopped.signal })
      .catch((error: unknown) => ({ problem: asProblem(error) }));
    return "problem" in result ? result : { result, texts: [] };
  }

  /** A review of the whole diff without what is merged already, new or continued. A task that has its pull request stays at pr. */
  async function review(resume: string | undefined, onStart: (id: string) => void): Promise<Ended> {
    const { root, taskDirectory } = task;
    changeStatus({ root, slug, taskDirectory, init: false, state: "review", responsible: undefined, assignees: undefined }, { out });
    const repositories = facts.repositories.filter(({ pull }) => pull.state !== "merged").map(({ name }) => name);
    return { result: await runReview(cwd, slug, { ...options, resume, repositories }, { ...deps, out, onStart }), texts: [] };
  }

  /** One session, new or continued, with its lines in the log. */
  async function runAction(action: Extract<Action, { do: "session" }>, resume?: string): Promise<Ended> {
    const { step, reason } = action;
    let session: string | undefined;
    const onStart = (id: string) => {
      session = id;
      log({ event: "action", do: "session", step, reason });
      log({ event: "session_start", step, session, ...(action.step === "implement" ? { phases: action.phases } : { repositories: action.repositories }), resumed: resume !== undefined });
    };
    const ended: Ended = action.step === "repair" ? await repair(action.repositories, resume, onStart)
      : action.step === "review" ? await review(resume, onStart) : action.step === "pr"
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
    if ("problem" in ended) return ended;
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
    const open = facts.openPhases.length + facts.openForHuman.length;
    for (const { repository, title, text } of texts) {
      const clone = code.find((item) => item.name === repository)!;
      const draft = await openDraft(clone, task.binding.branch!, title, pullBody(text, { ticket: ticketOf(task.taskDirectory), pulls, open, plan }))
        .catch((error: unknown) => ({ problem: asProblem(error) }));
      if ("problem" in draft) return { opened, problem: draft.problem };
      log({ event: "action", do: "open-draft", repository, reason: `${repository} has no pull request`, url: draft.url });
      out(`  ${repository}: opened the draft ${draft.url}\n`);
      opened.push(draft);
    }
    return { opened, problem: null };
  }

  /** Restart the failed checks of these repositories; a result that was restarted no longer counts. */
  async function restart(names: string[]) {
    for (const name of names) {
      const result = run.waited[name];
      const restarted = await rerunFailed(code.find((item) => item.name === name)!, result?.checks === "red" ? result.failed : []);
      for (const id of restarted.old) old.add(id);
      if (restarted.old.length) delete run.waited[name];
      out(restarted.problems.map((problem) => `  ${name}: ${problem}\n`).join(""));
    }
  }

  /** Wait for the CI, restart it or mark the drafts as ready. Returns what ends the run, or null. */
  async function onGithub({ do: what, repositories, reason }: Extract<Action, { repositories: string[]; do: "wait-for-checks" | "rerun-checks" | "mark-ready" }>) {
    log({ event: "action", do: what, repositories, reason });
    const branch = task.binding.branch!;
    const targets = repositories.map((name) => {
      const { head, pull } = facts.repositories.find((item) => item.name === name)!;
      return { name, clone: code.find((item) => item.name === name)!, head: head!, number: pull.number! };
    });
    if (what === "wait-for-checks") {
      const { waited, problem } = await waitForChecks(targets.map(({ clone, ...target }) => (
        { ...target, old, read: () => viewPull(clone, target.number), conflictFiles: () => conflictFiles(clone, branch) }
      )), { clock, stop: stopped.signal, tell: (line) => out(`  ${line}\n`) });
      for (const [repository, result] of Object.entries(waited)) log({ event: "checks", repository, ...result });
      Object.assign(run.waited, waited);
      return problem;
    }
    if (what === "rerun-checks") {
      run.reran = true;
      await restart(repositories);
      return null;
    }
    for (const { name, clone, number } of targets) {
      // A repair can have made the text wrong; the session corrects the file.
      const problem = await updateText(clone, number, await versionsOf(docs, `tasks/${slug}/${fileOf(name)}`), out) ??
        await markReady(clone, branch, number);
      if (problem) return problem;
      out(`  ${name}: pull request #${number} is ready for review\n`);
    }
    return null;
  }

  const pulls = () => facts.repositories.map(({ pull }) => pull).filter((pull) => pull.state !== "none");
  const halted = (problem: string | null = null) => finish({ outcome: "stopped", reason: [`stopped by ${stopped.signal.reason}`, problem].filter(Boolean).join("; ") });
  /** After a signal nothing blocks: Ctrl+C can have ended the program that failed. */
  const blocked = (reason: string, more: PullInfo[] = []) =>
    (stopped.signal.aborted ? halted(reason) : finish({ outcome: "blocked", reason, pulls: [...pulls(), ...more] }));

  function finish(result: TaskResult) {
    log({ event: "run_end", outcome: result.outcome, ...(result.outcome !== "handed_over" && { reason: result.reason }) });
    return result;
  }

  async function readAgain() {
    task = await prepareTask(cwd, slug, "run");
    facts = await readFacts(task, code);
    return null;
  }

  /** A session has ended or GitHub was asked: an error is now the end of a run, no longer one that did not start. */
  let begun = false;
  // Ctrl+C ends the session or the wait, but this process only after the last push of the run.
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
  try {
    for (;;) {
      if (stopped.signal.aborted) return halted();
      const action = nextAction(facts, run);
      if (action.do === "block") {
        log({ event: "action", do: "block", reason: action.reason });
        return blocked(action.reason);
      }
      // No session follows that could go on with them, and nobody has tested them.
      if (action.do !== "session" && run.interrupted) refuseChanges(taskWorktrees(task, task.binding.repositories), slug);
      if (action.do === "hand-over") {
        log({ event: "action", do: "hand-over", reason: action.reason });
        return finish({ outcome: "handed_over", pulls: pulls(), openForHuman: facts.openForHuman });
      }
      out(`factory run: ${slug}, ${action.reason}\n`);
      if (action.do !== "session") {
        const problem = await problemOf(onGithub(action));
        if (problem) return blocked(problem);
        begun = true;
        if (stopped.signal.aborted) continue;
        const unread = await problemOf(readAgain());
        if (unread) return blocked(unread);
        continue;
      }
      const resume = run.interrupted?.step === action.step ? run.interrupted.session : undefined;
      run.interrupted = null;
      const ended = await runAction(action, resume);
      if ("problem" in ended) {
        if (stopped.signal.aborted) continue;
        return blocked(ended.problem);
      }
      if (ended.result.outcome === "session_failed" && ended.result.cause === "not_found") {
        const { reason } = ended.result;
        out(`  ${reason}, starting a new one\n`);
        try {
          refuseChanges(taskWorktrees(task, task.binding.repositories), slug);
        } catch (error) {
          throw error instanceof TaskError ? new TaskError(`cannot continue the interrupted session: ${reason}; ${error.message}`) : error;
        }
        // Decide again: a new repair, for example, needs the checks first.
        continue;
      }
      begun = true;
      if (action.step === "repair") run.repairs += 1;
      if (action.step === "review") run.reviewed = passedCommits(folder, slug);
      // Also after a failure: the test protocol explains it.
      const unpublished = await publish("task files after the session");
      if (stopped.signal.aborted && ended.result.outcome === "passed" && unpublished) return halted(unpublished);
      const end = endOf(ended.result, unpublished, pulls());
      if (end) return finish(end);
      const { opened, problem } = await openDrafts(ended.texts);
      if (problem) return blocked(problem, opened);
      const unread = await problemOf(readAgain());
      if (unread) return blocked(unread, opened);
      if (action.step === "repair") {
        // The cause can lie in another repository: without a new commit only a restart shows whether it is gone.
        await restart(facts.repositories.filter(({ name, head }) => run.waited[name]?.checks === "red" && run.waited[name].head === head).map(({ name }) => name));
      }
    }
  } catch (error) {
    if (!begun && !stopped.signal.aborted) throw error;
    return blocked(asProblem(error));
  } finally {
    leave();
  }
}
