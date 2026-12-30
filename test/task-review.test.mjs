// agentic-factory review: its outcomes, what keeps a review from
// starting, and the session it asks for. A shell script named claude, first on a PATH without
// the real one, plays fake-claude; the time limit is tested in-process.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { runsOf } from "../core/bin/daemon/home.ts";
import { REVIEW_FIELDS } from "../core/bin/factory/review-answer.ts";
import { runReview } from "../core/bin/factory/review.ts";
import { answerSchema } from "../core/bin/factory/task-session.ts";
import { systemClock } from "../core/bin/factory/time-limit.ts";
import { parsePrompt } from "../core/bin/task.ts";
import { DAEMON } from "./fixtures/daemon-workspace.mjs";
import { init, quotaFar, result } from "./fixtures/session-events.mjs";
import { setupTaskWorkspace } from "./fixtures/task-workspace.mjs";
import { git } from "./fixtures/workspace-repos.mjs";

const FAKE = fileURLToPath(new URL("fixtures/fake-claude.mjs", import.meta.url));
// findSessions looks at every process of the machine, also at those of other test runs.
const SLUG = `order-export-${randomUUID().slice(0, 8)}`;
const PLAN_NAME = "05-plan-order-export.md";
const PLAN = `# Plan

## ✅ Phase 1: Export endpoint

Repositories: product-a

- [x] Tests pass

## ✅ Phase 2: Export UI

Repositories: product-a, service-b

- [x] Tests pass
`;
const NOTE = { file: "product-a/src/export.ts", line: 12, problem: "The class has one user.", evidence: "Only list.ts calls it." };
const DEFECT = { file: "service-b/src/ui.ts", line: null, problem: "The button has no text.", evidence: "Phase 2 asks for Export.", status: "open" };

let ws;
let env;
let steps;
let argsFile;
const bases = {};

const docsPath = (...parts) => join(ws.docs, "tasks", SLUG, ...parts);
const sessionsPath = () => join(ws.docs, ".agentic-factory", "sessions.jsonl");
const statusPath = () => docsPath("status.json");
const head = (repository) => git(ws.worktree(repository), ["rev-parse", "HEAD"], ws.env);
const short = (repository) => head(repository).slice(0, 7);

/** The end of the session with an answer of the skill. */
const answer = (value, { reason = null, defects = [], notes = [] } = {}) =>
  ({ line: result({ structured_output: { result: value, reason, defects, notes } }) });
const named = (...repositories) => repositories.map((name) => [name, short(name)]);
/** Write the review with these repositories and hashes in its line "reviewed". */
const review = (commits, name = "07-review.md") => ({
  write: [docsPath(name), `# Review: Export\n\nreviewed ${["2026-12-26 14:10", ...commits.map((item) => item.join(" "))].join(" · ")}\n\n## Defects\n\nnone\n`],
});

function commitIn(repository, file) {
  const path = ws.worktree(repository);
  mkdirSync(dirname(join(path, file)), { recursive: true });
  writeFileSync(join(path, file), `${file}\n`);
  git(path, ["add", "-A"], ws.env);
  git(path, ["commit", "-q", "-m", file], ws.env);
}

/** Run the command with a claude that plays these steps. */
function run(played, ...args) {
  writeFileSync(steps, JSON.stringify([{ line: init }, ...played]));
  return spawnSync(process.execPath, [DAEMON, "review", SLUG, ...args], { cwd: ws.docs, encoding: "utf8", env });
}

/** The result of a review that started, as --json prints it. */
function outcome(played, expected) {
  const done = run(played, "--json");
  assert.equal(done.status, expected === "passed" ? 0 : 1, done.stderr + done.stdout);
  const value = JSON.parse(done.stdout);
  assert.equal(done.stdout, `${JSON.stringify(value)}\n`, "stdout holds the result only");
  assert.equal(value.outcome, expected, done.stdout);
  return value;
}

/** The arguments claude got, or null if it was not started. */
const claudeArgs = () => (existsSync(argsFile) ? readFileSync(argsFile, "utf8").split("\0").slice(0, -1) : null);
const flags = (name) => claudeArgs().filter((_, index, all) => all[index - 1] === name);

function refused(reason) {
  const status = readFileSync(statusPath(), "utf8");
  const done = run([]);
  assert.equal(done.status, 2, done.stderr + done.stdout);
  assert.match(done.stderr, reason);
  assert.equal(claudeArgs(), null, "claude is not started");
  assert.equal(existsSync(sessionsPath()), false);
  assert.equal(readFileSync(statusPath(), "utf8"), status);
}

