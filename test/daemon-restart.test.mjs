// The end of the factory in the middle of a run, and its next start: daemon.ts as a process of its
// own, with real Git and the stand-ins of fixtures/daemon-workspace.mjs. One factory per computer.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { PLAN_NAME, setupComputer, setupFactoryWorkspace } from "./fixtures/daemon-workspace.mjs";
import { issue } from "./fixtures/fake-gh.mjs";
import { init, result } from "./fixtures/session-events.mjs";
import { git } from "./fixtures/workspace-repos.mjs";

// findSessions looks at every process of the machine, also at those of other test runs.
const SLUG = `50-restart-${randomUUID().slice(0, 8)}`;
const PLAN = "# Plan\n\n## Phase 1: Export\n\nRepositories: product-a\n\n- [ ] Tests pass\n\n## Phase 2: View\n\nRepositories: product-a\n\n- [ ] Tests pass\n\n## Phase 3: Roll out\n\nRepositories: none\n\n- [ ] Done\n";
const needsProc = { skip: !existsSync("/proc/self/environ") };

let ws;
/** Another workspace with a task of the same slug, for another owner. */
let other;
let computer;
let bases;

const lock = () => join(ws.scratch, "state", "agentic-factory", "lock.json");
const at = (name) => join(ws.scratch, name);
const pidIn = (path) => (existsSync(path) ? Number(readFileSync(path, "utf8")) : 0);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const code = () => ws.worktree("product-a");
const remote = () => join(ws.scratch, "remotes", "product-a.git");
const originHead = () => git(remote(), ["for-each-ref", "--format=%(objectname)", `refs/heads/${SLUG}`], ws.env);
const codeHead = () => git(code(), ["rev-parse", "HEAD"], ws.env);
const implemented = () => computer.claudeCalls().filter(({ step }) => step === "implement");

const commit = (file) => [
  { write: [join(code(), file), `${file}\n`] },
  { run: ["git", "-C", code(), "add", "-A"] },
  { run: ["git", "-C", code(), "commit", "-q", "-m", file] },
];
const mark = (...numbers) => ({
  write: [join(ws.docs, "tasks", SLUG, PLAN_NAME), numbers.reduce((text, number) => text.replace(`## Phase ${number}`, `## ✅ Phase ${number}`), PLAN)],
});
const answer = (more) => ({ line: result({ structured_output: { result: "passed", reason: null, ...more } }) });
const play = (implement) => computer.play({
  implement: [{ line: init }, ...implement],
  review: [
    { line: init },
    { run: ["sh", "-c", `echo "reviewed 2026-12-27 14:10 · product-a $(git -C ../../worktrees/product-a/${SLUG} rev-parse --short HEAD)" > 'tasks/${SLUG}/07-review.md'`] },
    answer({ defects: [], notes: [] }),
  ],
  pr: [
    { line: init },
    { write: [join(ws.docs, "tasks", SLUG, "pr-description-product-a.md"), "## Export\n"] },
    answer({ pulls: [{ repository: "product-a", title: "Export" }] }),
  ],
});

/** Start the factory and wait until claude, with phase 1 done, works on phase 2. */
async function untilPhase2(...more) {
  rmSync(at("claude.pid"), { force: true });
  play([...commit("export.txt"), mark(1), { write: [join(code(), "half.txt"), "half\n"] }, ...more, { pid: at("claude.pid") }, { sleep: 60_000 }]);
  const started = await computer.startDaemon(() => pidIn(at("claude.pid")));
  return { ...started, claude: pidIn(at("claude.pid")) };
}

/** Start the factory again: it finishes the task in the same session, which finds this commit of phase 1 on origin and the work intact. */
async function goesOn(phase1) {
  rmSync(at("seen"), { force: true });
  play([
    { run: ["sh", "-c", `{ git --git-dir '${remote()}' rev-parse 'refs/heads/${SLUG}'; git -C '${code()}' rev-parse HEAD; git -C '${code()}' status --porcelain; cat '${code()}/half.txt'; ` +
      `grep -c '^## ✅' 'tasks/${SLUG}/${PLAN_NAME}'; } > '${at("seen")}' 2>&1`] },
    ...commit("view.txt"), mark(1, 2), answer()]);
  const { child, ended } = await computer.startDaemon(() => computer.labels(50).join() === "factory:review");
  child.kill("SIGTERM");
  await ended;
  assert.deepEqual(readFileSync(at("seen"), "utf8").trimEnd().split("\n"), [phase1, phase1, "?? half.txt", "half", "1"], "when the session went on");
  const [first, second, ...more] = implemented();
  assert.deepEqual([first.how, second.how, second.session, more], ["--session-id", "--resume", first.session, []]);
  assert.notEqual(second.project, first.project, "containers of its own");
  assert.equal(git(remote(), ["show", `${SLUG}:half.txt`], ws.env), "half", "the open file was still there");
  assert.equal(computer.events(50).at(-1).event, "handed_over");
}

