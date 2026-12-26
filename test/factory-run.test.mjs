// Installed .agentic-toolkit/bin/factory.ts run with a stand-in for claude and local bare
// repositories: what is on origin and when, how a run ends, and what keeps it from starting.
// Tests that look at a session while it works run in this process, with a faster progress check.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { interruptedSession } from "../core/bin/factory/run-log.ts";
import { runTask } from "../core/bin/factory/run-task.ts";
import { taskExit, taskText } from "../core/bin/factory/task-text.ts";
import { systemClock } from "../core/bin/factory/time-limit.ts";
import { parsePrompt } from "../core/bin/task.ts";
import { init, quotaFar, result, sessionNotFound } from "./fixtures/session-events.mjs";
import { setupTaskWorkspace } from "./fixtures/task-workspace.mjs";
import { git } from "./fixtures/workspace-repos.mjs";

const FAKE = fileURLToPath(new URL("fixtures/fake-claude.mjs", import.meta.url));
// findSessions looks at every process of the machine, also at those of other test runs.
const SLUG = `order-export-${randomUUID().slice(0, 8)}`;
const REPOSITORIES = ["product-a", "service-b"];
const PLAN_NAME = "05-plan-order-export.md";
const phase = (number, title, repositories) => `## Phase ${number}: ${title}\n\nRepositories: ${repositories}\n\n- [ ] Tests pass\n`;
const PLAN = ["# Plan\n", phase(1, "Export endpoint", "product-a"), phase(2, "Export UI", "product-a, service-b"), phase(3, "Roll out", "none")].join("\n");
const saved = { ...process.env };

let ws;
let env;
let steps;
let argsFile;
let bases;

const planPath = () => join(ws.docs, "tasks", SLUG, PLAN_NAME);
const protocolPath = () => join(ws.docs, "tasks", SLUG, "06-test-protocol.md");
/** While this file exists, claude has no session to resume. */
const notFound = () => join(ws.scratch, "not-found");
const runs = () => join(env.XDG_STATE_HOME, "agentic-toolkit", "runs");
const bare = (name) => join(ws.scratch, "remotes", `${name}.git`);
const onOrigin = (name, ...args) => git(bare(name), args, ws.env);
const originDocs = (path) => onOrigin("team-docs", "show", `main:${path}`);
const head = (name) => git(ws.worktree(name), ["rev-parse", "HEAD"], ws.env);
const originHead = (name) => onOrigin(name, "for-each-ref", "--format=%(objectname)", `refs/heads/${SLUG}`);

