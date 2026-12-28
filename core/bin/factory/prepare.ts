// What happens before the first step of a run: check that it may start, take over what origin
// has, push what only this computer has, and create missing worktrees. So it does not matter
// on which computer the task began or who worked on its branch meanwhile. Everything that keeps
// the run from starting is a ScriptError (exit 2).

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { entryExists } from "../shared/files.ts";
import { git } from "../shared/git.ts";
import type { Out } from "../shared/output.ts";
import { branchPrefix } from "../shared/team-settings.ts";
import { bind, prepareBind } from "../task/bind.ts";
import { currentBranch, worktreeOf } from "../task/check-git.ts";
import { TaskError } from "../task/errors.ts";
import { NEXT_ACTION } from "../task/list.ts";
import { githubSlug, tokenSource } from "../task/pull-requests.ts";
import { refuseChanges, refuseSecondSession } from "../task/run.ts";
import { documentationWorkspace, phaseRepositories, prepareTask } from "../task/start.ts";
import type { Task } from "../task/start.ts";
import type { TaskState } from "../task/status.ts";
import type { RunCommand } from "../worktree/create.ts";
import { passedEnv } from "./command.ts";
import type { Env } from "./command.ts";
import { publishBranch } from "./pull-request.ts";
import type { CodeClone } from "./pull-request.ts";
import { compareBranch, fastForward, inQueue, mergeDefault, saveTask, usesLfs } from "./git-queue.ts";
import type { BranchPlace, Clone } from "./git-queue.ts";
import { GROUP, endClaude, endRest, findWorktreeAdd, killAll } from "./processes.ts";
import { enter, signalsArrive, stoppedBy } from "./shutdown.ts";
import { systemClock } from "./time-limit.ts";
import type { Clock } from "./time-limit.ts";

export type Prepared = {
  task: Task;
  /** The Documentation Repo. */
  docs: Clone;
  /** The code repositories of the task; each has its worktree. */
  code: CodeClone[];
};

/** The call is the approval of the plan, but only for a task that has come this far. */
const READY: readonly TaskState[] = ["outline", "plan", "implementing", "review", "pr"];

function checkState({ slug, state }: Task) {
  if (READY.includes(state)) return;
  const next = NEXT_ACTION[state];
  throw new TaskError(`tasks/${slug} is at ${state}, a run needs ${READY.join(", ")}${next ? `; next: ${next}` : ""}`);
}

