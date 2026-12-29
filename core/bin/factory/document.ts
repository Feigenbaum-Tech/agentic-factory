// The documents before the implementation: research questions, research and, in the workflow rpi,
// the draft of the design discussion. Each is one session with its own check, and each is pushed
// before the next one begins. The run ends where a person has to decide.

import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";

import type { Out } from "../shared/output.ts";
import { TaskError } from "../task/errors.ts";
import { DOCUMENTS, latestArtifact } from "../task/plan-phases.ts";
import type { DocumentState } from "../task/plan-phases.ts";
import { refuseChanges, refuseSecondSession } from "../task/run.ts";
import type { RunDeps } from "../task/run.ts";
import { readTask, taskWorktrees } from "../task/start.ts";
import type { OpenTask } from "../task/start.ts";
import { readStatus } from "../task/status.ts";
import { compareBranch, fastForward, saveTask, updateClone } from "./git-queue.ts";
import type { Clone } from "./git-queue.ts";
import { checkWorktree } from "./prepare.ts";
import type { TakenOver } from "./prepare.ts";
import { asProblem, endOf, untilSignal } from "./run-end.ts";
import type { TaskResult } from "./run-end.ts";
import { runLog } from "./run-log.ts";
import { checkFailed, continuePrompt, runStep, stepResult } from "./task-session.ts";
import type { StepDeps, StepOptions, StepResult } from "./task-session.ts";
import { turnOf } from "./turn.ts";
import type { Turn, readTurn } from "./turn.ts";

type DocumentTurn = Extract<Turn, { do: "document" }>;

const namesOf = (taskDirectory: string, state: DocumentState) => readdirSync(taskDirectory).filter((name) => DOCUMENTS[state].file.test(name));

/** The newest of each kind that is there, in the order they were written. */
const documentsIn = (taskDirectory: string) =>
  Object.values(DOCUMENTS).flatMap(({ file }) => latestArtifact(taskDirectory, file) ?? []);

/** Bring the worktree of the task up to its own branch on origin and then to the default branch, only by fast-forward. */
async function updateWorktree(clone: Clone, path: string, branch: string): Promise<string | null> {
  const compared = await compareBranch(clone, branch);
  if ("problem" in compared) return compared.problem;
  const problem = compared.place === "here_behind" ? await fastForward(clone, branch) : null;
  if (problem) return problem;
  const behind = await fastForward(clone, branch, clone.branch);
  return behind && `${behind}; merge origin/${clone.branch} in ${path}`;
}

/**
 * What the sessions read must be of today: a clone that is behind describes old code. The skills
 * read a repository that is bound to the task in its worktree. Throws TaskError.
 */
async function updateClones(task: OpenTask, cloneOf: TakenOver["cloneOf"]) {
  const { context, slug, binding } = task;
  const worktrees = taskWorktrees(task, binding.repositories);
  refuseChanges(worktrees, slug);
  const problems: string[] = [];
  for (const entry of context.repositories.filter(({ role, self }) => role === "own" && !self)) {
    const clone = cloneOf(entry);
    const worktree = worktrees.find(({ repository }) => repository === entry.name);
    if (worktree) checkWorktree(clone, worktree.path, binding.branch!, slug);
    const problem = await updateClone(clone) ?? (worktree ? await updateWorktree(clone, worktree.path, binding.branch!) : null);
    if (problem) problems.push(problem);
  }
  if (problems.length) throw new TaskError(problems.join("; "));
}

/** One session for one document, new or continued. The answer alone does not count: the document and the state have to be there. */
async function writeDocument(
  { main, slug, taskDirectory }: OpenTask, { state, skill }: DocumentTurn, { resume, ...options }: StepOptions & { resume?: string },
  { newSessionId = randomUUID, ...deps }: StepDeps & { newSessionId?: () => string },
): Promise<StepResult> {
  refuseSecondSession(slug);
  const { what } = DOCUMENTS[state];
  const folder = `tasks/${slug}/`;
  const before = namesOf(taskDirectory, state);
  // After a second attempt there can be two of them, and the skill would have to ask.
  const questions = state === "research" ? latestArtifact(taskDirectory, DOCUMENTS.questions.file) : null;
  const ended = await runStep({
    main, slug, step: state, session: resume ?? newSessionId(), resume: resume !== undefined,
    title: `${what}: ${slug}`,
    prompt: resume
      ? continuePrompt([folder], `Then go on where it stopped, until the ${what} in ${folder} is complete and the task is at ${state}. Change no code.`)
      : `/${skill} ${slug}${questions ? `, questions ${folder}${questions}` : ""}, unattended run`,
    worktrees: [],
  }, options, deps);
  const result = stepResult(ended, `the step ${state}`);
  if (result.outcome !== "passed") return result;
  // A continued session can have written it before it was interrupted.
  if (!namesOf(taskDirectory, state).some((name) => resume || !before.includes(name))) {
    return checkFailed(result, `the skill reported passed, but there is no new ${what} in ${folder}`);
  }
  const read = readStatus(taskDirectory);
  const now = read.source === "file" ? read.status.state : "unknown";
  return now === state ? result : checkFailed(result, `the skill reported passed, but the task is at ${now}, not ${state}`);
}

