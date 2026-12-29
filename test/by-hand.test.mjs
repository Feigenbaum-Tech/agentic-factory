// The runs a person starts with the installed factory: daemon.ts run, implement and review as a
// process of its own in the folder of a workspace, alone and beside the service, with real Git and
// the stand-ins of fixtures/daemon-workspace.mjs.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { runsOf } from "../core/bin/daemon/home.ts";
import { SESSION_VARIABLE } from "../core/bin/shared/session-variable.ts";
import { CONTRACT } from "../core/bin/shared/contract.ts";
import { FAST_CLOCK, PLAN_NAME, setupComputer, setupFactoryWorkspace } from "./fixtures/daemon-workspace.mjs";
import { issue } from "./fixtures/fake-gh.mjs";
import { init, result } from "./fixtures/session-events.mjs";
import { git } from "./fixtures/workspace-repos.mjs";

const DAEMON = fileURLToPath(new URL("../core/bin/daemon.ts", import.meta.url));
// findSessions looks at every process of the machine, also at those of other test runs.
const SLUG = `50-by-hand-${randomUUID().slice(0, 8)}`;
const OTHER = `50-elsewhere-${randomUUID().slice(0, 8)}`;
const PLAN = "# Plan\n\n## Phase 1: Export\n\nRepositories: product-a\n\n- [ ] Tests pass\n\n## Phase 2: Roll out\n\nRepositories: none\n\n- [ ] Done\n";
const DONE = PLAN.replace("## Phase 1", "## ✅ Phase 1");
const PULL = "https://github.com/acme/product-a/pull/1";
const needsProc = { skip: !existsSync("/proc/self/environ") };

let ws;
let other;
let computer;
let bases;

const at = (name) => join(ws.scratch, name);
const code = () => ws.worktree("product-a");
const planPath = () => join(ws.docs, "tasks", SLUG, PLAN_NAME);
const remote = () => join(ws.scratch, "remotes", "product-a.git");
const pid = () => (existsSync(at("claude.pid")) ? Number(readFileSync(at("claude.pid"), "utf8")) : 0);
const steps = () => computer.claudeCalls().filter(({ slug }) => slug === SLUG).map(({ step }) => step);
const alive = (number) => {
  try {
    process.kill(number, 0);
    return true;
  } catch {
    return false;
  }
};
/** The entries of the run logs, not of the sessions, in the folder the service uses too. */
const logged = () => {
  const folder = runsOf(computer.env, ws.docs);
  return readdirSync(folder).filter((name) => /-\d{8}T\d{6}\.jsonl$/.test(name)).sort()
    .flatMap((name) => readFileSync(join(folder, name), "utf8").trimEnd().split("\n").map((line) => JSON.parse(line)));
};

const answer = (more) => ({ line: result({ structured_output: { result: "passed", reason: null, ...more } }) });
const finished = () => [
  { write: [join(code(), "export.txt"), "export\n"] },
  { run: ["git", "-C", code(), "add", "-A"] },
  { run: ["git", "-C", code(), "commit", "-q", "-m", "export"] },
  { write: [planPath(), DONE] },
  answer(),
];
const reviewed = () => [
  { run: ["sh", "-c", `echo "reviewed 2026-12-29 14:10 · product-a $(git -C '${code()}' rev-parse --short HEAD)" > 'tasks/${SLUG}/07-review.md'`] },
  answer({ defects: [], notes: [] }),
];
const works = () => [{ pid: at("claude.pid") }, { sleep: 60_000 }];
/** The sessions of both tasks. */
const play = ({ implement = finished(), review = reviewed(), elsewhere = [answer({ result: "failed", reason: "not here" })] } = {}) => computer.play({
  [SLUG]: {
    implement: [{ line: init }, ...implement],
    "implement p1": [{ line: init }, ...implement],
    review: [{ line: init }, ...review],
    pr: [
      { line: init },
      { write: [join(ws.docs, "tasks", SLUG, "pr-description-product-a.md"), "## Export\n"] },
      answer({ pulls: [{ repository: "product-a", title: "Export" }] }),
    ],
  },
  [OTHER]: { implement: [{ line: init }, ...elsewhere] },
});

const byHand = (args, { cwd = ws.docs, env = {} } = {}) =>
  spawnSync(process.execPath, ["--preload", FAST_CLOCK, DAEMON, ...args], { cwd, encoding: "utf8", env: { ...computer.env, ...env } });
function refused(done, reason) {
  assert.deepEqual([done.status, done.stdout], [2, ""], done.stderr);
  assert.match(done.stderr, reason);
}

/** Phase 1 is done already, with a commit. */
function phase1Done() {
  writeFileSync(planPath(), DONE);
  writeFileSync(join(code(), "export.txt"), "export\n");
  git(code(), ["add", "-A"], ws.env);
  git(code(), ["commit", "-q", "-m", "export"], ws.env);
}

