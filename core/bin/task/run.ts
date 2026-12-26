// `run` implements the open phases, or with --phase one of them, without a person: it starts
// one unattended Claude session with the implement skill and reports one of five outcomes.
// factory.ts calls it too and names the phases. The skill does the work, the checks and the
// check mark; before the start this script checks that a run may begin, and after it that the
// answer fits the document and the worktrees. What keeps a run from starting is a TaskError,
// everything that happens in the session is a result.

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { findSessions } from "../factory/processes.ts";
import { runsFolder } from "../factory/run-log.ts";
import { runSession } from "../factory/session.ts";
import type { FailureCause, SessionDeps, SessionInfo, SessionResult } from "../factory/session.ts";
import { errorMessage } from "../shared/errors.ts";
import { isObject } from "../shared/files.ts";
import { git } from "../shared/git.ts";
import type { Out } from "../shared/output.ts";
import { SLUG } from "../shared/task-slug.ts";
import { CHECK_EXIT, runCheck } from "./check-run.ts";
import { TaskError, TaskUsageError } from "./errors.ts";
import { implementSkill, implementStep, sessionName } from "./launch.ts";
import type { PhaseWorktree } from "./launch.ts";
import { numbered, parsePlanPhases } from "./plan-phases.ts";
import { appendEntry, localIso } from "./session-map.ts";
import { choosePhase, phaseRepositories, prepareStart, prepareTask, taskWorktrees } from "./start.ts";
import { changeStatus } from "./status-command.ts";

export type RunAnswer = { result: "passed" | "failed" | "blocked"; reason: string | null };

/** StepResult of the TDD, with the phases that got their check mark in this run. */
export type RunResult = SessionInfo & { phases: number[] } & (
  | { outcome: "passed"; answer: RunAnswer }
  | { outcome: "check_failed" | "timeout"; reason: string }
  | { outcome: "session_failed"; reason: string; cause?: FailureCause }
  | { outcome: "quota"; reason: string; resetsAt: Date | null }
);

export type RunOptions = {
  phase?: number;
  /** Only these of the open phases; does not apply with phase. */
  phases?: number[];
  /** Id of an interrupted session of this task: continue it, whatever is uncommitted in the worktrees. */
  resume?: string;
  /** Decides the ports of the session. */
  slot?: number;
  sessionMinutes?: number;
  idleMinutes?: number;
  quotaWaitMinutes?: number;
};

export type RunDeps = {
  session: Partial<SessionDeps>; out: Out; now: Date; newSessionId: () => string;
  /** Called with the session id when nothing keeps the run from starting any more. */
  onStart: (session: string) => void;
  /** Called with the phases that just got their check mark, while the session goes on. */
  onPhases: (done: number[]) => void | Promise<void>;
};

const ANSWERS = ["passed", "failed", "blocked"] as const;
const ANSWER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["result", "reason"],
  properties: { result: { type: "string", enum: ANSWERS }, reason: { type: ["string", "null"] } },
};

function answerOf(value: unknown): RunAnswer | null {
  if (!isObject(value)) return null;
  const result = ANSWERS.find((item) => item === value.result);
  if (!result || (value.reason !== null && typeof value.reason !== "string")) return null;
  return { result, reason: value.reason };
}

/** Worktrees with changes or untracked files; one that Git cannot read counts as changed. */
function changed(worktrees: PhaseWorktree[]) {
  return worktrees.filter(({ path }) => {
    const status = git(path, "status", "--porcelain");
    return status.status !== 0 || status.stdout !== "";
  });
}

/** Throws TaskError when one of the worktrees has uncommitted changes. */
export function refuseChanges(worktrees: PhaseWorktree[]) {
  const dirty = changed(worktrees);
  if (dirty.length) throw new TaskError(`uncommitted changes in ${named(dirty)}; commit or discard them first`);
}

/** Throws TaskError while a session of the task is running: it changes documents and worktrees. */
export function refuseSecondSession(slug: string) {
  const running = findSessions(`${slug}: `);
  if (running.length) {
    throw new TaskError(`tasks/${slug} already has a running session (PID ${running.join(", ")}); end it with: kill ${running.join(" ")}`);
  }
}