/** The plan with these phases done. */
const marked = (...numbers) => PLAN.split(/(?=^## )/m).map((part) =>
  (numbers.some((number) => part.startsWith(`## Phase ${number}:`)) ? part.replace("## ", "## ✅ ").replace("[ ]", "[x]") : part)).join("");
const mark = (...numbers) => ({ write: [planPath(), marked(...numbers)] });
const commit = (name, file) => [
  { write: [join(ws.worktree(name), file), `${file}\n`] },
  { run: ["git", "-C", ws.worktree(name), "add", "-A"] },
  { run: ["git", "-C", ws.worktree(name), "commit", "-q", "-m", file] },
];
const answer = (value, reason = null) => ({ line: result({ structured_output: { result: value, reason } }) });
/** The session goes on only when the command succeeds; after 20 seconds it fails. */
const waitFor = (command) => ({ run: ["sh", "-c", `n=0; until ${command}; do n=$((n+1)); [ $n -lt 200 ] || exit 1; sleep 0.1; done`] });

const play = (played) => writeFileSync(steps, JSON.stringify([{ line: init }, ...played]));

/** Run the installed command with a claude that plays these steps. */
function run(played, ...args) {
  play(played);
  return spawnSync(process.execPath, [join(ws.docs, ".agentic-toolkit/bin/factory.ts"), "run", SLUG, ...args], { cwd: ws.docs, encoding: "utf8", env });
}

/** Run in this process; the plan is read every 50 ms instead of every 15 seconds. */
async function runHere(played) {
  play(played);
  let report = "";
  const value = await runTask(ws.docs, SLUG, {}, {
    out: (text) => { report += text; },
    session: { env, claude: join(ws.scratch, "bin", "claude"), clock: { ...systemClock, after: (ms, fn) => systemClock.after(ms === 15_000 ? 50 : ms, fn) } },
  });
  return { value, report };
}

const claudeArgs = () => (existsSync(argsFile) ? readFileSync(argsFile, "utf8").split("\0").slice(0, -1) : null);
const flag = (name) => claudeArgs()[claudeArgs().indexOf(name) + 1];

/** A server-side hook of a bare repository; null removes it. */
function serverHook(name, text) {
  const path = join(bare(name), "hooks", "pre-receive");
  rmSync(path, { force: true });
  if (text === null) return;
  writeFileSync(path, `#!/bin/sh\n${text}\n`);
  chmodSync(path, 0o755);
}

before(() => {
  ws = setupTaskWorkspace({
    slug: SLUG,
    user: "Test User",
    files: {
      [`tasks/${SLUG}/${PLAN_NAME}`]: PLAN,
      "notes.md": "notes\n",
      ".claude/factory.settings.json": JSON.stringify({ permissions: { deny: ["Bash(gh *)"] } }),
    },
  });
  assert.equal(ws.task("status", SLUG, "--state", "plan").status, 0);
  git(ws.docs, ["commit", "-q", "-am", "approved"], ws.env);
  git(ws.docs, ["push", "-q", "origin", "main"], ws.env);
  const bin = join(ws.scratch, "bin");
  steps = join(ws.scratch, "steps.json");
  argsFile = join(ws.scratch, "claude-args");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nprintf '%s\\0' "$@" > '${argsFile}'\nenv > '${join(ws.scratch, "claude-env")}'\ncase " $* " in *" --resume "*) if [ -e '${notFound()}' ]; then cat '${notFound()}'; exit 1; fi;; esac\nexec '${process.execPath}' '${FAKE}' "$(cat '${steps}')" "$@"\n`);
  chmodSync(join(bin, "claude"), 0o755);
  env = { ...ws.env, PATH: [bin, "/usr/bin", "/bin"].join(delimiter), XDG_STATE_HOME: join(ws.scratch, "state") };
  Object.assign(process.env, env);
  // A session gets no GIT_AUTHOR_NAME and the like; its commits need the identity of the clone.
  for (const name of REPOSITORIES) {
    git(ws.worktree(name), ["config", "user.name", "Test User"], ws.env);
    git(ws.worktree(name), ["config", "user.email", "test@example.invalid"], ws.env);
  }
  bases = Object.fromEntries(REPOSITORIES.map((name) => [name, head(name)]));
  bases.docs = git(ws.docs, ["rev-parse", "HEAD"], ws.env);
});

after(() => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  rmSync(ws.scratch, { recursive: true, force: true });
});

beforeEach(() => {
  for (const name of REPOSITORIES) {
    serverHook(name, null);
    git(ws.worktree(name), ["reset", "-q", "--hard", bases[name]], ws.env);
    git(ws.worktree(name), ["clean", "-qfd"], ws.env);
    if (originHead(name)) git(ws.worktree(name), ["push", "-q", "origin", `:refs/heads/${SLUG}`], ws.env);
  }
  serverHook("team-docs", null);
  git(ws.docs, ["reset", "-q", "--hard", bases.docs], ws.env);
  git(ws.docs, ["clean", "-qfd"], ws.env);
  git(ws.docs, ["push", "-q", "--force", "origin", "main"], ws.env);
  rmSync(argsFile, { force: true });
  rmSync(notFound(), { force: true });
  rmSync(runs(), { recursive: true, force: true });
});

const posix = { skip: process.platform === "win32" };
const needsProc = process.platform === "linux" ? {} : { skip: "needs /proc" };

describe("factory.ts run: the way to the last code phase", posix, () => {
  test("one session for the code phases; everything is on origin and the phase for a person is named", () => {
    const done = run([...commit("product-a", "export.txt"), mark(1), ...commit("service-b", "ui.txt"), mark(1, 2), answer("passed")]);
    assert.equal(done.status, 1, done.stderr + done.stdout);
    assert.equal(flag("-p"), `/implement-plan tasks/${SLUG}/${PLAN_NAME} phases 1, 2, unattended run`);
    assert.equal(flag("--name"), `${SLUG}: implement`);
    for (const name of REPOSITORIES) assert.equal(originHead(name), head(name), name);
    assert.equal(originDocs(`tasks/${SLUG}/${PLAN_NAME}`), marked(1, 2).trim());
    assert.equal(JSON.parse(originDocs(`tasks/${SLUG}/status.json`)).state, "implementing");
    assert.match(done.stdout, new RegExp(`^factory run: ${SLUG}, phases 1, 2 are open$`, "m"));
    assert.match(done.stdout, new RegExp(`^factory run: ${SLUG}: blocked\\n {2}every code phase is done, .*; open for you: phase 3$`, "m"));

    rmSync(argsFile);
    const again = run([]);
    assert.equal(again.status, 1, again.stderr);
    assert.equal(claudeArgs(), null, "nothing is left for claude");
  });

  test("one open phase is still a list, so that the hook keeps the session name", () => {
    writeFileSync(planPath(), marked(1));
    const done = run([...commit("service-b", "ui.txt"), mark(1, 2), answer("passed")], "--json");
    const value = JSON.parse(done.stdout);
    assert.equal(done.stdout, `${JSON.stringify(value)}\n`, "stdout holds the result only");
    assert.deepEqual([value.outcome, value.pulls], ["blocked", []]);
    assert.match(flag("-p"), / phases 2, unattended run$/);
    const call = parsePrompt(flag("-p"));
    assert.deepEqual([call.target, call.step, call.phase], [SLUG, "implement", undefined]);
    assert.equal(originHead("product-a"), "", "a branch without work is not published");
  });

  test("phase 1 is on origin while the session still works on phase 2", async () => {
    const { value, report } = await runHere([
      ...commit("product-a", "export.txt"), mark(1),
      waitFor(`git --git-dir='${bare("product-a")}' show '${SLUG}:export.txt' >/dev/null 2>&1`),
      waitFor(`git --git-dir='${bare("team-docs")}' show 'main:tasks/${SLUG}/${PLAN_NAME}' | grep -q '✅ Phase 1'`),
      ...commit("service-b", "ui.txt"), mark(1, 2), answer("passed"),
    ]);
    assert.match(value.reason, /^every code phase is done/, report);
    assert.match(report, /^ {2}phase 1 pushed$/m);
  });

  test("a failed push does not stop the session, the next one makes up for it", async () => {
    const reject = join(ws.scratch, "reject");
    const tried = join(ws.scratch, "tried");
    writeFileSync(reject, "");
    serverHook("product-a", `echo x >> '${tried}'; [ ! -e '${reject}' ]`);
    const { value, report } = await runHere([
      ...commit("product-a", "export.txt"), mark(1),
      waitFor(`[ -e '${tried}' ]`), { run: ["rm", reject] },
      ...commit("product-a", "ui.txt"), mark(1, 2), answer("passed"),
    ]);
    assert.match(value.reason, /^every code phase is done/, report);
    assert.match(report, new RegExp(`^ {2}not pushed yet: cannot push ${SLUG} of product-a: `, "m"));
    assert.equal(originHead("product-a"), head("product-a"));
  });

  test("files of the person in the documentation repository are neither committed nor changed", () => {
    writeFileSync(join(ws.docs, "notes.md"), "my draft\n");
    writeFileSync(join(ws.docs, "staged.md"), "staged\n");
    git(ws.docs, ["add", "staged.md"], ws.env);
    mkdirSync(join(ws.docs, "tasks", "other"));
    writeFileSync(join(ws.docs, "tasks", "other", "01-task.md"), "other\n");
    run([...commit("product-a", "export.txt"), mark(1, 2), answer("passed")]);
    assert.equal(git(ws.docs, ["status", "--porcelain"], ws.env), "M notes.md\nA  staged.md\n?? tasks/other/");
    assert.equal(readFileSync(join(ws.docs, "notes.md"), "utf8"), "my draft\n");
    assert.deepEqual(onOrigin("team-docs", "diff", "--name-only", bases.docs, "main").split("\n"),
      [`tasks/${SLUG}/${PLAN_NAME}`, `tasks/${SLUG}/status.json`]);
  });
});

describe("factory.ts run: a run that ends early", posix, () => {
  test("the last push fails: blocked, no check mark on origin; the next run pushes, with nothing left to implement", () => {
    serverHook("product-a", "exit 1");
    const done = run([...commit("product-a", "export.txt"), mark(1, 2), answer("passed")]);
    assert.equal(done.status, 1, done.stderr + done.stdout);
    assert.match(done.stdout, new RegExp(`: blocked\\n {2}cannot push ${SLUG} of product-a: .*\\n {2}session `));
    assert.doesNotMatch(originDocs(`tasks/${SLUG}/${PLAN_NAME}`), /✅/, "another computer must not build on code it does not have");

    serverHook("product-a", null);
    rmSync(argsFile);
    const again = run([]);
    assert.match(again.stdout, /every code phase is done/, again.stderr);
    assert.equal(claudeArgs(), null);
    assert.equal(originHead("product-a"), head("product-a"));
    assert.match(originDocs(`tasks/${SLUG}/${PLAN_NAME}`), /✅ Phase 2/);
  });

  test("a failed phase: its test protocol is on origin, the worktree stays as it is", () => {
    const done = run([
      ...commit("product-a", "export.txt"), mark(1),
      { write: [join(ws.worktree("service-b"), "half.txt"), "half\n"] },
      { write: [protocolPath(), "npm test fails\n"] }, answer("failed", "Phase 2: npm test fails."),
    ], "--json");
    assert.equal(done.status, 1, done.stderr);
    const value = JSON.parse(done.stdout);
    assert.deepEqual([value.outcome, value.reason, value.sessionId], ["blocked", "Phase 2: npm test fails.", init.session_id]);
    assert.equal(originDocs(`tasks/${SLUG}/06-test-protocol.md`), "npm test fails");
    assert.equal(originHead("product-a"), head("product-a"), "phase 1 is on origin");
    assert.equal(git(ws.worktree("service-b"), ["status", "--porcelain"], ws.env), "?? half.txt");
    assert.equal(originHead("service-b"), "");
  });

  test("an empty quota keeps its outcome and names the reset", () => {
    const done = run([...quotaFar.slice(1).map((line) => ({ line })), { exit: 1 }]);
    assert.equal(done.status, 1, done.stderr);
    assert.match(done.stdout, new RegExp(`: quota\\n {2}You've hit your weekly limit.*\\n {2}resets at ${new Date(1798157828000).toISOString()}\n$`));
  });

  test("the end of a finished task: exit 0, the pull requests and what is left for a person", () => {
    const value = { outcome: "handed_over", pulls: [{ repository: "product-a", state: "open", url: "https://github.com/o/a/pull/1" }], openForHuman: [3] };
    assert.equal(taskExit(value), 0);
    assert.equal(taskText("demo", value), "factory run: demo: handed over\n  product-a: https://github.com/o/a/pull/1\n  open for you: phase 3\n");
  });
});

