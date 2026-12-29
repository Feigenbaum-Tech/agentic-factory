// `run` implements the open phases, or with --phase one of them, without a person: it starts
// one unattended Claude session with the implement skill and reports one of five outcomes.
// factory.ts calls it too and names the phases. The skill does the work, the checks and the
// check mark; before the start this script checks that a run may begin, and after it that the
// answer fits the document and the worktrees. What keeps a run from starting is a TaskError,
// everything that happens in the session is a result. review.ts begins with the same checks.

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { findSessions } from "../factory/processes.ts";
import type { SessionDeps, SessionResult } from "../factory/session.ts";
import { checkFailed, continuePrompt, runStep, stepResult, workspaceOf } from "../factory/task-session.ts";
import type { StepOptions, StepResult } from "../factory/task-session.ts";
import { git } from "../shared/git.ts";
import type { Out } from "../shared/output.ts";
import { SLUG } from "../shared/task-slug.ts";
import { CHECK_EXIT, runCheck } from "./check-run.ts";
import { TaskError, TaskUsageError } from "./errors.ts";
import { implementSkill, implementStep } from "./launch.ts";
import type { PhaseWorktree } from "./launch.ts";
import { numbered, parsePlanPhases } from "./plan-phases.ts";
import { choosePhase, phaseRepositories, prepareStart, prepareTask, taskWorktrees } from "./start.ts";
import { changeStatus } from "./status-command.ts";

/** StepResult of the TDD, with the phases that got their check mark in this run. */
export type RunResult = StepResult & { phases: number[] };

export type RunOptions = StepOptions & {
  /** What the report calls this command. */
  heading?: string;
  phase?: number;
  /** Only these of the open phases; does not apply with phase. */
  phases?: number[];
  /** Id of an interrupted session of this task: continue it, whatever is uncommitted in the worktrees. */
  resume?: string;
};

export type RunDeps = {
  session: Partial<SessionDeps>; out: Out; now: Date; newSessionId: () => string;
  /** Called with the session id when nothing keeps the run from starting any more. */
  onStart: (session: string) => void;
  /** Called with the phases that just got their check mark, while the session goes on. */
  onPhases: (done: number[]) => void | Promise<void>;
};

/**
 * Worktrees with changes or untracked files; one that Git cannot read counts as changed.
 * Files in the task folder of a code worktree are no code and do not count.
 */
export function changed(worktrees: PhaseWorktree[], slug: string) {
  return worktrees.filter(({ path }) => {
    const status = git(path, "status", "--porcelain", "--", ".", `:(exclude)tasks/${slug}`);
    return status.status !== 0 || status.stdout !== "";
  });
}

/** Throws TaskError when one of the worktrees has changes as in changed. */
export function refuseChanges(worktrees: PhaseWorktree[], slug: string) {
  const dirty = changed(worktrees, slug);
  if (dirty.length) throw new TaskError(`uncommitted changes in ${named(dirty)}; commit or discard them first`);
}

/**
 * Throws TaskError while a session of the task is running, also one in another checkout of the
 * same Documentation Repo: it changes documents and worktrees.
 */
export function refuseSecondSession(checkout: string, slug: string) {
  const running = findSessions(`${slug}: `, workspaceOf(checkout));
  if (running.length) {
    throw new TaskError(`tasks/${slug} already has a running session (PID ${running.join(", ")}); end it with: kill ${running.join(" ")}`);
  }
}

export const named = (worktrees: PhaseWorktree[]) => worktrees.map((item) => item.path).join(", ");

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

export const resumePrompt = (file: string, phases: number[], worktrees: string[]) => continuePrompt([file, ...worktrees],
  `Uncommitted changes there belong to the interrupted work; build on them. Then go on where it stopped, until ${numbered(phases)} of ${file} ${phases.length > 1 ? "are" : "is"} done.`);

/** Throws TaskError when the check blocks or a session of the task is still running. */
export async function checkBegin(cwd: string, slug: string, out: Out) {
  if (!SLUG.test(slug)) throw new TaskUsageError("task slug must be lowercase kebab-case using letters and digits, optionally led by a Jira issue key (KEY-111-short-title)");
  if (await runCheck(cwd, slug, { out }) === CHECK_EXIT.block) throw new TaskError("stopped by the check; nothing was started");
  // Before the documents and worktrees are judged.
  // Two runs started in the same moment may still miss each other.
  refuseSecondSession(cwd, slug);
}

/** The result of a run from the end of its session, checked against document and worktrees. */
function resultOf(slug: string, session: SessionResult, requested: number[], before: number[], documentPath: string, worktrees: PhaseWorktree[]): RunResult {
  const marked = markedPhases(documentPath);
  const phases = marked.filter((number) => !before.includes(number));
  const step = stepResult(session, numbered(requested));
  if (step.outcome !== "passed") return { ...step, phases };
  const unmarked = requested.filter((number) => !marked.includes(number));
  if (unmarked.length) {
    const have = unmarked.length > 1 ? "have no check mark in their titles" : "has no check mark in its title";
    return { ...checkFailed(step, `the skill reported passed, but ${numbered(unmarked)} ${have}`), phases };
  }
  const dirty = changed(worktrees, slug);
  if (dirty.length) {
    return { ...checkFailed(step, `the skill reported passed, but there are uncommitted changes in ${named(dirty)}`), phases };
  }
  return { ...step, phases };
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
  const { resume } = options;
  await checkBegin(cwd, slug, out);
  const { root, main, taskDirectory, document, worktrees, phases, only } =
    options.phase === undefined ? await openPhases(cwd, slug, options.phases) : await onePhase(cwd, slug, options.phase);
  const file = `tasks/${slug}/${document.name}`;
  if (!resume) refuseChanges(worktrees, slug);
  const documentPath = join(taskDirectory, document.name);
  const before = markedPhases(documentPath);
  const requested = phases.map((phase) => phase.number);

  changeStatus({
    root, slug, taskDirectory,
    init: false, state: "implementing", responsible: undefined, assignees: undefined,
  }, { out, now });
  // A list keeps its plural also with one phase: the hook reads "phase <n>" as a session name.
  const scope = only ? `phase ${only.number}` : options.phases ? `phases ${requested.join(", ")}` : "all open phases";
  const what = only ? `phase ${only.number} "${only.title}"` : numbered(requested);
  const paths = worktrees.map((item) => item.path);
  const ended = await runStep({
    main, slug, step: implementStep(only?.number), session: resume ?? newSessionId(), resume: resume !== undefined,
    title: `${options.heading ?? "task run"}: ${slug}, ${what} of ${document.name}`,
    prompt: resume ? resumePrompt(file, requested, paths) : `/${implementSkill(document.kind)} ${file} ${scope}, unattended run`,
    worktrees: paths,
    progress: progressOf(documentPath, before, out, onPhases),
  }, options, { session: sessionDeps, out, now, onStart });
  return resultOf(slug, ended, requested, before, documentPath, worktrees);
}