const named = (worktrees: PhaseWorktree[]) => worktrees.map((item) => item.path).join(", ");

/** The numbers of the phases that carry the check mark; throws if the document cannot be read. */
const marksIn = (path: string) =>
  parsePlanPhases(readFileSync(path, "utf8")).filter((phase) => phase.marked).map((phase) => phase.number);

/** As marksIn; none if the document cannot be read. */
function markedPhases(path: string) {
  try {
    return marksIn(path);
  } catch {
    return [];
  }
}

/**
 * The progress of a run: the phases that carry the check mark. A mark seen once stays, so
 * that a half written document does not look like progress twice.
 */
function progressOf(path: string, before: number[], out: Out, onPhases?: RunDeps["onPhases"]) {
  const seen = new Set(before);
  const told = new Set(before);
  return {
    read() {
      for (const number of marksIn(path)) seen.add(number);
      return [...seen].sort((a, b) => a - b);
    },
    onChange() {
      const done = [...seen].filter((number) => !told.has(number)).sort((a, b) => a - b);
      for (const number of done) {
        out(`  phase ${number} done\n`);
        told.add(number);
      }
      return done.length ? onPhases?.(done) : undefined;
    },
  };
}

/** No skill call: the session already has the instructions of the skill it began with. */
export const resumePrompt = (file: string, phases: number[], worktrees: string[]) => [
  "This session was interrupted and now goes on, still as an unattended run and by the rules it began with.",
  "Subagents that were running are gone: they will not report any more, and their work may be half done.",
  "",
  "First look at what is there, with `git status`, `git diff` and `git log` in each worktree and at the check marks in the document:",
  ...[file, ...worktrees].map((path) => `- ${path}`),
  "",
  `Uncommitted changes there belong to the interrupted work; build on them. Then go on where it stopped, until ${numbered(phases)} of ${file} ${phases.length > 1 ? "are" : "is"} done.`,
  "End with the answer in the requested format.",
].join("\n");

/** The result of a run from the end of its session, checked against document and worktrees. */
function resultOf(session: SessionResult, requested: number[], before: number[], documentPath: string, worktrees: PhaseWorktree[]): RunResult {
  const marked = markedPhases(documentPath);
  const phases = marked.filter((number) => !before.includes(number));
  const { minutes, waitedMinutes, turns, denials, sessionId, log } = session;
  const info = { minutes, waitedMinutes, turns, denials, sessionId, log, phases };
  if (session.outcome === "quota") return { ...info, outcome: "quota", reason: session.reason, resetsAt: session.resetsAt };
  if (session.outcome === "timeout") return { ...info, outcome: "timeout", reason: session.reason };
  if (session.outcome !== "finished") {
    return { ...info, outcome: "session_failed", reason: session.reason, ...(session.cause && { cause: session.cause }) };
  }
  const answer = answerOf(session.structured);
  if (!answer) return { ...info, outcome: "session_failed", reason: "claude gave no answer in the requested format" };
  if (answer.result === "blocked") return { ...info, outcome: "session_failed", reason: answer.reason || `blocked in ${numbered(requested)}` };
  if (answer.result === "failed") return { ...info, outcome: "check_failed", reason: answer.reason || `failed in ${numbered(requested)}` };
  const unmarked = requested.filter((number) => !marked.includes(number));
  if (unmarked.length) {
    const have = unmarked.length > 1 ? "have no check mark in their titles" : "has no check mark in its title";
    return { ...info, outcome: "check_failed", reason: `the skill reported passed, but ${numbered(unmarked)} ${have}` };
  }
  const dirty = changed(worktrees);
  if (dirty.length) {
    return { ...info, outcome: "check_failed", reason: `the skill reported passed, but there are uncommitted changes in ${named(dirty)}` };
  }
  return { ...info, outcome: "passed", answer };
}

/** --phase n: that phase and its worktrees, as start prepares them. */
async function onePhase(cwd: string, slug: string, number: number) {
  const prepared = await prepareStart(cwd, slug, { phase: number, command: "run" });
  const { root, main, taskDirectory, document, phase, worktrees } = prepared;
  if (phase.marked) {
    throw new TaskError(`phase ${phase.number} of tasks/${slug}/${document.name} already carries the check mark; remove it to run the phase again`);
  }
  return { root, main, taskDirectory, document, worktrees, phases: [phase], only: phase };
}