describe("factory.ts run: the next run after an interruption or a failure", posix, () => {
  const half = () => join(ws.worktree("service-b"), "half.txt");
  const halfDone = () => ({ write: [half(), "half\n"] });
  const sessionIn = (output) => /^ {2}session (\S+?),?( continued)?$/m.exec(output)?.[1];
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  /** The run logs of this task, oldest first: [{ event, … }] of all together. */
  const logNames = () => readdirSync(runs()).filter((name) => /-\d{8}T\d{6}\.jsonl$/.test(name)).sort();
  const logged = (event) => logNames().flatMap((name) => readFileSync(join(runs(), name), "utf8").trimEnd().split("\n").map((line) => JSON.parse(line)))
    .filter((entry) => entry.event === event);

  /** Start the command, wait until claude has played the steps, then stop it; which session was it? */
  async function interrupt(played, stop) {
    const pidFile = join(ws.scratch, "claude.pid");
    rmSync(pidFile, { force: true });
    play([...played, { pid: pidFile }, { sleep: 60_000 }]);
    const child = spawn(process.execPath, [join(ws.docs, ".agentic-toolkit/bin/factory.ts"), "run", SLUG], { cwd: ws.docs, env, stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (text) => { output += text; });
    const ended = new Promise((done) => { child.once("close", (code, signal) => done(signal)); });
    const pidOf = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0);
    while (!pidOf()) {
      assert.equal(child.exitCode, null, output);
      await new Promise((done) => setTimeout(done, 20));
    }
    stop(child, pidOf());
    const signal = await ended;
    return { session: sessionIn(output), pid: pidOf(), signal, output };
  }
  const killRun = (child) => child.kill("SIGKILL");
  function killAll(child, pid) {
    child.kill("SIGKILL");
    process.kill(pid, "SIGKILL");
  }

  /** The next run continues exactly this session and finishes the work. */
  function continues(session) {
    const done = run([...commit("service-b", "ui.txt"), mark(1, 2), answer("passed")]);
    assert.match(done.stdout, /every code phase is done/, done.stderr);
    assert.equal(flag("--resume"), session);
    assert.ok(!claudeArgs().includes("--session-id"));
    assert.equal(flag("--name"), `${SLUG}: implement`);
    assert.match(flag("-p"), /^This session was interrupted/);
    assert.equal(git(ws.worktree("service-b"), ["show", "HEAD:half.txt"], ws.env), "half", "the open file was still there");
    assert.equal(originHead("service-b"), head("service-b"));
    return done;
  }
  /** The next run starts a new session. */
  function startsAnew(played = [answer("failed", "no")]) {
    const done = run(played);
    assert.equal(done.status, 1, done.stderr + done.stdout);
    assert.ok(!claudeArgs().includes("--resume"));
    return done;
  }
  function refuses(reason) {
    const done = run([]);
    assert.equal(done.status, 2, done.stderr + done.stdout);
    assert.match(done.stderr, reason);
  }

  test("run and claude killed in phase 2: the same session goes on, open files stay", needsProc, async () => {
    const { session } = await interrupt([...commit("product-a", "export.txt"), mark(1), halfDone()], killAll);
    assert.deepEqual([logged("session_start").at(-1).session, logged("session_end")], [session, []]);
    continues(session);
    assert.match(flag("-p"), new RegExp(`until phase 2 of tasks/${SLUG}/${PLAN_NAME} is done`));
    const lines = readFileSync(join(ws.docs, ".agentic-toolkit/sessions.jsonl"), "utf8").split("\n").filter((line) => line.includes(session));
    assert.equal(lines.length, 1, "one line for the session");
    assert.deepEqual(logged("session_end").map((entry) => [entry.session, entry.outcome]), [[session, "passed"]]);
  });

  test("Ctrl+C: the work is pushed before the run ends, then the same session goes on", needsProc, async () => {
    const { session, signal, pid, output } = await interrupt([...commit("product-a", "export.txt"), halfDone(), { write: [protocolPath(), "half\n"] }], (child) => child.kill("SIGINT"));
    assert.deepEqual([signal, alive(pid)], ["SIGINT", false], output);
    assert.equal(originHead("product-a"), head("product-a"));
    assert.equal(originDocs(`tasks/${SLUG}/06-test-protocol.md`), "half");
    const end = logged("session_end").at(-1);
    assert.deepEqual([end.session, end.outcome, end.reason, end.cause], [session, "session_failed", "stopped by SIGINT", "signal"]);
    assert.deepEqual([logged("run_end").at(-1).outcome, logged("run_end").at(-1).reason], ["blocked", "stopped by SIGINT"]);
    continues(session);
  });

  test("an empty quota: the same session goes on, also when its log ends within a line", () => {
    const done = run([halfDone(), ...quotaFar.slice(1).map((line) => ({ line })), { exit: 1 }]);
    const session = sessionIn(done.stdout);
    assert.equal(logged("session_end").at(-1).outcome, "quota");
    const path = join(runs(), logNames().at(-1));
    writeFileSync(path, `${readFileSync(path, "utf8")}{"event":"session_sta`);
    const again = run([...commit("service-b", "ui.txt"), mark(1, 2), answer("passed")]);
    assert.match(again.stdout, new RegExp(`^ {2}session ${session}, continued$`, "m"), again.stderr);
    assert.equal(flag("--resume"), session);
  });

  test("a session_end cut off by a power failure is no end", async () => {
    const done = run([halfDone(), answer("failed", "no")]);
    const path = join(runs(), logNames().at(-1));
    const text = readFileSync(path, "utf8");
    writeFileSync(path, text.slice(0, text.indexOf('"event":"session_end"') + 30));
    run([answer("failed", "no")]);
    assert.equal(flag("--resume"), sessionIn(done.stdout));
  });

  test("claude still runs after the run was killed: exit 2 with its PID, nothing is ended", needsProc, async () => {
    const { session, pid } = await interrupt([halfDone()], killRun);
    try {
      rmSync(argsFile);
      refuses(new RegExp(`already has a running session \\(PID ${pid}\\)`));
      assert.equal(claudeArgs(), null);
      assert.equal(alive(pid), true);
    } finally {
      process.kill(pid, "SIGKILL");
    }
    while (alive(pid)) await new Promise((done) => setTimeout(done, 20));
    continues(session);
  });

  test("claude does not have the session: a new one without open files, exit 2 with the reason with them", needsProc, async () => {
    const { session } = await interrupt([halfDone()], killAll);
    writeFileSync(notFound(), `${JSON.stringify(sessionNotFound)}\n`);
    refuses(new RegExp(`cannot continue the interrupted session: claude does not find session ${session}; uncommitted changes in ${ws.worktree("service-b")}; commit or discard them first`));
    refuses(/^factory: uncommitted changes in /m);
    rmSync(half());
    startsAnew();

    const next = await interrupt([], killAll);
    const done = startsAnew([mark(1, 2), answer("passed")]);
    assert.match(done.stdout, new RegExp(`claude does not find session ${next.session}, starting a new one`));
    assert.match(flag("-p"), /phases 1, 2, unattended run$/);
    assert.notEqual(flag("--session-id"), next.session);
  });

  test("a failure or a time limit: open files stop the next run, after the commit a new session starts", () => {
    const failed = [halfDone(), answer("failed", "Phase 2: npm test fails.")];
    assert.equal(run(failed).status, 1);
    refuses(/uncommitted changes in .*; commit or discard them first/);
    git(ws.worktree("service-b"), ["add", "-A"], ws.env);
    git(ws.worktree("service-b"), ["commit", "-q", "-m", "solved"], ws.env);
    writeFileSync(planPath(), marked(1));
    startsAnew();
    assert.match(flag("-p"), / phases 2, unattended run$/);
  });

  test("the last session decides, and only the logs of exactly this task count", () => {
    const start = (session, more = "") => `${JSON.stringify({ event: "session_start", step: "implement", session, phases: [1] })}\n${more}`;
    const log = (slug, time, text) => writeFileSync(join(runs(), `${slug}-${time}.jsonl`), text);
    mkdirSync(runs(), { recursive: true });
    assert.equal(interruptedSession(runs(), SLUG), null, "no log");
    log(`${SLUG}-2`, "20261226T150000", start("similar"));
    log(SLUG.slice(0, -2), "20261226T150000", start("shorter"));
    writeFileSync(join(runs(), `${SLUG}-877b63d4-bdbf-43bd-84e9-e04f49307a8e.jsonl`), start("session-log"));
    assert.equal(interruptedSession(runs(), SLUG), null, "logs of others");
    log(SLUG, "20261226T100000", start("first"));
    assert.deepEqual(interruptedSession(runs(), SLUG), { session: "first", step: "implement" });
    log(SLUG, "20261226T110000", `${JSON.stringify({ event: "action", do: "block" })}\n`);
    assert.equal(interruptedSession(runs(), SLUG).session, "first", "a run without a session does not count");
    const ended = (session, values) => `${JSON.stringify({ event: "session_end", session, ...values })}\n`;
    for (const [values, expected] of [
      [{ outcome: "timeout" }, null], [{ outcome: "check_failed" }, null], [{ outcome: "passed" }, null],
      [{ outcome: "session_failed", cause: "not_found" }, null], [{ outcome: "session_failed", cause: "not_started" }, null],
      [{ outcome: "session_failed", cause: "signal" }, "second"], [{ outcome: "quota" }, "second"],
    ]) {
      log(SLUG, "20261226T120000", start("second", ended("second", values)));
      assert.equal(interruptedSession(runs(), SLUG)?.session ?? null, expected, JSON.stringify(values));
    }
  });

  test("a broken deny list does not lose the session that waits to be continued", () => {
    const session = sessionIn(run([halfDone(), ...quotaFar.slice(1).map((line) => ({ line })), { exit: 1 }]).stdout);
    const path = join(ws.docs, ".claude", "factory.settings.json");
    const text = readFileSync(path, "utf8");
    writeFileSync(path, "{");
    try {
      assert.match(run([]).stdout, /cannot be read/);
    } finally {
      writeFileSync(path, text);
    }
    continues(session);
  });
});