/**
 * Write one document after another until it is a person's turn. first: what readTurn has said.
 * Throws TaskError when the run does not start.
 */
export async function writeDocuments(
  cwd: string, { docs, cloneOf }: TakenOver, { task: opened, interrupted, turn: firstTurn }: Awaited<ReturnType<typeof readTurn>>,
  { runs, ...options }: StepOptions & { runs: string }, deps: Partial<RunDeps> & { out: Out },
): Promise<TaskResult> {
  const { slug } = opened;
  const { out } = deps;
  let task = opened;
  let turn = firstTurn;
  let resume = turn.do === "document" && turn.state === interrupted?.step ? interrupted.session : undefined;
  const log = runLog(runs, slug);
  const { stopped, leave } = untilSignal(out);
  const finish = (result: TaskResult) => {
    log({ event: "run_end", outcome: result.outcome, ...(result.outcome !== "handed_over" && { reason: result.reason }) });
    return result;
  };
  const halted = (problem: string | null = null) => finish({ outcome: "stopped", reason: [`stopped by ${stopped.signal.reason}`, problem].filter(Boolean).join("; ") });
  const blocked = (reason: string) => (stopped.signal.aborted ? halted(reason) : finish({ outcome: "blocked", reason, pulls: [] }));
  let begun = false;
  try {
    // Also what an interrupted run has left: its documents are not pushed yet.
    const unsaved = await saveTask(docs, slug, `${slug}: task files before the run`);
    if (unsaved) throw new TaskError(unsaved);
    while (turn.do === "document") {
      if (stopped.signal.aborted) return halted();
      const { state } = turn;
      const reason = resume ? `${state} was interrupted` : `${state} is next in the workflow ${task.workflow}`;
      // A continued session goes on with the code it has read.
      if (!resume) await updateClones(task, cloneOf);
      if (stopped.signal.aborted) return halted();
      out(`factory run: ${slug}, ${reason}\n`);
      let session: string | undefined;
      const onStart = (id: string) => {
        session = id;
        log({ event: "action", do: "session", step: state, reason });
        log({ event: "session_start", step: state, session, resumed: resume !== undefined });
      };
      const result = await writeDocument(task, turn, { ...options, runs, resume }, { session: {}, now: new Date(), ...deps, out, onStart });
      log({
        event: "session_end", session, outcome: result.outcome,
        ...(result.outcome !== "passed" && { reason: result.reason }), ...(result.outcome === "session_failed" && { cause: result.cause }),
      });
      const lost = result.outcome === "session_failed" && result.cause === "not_found";
      if (lost) out(`  ${result.reason}, starting a new one\n`);
      else {
        begun = true;
        // Also after a failure: what is there helps the person who looks for the reason.
        const unpublished = await saveTask(docs, slug, `${slug}: ${DOCUMENTS[state].what}`);
        if (stopped.signal.aborted && result.outcome === "passed" && unpublished) return halted(unpublished);
        const end = endOf(result, unpublished, []);
        if (end) return finish(end);
      }
      resume = undefined;
      task = await readTask(cwd, slug, "run");
      // The state can be set already, although the lost session has not finished its document.
      turn = turnOf(task, lost ? state : null);
    }
    const documents = documentsIn(task.taskDirectory);
    return finish({ outcome: "handed_over", pulls: [], openForHuman: [], documents, ...(turn.do === "person" && { next: turn.next }) });
  } catch (error) {
    if (!begun && !stopped.signal.aborted) throw error;
    return blocked(asProblem(error));
  } finally {
    leave();
  }
}
