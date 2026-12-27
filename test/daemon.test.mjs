// From the label to the pull request: core/bin/daemon.ts with real Git, local bare repositories
// and stand-ins for claude and gh. The command itself runs in the first and the last test; the
// others run the loop in this process, where a minute passes at once.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { ROUND_MS, runLoop } from "../core/bin/daemon/loop.ts";
import { nextStart } from "../core/bin/daemon/next-start.ts";
import { openWorkspace } from "../core/bin/daemon/registry.ts";
import { runTask } from "../core/bin/factory/run-task.ts";
import { systemClock } from "../core/bin/factory/time-limit.ts";
import { factoryConfig } from "./fixtures/factory-config.mjs";
import { changeGh, installFakeGh, issue, readGh } from "./fixtures/fake-gh.mjs";
import { fastClock } from "./fixtures/fast-clock.mjs";
import { init, quotaFar, result } from "./fixtures/session-events.mjs";
import { setupTaskWorkspace } from "./fixtures/task-workspace.mjs";
import { git } from "./fixtures/workspace-repos.mjs";

const DAEMON = fileURLToPath(new URL("../core/bin/daemon.ts", import.meta.url));
const FAST_CLOCK = fileURLToPath(new URL("fixtures/fast-clock.mjs", import.meta.url));
const FAKE = fileURLToPath(new URL("fixtures/fake-claude.mjs", import.meta.url));
// findSessions looks at every process of the machine, also at those of other test runs.
const SLUG = `50-export-${randomUUID().slice(0, 8)}`;
const REPO = "acme/team-docs";
const PLAN_NAME = "05-plan-export.md";
const PLAN = "# Plan\n\n## Phase 1: Export\n\nRepositories: product-a\n\n- [ ] Tests pass\n\n## Phase 2: Roll out\n\nRepositories: none\n\n- [ ] Done\n";
const ticket = (slug, number) => `---\ntask: "${slug}"\ntype: task\nreferences:\n  - id: "${number}"\n    type: "github-issue"\n    url: "https://github.com/Acme/team-docs/issues/${number}"\n---\n\n# Export\n`;
const saved = { ...process.env };

let ws;
let env;
let steps;
let bases;

const ghState = () => join(ws.scratch, "gh.json");
const issueAt = (number) => readGh(ghState()).issues.find((item) => item.number === number);
const labels = (number) => issueAt(number).labels;
const events = (number) => issueAt(number).comments.map(({ body }) => JSON.parse(/^<!-- agentic-factory (.*) -->$/m.exec(body)[1]));
const setIssues = (...issues) => changeGh(ghState(), (value) => { value.issues = issues; });
const ready = (number, state = "ready") => issue(REPO, number, [`factory:${state}`]);
const registry = () => join(ws.scratch, "config", "agentic-factory", "workspaces.json");
/** How often claude was started for the implementation. */
const implemented = () => (existsSync(join(ws.scratch, "implemented")) ? readFileSync(join(ws.scratch, "implemented"), "utf8").length : 0);

const play = (implement) => writeFileSync(steps, JSON.stringify({
  implement: [{ line: init }, ...implement],
  review: [
    { line: init },
    { run: ["sh", "-c", `echo "reviewed 2026-12-27 14:10 · product-a $(git -C ../../worktrees/product-a/${SLUG} rev-parse --short HEAD)" > 'tasks/${SLUG}/07-review.md'`] },
    { line: result({ structured_output: { result: "passed", reason: null, defects: [], notes: [] } }) },
  ],
  pr: [
    { line: init },
    { write: [join(ws.docs, "tasks", SLUG, "pr-description-product-a.md"), "## Export\n"] },
    { line: result({ structured_output: { result: "passed", reason: null, pulls: [{ repository: "product-a", title: "Export" }] } }) },
  ],
}));
const finished = () => [
  { write: [join(ws.worktree("product-a"), "export.txt"), "export\n"] },
  { run: ["git", "-C", ws.worktree("product-a"), "add", "-A"] },
  { run: ["git", "-C", ws.worktree("product-a"), "commit", "-q", "-m", "export"] },
  { write: [join(ws.docs, "tasks", SLUG, PLAN_NAME), PLAN.replace("## Phase 1", "## ✅ Phase 1").replace("[ ]", "[x]")] },
  { line: result({ structured_output: { result: "passed", reason: null } }) },
];