/** Start a run by hand and wait until its session works. */
async function untilWorking(...args) {
  const child = spawn(process.execPath, [DAEMON, ...args], { cwd: ws.docs, env: computer.env, stdio: "ignore" });
  const ended = new Promise((done) => { child.once("close", done); });
  while (!pid()) {
    assert.equal(child.exitCode, null);
    await new Promise((next) => { setTimeout(next, 50); });
  }
  return { child, ended };
}
const stop = async ({ child, ended }) => {
  child.kill("SIGTERM");
  await ended;
};
const issueIs = (state) => () => computer.labels(50).join() === `factory:${state}`;

before(() => {
  ws = setupFactoryWorkspace({ slug: SLUG, plan: PLAN });
  other = setupFactoryWorkspace({ slug: OTHER, plan: PLAN, owner: "globex", computer: ws.scratch });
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
  if (git(remote(), ["branch", "--list", SLUG], ws.env)) git(remote(), ["branch", "-D", SLUG], ws.env);
  git(code(), ["fetch", "-q", "--prune", "origin"], ws.env);
  git(ws.docs, ["reset", "-q", "--hard", bases.docs], ws.env);
  git(ws.docs, ["clean", "-qfd"], ws.env);
  git(ws.docs, ["push", "-q", "--force", "origin", "main"], ws.env);
  for (const name of ["state", "config", "claude-calls", "claude.pid"]) rmSync(at(name), { recursive: true, force: true });
  computer.installGh();
  play();
});

describe("in a workspace that was not added, without the service", needsProc, () => {
  for (const [command, more, value, text, sessions] of [
    ["run", [], { outcome: "handed_over", openForHuman: [2] }, `factory run: ${SLUG}: handed over\n  product-a: ${PULL}\n  open for you: phase 2\n`, ["implement", "review", "pr"]],
    ["implement", ["--phase", "1"], { outcome: "passed", phases: [1] }, `factory implement: ${SLUG}: passed, phases done: 1\n`, ["implement p1"]],
    ["review", [], { outcome: "passed", answer: { result: "passed", reason: null, defects: [], notes: [] } }, `factory review: ${SLUG}: passed\n  defects: none\n`, ["review"]],
  ]) {
    test(`${command}: the report names the command, the logs are where the service looks for them`, () => {
      if (command === "review") phase1Done();
      const done = byHand([command, SLUG, ...more]);
      assert.equal(done.status, 0, done.stderr + done.stdout);
      assert.ok(done.stdout.includes(text), done.stdout);
      assert.deepEqual(steps(), sessions);
      assert.deepEqual(readdirSync(at("state")), ["agentic-factory"]);
      assert.ok(readdirSync(runsOf(computer.env, ws.docs)).length);
    });

    test(`${command} --json: stdout carries the result only, the report goes to stderr`, () => {
      if (command === "review") phase1Done();
      const done = byHand([command, SLUG, ...more, "--json"]);
      assert.equal(done.status, 0, done.stderr + done.stdout);
      const found = JSON.parse(done.stdout);
      assert.equal(done.stdout, `${JSON.stringify(found)}\n`);
      assert.deepEqual(Object.fromEntries(Object.keys(value).map((key) => [key, found[key]])), value);
      assert.match(done.stderr, /^ {2}session /m);
    });
  }

  test("a failure ends with exit 1; without --phase every open phase is named", () => {
    play({ implement: [answer({ result: "failed", reason: "npm test fails" })] });
    const done = byHand(["implement", SLUG]);
    assert.equal(done.status, 1, done.stderr);
    assert.match(done.stdout, new RegExp(`^factory implement: ${SLUG}, phases 1, 2 of ${PLAN_NAME}$`, "m"));
    assert.match(done.stdout, new RegExp(`^factory implement: ${SLUG}: check_failed, no phase done\n  npm test fails$`, "m"));
  });
});