before(() => {
  ws = setupTaskWorkspace({
    slug: SLUG,
    user: "Test User",
    files: {
      [`tasks/${SLUG}/${PLAN_NAME}`]: PLAN,
      ".claude/factory.settings.json": JSON.stringify({ permissions: { deny: ["Bash(gh *)"] } }),
    },
  });
  const bin = join(ws.scratch, "bin");
  steps = join(ws.scratch, "steps.json");
  argsFile = join(ws.scratch, "claude-args");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nprintf '%s\\0' "$@" > '${argsFile}'\nexec '${process.execPath}' '${FAKE}' "$(cat '${steps}')"\n`);
  chmodSync(join(bin, "claude"), 0o755);
  env = { ...ws.env, PATH: [bin, "/usr/bin", "/bin"].join(delimiter), XDG_STATE_HOME: join(ws.scratch, "state") };
  for (const repository of ["product-a", "service-b"]) {
    git(ws.worktree(repository), ["config", "user.name", "Test User"], ws.env);
    git(ws.worktree(repository), ["config", "user.email", "test@example.invalid"], ws.env);
    bases[repository] = head(repository);
  }
});

after(() => rmSync(ws.scratch, { recursive: true, force: true }));

// Both repositories have a commit of the task.
beforeEach(() => {
  git(ws.docs, ["checkout", "-q", "--", "."], ws.env);
  git(ws.docs, ["clean", "-qfd", "tasks"], ws.env);
  for (const repository of ["product-a", "service-b"]) {
    git(ws.worktree(repository), ["reset", "-q", "--hard", bases[repository]], ws.env);
    git(ws.worktree(repository), ["clean", "-qfd"], ws.env);
    commitIn(repository, "export.txt");
  }
  rmSync(sessionsPath(), { force: true });
  rmSync(argsFile, { force: true });
});

describe("agentic-factory review: the session", { skip: process.platform === "win32" }, () => {
  test("passed: both worktrees, name, session id and link are fixed, status.json stays", () => {
    const seen = join(ws.scratch, "sessions-at-start");
    const status = readFileSync(statusPath(), "utf8");
    const value = outcome([{ run: ["cp", sessionsPath(), seen] }, review(named("product-a", "service-b")), answer("passed", { notes: [NOTE] })], "passed");
    assert.deepEqual(value.answer, { result: "passed", reason: null, defects: [], notes: [NOTE] });
    assert.deepEqual(flags("-p"), [`/review-implementation tasks/${SLUG}, plan tasks/${SLUG}/${PLAN_NAME}, repositories product-a (base origin/main), service-b (base origin/main), unattended run`]);
    assert.deepEqual(flags("--model"), ["opus"]);
    assert.deepEqual(flags("--name"), [`${SLUG}: review`]);
    assert.deepEqual(flags("--add-dir"), [ws.worktree("product-a"), ws.worktree("service-b")]);
    assert.deepEqual(JSON.parse(flags("--json-schema")[0]), JSON.parse(JSON.stringify(answerSchema(REVIEW_FIELDS))));
    const entry = JSON.parse(readFileSync(seen, "utf8"));
    assert.deepEqual([entry.session, entry.kind, entry.slug, entry.step], [flags("--session-id")[0], "task", SLUG, "review"]);
    assert.equal(readFileSync(sessionsPath(), "utf8"), readFileSync(seen, "utf8"), "one line per review");
    assert.equal(value.log, join(runsOf(env, ws.docs), `${SLUG}-${entry.session}.jsonl`));
    assert.ok(existsSync(value.log));
    assert.equal(readFileSync(statusPath(), "utf8"), status);
    // The hook reads the same task and step from the prompt, so it records nothing twice.
    const call = parsePrompt(flags("-p")[0]);
    assert.deepEqual([call.target, call.step], [SLUG, "review"]);
  });

  test("in the workflow prd the prompt names the outline, also beside a plan", () => {
    const outline = "06-structure-outline-order-export.md";
    writeFileSync(docsPath(outline), PLAN);
    assert.equal(ws.task("status", SLUG, "--workflow", "prd").status, 0);
    outcome([review(named("product-a", "service-b")), answer("passed")], "passed");
    assert.ok(flags("-p")[0].startsWith(`/review-implementation tasks/${SLUG}, plan tasks/${SLUG}/${outline}, repositories `), flags("-p")[0]);
  });

  test("without --json a person reads defects and notes", () => {
    const fixed = { ...DEFECT, line: 3, status: "fixed" };
    const done = run([answer("failed", { reason: "The button has no text.", defects: [fixed, DEFECT], notes: [NOTE] })]);
    assert.equal(done.status, 1, done.stderr + done.stdout);
    for (const line of [
      `factory review: ${SLUG}, product-a, service-b`, `factory review: ${SLUG}: check_failed`, "  The button has no text.",
      "  defects: 2", "    fixed service-b/src/ui.ts:3 The button has no text.", "    open service-b/src/ui.ts The button has no text.",
      "  notes: 1", "    product-a/src/export.ts:12 The class has one user.",
    ]) assert.ok(done.stdout.split("\n").includes(line), `${line}\n${done.stdout}`);
  });

  test("failed is check_failed and keeps the defects", () => {
    const value = outcome([answer("failed", { reason: "One defect is open.", defects: [DEFECT] })], "check_failed");
    assert.equal(value.reason, "One defect is open.");
    assert.deepEqual(value.answer.defects, [DEFECT]);
    assert.equal(outcome([answer("failed", { defects: [DEFECT] })], "check_failed").reason, DEFECT.problem);
  });

  test("blocked, an answer that does not fit, a failed session and an empty quota", () => {
    assert.equal(outcome([answer("blocked", { reason: "The reviewer returned nothing." })], "session_failed").reason, "The reviewer returned nothing.");
    assert.match(outcome([answer("passed", { defects: [DEFECT] })], "session_failed").reason, /requested format/);
    assert.match(outcome([{ line: result() }], "session_failed").reason, /requested format/);
    assert.match(outcome([{ exit: 1 }], "session_failed").reason, /ended without a result/);
    const quota = outcome([...quotaFar.slice(1).map((line) => ({ line })), { exit: 1 }], "quota");
    assert.equal(quota.resetsAt, new Date(1798157828000).toISOString());
  });

  test("a session over its time limit is a timeout", async () => {
    writeFileSync(steps, JSON.stringify([{ sleep: 30_000 }]));
    const value = await runReview(ws.docs, SLUG, { runs: runsOf(env, ws.docs), sessionMinutes: 1 / 60 }, {
      out: () => {}, session: { env, claude: join(ws.scratch, "bin", "claude") },
    });
    assert.equal(value.outcome, "timeout", JSON.stringify(value));
  });

  test("without options the limits are 120 minutes, and 30 without output", async () => {
    writeFileSync(steps, JSON.stringify([{ sleep: 30_000 }]));
    const reason = async (options) => {
      let skipped = 0;
      // Waits of a minute and more pass at once.
      const clock = {
        now: () => systemClock.now() + skipped,
        after: (ms, fn) => (ms < 60_000 ? systemClock.after(ms, fn) : systemClock.after(0, () => { skipped += ms; fn(); })),
      };
      const value = await runReview(ws.docs, SLUG, { runs: runsOf(env, ws.docs), ...options }, {
        out: () => {}, session: { env, clock, claude: join(ws.scratch, "bin", "claude") },
      });
      assert.equal(value.outcome, "timeout", JSON.stringify(value));
      return value.reason;
    };
    assert.equal(await reason({}), "idle limit: session ended after 30 minutes without output");
    assert.equal(await reason({ idleMinutes: 1000 }), "time limit: session ended after 120 minutes");
  });
});

describe("agentic-factory review: passed is compared with file and worktrees", { skip: process.platform === "win32" }, () => {
  const reason = (...played) => {
    const value = outcome([...played, answer("passed", { notes: [NOTE] })], "check_failed");
    assert.deepEqual(value.answer.notes, [NOTE]);
    return value.reason;
  };

  test("no review, one of an earlier commit, one that leaves out a repository", () => {
    assert.match(reason(), new RegExp(`reported passed, but there is no review \\(NN-review\\.md\\) in tasks/${SLUG}/$`));
    const old = named("product-a", "service-b");
    commitIn("service-b", "more.txt");
    assert.match(reason(review(old)), new RegExp(`07-review\\.md names commit ${old[1][1]} for service-b, which is at ${short("service-b")}`));
    assert.match(reason(review(named("product-a"))), /names no commit for service-b/);
    assert.match(reason(review([])), /names no commit for product-a/);
  });

  test("a review of an earlier session, although it names the current commits", () => {
    const written = review(named("product-a", "service-b"));
    outcome([written, answer("failed", { defects: [DEFECT] })], "check_failed");
    assert.match(reason(), new RegExp(`reported passed, but tasks/${SLUG}/07-review\\.md is from an earlier review$`));
    outcome([written, answer("passed")], "passed");
  });

  test("a continued session may have written the review before it was interrupted, but not before it began", async () => {
    const { write: [path, text] } = review(named("product-a", "service-b"));
    writeFileSync(path, text);
    writeFileSync(steps, JSON.stringify([{ line: init }, answer("passed")]));
    const resumed = (minutes) => {
      const at = new Date(Date.now() + minutes * 60_000).toISOString();
      writeFileSync(sessionsPath(), `${JSON.stringify({ at, session: "first", kind: "task", slug: SLUG, step: "review" })}\n`);
      return runReview(ws.docs, SLUG, { runs: runsOf(env, ws.docs), resume: "first" }, { out: () => {}, session: { env, claude: join(ws.scratch, "bin", "claude") } });
    };
    assert.match((await resumed(5)).reason, /07-review\.md is from an earlier review$/);
    assert.equal((await resumed(-5)).outcome, "passed");
    assert.deepEqual(flags("--resume"), ["first"]);
  });

  test("a commit after the review and uncommitted changes", () => {
    const path = ws.worktree("product-a");
    const file = { write: [join(path, "late.txt"), "x\n"] };
    const commits = named("product-a", "service-b");
    assert.equal(reason(review(commits), file), `the skill reported passed, but there are uncommitted changes in ${path}`);
    git(path, ["clean", "-qfd"], ws.env);
    const late = [file, { run: ["git", "-C", path, "add", "-A"] }, { run: ["git", "-C", path, "commit", "-q", "-m", "late"] }];
    assert.match(reason(review(commits), ...late), /for product-a, which is at/);
  });

  test("changes in the task folder of a worktree neither stop the start nor the result", () => {
    const path = join(ws.worktree("service-b"), "tasks", SLUG, "note.md");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "x\n");
    outcome([review(named("product-a", "service-b")), answer("passed")], "passed");
    const other = join(ws.worktree("service-b"), "tasks", "other.md");
    assert.match(reason(review(named("product-a", "service-b")), { write: [other, "x\n"] }), /uncommitted changes in/);
  });

  test("a repository without changes need not be named, and the latest review counts", () => {
    git(ws.worktree("service-b"), ["reset", "-q", "--hard", bases["service-b"]], ws.env);
    outcome([review([["product-a", "0000000"]], "06-review.md"), review(named("product-a"), "10-review.md"), answer("passed")], "passed");
  });

  test("a repository with changes only in the task folder need not be named", () => {
    const path = ws.worktree("service-b");
    git(path, ["reset", "-q", "--hard", bases["service-b"]], ws.env);
    commitIn("service-b", `tasks/${SLUG}/01-task.md`);
    outcome([review(named("product-a")), answer("passed")], "passed");
  });

  test("the base is the branch the workspace lists, although origin/HEAD is another one", () => {
    const path = ws.worktree("service-b");
    const list = join(ws.docs, ".agentic-factory", "workspace.json");
    const config = JSON.parse(readFileSync(list, "utf8"));
    config.repositories.find(({ name }) => name === "service-b").branch = "develop";
    writeFileSync(list, JSON.stringify(config));
    // develop is one commit ahead of main, and the task has changed nothing there.
    git(path, ["push", "-q", "origin", "HEAD:refs/heads/develop"], ws.env);
    assert.equal(git(path, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], ws.env), "origin/main");
    outcome([review(named("product-a")), answer("passed")], "passed");
    assert.match(flags("-p")[0], /, repositories product-a \(base origin\/main\), service-b \(base origin\/develop\), unattended run$/);
  });
});

describe("agentic-factory review: the skill commits a correction", { skip: process.platform === "win32" }, () => {
  const fixed = { ...DEFECT, status: "fixed" };
  const commit = (repository, file) => [
    { write: [join(ws.worktree(repository), file), `${file}\n`] },
    { run: ["git", "-C", ws.worktree(repository), "add", "-A"] },
    { run: ["git", "-C", ws.worktree(repository), "commit", "-q", "-m", file] },
  ];
  /** Write the review with the commits the worktrees are at when the step runs. */
  const reviewNow = () => {
    const hash = (repository) => `$(git -C '${ws.worktree(repository)}' rev-parse --short HEAD)`;
    const text = `reviewed 2026-12-26 14:10 · product-a ${hash("product-a")} · service-b ${hash("service-b")}`;
    return { run: ["sh", "-c", `echo "${text}" > '${docsPath("07-review.md")}'`] };
  };

  test("passed when the review names the commit of the correction, the defect stays in the answer", () => {
    const start = head("service-b");
    const value = outcome([...commit("service-b", "fix.txt"), reviewNow(), answer("passed", { defects: [fixed], notes: [NOTE] })], "passed");
    assert.equal(git(ws.worktree("service-b"), ["rev-parse", "HEAD~1"], ws.env), start, "one commit on top");
    assert.deepEqual(value.answer.defects, [fixed]);
  });

  test("check_failed when one more commit follows that the review does not name", () => {
    const played = [...commit("service-b", "fix.txt"), reviewNow(), ...commit("service-b", "more.txt")];
    const value = outcome([...played, answer("passed", { defects: [fixed] })], "check_failed");
    assert.match(value.reason, new RegExp(`07-review\\.md names commit ${git(ws.worktree("service-b"), ["rev-parse", "--short", "HEAD~1"], ws.env)} for service-b, which is at ${short("service-b")}`));
    assert.deepEqual(value.answer.defects, [fixed]);
  });

  test("a correction that stays red is check_failed and keeps its changes", () => {
    const left = join(ws.worktree("service-b"), "red.txt");
    const reason = `bun test is red, the changes are in ${ws.worktree("service-b")}`;
    const value = outcome([{ write: [left, "x\n"] }, reviewNow(), answer("failed", { reason, defects: [DEFECT] })], "check_failed");
    assert.equal(value.reason, reason);
    assert.ok(existsSync(left));
  });
});

describe("agentic-factory review: when it begins", { skip: process.platform === "win32" }, () => {
  test("phases checked off by hand and an open phase without a repository", () => {
    writeFileSync(docsPath(PLAN_NAME), `${PLAN.replaceAll("✅ ", "")}\n## Phase 3: After the merge\n\nRepositories: none\n\n- [ ] Rolled out\n`);
    outcome([review(named("product-a", "service-b")), answer("passed")], "passed");
  });

  test("an open phase with a repository, one without the line, a repository that is not bound", () => {
    writeFileSync(docsPath(PLAN_NAME), PLAN.replace("✅ Phase 2", "Phase 2").replace(/x(?=\] Tests pass\n$)/, " "));
    refused(new RegExp(`phase 2 "Export UI" of tasks/${SLUG}/05-plan-order-export\\.md is still open`));
    writeFileSync(docsPath(PLAN_NAME), `${PLAN}\n## Phase 3: Docs\n\n- [ ] Written\n`);
    refused(/phase 3 "Docs" .* is still open/);
    writeFileSync(docsPath(PLAN_NAME), PLAN.replace("product-a, service-b", "product-a, other"));
    refused(/phase 2 of .* names other, not bound to the task/);
  });

  test("a document without phases and a task bound to no repository", () => {
    writeFileSync(docsPath(PLAN_NAME), "# Plan\n");
    refused(/05-plan-order-export\.md: the plan has no ## Phase/);
    writeFileSync(docsPath(PLAN_NAME), "# Plan\n\n## Phase 1: Docs\n\nRepositories: none\n");
    const status = JSON.parse(readFileSync(statusPath(), "utf8"));
    writeFileSync(statusPath(), JSON.stringify({ ...status, binding: { branch: null, repositories: [] } }));
    refused(new RegExp(`tasks/${SLUG} is bound to no code repository`));
  });

  test("changes in a worktree, also next to the task folder", () => {
    const path = ws.worktree("service-b");
    for (const file of ["left.txt", "tasks/other.md"]) {
      mkdirSync(dirname(join(path, file)), { recursive: true });
      writeFileSync(join(path, file), "x\n");
      refused(new RegExp(`uncommitted changes in ${path}`));
      rmSync(join(path, file));
    }
  });

  test("a running session of the task", { skip: !existsSync("/proc/self/cmdline") }, async () => {
    const child = spawn(process.execPath, [FAKE, JSON.stringify([{ text: "ready" }, { sleep: 60_000 }]), "--name", `${SLUG}: implement`], {
      env: { ...env, FACTORY_SESSION: "stand-in" }, stdio: ["ignore", "pipe", "inherit"],
    });
    const exited = new Promise((done) => { child.once("exit", done); });
    try {
      await new Promise((done) => { child.stdout.once("data", done); });
      refused(new RegExp(`already has a running session \\(PID ${child.pid}\\)`));
    } finally {
      child.kill("SIGKILL");
      await exited;
    }
  });
});
