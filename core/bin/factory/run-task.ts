// runTask brings a task forward without a person: read the facts, decide, act, and again.
// next-action.ts holds every decision about the order. What keeps a run from starting is a
// TaskError, everything after that is a result. Claude commits code, only this process pushes.

import { ScriptError } from "../shared/errors.ts";
import { git } from "../shared/git.ts";
import type { Out } from "../shared/output.ts";
import { SLUG } from "../shared/task-slug.ts";
import { TaskError, TaskUsageError } from "../task/errors.ts";
import { NEXT_ACTION } from "../task/list.ts";
import { numbered } from "../task/plan-phases.ts";
import { tokenSource } from "../task/pull-requests.ts";
import type { PullInfo } from "../task/pull-requests.ts";
import { runImplement } from "../task/run.ts";
import type { RunDeps, RunOptions, RunResult } from "../task/run.ts";
import { prepareTask } from "../task/start.ts";
import type { Task } from "../task/start.ts";
import type { TaskState } from "../task/status.ts";
import { readFacts } from "./facts.ts";
import { pushBranch, saveTask } from "./git-queue.ts";
import type { Clone } from "./git-queue.ts";
import { nextAction } from "./next-action.ts";

export type TaskResult =
  /** openForHuman: the open phases without a code repository. */
  | { outcome: "handed_over"; pulls: PullInfo[]; openForHuman: number[] }
  | { outcome: "blocked"; reason: string; pulls: PullInfo[]; sessionId?: string }
  | { outcome: "quota"; reason: string; resetsAt: Date | null };

export type TaskOptions = Omit<RunOptions, "phase" | "phases">;
export type TaskDeps = Omit<RunDeps, "onPhases">;

/** The call is the approval of the plan, but only for a task that has come this far. */
const READY: readonly TaskState[] = ["outline", "plan", "implementing"];

function checkState({ slug, state }: Task) {
  if (READY.includes(state)) return;
  const next = NEXT_ACTION[state];
  throw new TaskError(`tasks/${slug} is at ${state}, a run needs ${READY.join(", ")}${next ? `; next: ${next}` : ""}`);
}

/** A phase for a person cannot wait until the end when code phases build on it. */
function checkOrder({ slug, document, phases }: Task) {
  const open = phases.filter((phase) => !phase.done);
  const first = open.findIndex((phase) => !phase.repositories?.length);
  const later = open.slice(first + 1).find((phase) => phase.repositories?.length);
  if (first === -1 || !later) return;
  const { number, title } = open[first];
  throw new TaskError(
    `phase ${number} "${title}" of tasks/${slug}/${document.name} changes no code repository (Repositories: none) and stands before the open phase ${later.number}; ` +
    "do it and check it off, or move it behind the code phases",
  );
}

/** The clones the run pushes, each with the token of its account and of no other. */
function clonesOf({ context, binding, main }: Task) {
  const token = tokenSource(undefined, main);
  const cloneOf = ({ name, path, branch, account }: Task["context"]["self"]): Clone => {
    if (account === undefined) return { name, path, branch };
    const value = token(account);
    if (!value) throw new TaskError(`no token for the GitHub account ${account} of ${name}; log in with: gh auth login`);
    return { name, path, branch, token: value };
  };
  return {
    docs: cloneOf(context.self),
    code: context.repositories.filter((entry) => binding.repositories.includes(entry.name)).map(cloneOf),
  };
}

/** Push the code, then commit and push the task folder. Returns the problems or null. */
function publisher(task: Task) {
  const { slug, binding } = task;
  const { docs, code } = clonesOf(task);
  const current = git(docs.path, "branch", "--show-current").stdout;
  if (current !== docs.branch) throw new TaskError(`${docs.name} is on ${current || "a detached HEAD"}; a run needs ${docs.branch}`);
  return async (what: string) => {
    const problems: (string | null)[] = [];
    for (const clone of code) problems.push(await pushBranch(clone, binding.branch!));
    problems.push(await saveTask(docs, slug, `${slug}: ${what}`));
    return problems.filter(Boolean).join("; ") || null;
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
  const task = await prepareTask(cwd, slug, "run");
  checkState(task);
  let facts = readFacts(task);
  checkOrder(task);
  const publish = publisher(task);
  for (;;) {
    const action = nextAction(facts);
    if (action.do === "block") return { outcome: "blocked", reason: action.reason, pulls: [] };
    out(`factory run: ${slug}, ${action.reason}\n`);
    const result = await runImplement(cwd, slug, { ...options, phases: action.phases }, {
      ...deps, out,
      async onPhases(done) {
        const problem = await publish(`${numbered(done)} done`);
        out(problem ? `  not pushed yet: ${problem}\n` : `  ${numbered(done)} pushed\n`);
      },
    });
    // Also after a failure: the test protocol explains it.
    const end = endOf(result, await publish("task files after the session"));
    if (end) return end;
    try {
      facts = readFacts(await prepareTask(cwd, slug, "run"));
    } catch (error) {
      if (!(error instanceof ScriptError)) throw error;
      return { outcome: "blocked", reason: error.message, pulls: [] };
    }
  }
}