/** Whether a run can begin with this task as it stands. Throws TaskError. */
export function checkTask(task: Task) {
  checkState(task);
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
  return ({ name, path, branch, account }: Task["context"]["self"]): Clone => {
    if (!entryExists(path)) throw new TaskError(`${name} is not cloned at ${path}; run: bun .agentic-toolkit/bin/workspace.ts sync`);
    if (account === undefined) return { name, path, branch };
    const value = token(account);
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

function check(problem: string | null) {
  if (problem) throw new TaskError(problem);
}

/** worktree.ts is not part of every installation, so it is loaded only when it is needed. */
async function loadWorktreeScript(): Promise<typeof import("../worktree.ts")> {
  const url = new URL("../worktree.ts", import.meta.url);
  if (!existsSync(fileURLToPath(url))) {
    throw new TaskError("a missing worktree can only be created with .agentic-toolkit/bin/worktree.ts; rerun agentic-toolkit setup");
  }
  return import(url.href);
}

/**
 * This file is there while a run sets up the worktree of the task. A run that finds it was
 * ended in the middle, also by a power cut, and the worktree is not complete. It holds the entry
 * of the environment by which the setup commands of that run are found.
 */
const setupMark = (clone: Clone, slug: string) => join(clone.path, ".git", "agentic-toolkit", `setup-${slug}`);
const MARK_VARIABLE = "GH_CONFIG_DIR";

const MINUTE = 60_000;
/** A setup command that takes longer hangs. */
export const COMMAND_MINUTES = 60;
/** How long a run waits for the Git of a killed one. */
const CHECKOUT_MINUTES = 10;

/**
 * Clear up after a run that was killed while it set up this worktree: end its commands, which
 * would work beside the repeated ones, and remove a worktree that Git has not checked out completely.
 */
async function clearSetup(clone: Clone, path: string, mark: string, out: Out, clock: Clock) {
  const entry = readFileSync(mark, "utf8");
  // A power cut can leave the file empty, and an empty entry would match every process.
  const left = entry.startsWith(`${MARK_VARIABLE}=`) ? await endRest(entry, clock) : [];
  if (left.length) throw new TaskError(`cannot end the setup commands of an earlier run in ${path} (PID ${left.join(", ")})`);
  // When only the run was killed, its Git goes on: it completes the worktree or removes it again.
  const until = clock.now() + CHECKOUT_MINUTES * MINUTE;
  while (findWorktreeAdd(path).length) {
    if (clock.now() >= until) throw new TaskError(`Git still checks out ${path} for an earlier run; start the run again when it has ended`);
    await new Promise<void>((done) => { clock.after(100, done); });
  }
  // Git writes the index last. Without one nobody has worked there, and all files would count as deleted.
  if (!worktreeOf(path, clone.path) || existsSync(join(git(path, "rev-parse", "--absolute-git-dir").stdout, "index"))) return;
  const removed = git(clone.path, "worktree", "remove", "--force", "--force", path);
  check(removed.status === 0 ? null : `cannot remove the incomplete worktree ${path}: ${removed.stderr}`);
  rmSync(mark);
  out(`  ${clone.name}: the checkout of its worktree was interrupted and is repeated\n`);
}

/**
 * Runs the setup commands without blocking this process: they can take long, and the factory goes
 * on with its rounds. They cannot ask anything, their output goes to stderr, and a signal to this
 * process or the time limit ends them. entry: "NAME=value" of env that only these commands have.
 */
const commandRunner = (env: Record<string, string>, entry: string, clock: Clock): RunCommand => (command, cwd) => new Promise((done) => {
  let stopped = stoppedBy();
  if (stopped) {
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
  const cancel = clock.after(COMMAND_MINUTES * MINUTE, () => {
    expired = true;
    void endClaude(child, clock);
  });
  const end = async (problem: string | null) => {
    cancel();
    if (expired) await endRest(entry, clock);
    leave();
    done(stopped ? `stopped by ${stopped}` : expired ? `time limit: ended after ${COMMAND_MINUTES} minutes` : problem);
  };
  child.once("error", (error) => void end(error.message));
  child.once("exit", (code, signal) => void end(code === 0 ? null : `exit ${code ?? signal}`));
});

/** Create and bind the worktree unless it is present, and run its setup commands, which get no login. */
async function setUpWorktree({ main, slug }: Task, { clone, path, present, place }: { clone: Clone; path: string; present: boolean; place: BranchPlace }, out: Out, env: Env, clock: Clock) {
  const script = await loadWorktreeScript();
  // Everything is fetched already, with the token of the account; worktree.ts would ask without one.
  const args = [slug, "--repo", clone.name, "--no-sync", ...(place === "nowhere" ? ["--from", `refs/remotes/origin/${clone.branch}`] : [])];
  const ghConfigDir = mkdtempSync(join(tmpdir(), "factory-gh-"));
  const entry = `${MARK_VARIABLE}=${ghConfigDir}`;
  const unattended = commandRunner({ ...passedEnv(env), [MARK_VARIABLE]: ghConfigDir, GIT_TERMINAL_PROMPT: "0" }, entry, clock);
  const mark = setupMark(clone, slug);
  mkdirSync(dirname(mark), { recursive: true });
  writeFileSync(mark, entry);
  try {
    const status = await inQueue(clone.path, async () => {
      if (present) return script.setUp({ root: clone.path, path, ...script.loadBootstrap(main, script.repoBootstrapPath(clone.name)) }, { out, unattended });
      const planned = await script.plan(args, main);
      if (planned.help || planned.listStale) return 0; // never with these arguments
      return script.execute(planned, { out, unattended });
    });
    await signalsArrive();
    if (!status || !stoppedBy()) rmSync(mark);
    if (status) throw new TaskError(`the worktree ${path} was created, but its setup failed (see above); finish the setup there, then start the run again`);
  } finally {
    // Without a worktree nothing is half set up; the mark would turn one made by hand later into an interrupted one.
    if (!entryExists(path)) rmSync(mark, { force: true });
    rmSync(ghConfigDir, { recursive: true, force: true });
  }
}

/**
 * Merge what origin has into the checkout of the Documentation Repo. Throws TaskError when it is
 * not on its default branch, holds an open merge or open files that are in the way; then
 * everything stays as it was.
 */
export async function takeOverDocs(cwd: string) {
  const { main, context } = await documentationWorkspace(cwd, "run");
  const cloneOf = cloneSource(main);
  const docs = cloneOf(context.self);
  check(branchProblem(docs));
  check(await mergeDefault(docs));
  return { main, docs, cloneOf };
}

/** Why the checkout of the Documentation Repo cannot take over what origin has, as far as it shows without asking. */
export function branchProblem({ name, path, branch }: Pick<Clone, "name" | "path" | "branch">): string | null {
  const current = git(path, "branch", "--show-current").stdout;
  if (current !== branch) return `${name} is on ${current || "a detached HEAD"}; a run needs ${branch}`;
  return git(path, "rev-parse", "--verify", "--quiet", "MERGE_HEAD").status === 0 ? `a merge is not finished in ${name}; commit it or end it with git merge --abort` : null;
}

/**
 * Prepare a run. `interrupted`: a session waits to be continued, so uncommitted files in the
 * worktrees belong to it and stay. No branch and no worktree changes before every repository
 * is checked, except for what a killed setup has left behind. The task folder is committed last:
 * its check marks must not reach origin before the code they stand for.
 */
export async function prepare(cwd: string, slug: string, { interrupted, out, env, clock = systemClock }: { interrupted: boolean; out: Out; env: Env; clock?: Clock }): Promise<Prepared> {
  refuseSecondSession(slug);
  const { main, docs, cloneOf } = await takeOverDocs(cwd);

  // Only now: the task may have been created or continued on another computer.
  const task = await prepareTask(cwd, slug, "run");
  checkTask(task);
  const branch = task.binding.branch ?? `${branchPrefix(main)}${slug}`;
  const places = repositoriesOf(task).map((entry) => (
    { clone: onGithub(cloneOf(entry), entry.url), path: join(task.context.workspaceRoot, "worktrees", entry.name, slug) }
  ));
  for (const { clone, path } of places) {
    const mark = setupMark(clone, slug);
    if (existsSync(mark)) await clearSetup(clone, path, mark, out, clock);
  }
  const repositories = places.map(({ clone, path }) => {
    const present = entryExists(path);
    return { clone, path, present, unfinished: present && existsSync(setupMark(clone, slug)) };
  });
  const present = repositories.filter((item) => item.present);
  for (const { clone, path } of present) {
    if (!worktreeOf(path, clone.path) || currentBranch(path) !== branch) {
      throw new TaskError(`${path} is not a worktree of ${clone.name} on branch ${branch}; see: bun .agentic-toolkit/bin/task.ts check ${slug}`);
    }
  }
  // No session has worked yet in a worktree without its whole setup.
  refuseChanges(present.filter(({ unfinished }) => unfinished || !interrupted).map(({ clone, path }) => ({ repository: clone.name, path })), slug);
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
    const { clone, present, unfinished, place } = item;
    if (place === "here_behind") {
      check(await fastForward(clone, branch));
      out(`  ${clone.name}: took over new commits of ${branch} from origin\n`);
    }
    if (place === "here_ahead" || place === "only_here") check(await publishBranch(clone, branch, out));
    if (present && !task.binding.repositories.includes(clone.name)) bind(prepareBind(main, slug, clone.name), { out });
    if (unfinished) out(`  ${clone.name}: the setup of its worktree was interrupted and is repeated\n`);
    if (!present || unfinished) await setUpWorktree(task, item, out, env, clock);
  }
  check(await saveTask(docs, slug, `${slug}: task files before the run`));
  return { task: await prepareTask(cwd, slug, "run"), docs, code: repositories.map((item) => item.clone) };
}