describe("what keeps a run from starting", needsProc, () => {
  test("a command line that does not fit", () => {
    for (const [args, reason] of [
      [["run"], /run, implement or review with exactly one task slug/], [["review", SLUG, "more"], /exactly one task slug/],
      [["status", "--json"], /--json applies only to/], [["run", SLUG, "--phase", "1"], /--phase applies only to implement/],
      [["implement", SLUG, "--phase", "0"], /--phase requires a phase number/],
    ]) {
      const done = byHand(args);
      refused(done, reason);
      assert.match(done.stderr, /^usage: agentic-factory /, args.join(" "));
    }
  });

  test("a code repository: the reason is the folder, not its missing skills", () => {
    for (const command of ["run", "implement", "review"]) {
      refused(byHand([command, SLUG], { cwd: code() }), /^factory: task (run|review) needs a Documentation Repo, and \S+\/product-a is not set up as one: /);
    }
    assert.deepEqual([steps(), existsSync(at("state"))], [[], false], "no session, no log");
  });

  test("skills with another contract", () => {
    const path = join(ws.docs, ".agentic-toolkit/bin/shared/contract.ts");
    writeFileSync(path, readFileSync(path, "utf8").replace(`CONTRACT = ${CONTRACT};`, `CONTRACT = ${CONTRACT - 1};`));
    for (const command of ["run", "implement", "review"]) refused(byHand([command, SLUG]), /^factory: .* do not fit together; run: bun \S+\/bin\/agentic-toolkit\.ts /);
    assert.deepEqual([steps(), existsSync(at("state"))], [[], false], "no session, no log");
  });

  test("a task that cannot begin leaves no log", () => {
    refused(byHand(["review", SLUG, "--json"]), /phase 1 "Export" of .* is still open/);
    assert.equal(existsSync(at("state")), false);
  });

  test("a session of the factory", () => {
    // With the home folder of the user: the stand-in for getent names this one.
    const bin = at("real-home");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "getent"), `#!/bin/sh\necho "me:x:1:1::$HOME:/bin/sh"\n`);
    chmodSync(join(bin, "getent"), 0o755);
    const env = { [SESSION_VARIABLE]: "key", PATH: [bin, computer.env.PATH].join(delimiter) };
    for (const command of ["run", "implement", "review"]) refused(byHand([command, SLUG], { env }), new RegExp(`^factory: ${command} is not allowed in a session of the factory`));
    assert.deepEqual(steps(), []);
  });

  test("the service works in this workspace; in another one the run starts, unless the service does not say where it works", async () => {
    play({ implement: works() });
    computer.setIssues(issue("acme/team-docs", 50, ["factory:ready"]));
    assert.equal(computer.daemon("add", ws.docs).status, 0);
    const state = at("state/agentic-factory/state.json");
    const service = await computer.startDaemon(() => pid() && existsSync(state) && JSON.parse(readFileSync(state, "utf8")).runs.length);
    try {
      for (const command of ["run", "implement", "review"]) {
        refused(byHand([command, SLUG]), new RegExp(`^factory: the factory works on acme/team-docs#50 in ${ws.docs}; wait for its end, see: agentic-factory status\n$`));
      }
      const elsewhere = byHand(["implement", OTHER], { cwd: other.docs });
      assert.equal(elsewhere.status, 1, elsewhere.stderr);
      assert.match(elsewhere.stdout, /: check_failed, no phase done\n {2}not here\n/);

      const old = JSON.parse(readFileSync(state, "utf8"));
      for (const run of old.runs) delete run.folder;
      writeFileSync(state, JSON.stringify(old));
      refused(byHand(["implement", OTHER], { cwd: other.docs }), new RegExp(`works on acme/team-docs#50 in ${other.docs}`));
    } finally {
      await stop(service);
    }
  });
});

describe("the service begins the same task", needsProc, () => {
  beforeEach(() => {
    computer.setIssues(issue("acme/team-docs", 50, ["factory:ready"]));
    assert.equal(computer.daemon("add", ws.docs).status, 0);
  });

  for (const [command, step, ...more] of [["run", "implement"], ["implement", "implement p1", "--phase", "1"]]) {
    test(`${command} by hand that lives is left alone: blocked names its PID`, async () => {
      play({ implement: works() });
      const hand = await untilWorking(command, SLUG, ...more);
      try {
        await stop(await computer.startDaemon(issueIs("blocked")));
        assert.equal(computer.events(50).at(-1).reason, `another run works on tasks/${SLUG} (PID ${hand.child.pid})`);
        assert.deepEqual([alive(pid()), hand.child.exitCode, steps()], [true, null, [step]]);
      } finally {
        await stop(hand);
      }
    });
  }

  for (const [command, step, ...more] of [["run", "implement"], ["implement", "implement", "--phase", "1"], ["review", "review"]]) {
    test(`after SIGKILL of ${command} by hand its session goes on`, async () => {
      if (command === "review") phase1Done();
      play({ [step]: works() });
      const hand = await untilWorking(command, SLUG, ...more);
      const claude = pid();
      hand.child.kill("SIGKILL");
      await hand.ended;
      assert.ok(alive(claude), "nobody has ended it");
      play();
      await stop(await computer.startDaemon(() => /review|blocked/.test(computer.labels(50).join())));
      assert.deepEqual([computer.labels(50), alive(claude)], [["factory:review"], false], computer.events(50).at(-1).reason);
      const [first, second, ...others] = computer.claudeCalls().filter((call) => call.step.startsWith(step));
      assert.deepEqual([first.how, second.how, second.session, others], ["--session-id", "--resume", first.session, []]);
    });
  }

  test("a review by hand that has passed is not repeated", async () => {
    assert.equal(byHand(["implement", SLUG, "--phase", "1"]).status, 0);
    const review = byHand(["review", SLUG]);
    assert.equal(review.status, 0, review.stderr + review.stdout);
    assert.equal(logged().find(({ event }) => event === "reviewed").commits["product-a"], git(code(), ["rev-parse", "HEAD"], ws.env));
    await stop(await computer.startDaemon(issueIs("review")));
    assert.deepEqual(steps(), ["implement p1", "review", "pr"]);
  });
});