describe("factory.ts run: work from elsewhere", posix, () => {
  test("a fresh workspace on another computer: the worktrees are created and phase 2 is next", () => {
    assert.equal(run([...commit("product-a", "export.txt"), mark(1), answer("failed", "Phase 2: no.")]).status, 1);
    const pushed = head("product-a");
    const second = join(ws.scratch, "second");
    const docs = join(second, "repos", "team-docs");
    const at = (name) => join(second, "worktrees", name, SLUG);
    try {
      git(ws.scratch, ["clone", "-q", bare("team-docs"), docs], ws.env);
      git(docs, ["config", "user.name", "Test User"], ws.env);
      const local = JSON.parse(readFileSync(join(ws.docs, ".agentic-toolkit/local.json"), "utf8"));
      writeFileSync(join(docs, ".agentic-toolkit/local.json"), JSON.stringify({ ...local, workspace_root: second }));
      const script = (name, ...args) => spawnSync(process.execPath, [join(docs, ".agentic-toolkit/bin", name), ...args], { cwd: docs, encoding: "utf8", env: { ...env, XDG_STATE_HOME: join(second, "state") } });
      const synced = script("workspace.ts", "sync");
      assert.equal(synced.status, 0, synced.stderr + synced.stdout);
      for (const name of REPOSITORIES) {
        git(join(second, "repos", name), ["config", "user.name", "Test User"], ws.env);
        git(join(second, "repos", name), ["config", "user.email", "test@example.invalid"], ws.env);
      }

      const installed = join(docs, ".agentic-toolkit/bin/worktree.ts");
      const text = readFileSync(installed);
      rmSync(installed);
      const missing = script("factory.ts", "run", SLUG);
      assert.equal(missing.status, 2, missing.stdout);
      assert.match(missing.stderr, /can only be created with \.agentic-toolkit\/bin\/worktree\.ts; rerun agentic-toolkit setup/);
      writeFileSync(installed, text);

      play([
        { write: [join(at("service-b"), "ui.txt"), "ui\n"] },
        { run: ["git", "-C", at("service-b"), "add", "-A"] },
        { run: ["git", "-C", at("service-b"), "commit", "-q", "-m", "ui"] },
        { write: [join(docs, "tasks", SLUG, PLAN_NAME), marked(1, 2)] }, answer("passed"),
      ]);
      const done = script("factory.ts", "run", SLUG, "--json");
      assert.match(JSON.parse(done.stdout).reason, /^every code phase is done/, done.stderr);
      assert.match(flag("-p"), / phases 2, unattended run$/);
      assert.ok(claudeArgs().includes("--session-id"), "the session of the other computer is not here");
      assert.equal(git(at("product-a"), ["rev-parse", "HEAD"], ws.env), pushed);
      assert.equal(originHead("service-b"), git(at("service-b"), ["rev-parse", "HEAD"], ws.env));
      assert.match(originDocs(`tasks/${SLUG}/${PLAN_NAME}`), /✅ Phase 2/);
    } finally {
      rmSync(second, { recursive: true, force: true });
    }
  });

  test("a person solves the problem and pushes: the run goes on from there", () => {
    assert.equal(run([...commit("product-a", "export.txt"), mark(1), answer("failed", "Phase 2: no.")]).status, 1);
    const person = join(ws.scratch, "person");
    try {
      git(ws.scratch, ["clone", "-q", "--branch", SLUG, bare("product-a"), person], ws.env);
      writeFileSync(join(person, "solved.txt"), "solved\n");
      git(person, ["add", "-A"], ws.env);
      git(person, ["commit", "-q", "-m", "solved"], ws.env);
      git(person, ["push", "-q", "origin", SLUG], ws.env);
      const done = run([{ run: ["test", "-e", join(ws.worktree("product-a"), "solved.txt")] }, ...commit("product-a", "ui.txt"), mark(1, 2), answer("passed")]);
      assert.match(done.stdout, /every code phase is done/, done.stderr);
      assert.match(flag("-p"), / phases 2, unattended run$/);
      assert.equal(originHead("product-a"), head("product-a"));
      assert.equal(onOrigin("product-a", "log", "--format=%s", "-3", SLUG), "ui.txt\nsolved\nexport.txt");
    } finally {
      rmSync(person, { recursive: true, force: true });
    }
  });
});

