// What happens before the first step of a run: check that it may start, take over what origin
// has, push what only this computer has, and create missing worktrees. So it does not matter
// on which computer the task began or who worked on its branch meanwhile. Everything that keeps
// the run from starting is a ScriptError (exit 2).

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { entryExists } from "../shared/files.ts";
import { git } from "../shared/git.ts";
import type { Out } from "../shared/output.ts";
import { branchPrefix } from "../shared/team-settings.ts";
import { bind, prepareBind } from "../task/bind.ts";
import { currentBranch, worktreeOf } from "../task/check-git.ts";
import { shellWord } from "../task/check-run.ts";
import { TaskError } from "../task/errors.ts";
import { githubSlug, tokenSource } from "../task/pull-requests.ts";
import { refuseChanges, refuseSecondSession } from "../task/run.ts";
import { documentationWorkspace, phaseRepositories, prepareTask } from "../task/start.ts";
import type { Task } from "../task/start.ts";
import type { RunCommand } from "../worktree/create.ts";
import { passedEnv } from "./command.ts";
import type { Env } from "./command.ts";
import { NoAnswerError } from "./errors.ts";
import { publishBranch } from "./pull-request.ts";
import type { CodeClone } from "./pull-request.ts";
import { compareBranch, fastForward, inQueue, mergeDefault, saveTask, usesLfs } from "./git-queue.ts";
import type { BranchPlace, Clone } from "./git-queue.ts";
import { GROUP, endClaude, endRest, killAll } from "./processes.ts";
import { enter, stoppedBy } from "./shutdown.ts";
import { systemClock } from "./time-limit.ts";
import type { Clock } from "./time-limit.ts";
import { turnOf } from "./turn.ts";

export type Prepared = {
  task: Task;
  /** The Documentation Repo. */
  docs: Clone;
  /** The code repositories of the task; each has its worktree. */
  code: CodeClone[];
};

/** Whether the implementation can begin or go on with this task as it stands. The call is the approval of the plan. Throws TaskError. */
export function checkTask(task: Task) {
  const turn = turnOf(task);
  if (turn.do === "person") throw new TaskError(turn.reason);
  if (turn.do === "document") throw new TaskError(`tasks/${task.slug} is at ${task.state}; its ${turn.state} comes before the implementation`);
  checkOrder(task);
}

/** A phase for a person cannot wait until the end when code phases build on it. */
function checkOrder(task: Task) {
  const { slug, document, phases } = task;
  const open = phases.filter((phase) => !phase.done);
  // Throws: the phase does not say which repositories it changes.
  for (const phase of open) if (!phase.repositories) phaseRepositories(task, phase);
  const first = open.findIndex((phase) => !phase.repositories?.length);
  const later = open.slice(first + 1).find((phase) => phase.repositories?.length);
  if (first === -1 || !later) return;
  const { number, title } = open[first];
  throw new TaskError(
    `phase ${number} "${title}" of tasks/${slug}/${document.name} changes no code repository (Repositories: none) and stands before the open phase ${later.number}; ` +
    "do it and check it off, or move it behind the code phases",
  );
}

/** Makes a clone with the token of its account and of no other. */
function cloneSource(main: string) {
  const token = tokenSource(undefined, main);
  return async ({ name, path, branch, account }: Task["context"]["self"]): Promise<Clone> => {
    if (!entryExists(path)) throw new TaskError(`${name} is not cloned at ${path}; run: bun .agentic-toolkit/bin/workspace.ts sync`);
    if (account === undefined) return { name, path, branch };
    const value = await token(account);
    if (!value) throw new TaskError(`no token for the GitHub account ${account} of ${name}; log in with: gh auth login`);
    return { name, path, branch, token: value };
  };
}

/** A clone whose pull request can be opened; stops a run that could never reach its end. */
function onGithub(clone: Clone, url: string): CodeClone {
  const github = githubSlug(url);
  if (!github) throw new TaskError(`${clone.name} is not on github.com (${url}); a run opens its pull request there`);
  return { ...clone, github };
}

/** Every repository bound to the task or named by a phase, also by a finished one. */
function repositoriesOf({ slug, context, binding, phases }: Task) {
  const names = new Set([...binding.repositories, ...phases.flatMap((phase) => phase.repositories ?? [])]);
  return [...names].map((name) => {
    const entry = context.repositories.find((item) => item.name === name && item.role === "own");
    if (!entry) throw new TaskError(`tasks/${slug} names ${name}, which is not an own repository in .agentic-toolkit/workspace.json`);
    return entry;
  });
}

/** The clones of all these repositories, each with the token of its account. */
export async function codeClones(task: Task, cloneOf = cloneSource(task.main)): Promise<CodeClone[]> {
  const clones: CodeClone[] = [];
  for (const entry of repositoriesOf(task)) clones.push(onGithub(await cloneOf(entry), entry.url));
  return clones;
}