/** Run the loop until done() holds at the start of a pause; then the next minute never comes. */
async function loop(done, { onMinute = () => {}, run = runTask } = {}) {
  let report = "";
  let minutes = 0;
  await new Promise((end, fail) => {
    const clock = {
      now: systemClock.now,
      after(ms, next) {
        assert.equal(ms, ROUND_MS);
        try {
          if (done()) {
            end();
            return () => {};
          }
        } catch (error) {
          fail(error);
        }
        return systemClock.after(20, () => {
          minutes += 1;
          onMinute(minutes);
          next();
        });
      },
    };
    runLoop([openWorkspace(ws.docs)], {
      clock, out: (text) => { report += text; },
      runTask: (folder, slug, options) => run(folder, slug, options, {
        out: (text) => { report += text; }, session: { env, claude: join(ws.scratch, "bin", "claude"), clock: fastClock({ progressMs: 50 }) },
      }),
    }).then(() => fail(new Error("the loop has ended")), fail);
  });
  return report;
}

const daemon = (...args) => spawnSync(process.execPath, [DAEMON, ...args], { cwd: ws.scratch, encoding: "utf8", env });

/** Start the command and wait until done() holds; returns the process and its output. */
async function startDaemon(done) {
  const child = spawn(process.execPath, ["--preload", FAST_CLOCK, DAEMON, "start"], { cwd: ws.scratch, env, stdio: ["ignore", "pipe", "pipe"] });
  const started = { child, output: "", ended: new Promise((end) => { child.once("close", (_, signal) => end(signal)); }) };
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => { started.output += text; });
  while (!done()) {
    assert.equal(child.exitCode, null, started.output);
    await new Promise((next) => { setTimeout(next, 50); });
  }
  return started;
}

before(() => {
  ws = setupTaskWorkspace({
    slug: SLUG,
    user: "Test User",
    files: {
      [`tasks/${SLUG}/01-task.md`]: ticket(SLUG, 50),
      [`tasks/${SLUG}/${PLAN_NAME}`]: PLAN,
      ".agentic-toolkit/config.json": JSON.stringify(factoryConfig()),
      ".claude/factory.settings.json": JSON.stringify({ permissions: { deny: ["Bash(gh *)"] } }),
    },
  });
  assert.equal(ws.task("status", SLUG, "--state", "plan").status, 0);
  git(ws.docs, ["commit", "-q", "-am", "approved"], ws.env);
  git(ws.docs, ["push", "-q", "origin", "main"], ws.env);
  const bin = join(ws.scratch, "bin");
  steps = join(ws.scratch, "steps.json");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), `#!/bin/sh\ncase "$*" in *"--name ${SLUG}: implement"*) printf x >> '${join(ws.scratch, "implemented")}';; esac\nexec '${process.execPath}' '${FAKE}' "$(cat '${steps}')" "$@"\n`);
  chmodSync(join(bin, "claude"), 0o755);
  env = { ...ws.env, PATH: [bin, "/usr/bin", "/bin"].join(delimiter), XDG_STATE_HOME: join(ws.scratch, "state"), XDG_CONFIG_HOME: join(ws.scratch, "config") };
  Object.assign(process.env, env);
  for (const [key, value] of [["user.name", "Test User"], ["user.email", "test@example.invalid"]]) git(ws.worktree("product-a"), ["config", key, value], ws.env);
  bases = { docs: git(ws.docs, ["rev-parse", "HEAD"], ws.env), code: git(ws.worktree("product-a"), ["rev-parse", "HEAD"], ws.env) };
});

after(() => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  rmSync(ws.scratch, { recursive: true, force: true });
});

beforeEach(() => {
  git(ws.worktree("product-a"), ["reset", "-q", "--hard", bases.code], ws.env);
  git(ws.worktree("product-a"), ["clean", "-qfd"], ws.env);
  const bare = join(ws.scratch, "remotes", "product-a.git");
  if (git(bare, ["branch", "--list", SLUG], ws.env)) git(bare, ["branch", "-D", SLUG], ws.env);
  git(ws.worktree("product-a"), ["fetch", "-q", "--prune", "origin"], ws.env);
  git(ws.docs, ["reset", "-q", "--hard", bases.docs], ws.env);
  git(ws.docs, ["clean", "-qfd"], ws.env);
  git(ws.docs, ["push", "-q", "--force", "origin", "main"], ws.env);
  installFakeGh(join(ws.scratch, "bin"), { state: ghState(), remotes: join(ws.scratch, "remotes") });
  for (const path of ["implemented", "state", "config"]) rmSync(join(ws.scratch, path), { recursive: true, force: true });
});

const posix = { skip: process.platform === "win32" };