describe("factory.ts run: accounts", posix, () => {
  const TOKENS = { alice: "token-of-alice", bob: "token-of-bob" };
  const gh = () => join(ws.scratch, "bin", "gh");
  const seen = (name) => join(ws.scratch, `token-${name}`);

  function withAccounts(accounts) {
    const path = join(ws.docs, ".agentic-toolkit", "workspace.json");
    const config = JSON.parse(readFileSync(path, "utf8"));
    for (const entry of config.repositories) if (accounts[entry.name]) entry.account = accounts[entry.name];
    writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
    writeFileSync(gh(), `#!/bin/sh\n[ "$1 $2 $3" = "auth token --user" ] || exit 1\ncase "$4" in ${Object.entries(TOKENS).map(([name, token]) => `${name}) echo ${token};;`).join(" ")} *) exit 1;; esac\n`);
    chmodSync(gh(), 0o755);
  }

  test("each push gets the token of its account; no output, log or session holds one", () => {
    withAccounts({ "team-docs": "alice", "product-a": "bob" });
    for (const name of ["team-docs", ...REPOSITORIES]) serverHook(name, `echo "$GH_TOKEN" >> '${seen(name)}'`);
    try {
      const done = run([...commit("product-a", "export.txt"), ...commit("service-b", "ui.txt"), mark(1, 2), answer("passed")]);
      assert.match(done.stdout, /every code phase is done/, done.stderr);
      const tokens = (name) => [...new Set(readFileSync(seen(name), "utf8").trimEnd().split("\n"))];
      assert.deepEqual([tokens("team-docs"), tokens("product-a"), tokens("service-b")], [[TOKENS.alice], [TOKENS.bob], [""]]);
      const texts = [done.stdout, done.stderr, readFileSync(join(ws.scratch, "claude-env"), "utf8"), ...readdirSync(runs()).map((name) => readFileSync(join(runs(), name), "utf8"))];
      for (const text of texts) assert.doesNotMatch(text, /token-of-/);
    } finally {
      rmSync(gh());
    }
  });

  test("an account without a token is named and the run does not start", () => {
    withAccounts({ "team-docs": "alice", "product-a": "carol" });
    try {
      const done = run([]);
      assert.equal(done.status, 2, done.stdout);
      assert.match(done.stderr, /^factory: no token for the GitHub account carol of product-a/);
      assert.equal(claudeArgs(), null);
    } finally {
      rmSync(gh());
    }
  });
});