/**
 * Without --phase: every open phase, or those of them in the list, and every worktree bound to the
 * task. A phase that changes no repository is left to the skill.
 */
async function openPhases(cwd: string, slug: string, numbers?: number[]) {
  const task = await prepareTask(cwd, slug, "run");
  const { root, main, taskDirectory, document, binding } = task;
  const phases = task.phases.filter((phase) => !phase.done && (!numbers || numbers.includes(phase.number)));
  // Throws: the document has no phase, or none is open.
  if (!phases.length) choosePhase(task);
  for (const phase of phases) phaseRepositories(task, phase);
  const worktrees = taskWorktrees(task, binding.repositories);
  return { root, main, taskDirectory, document, worktrees, phases, only: undefined };
}

/**
 * Implement the open phases of the task, or those the options name, in one unattended session.
 * With resume it continues an interrupted one. Throws TaskError when the run does not start.
 */
export async function runImplement(cwd: string, slug: string, options: RunOptions = {}, deps: Partial<RunDeps> = {}): Promise<RunResult> {
  const {
    session: sessionDeps = {}, out = (text) => process.stdout.write(text), now = new Date(), newSessionId = randomUUID, onStart, onPhases,
  } = deps;
  const { slot = 1, sessionMinutes = 120, idleMinutes = 30, quotaWaitMinutes = 300, resume } = options;
  if (!SLUG.test(slug)) throw new TaskUsageError("task slug must be lowercase kebab-case using letters and digits, optionally led by a Jira issue key (KEY-111-short-title)");
  if (await runCheck(cwd, slug, { out }) === CHECK_EXIT.block) throw new TaskError("stopped by the check; nothing was started");
  // Before the documents and worktrees are judged.
  // Two runs started in the same moment may still miss each other.
  refuseSecondSession(slug);
  const { root, main, taskDirectory, document, worktrees, phases, only } =
    options.phase === undefined ? await openPhases(cwd, slug, options.phases) : await onePhase(cwd, slug, options.phase);
  const file = `tasks/${slug}/${document.name}`;
  if (!resume) refuseChanges(worktrees);
  const documentPath = join(taskDirectory, document.name);
  const before = markedPhases(documentPath);
  const requested = phases.map((phase) => phase.number);
  const session = resume ?? newSessionId();
  const env = sessionDeps.env ?? process.env;

  changeStatus({
    root, slug, taskDirectory,
    init: false, state: "implementing", responsible: undefined, assignees: undefined,
  }, { out, now });
  try {
    // A continued session has its line already.
    if (!resume) appendEntry(main, { at: localIso(now), session, kind: "task", slug, step: implementStep(only?.number) });
  } catch (error) {
    out(`warning: cannot record the session link in .agentic-toolkit/sessions.jsonl: ${errorMessage(error)}\n`);
  }
  // A list keeps its plural also with one phase: the hook reads "phase <n>" as a session name.
  const scope = only ? `phase ${only.number}` : options.phases ? `phases ${requested.join(", ")}` : "all open phases";
  const log = join(runsFolder(env), `${slug}-${session}.jsonl`);
  const what = only ? `phase ${only.number} "${only.title}"` : numbered(requested);
  out(`task run: ${slug}, ${what} of ${document.name}\n  session ${session}${resume ? ", continued" : ""}\n  log ${log}\n`);
  onStart?.(session);
  const paths = worktrees.map((item) => item.path);
  const ended = await runSession({
    prompt: resume ? resumePrompt(file, requested, paths) : `/${implementSkill(document.kind)} ${file} ${scope}, unattended run`,
    cwd: main,
    worktrees: paths,
    slot,
    limits: { sessionMinutes, idleMinutes, quotaWaitMinutes },
    progress: progressOf(documentPath, before, out, onPhases),
    log,
    model: "opus",
    name: sessionName(slug, only?.number),
    sessionId: session,
    resume: resume !== undefined,
    schema: ANSWER_SCHEMA,
  }, sessionDeps);
  return resultOf(ended, requested, before, documentPath, worktrees);
}