describe("the command", posix, () => {
  test("add a workspace, start, and the label brings the issue to its pull request", async () => {
    assert.match(daemon("start").stderr, /^factory: no workspace yet; add one with: /);
    const added = daemon("add", ws.docs);
    assert.equal(added.stdout, `factory: ${ws.docs} added\n`, added.stderr);
    assert.match(daemon("add", join(ws.docs, "tasks")).stdout, /was already added/);
    assert.deepEqual(JSON.parse(readFileSync(registry(), "utf8")), { schema_version: 1, workspaces: [{ path: ws.docs }] });

    play(finished());
    setIssues(ready(50));
    const { child, ended } = await startDaemon(() => labels(50).join() === "factory:review");
    child.kill("SIGTERM");
    await ended;
    assert.deepEqual(issueAt(50).history, [
      ["factory:ready", "factory:running"], ["factory:running"], ["factory:running", "factory:review"], ["factory:review"],
    ]);
    assert.deepEqual(events(50), [
      { v: 1, event: "started", slug: SLUG, plan: PLAN_NAME, commit: git(ws.docs, ["log", "-1", "--format=%H", bases.docs, "--", `tasks/${SLUG}/${PLAN_NAME}`], ws.env) },
      { v: 1, event: "handed_over", slug: SLUG, pulls: [{ repository: "product-a", state: "open", number: 1, url: "https://github.com/acme/product-a/pull/1" }], open_phases: [2] },
    ]);
    assert.match(issueAt(50).comments[1].body, /- product-a: https:\/\/github\.com\/acme\/product-a\/pull\/1\n\nOpen for you: phase 2\n/);
  });

  test("add refuses a folder that is no Documentation Repo", () => {
    for (const folder of [join(ws.workspace, "repos", "product-a"), ws.scratch, join(ws.scratch, "nowhere")]) {
      const done = daemon("add", folder);
      assert.equal(done.status, 2, folder);
      assert.match(done.stderr, /^factory: /);
    }
    assert.equal(existsSync(registry()), false);
  });

  test("start names a workspace without config.json", () => {
    daemon("add", ws.docs);
    rmSync(join(ws.docs, ".agentic-toolkit/config.json"));
    const done = daemon("start");
    assert.equal(done.status, 2);
    assert.match(done.stderr, /has no \.agentic-toolkit\/config\.json/);
  });

  test("a signal during a session leaves the issue at running, without a second comment", async () => {
    daemon("add", ws.docs);
    const pid = join(ws.scratch, "claude.pid");
    rmSync(pid, { force: true });
    play([{ pid }, { sleep: 60_000 }]);
    setIssues(ready(50));
    const { child, ended } = await startDaemon(() => existsSync(pid));
    child.kill("SIGTERM");
    assert.equal(await ended, "SIGTERM");
    assert.deepEqual([labels(50), events(50).map(({ event }) => event)], [["factory:running"], ["started"]]);
  });

  test("GitHub is asked with the token of the account in workspace.json, and not at all without it", async () => {
    const path = join(ws.docs, ".agentic-toolkit/workspace.json");
    const workspace = JSON.parse(readFileSync(path, "utf8"));
    workspace.repositories.find(({ name }) => name === "team-docs").account = "alice";
    writeFileSync(path, JSON.stringify(workspace));
    daemon("add", ws.docs);
    setIssues(ready(51));
    const asked = () => readGh(ghState()).calls.filter(({ args }) => args[0] === "api");
    const until = async (done) => {
      const started = await startDaemon(done);
      started.child.kill("SIGTERM");
      await started.ended;
    };
    // The token is asked for once; gh answers that there is no such login.
    await until(() => readGh(ghState()).calls.length > 0);
    assert.deepEqual([asked(), labels(51)], [[], ["factory:ready"]]);
    changeGh(ghState(), (value) => { value.accounts = ["alice"]; });
    await until(() => labels(51).join() === "factory:blocked");
    assert.deepEqual([...new Set(asked().map(({ token }) => token))], ["token-of-alice"]);
  });

  test("the setup installs neither the daemon nor the tracker", () => {
    assert.deepEqual(readdirSync(join(ws.docs, ".agentic-toolkit/bin")).filter((name) => /^(daemon|tracker)/.test(name)), []);
  });
});