function check(problem: string | null) {
  if (problem) throw new TaskError(problem);
}

/** Throws TaskError when there is something else than the worktree of the task. */
function checkWorktree(clone: Clone, path: string, branch: string, slug: string) {
  if (!worktreeOf(path, clone.path) || currentBranch(path) !== branch) {
    throw new TaskError(`${path} is not a worktree of ${clone.name} on branch ${branch}; see: bun .agentic-toolkit/bin/task.ts check ${slug}`);
  }
}

/** worktree.ts is not part of every installation, so it is loaded only when it is needed. */
async function loadWorktreeScript(): Promise<typeof import("../worktree.ts")> {
  const url = new URL("../worktree.ts", import.meta.url);
  if (!existsSync(fileURLToPath(url))) {
    throw new TaskError("a missing worktree can only be created with .agentic-toolkit/bin/worktree.ts; rerun agentic-toolkit setup");
  }
  return import(url.href);
}

/** This file is there while a run sets up the worktree of the task, and stays when the run is ended meanwhile. */
const setupMark = (clone: Clone, slug: string) => join(clone.path, ".git", "agentic-toolkit", `setup-${slug}`);

const MINUTE = 60_000;
/** For all setup commands of a worktree together; what takes longer hangs. */
export const SETUP_MINUTES = 15;

/**
 * Runs the setup commands without blocking this process: they can take long, and the factory goes
 * on with its rounds. They cannot ask anything, their output goes to stderr, and a signal to this
 * process or the time limit ends them. entry: "NAME=value" of env that only these commands have.
 * onStop: called when a signal has kept a command from its end.
 */
function commandRunner(env: Record<string, string>, entry: string, clock: Clock, onStop: () => void): RunCommand {
  const until = clock.now() + SETUP_MINUTES * MINUTE;
  return (command, cwd) => new Promise((done) => {
    let stopped = stoppedBy();
    if (stopped) {
      onStop();
      done(`stopped by ${stopped}`);
      return;
    }
    const child = spawn(command, { cwd, env, shell: true, detached: GROUP, stdio: ["ignore", 2, 2] });
    const leave = enter({
      stop(signal) {
        stopped = signal;
        void endClaude(child, clock);
      },
      kill: () => killAll(child, entry),
    });
    let expired = false;
    const cancel = clock.after(until - clock.now(), () => {
      expired = true;
      void endClaude(child, clock);
    });
    const end = async (problem: string | null) => {
      cancel();
      if (stopped || expired) await endRest(entry, clock);
      if (stopped) onStop();
      leave();
      done(stopped ? `stopped by ${stopped}` : expired ? `time limit: the setup was ended after ${SETUP_MINUTES} minutes` : problem);
    };
    child.once("error", (error) => void end(error.message));
    child.once("exit", (code, signal) => void end(code === 0 ? null : `exit ${code ?? signal}`));
  });
}

/**
 * Create and bind the worktree and run its setup commands, which get no login. They can take
 * minutes, so the other runs can go on in the clone meanwhile.
 */
async function setUpWorktree({ main, slug }: Task, { clone, path, place }: { clone: Clone; path: string; place: BranchPlace }, out: Out, env: Env, clock: Clock) {
  const script = await loadWorktreeScript();
  // Everything is fetched already, with the token of the account; worktree.ts would ask without one.
  const args = [slug, "--repo", clone.name, "--no-sync", ...(place === "nowhere" ? ["--from", `refs/remotes/origin/${clone.branch}`] : [])];
  const ghConfigDir = mkdtempSync(join(tmpdir(), "factory-gh-"));
  let stopped = false;
  const mark = setupMark(clone, slug);
  mkdirSync(dirname(mark), { recursive: true });
  writeFileSync(mark, "");
  try {
    const planned = await script.plan(args, main);
    if (planned.help || planned.listStale) return; // never with these arguments
    let status = await inQueue(clone.path, async () => script.addWorktree(planned, { out, noHooks: true }));
    let reason = "see above";
    if (!status) {
      const runCommand = commandRunner({ ...passedEnv(env), GH_CONFIG_DIR: ghConfigDir, GIT_TERMINAL_PROMPT: "0" }, `GH_CONFIG_DIR=${ghConfigDir}`, clock, () => { stopped = true; });
      status = await script.setUp(planned, {
        out,
        async run(command, folder) {
          const problem = await runCommand(command, folder);
          if (problem) reason = `${command}: ${problem}`;
          return problem;
        },
      });
    }
    if (!stopped) rmSync(mark);
    if (status) throw new TaskError(`the worktree ${path} was created, but its setup failed (${reason}); finish the setup there, then start the run again`);
  } finally {
    // Without a worktree nothing is half set up; the mark would turn one made by hand later into an interrupted one.
    if (!entryExists(path)) rmSync(mark, { force: true });
    rmSync(ghConfigDir, { recursive: true, force: true });
  }
}