const stop = async ({ child, ended }) => {
  child.kill("SIGTERM");
  assert.equal(await ended, "SIGTERM");
};

before(() => {
  ws = setupFactoryWorkspace({ slug: SLUG, plan: PLAN });
  other = setupFactoryWorkspace({ slug: SLUG, plan: PLAN, owner: "globex", computer: ws.scratch });
  git(ws.scratch, ["config", "--global", `url.${join(other.scratch, "remotes")}/.insteadOf`, "https://github.com/globex/"], ws.env);
  computer = setupComputer(ws);
  bases = { docs: git(ws.docs, ["rev-parse", "HEAD"], ws.env), code: git(code(), ["rev-parse", "HEAD"], ws.env) };
});

after(() => {
  for (const { scratch } of [ws, other]) rmSync(scratch, { recursive: true, force: true });
});

beforeEach(() => {
  git(code(), ["reset", "-q", "--hard", bases.code], ws.env);
  git(code(), ["clean", "-qfd"], ws.env);
  if (originHead()) git(remote(), ["branch", "-D", SLUG], ws.env);
  git(code(), ["fetch", "-q", "--prune", "origin"], ws.env);
  git(ws.docs, ["reset", "-q", "--hard", bases.docs], ws.env);
  git(ws.docs, ["clean", "-qfd"], ws.env);
  git(ws.docs, ["push", "-q", "--force", "origin", "main"], ws.env);
  for (const name of ["state", "config", "claude-calls", "docker-calls"]) rmSync(at(name), { recursive: true, force: true });
  computer.installGh();
  computer.setIssues(issue("acme/team-docs", 50, ["factory:ready"]));
  assert.equal(computer.daemon("add", ws.docs).status, 0);
});