describe("the loop", posix, () => {
  test("a failed run ends in blocked with the reason and the session, then the next issue is taken", async () => {
    play([{ line: result({ structured_output: { result: "failed", reason: "npm test fails" } }) }]);
    setIssues(ready(50), ready(51));
    await loop(() => labels(51).join() === "factory:blocked");
    assert.deepEqual(labels(50), ["factory:blocked"]);
    assert.deepEqual(events(50).at(-1), { v: 1, event: "blocked", slug: SLUG, reason: "npm test fails", session: init.session_id });
    assert.match(issueAt(50).comments.at(-1).body, new RegExp(`claude --resume ${init.session_id}`));
    assert.deepEqual(events(51).map(({ event, slug }) => [event, slug]), [["blocked", null]]);
    assert.match(events(51)[0].reason, /run \/create-task 51 first/);
  });

  test("no plan, or several task folders for one issue: blocked names what to do, claude does not start", async () => {
    play([]);
    const other = join(ws.docs, "tasks", "50-second");
    mkdirSync(other);
    writeFileSync(join(other, "01-task.md"), ticket("50-second", 50));
    setIssues(ready(50));
    await loop(() => labels(50).join() === "factory:blocked");
    assert.match(events(50)[0].reason, new RegExp(`2 open tasks have acme/team-docs#50 as their first reference: ${SLUG}, 50-second; close all but one`));

    rmSync(other, { recursive: true });
    rmSync(join(ws.docs, "tasks", SLUG, PLAN_NAME));
    setIssues(ready(50));
    await loop(() => labels(50).join() === "factory:blocked");
    assert.deepEqual(events(50).map(({ event, slug }) => [event, slug]), [["blocked", SLUG]]);
    assert.match(events(50)[0].reason, /has no plan .* or structure outline .*; write a plan with \/create-plan/);
    assert.equal(implemented(), 0);
  });

  test("GitHub does not take the result: it arrives later, and nothing starts before that", async () => {
    const comments = `api POST repos/${REPO}/issues/50/comments`;
    const label = `api POST repos/${REPO}/issues/50/labels`;
    play(finished());
    setIssues(ready(50), ready(51));
    const until = (call) => changeGh(ghState(), (value) => { value.fail = call ? { [call]: "HTTP 502" } : {}; });
    let ended = 0;
    const report = await loop(() => labels(51).join() === "factory:blocked", {
      async run(...args) {
        const value = await runTask(...args);
        until(comments);
        return value;
      },
      onMinute() {
        // The minutes during the run do not count.
        if (!Object.keys(readGh(ghState()).fail).length) return;
        ended += 1;
        assert.deepEqual([labels(50), labels(51)], [["factory:running"], ["factory:ready"]]);
        if (ended === 2) until(label); // now the comment arrives, but not the label
        if (ended === 4) until(null);
      },
    });
    assert.match(report, /HTTP 502; trying again in a minute/);
    assert.equal(ended, 4);
    assert.deepEqual([labels(50), events(50).map(({ event }) => event)], [["factory:review"], ["started", "handed_over"]], "one comment for the result");
    assert.equal(implemented(), 1);
  });

  test("the plan has changes that are not committed: the comment does not name an older commit", async () => {
    play([{ line: result({ structured_output: { result: "failed", reason: "no" } }) }]);
    writeFileSync(join(ws.docs, "tasks", SLUG, PLAN_NAME), `${PLAN}\nmore\n`);
    setIssues(ready(50));
    await loop(() => labels(50).join() === "factory:blocked");
    assert.equal(events(50)[0].commit, null);
  });

  test("an empty quota puts the issue back to ready and names the reset", async () => {
    play([...quotaFar.slice(1).map((line) => ({ line })), { exit: 1 }]);
    setIssues(ready(50));
    await loop(() => events(50).length >= 2 && labels(50).join() === "factory:ready");
    assert.deepEqual(events(50)[1], { v: 1, event: "quota", slug: SLUG, resets_at: new Date(1798157828000).toISOString() });
  });

  test("an unexpected error blocks only its task", async () => {
    setIssues(ready(50), ready(51));
    const report = await loop(() => labels(51).join() === "factory:blocked", { run: async () => { throw new TypeError("x is undefined"); } });
    assert.equal(events(50).at(-1).reason, "x is undefined");
    assert.match(report, /TypeError: x is undefined\n\s+at /);
  });

  test("the limits come from config.json", async () => {
    let given;
    setIssues(ready(50));
    await loop(() => labels(50).join() === "factory:blocked", {
      run: async (_folder, _slug, options) => {
        given = options;
        return { outcome: "blocked", reason: "no", pulls: [] };
      },
    });
    assert.deepEqual(given, { sessionMinutes: 120, idleMinutes: 30 });
  });
});

test("nextStart: running before ready, then the oldest", () => {
  const at = (state, number, createdAt) => ({ state, ticket: { number, createdAt } });
  const waiting = [at("ready", 1, "2026-01-01T00:00:00Z"), at("running", 3, "2026-03-01T00:00:00Z"), at("running", 2, "2026-02-01T00:00:00Z")];
  assert.equal(nextStart(waiting).ticket.number, 2);
  assert.equal(nextStart(waiting.slice(0, 1)).ticket.number, 1);
  assert.equal(nextStart([]), null);
});