describe("factory.ts run: a run that does not start", posix, () => {
  function refused(reason) {
    const before = [git(ws.docs, ["rev-parse", "HEAD"], ws.env), git(ws.docs, ["status", "--porcelain"], ws.env)];
    const done = run([]);
    assert.equal(done.status, 2, done.stderr + done.stdout);
    assert.match(done.stderr, reason);
    assert.equal(claudeArgs(), null, "claude is not started");
    assert.deepEqual([git(ws.docs, ["rev-parse", "HEAD"], ws.env), git(ws.docs, ["status", "--porcelain"], ws.env)], before);
  }

  test("a phase for a person stands before an open code phase; done, it does not matter", () => {
    const plan = [phase(1, "Export endpoint", "product-a"), phase(2, "Create the account", "none"), phase(3, "Export UI", "service-b")].join("\n");
    writeFileSync(planPath(), plan);
    refused(/^factory: phase 2 "Create the account" of .* stands before the open phase 3; do it and check it off/);
    writeFileSync(planPath(), plan.replace("## Phase 2", "## ✅ Phase 2"));
    run([answer("failed", "no")]);
    assert.match(flag("-p"), / phases 1, 3, unattended run$/);
  });

  test("changes in a worktree, a state before the outline or after the implementation, another branch", () => {
    writeFileSync(join(ws.worktree("service-b"), "left.txt"), "x\n");
    refused(new RegExp(`uncommitted changes in ${ws.worktree("service-b")}`));
    rmSync(join(ws.worktree("service-b"), "left.txt"));

    const path = join(ws.docs, "tasks", SLUG, "status.json");
    const status = readFileSync(path, "utf8");
    for (const [state, next] of [["design", /at design, a run needs outline, plan, implementing; next: .*\/create-structure-outline/], ["acceptance", /at acceptance, a run needs/]]) {
      const value = JSON.parse(status);
      value.state = state;
      value.history.at(-1).state = state;
      writeFileSync(path, JSON.stringify(value));
      refused(next);
    }
    writeFileSync(path, status);

    git(ws.docs, ["switch", "-q", "-c", "elsewhere"], ws.env);
    try {
      refused(/team-docs is on elsewhere; a run needs main/);
    } finally {
      git(ws.docs, ["switch", "-q", "main"], ws.env);
      git(ws.docs, ["branch", "-q", "-D", "elsewhere"], ws.env);
    }
  });

  test("wrong arguments show the usage with the hint for runs by hand", () => {
    for (const args of [[], ["go"], ["run"], ["run", "a", "b"], ["run", "../x"], ["run", SLUG, "--phase", "1"]]) {
      const done = spawnSync(process.execPath, [join(ws.docs, ".agentic-toolkit/bin/factory.ts"), ...args], { cwd: ws.docs, encoding: "utf8", env });
      assert.equal(done.status, 2, args.join(" "));
      assert.match(done.stderr, /^usage: factory\.ts run <slug> \[--json\]\n.*only one run at a time/, args.join(" "));
    }
  });
});