describe("a run that was interrupted", needsProc, () => {
  test("SIGTERM in phase 2: the issue stays at running, phase 1 is pushed, and the same session goes on", async () => {
    const started = await untilPhase2();
    const phase1 = codeHead();
    await stop(started);
    assert.equal(alive(started.claude), false);
    assert.deepEqual([computer.labels(50), computer.events(50).map(({ event }) => event)], [["factory:running"], ["started"]]);
    assert.equal(originHead(), phase1);
    assert.match(git(join(ws.scratch, "remotes", "team-docs.git"), ["show", `main:tasks/${SLUG}/${PLAN_NAME}`], ws.env), /^## ✅ Phase 1/m);
    assert.equal(existsSync(lock()), false);
    await goesOn(phase1);
  });

  test("SIGKILL for factory and claude: the same, and what the session has left behind goes first", async () => {
    const { child, claude, ended } = await untilPhase2({ detach: at("detached.pid") });
    child.kill("SIGKILL");
    process.kill(claude, "SIGKILL");
    await ended;
    assert.deepEqual([computer.labels(50), computer.events(50).map(({ event }) => event), computer.dockerCalls()], [["factory:running"], ["started"], []]);
    const detached = pidIn(at("detached.pid"));
    assert.ok(alive(detached), "a server the session had started runs on");
    assert.ok(existsSync(lock()), "nobody could remove the lock");

    await goesOn(codeHead());
    assert.equal(alive(detached), false);
    const label = `--filter label=com.docker.compose.project=${implemented()[0].project}`;
    assert.deepEqual(computer.dockerCalls().slice(0, 6), [
      `ps -aq ${label}`, "rm -f -v id-ps", `network ls -q ${label}`, "network rm id-network", `volume ls -q ${label}`, "volume rm id-volume",
    ]);
    assert.equal(computer.dockerCalls().filter((line) => line === `ps -aq ${label}`).length, 1);
  });

  test("SIGKILL for the factory alone: the next start ends the Claude it has lost, and the same session goes on", async () => {
    const { child, claude, ended } = await untilPhase2();
    child.kill("SIGKILL");
    await ended;
    assert.ok(alive(claude), "nobody has ended it");
    await goesOn(codeHead());
    assert.equal(alive(claude), false);
    assert.deepEqual(computer.events(50).filter(({ event }) => event === "blocked"), []);
  });

  test("a session of the task started by hand is not ended, also after one of the factory was killed: blocked names it", async () => {
    const { child, claude, ended } = await untilPhase2();
    child.kill("SIGKILL");
    process.kill(claude, "SIGKILL");
    await ended;
    git(code(), ["clean", "-qfd"], ws.env);
    rmSync(at("claude.pid"));
    computer.play({ implement: [{ line: init }, { pid: at("claude.pid") }, { sleep: 60_000 }] });
    const hand = spawn(process.execPath, [join(ws.docs, ".agentic-toolkit/bin/task.ts"), "run", SLUG], { cwd: ws.docs, env: computer.env, stdio: "ignore" });
    const closed = new Promise((done) => { hand.once("close", done); });
    try {
      while (!pidIn(at("claude.pid"))) {
        assert.equal(hand.exitCode, null);
        await new Promise((next) => { setTimeout(next, 50); });
      }
      const theirs = pidIn(at("claude.pid"));
      await stop(await computer.startDaemon(() => computer.labels(50).join() === "factory:blocked"));
      assert.match(computer.events(50).at(-1).reason, new RegExp(`already has a running session \\(PID ${theirs}\\)`));
      assert.ok(alive(theirs));
      assert.equal(implemented().length, 2, "the factory has started none");
    } finally {
      hand.kill("SIGTERM");
      await closed;
    }
  });

  test("the same slug in two workspaces: the other one does not continue this session", async () => {
    await stop(await untilPhase2());
    const mine = implemented()[0].session;
    assert.equal(computer.daemon("add", other.docs).status, 0);
    computer.setIssues(issue("globex/team-docs", 50, ["factory:ready"]));
    computer.play({ implement: [{ line: init }, answer({ result: "failed", reason: "no" })] });
    await stop(await computer.startDaemon(() => computer.labels(50, "globex/team-docs").join() === "factory:blocked"));
    const [, theirs] = implemented();
    assert.deepEqual([theirs.how, implemented().length], ["--session-id", 2]);
    const runs = join(at("state"), "agentic-factory", "runs");
    const sessions = readdirSync(runs).map((name) => readdirSync(join(runs, name)).filter((file) => file.includes(mine) || file.includes(theirs.session)));
    assert.deepEqual(sessions.sort(), [[`${SLUG}-${mine}.jsonl`], [`${SLUG}-${theirs.session}.jsonl`]].sort());
    assert.equal(existsSync(join(at("state"), "agentic-toolkit")), false, "nothing beside the logs of runs by hand");
  });
});

test("the same slug in two workspaces: both tasks are worked on at the same time", needsProc, async () => {
  mkdirSync(at("both"));
  assert.equal(computer.daemon("add", other.docs).status, 0);
  computer.setIssues(issue("acme/team-docs", 50, ["factory:ready"]), issue("globex/team-docs", 50, ["factory:ready"]));
  // Each session works in the folder of its workspace and goes on only when both have begun.
  const together = `touch '${at("both")}'/$(pwd | cksum | cut -d' ' -f1); for i in $(seq 400); do [ "$(ls '${at("both")}' | wc -l)" = 2 ] && exit 0; sleep 0.05; done; exit 1`;
  computer.play({ implement: [{ line: init }, { run: ["sh", "-c", together] }, answer({ result: "failed", reason: "both were there" })] });
  const repositories = ["acme/team-docs", "globex/team-docs"];
  await stop(await computer.startDaemon(() => repositories.every((name) => computer.labels(50, name).join() === "factory:blocked")));
  assert.deepEqual(repositories.map((name) => computer.events(50, name).at(-1).reason), ["both were there", "both were there"]);
});

describe("one factory per computer", needsProc, () => {
  beforeEach(() => computer.setIssues());

  test("a second one ends and names the PID of the first, which goes on", async () => {
    const first = await computer.startDaemon(() => existsSync(lock()));
    const second = computer.daemon("start");
    assert.deepEqual([second.status, second.stdout, second.stderr], [2, "", `factory: the factory already runs on this computer (PID ${first.child.pid})\n`]);
    assert.equal(JSON.parse(readFileSync(lock(), "utf8")).pid, first.child.pid);
    await stop(first);
    assert.equal(existsSync(lock()), false);
  });

  test("a lock without its process does not hold up the start, also when the PID was given to another one or the file is cut off", async () => {
    mkdirSync(join(at("state"), "agentic-factory"), { recursive: true });
    // Complete, so that only the process itself can show that the lock is old.
    const left = (pid) => JSON.stringify({ pid, started: "x 1", version: "2.1.0" });
    for (const text of [left(2 ** 22 + 1), left(process.pid), '{"pid":']) {
      writeFileSync(lock(), text);
      const started = await computer.startDaemon(() => existsSync(lock()) && readFileSync(lock(), "utf8") !== text);
      assert.equal(JSON.parse(readFileSync(lock(), "utf8")).pid, started.child.pid);
      await stop(started);
      assert.deepEqual(readdirSync(join(at("state"), "agentic-factory")).filter((name) => name.startsWith("lock.json")), []);
    }
  });
});
