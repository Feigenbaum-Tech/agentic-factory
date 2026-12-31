// The documents before the implementation: research questions, research and, in the workflow rpi,
// the draft of the design discussion. Each is one session with its own check, and each is pushed
// before the next one begins. The run ends where a person has to decide.

import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";

import { isObject } from "../shared/files.ts";
import { saveTask } from "../shared/git-queue.ts";
import type { Out } from "../shared/output.ts";
import { TaskError } from "../task/errors.ts";
import { DOCUMENTS, latestArtifact } from "../task/plan-phases.ts";
import type { DocumentState } from "../task/plan-phases.ts";
import { readTask } from "../task/start.ts";
import type { OpenTask } from "../task/start.ts";
import { readStatus } from "../task/status.ts";
import { refuseSecondSession } from "./implement.ts";
import type { RunDeps } from "./implement.ts";
import type { TakenOver } from "./prepare.ts";
import { asProblem, endOf, untilSignal } from "./run-end.ts";
import type { OnStep, TaskResult } from "./run-end.ts";
import { runLog, sessionEntries } from "./run-log.ts";
import { snapshotOf } from "./snapshot.ts";
import { answerOf, checkFailed, continuePrompt, runStep, stepResult } from "./task-session.ts";
import type { StepAnswer, StepDeps, StepOptions, StepResult } from "./task-session.ts";
import { turnOf } from "./turn.ts";
import type { Turn, readTurn } from "./turn.ts";

type DocumentTurn = Extract<Turn, { do: "document" }>;
/** summary: for people who only read the ticket. */
type DocumentAnswer = StepAnswer & { summary: string };

/** What the answer of these sessions holds besides result and reason. */
export const DOCUMENT_FIELDS = { summary: { type: "string" } };

function documentAnswerOf(value: unknown): DocumentAnswer | null {
  const answer = answerOf(value);
  return answer && isObject(value) && typeof value.summary === "string" ? { ...answer, summary: value.summary.trim() } : null;
}

const namesOf = (taskDirectory: string, state: DocumentState) => readdirSync(taskDirectory).filter((name) => DOCUMENTS[state].file.test(name));

/** The newest of each kind that is there, in the order they were written. */
const documentsIn = (taskDirectory: string) =>
  Object.values(DOCUMENTS).flatMap(({ file }) => latestArtifact(taskDirectory, file) ?? []);

/** One session for one document, new or continued. code: the folder of the snapshot. The answer alone does not count: the document and the state have to be there. */
async function writeDocument(
  { main, slug, taskDirectory }: OpenTask, { state, skill }: DocumentTurn, code: string, { resume, ...options }: StepOptions & { resume?: string },
  { newSessionId = randomUUID, ...deps }: StepDeps & { newSessionId?: () => string },
): Promise<StepResult<DocumentAnswer>> {
  refuseSecondSession(main, slug);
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
      : `/${skill} ${slug}${questions ? `, questions ${folder}${questions}` : ""}, code in ${code}, unattended run`,
    worktrees: [],
    answer: DOCUMENT_FIELDS,
  }, options, deps);
  const result = stepResult(ended, `the step ${state}`, documentAnswerOf);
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
  { runs, ...options }: StepOptions, { onStep, ...deps }: Partial<RunDeps> & { out: Out; onStep?: OnStep },
): Promise<TaskResult> {
  const { slug } = opened;
  const { out } = deps;
  let task = opened;
  let turn = firstTurn;
  let resume = turn.do === "document" && turn.state === interrupted?.step ? interrupted.session : undefined;
  const log = runLog(runs, slug);
  const snapshot = await snapshotOf(task.context, slug, cloneOf);
  const { stopped, leave } = untilSignal(out, deps.session?.stop);
  const finish = (result: TaskResult) => {
    keepSnapshot = result.outcome === "stopped" || result.outcome === "quota";
    log({ event: "run_end", outcome: result.outcome, ...(result.outcome !== "handed_over" && { reason: result.reason }) });
    return result;
  };
  const halted = (problem: string | null = null) => finish({ outcome: "stopped", reason: [`stopped by ${stopped.signal.reason}`, problem].filter(Boolean).join("; ") });
  const blocked = (reason: string) => (stopped.signal.aborted ? halted(reason) : finish({ outcome: "blocked", reason, pulls: [] }));
  let begun = false;
  let summary = "";
  /** An interrupted session goes on with the code it has read. */
  let keepSnapshot = resume !== undefined;
  try {
    // Also what an interrupted run has left: its documents are not pushed yet.
    const unsaved = await saveTask(docs, slug, `${slug}: task files before the run`);
    if (unsaved) throw new TaskError(unsaved);
    if (resume && !snapshot.complete()) {
      out(`  the code session ${resume} has read is gone, starting a new one\n`);
      resume = undefined;
      keepSnapshot = false;
    }
    // When only the hand-over is left, no session reads code.
    if (!resume && turn.do === "document") await snapshot.take();
    while (turn.do === "document") {
      if (stopped.signal.aborted) return halted();
      const { state } = turn;
      const reason = resume ? `${state} was interrupted` : `${state} is next in the workflow ${task.workflow}`;
      out(`factory run: ${slug}, ${reason}\n`);
      const entries = sessionEntries(log, state, { resumed: resume !== undefined });
      const onStart = (id: string) => {
        log({ event: "action", do: "session", step: state, reason });
        entries.started(id);
      };
      const result = await writeDocument(task, turn, snapshot.folder, { ...options, runs, resume }, { session: {}, now: new Date(), ...deps, out, onStart });
      entries.ended(result);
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
      if (result.outcome !== "passed") continue;
      ({ summary } = result.answer);
      const name = latestArtifact(task.taskDirectory, DOCUMENTS[state].file)!; // writeDocument has seen it
      await onStep?.({ state, ...(turn.do === "document" && { document: { name, summary, next: turn.state } }) });
    }
    const documents = documentsIn(task.taskDirectory);
    return finish({ outcome: "handed_over", pulls: [], openForHuman: [], documents, ...(turn.do === "person" && { next: turn.next }), ...(summary && { summary }) });
  } catch (error) {
    if (!begun && !stopped.signal.aborted) throw error;
    return blocked(asProblem(error));
  } finally {
    if (!keepSnapshot) await snapshot.remove();
    leave();
  }
}
