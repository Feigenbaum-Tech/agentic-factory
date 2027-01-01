// Several tasks with one code phase each, by default four for issues 50 to 53, and one factory for all of them: the
// loop in this process, where a minute passes at once, or daemon.ts as a process of its own.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach } from "node:test";

import { checkWorkspace } from "../../core/bin/daemon/check.ts";
import { runsOf } from "../../core/bin/daemon/home.ts";
import { runLoop } from "../../core/bin/daemon/loop.ts";
import { systemClock } from "../../core/bin/factory/time-limit.ts";
import { readTurn } from "../../core/bin/factory/turn.ts";
import { PLAN_NAME, addTask, setupComputer, setupFactoryWorkspace } from "./daemon-workspace.mjs";
import { changeGh, issue } from "./fake-gh.mjs";
import { fastClock } from "./fast-clock.mjs";
import { init, result } from "./session-events.mjs";
import { git } from "./workspace-repos.mjs";

export const REPO = "acme/team-docs";
export const NUMBERS = [50, 51, 52, 53];
const PLAN = "# Plan\n\n## Phase 1: Export\n\nRepositories: product-a\n\n- [ ] Tests pass\n";

/** Set up the tasks before the tests of this file, everything as at the beginning before each, and remove them at the end. plan: of every task; system: github or jira. ws and computer are there once the tests run. */
export function parallelTasks({ plan = PLAN, system = "github", numbers = NUMBERS } = {}) {
  // findSessions looks at every process of the machine, also at those of other test runs.
  const run = randomUUID().slice(0, 8);
  const saved = { ...process.env };
  let bases;
  const slugOf = (number) => `${system === "jira" ? "KEY-" : ""}${number}-parallel-${run}`;
  const tasks = {
    ws: null, computer: null, slugOf,
    /** How often the loop has begun to look for merged tasks: only when the pass before that is over. */
    passes: 0,
    at: (name) => join(tasks.ws.scratch, name),
    /** The worktree of a task; only the first one has it from the beginning. */
    code: (number) => join(tasks.ws.workspace, "worktrees", "product-a", slugOf(number)),
    labels: () => NUMBERS.map((number) => tasks.computer.labels(number).join()),
    /** Whether the factory has ended these runs. */
    over: (...numbers) => numbers.every((number) => ["factory:review", "factory:blocked"].includes(tasks.computer.labels(number).join())),
    release: (...numbers) => tasks.computer.setIssues(...NUMBERS.map((number) => issue(REPO, number, numbers.includes(number) ? ["factory:ready"] : []))),
    implemented: () => tasks.computer.claudeCalls().filter(({ step }) => step === "implement"),
    play: (sessions) => tasks.computer.play(Object.fromEntries(Object.entries(sessions).map(([number, steps]) => [slugOf(number), steps]))),
    /** A step of a session that goes on once the file is there, and fails after a minute. */
    until: (path) => ({ run: ["sh", "-c", `for i in $(seq 1200); do [ -e '${path}' ] && exit 0; sleep 0.05; done; exit 1`] }),

    /** The sessions of a task up to its pull request, after these steps. */
    finished(number, before = []) {
      const { ws, code } = tasks;
      const answer = (more) => ({ line: result({ structured_output: { result: "passed", reason: null, ...more } }) });
      return {
        implement: [
          { line: init }, ...before,
          { run: ["sh", "-c", `cd '${code(number)}' && echo export > ${number}.txt && git add -A && git commit -q -m export`] },
          { write: [join(ws.docs, "tasks", slugOf(number), PLAN_NAME), plan.replace("## Phase", "## ✅ Phase")] },
          answer(),
        ],
        review: [
          { line: init },
          { run: ["sh", "-c", `echo "reviewed 2026-12-29 14:10 · product-a $(git -C '${code(number)}' rev-parse --short HEAD)" > 'tasks/${slugOf(number)}/07-review.md'`] },
          answer({ defects: [], notes: [] }),
        ],
        pr: [
          { line: init },
          { write: [join(ws.docs, "tasks", slugOf(number), "pr-description-product-a.md"), "## Export\n"] },
          answer({ pulls: [{ repository: "product-a", title: `Export ${number}` }] }),
        ],
      };
    },

    /** Merge the pull request of a task as GitHub does; squash also deletes the branch. */
    merge(number, name, { squash = false, at: mergedAt = "2026-12-28T10:00:00Z" } = {}) {
      const { ws: { env }, at, computer } = tasks;
      const branch = slugOf(number);
      const seed = at(`seeds/${name}`);
      git(seed, ["fetch", "-q", "origin"], env);
      git(seed, ["checkout", "-q", "-B", "main", "origin/main"], env);
      git(seed, ["merge", "-q", ...(squash ? ["--squash"] : ["--no-ff", "--no-edit"]), `origin/${branch}`], env);
      if (squash) git(seed, ["commit", "-q", "-m", "squashed"], env);
      git(seed, ["push", "-q", "origin", "main", ...(squash ? [`:${branch}`] : [])], env);
      changeGh(computer.ghState, ({ pulls }) => { Object.assign(pulls.find(({ repo, head }) => repo === `acme/${name}` && head === branch), { state: "MERGED", mergedAt }); });
    },

    /** The next run of this task creates its worktree and runs this command there. */
    setUpWith(number, command) {
      const { ws, code } = tasks;
      if (existsSync(code(number))) git(join(ws.workspace, "repos/product-a"), ["worktree", "remove", "--force", code(number)], ws.env);
      mkdirSync(join(ws.docs, ".agentic-factory/worktree-repos"), { recursive: true });
      writeFileSync(join(ws.docs, ".agentic-factory/worktree-repos/product-a.json"), JSON.stringify({ copy: [], commands: [command] }));
    },

    /**
     * Run the loop until done() holds at the start of a pause. runOne: in place of runTask; onMinute gets what status shows.
     * folder, env and host: of another computer that works for the same tickets. maintain: gets the arguments of maintain(); without it no care of the knowledge may begin.
     */
    async loop(done, runOne, { onMinute = () => {}, listens = async () => false, requested = () => null, now = () => new Date(), folder: docs = tasks.ws.docs, env = tasks.computer.env, host = "one", maintain } = {}) {
      const { at } = tasks;
      let cared = false;
      let report = "";
      let state;
      let minutes = 0;
      const stop = new AbortController();
      const out = (text) => { report += text; };
      await runLoop([docs], {
        clock: {
          now: systemClock.now,
          after(_ms, next) {
            assert.ok(minutes < 500, report);
            if (done()) stop.abort();
            return systemClock.after(20, () => {
              minutes += 1;
              onMinute(state);
              next();
            });
          },
        },
        now, stop: stop.signal, out, save: (value) => { state = value; }, firstRound() {}, requested, openRuns: [], keep() {},
        listens, runsOf: (folder) => runsOf(env, folder),
        async check(folder) {
          const checked = await checkWorkspace(folder, env, new Date());
          const { tracker } = checked.workspace ?? {};
          if (tracker) {
            const { knows } = tracker;
            tracker.knows = (event) => {
              if (event === "merged") tasks.passes += 1;
              return knows(event);
            };
          }
          return checked;
        },
        turn: (folder, slug) => readTurn(folder, slug, runsOf(env, folder)),
        host,
        async maintain(folder, options, session) {
          cared = true;
          return maintain(folder, env, { out, session: { ...session, claude: at("bin/claude") }, now, host, weekly: true }, options);
        },
        runTask: (folder, slug, options, session, onStep) => runOne(folder, slug, { ...options, runs: runsOf(env, folder) }, { out, session: { ...session, env, claude: at("bin/claude"), clock: fastClock() }, onStep }),
      });
      assert.equal(cared && !maintain, false, "no care of the knowledge begins by accident");
      return report;
    },
  };

  before(() => {
    const ws = setupFactoryWorkspace({ slug: slugOf(numbers[0]), number: numbers[0], plan, system });
    for (const number of numbers.slice(1)) addTask(ws, { slug: slugOf(number), number, plan });
    Object.assign(tasks, { ws, computer: setupComputer(ws) });
    Object.assign(process.env, tasks.computer.env);
    bases = { docs: git(ws.docs, ["rev-parse", "HEAD"], ws.env), code: git(tasks.code(numbers[0]), ["rev-parse", "HEAD"], ws.env) };
  });

  after(() => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    rmSync(tasks.ws.scratch, { recursive: true, force: true });
  });

  beforeEach(() => {
    const { ws, at } = tasks;
    const remote = at("remotes/product-a.git");
    for (const slug of numbers.map(slugOf)) if (git(remote, ["branch", "--list", slug], ws.env)) git(remote, ["branch", "-D", slug], ws.env);
    for (const path of numbers.map(tasks.code).filter((item) => existsSync(item))) {
      git(path, ["reset", "-q", "--hard", bases.code], ws.env);
      git(path, ["clean", "-qfd"], ws.env);
      git(path, ["fetch", "-q", "--prune", "origin"], ws.env);
    }
    git(ws.docs, ["reset", "-q", "--hard", bases.docs], ws.env);
    git(ws.docs, ["clean", "-qfd"], ws.env);
    git(ws.docs, ["push", "-q", "--force", "origin", "main"], ws.env);
    for (const name of ["state", "config", "claude-calls", "docker-calls", "begun"]) rmSync(at(name), { recursive: true, force: true });
    mkdirSync(at("begun"));
    tasks.computer.installGh();
  });
  return tasks;
}