/**
 * Merge what origin has into the checkout of the Documentation Repo. Throws TaskError when it is
 * not on its default branch, holds an open merge or open files that are in the way; then
 * everything stays as it was. NoAnswerError: origin did not answer.
 */
export async function takeOverDocs(cwd: string) {
  const { main, context } = await documentationWorkspace(cwd, "run");
  const cloneOf = cloneSource(main);
  const docs = await cloneOf(context.self);
  // In the queue: while another run merges there, its merge looks like one that is not finished.
  check(await inQueue(docs.path, async () => branchProblem(docs)));
  const unmerged = await mergeDefault(docs);
  if (unmerged?.passing) throw new NoAnswerError(unmerged.problem);
  check(unmerged?.problem ?? null);
  return { main, docs, cloneOf };
}

export type TakenOver = Awaited<ReturnType<typeof takeOverDocs>>;

/** Why the checkout of the Documentation Repo cannot take over what origin has, as far as it shows without asking. */
export function branchProblem({ name, path, branch }: Pick<Clone, "name" | "path" | "branch">): string | null {
  const current = git(path, "branch", "--show-current").stdout;
  if (current !== branch) return `${name} is on ${current || "a detached HEAD"}; a run needs ${branch}`;
  return git(path, "rev-parse", "--verify", "--quiet", "MERGE_HEAD").status === 0 ? `a merge is not finished in ${name}; commit it or end it with git merge --abort` : null;
}

/**
 * Prepare a run. `interrupted`: a session waits to be continued, so uncommitted files in the
 * worktrees belong to it and stay. No branch and no worktree changes before every repository
 * is checked. The task folder is committed last: its check marks must not reach origin before
 * the code they stand for. taken: what takeOverDocs has given, when the caller has asked already.
 */
export async function prepare(cwd: string, slug: string, { interrupted, out, env, clock = systemClock, taken }: { interrupted: boolean; out: Out; env: Env; clock?: Clock; taken?: TakenOver }): Promise<Prepared> {
  refuseSecondSession(cwd, slug);
  const { main, docs, cloneOf } = taken ?? await takeOverDocs(cwd);

  // Only now: the task may have been created or continued on another computer.
  const task = await prepareTask(cwd, slug, "run");
  checkTask(task);
  const branch = task.binding.branch ?? `${branchPrefix(main)}${slug}`;
  const repositories = (await codeClones(task, cloneOf)).map((clone) => {
    const path = join(task.context.workspaceRoot, "worktrees", clone.name, slug);
    return { clone, path, present: entryExists(path) };
  });
  const present = repositories.filter((item) => item.present);
  for (const { clone, path } of present) {
    const mark = setupMark(clone, slug);
    if (existsSync(mark)) {
      throw new TaskError(`the setup of the worktree ${path} was interrupted, or another run is still at it. If none is, remove the worktree with: ` +
        `git -C ${shellWord(clone.path)} worktree remove --force --force ${shellWord(path)}; the next run creates it again. Or finish the setup there and delete ${mark}`);
    }
    checkWorktree(clone, path, branch, slug);
  }
  if (!interrupted) refuseChanges(present.map(({ clone, path }) => ({ repository: clone.name, path })), slug);
  const problems: string[] = [];
  const compared: ((typeof repositories)[number] & { place: BranchPlace })[] = [];
  for (const item of repositories) {
    const result = await compareBranch(item.clone, branch);
    if ("problem" in result) problems.push(result.problem);
    // The pre-push hook of Git LFS uploads the files, and no hook runs here.
    else if (await usesLfs(item.clone)) problems.push(`${item.clone.name} keeps files in Git LFS, which a run cannot push`);
    else compared.push({ ...item, place: result.place });
  }
  check(problems.join("; ") || null);

  for (const item of compared) {
    const { clone, present, place } = item;
    if (place === "here_behind") {
      check(await fastForward(clone, branch));
      out(`  ${clone.name}: took over new commits of ${branch} from origin\n`);
    }
    if (place === "here_ahead" || place === "only_here") check(await publishBranch(clone, branch, out));
    if (present && !task.binding.repositories.includes(clone.name)) bind(prepareBind(main, slug, clone.name), { out });
    if (!present) await setUpWorktree(task, item, out, env, clock);
  }
  check(await saveTask(docs, slug, `${slug}: task files before the run`));
  return { task: await prepareTask(cwd, slug, "run"), docs, code: repositories.map((item) => item.clone) };
}
