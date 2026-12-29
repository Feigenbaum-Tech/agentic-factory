// From the label to the pull request: core/bin/daemon.ts with real Git, local bare repositories
// and stand-ins for claude and gh. The command itself runs in the first and the last test; the
// others run the loop in this process, where a minute passes at once.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { checkWorkspace } from "../core/bin/daemon/check.ts";
import { runsOf } from "../core/bin/daemon/home.ts";
import { ROUND_MS, runLoop } from "../core/bin/daemon/loop.ts";
import { readOpenRuns, writeOpenRuns } from "../core/bin/daemon/open-runs.ts";
import { stateText } from "../core/bin/daemon/state-file.ts";
import { runTask } from "../core/bin/factory/run-task.ts";
import { readTurn } from "../core/bin/factory/turn.ts";
import { CONTRACT } from "../core/bin/shared/contract.ts";
import { commentOf } from "../core/bin/tracker/comment.ts";
import { systemClock } from "../core/bin/factory/time-limit.ts";
import { placeOf } from "./fixtures/factory-config.mjs";
import { PLAN_NAME, addTask, setupComputer, setupFactoryWorkspace, ticket } from "./fixtures/daemon-workspace.mjs";
import { changeGh, issue, readGh } from "./fixtures/fake-gh.mjs";
import { fastClock } from "./fixtures/fast-clock.mjs";
import { init, quotaFar, result } from "./fixtures/session-events.mjs";
import { git, pushCommit } from "./fixtures/workspace-repos.mjs";

// findSessions looks at every process of the machine, also at those of other test runs.
const SLUG = `50-export-${randomUUID().slice(0, 8)}`;
const REPO = "acme/team-docs";
const PLAN = "# Plan\n\n## Phase 1: Export\n\nRepositories: product-a\n\n- [ ] Tests pass\n\n## Phase 2: Roll out\n\nRepositories: none\n\n- [ ] Done\n";
const saved = { ...process.env };

let ws;
let computer;
let env;
let bases;
/** What the loop saved last for `status`. */
let state;
/** The version for which the last loop has ended, or null. */
let endedFor;

const ghState = () => computer.ghState;
const { issueAt, labels, steps, events, setIssues, daemon, startDaemon } = Object.fromEntries(["issueAt", "labels", "steps", "events", "setIssues", "daemon", "startDaemon"]
  .map((name) => [name, (...args) => computer[name](...args)]));
const ready = (number, state = "ready") => issue(REPO, number, [`factory:${state}`]);
/** As this computer has noted a run; without an end it was interrupted. */
const openRun = (number, more = {}) => ({
  folder: ws.docs, place: placeOf(), kind: "implementation", ticket: { ref: String(number), url: `https://github.com/${REPO}/issues/${number}` }, run: "here", before: null, slug: SLUG, since: new Date().toISOString(), end: null, ...more,
});
const registry = () => join(ws.scratch, "config", "agentic-factory", "workspaces.json");
/** The comment on the start of this run. */
const started = (run) => {
  const { markdown, data } = commentOf({ event: "started", slug: SLUG, run, plan: PLAN_NAME, commit: null }, { host: "other", folder: "~" });
  return { user: { login: "alice" }, body: `${markdown}\n\n<!-- agentic-factory ${data} -->` };
};
/** A signal ends the loop, but its handler only runs when the running code lets go, as after a call of git() that Ctrl+C has ended. */
const signal = (stop) => {
  process.once("SIGUSR2", () => stop.abort("SIGINT"));
  process.kill(process.pid, "SIGUSR2");
};
/** How often claude was started for the implementation. */
const implemented = () => computer.claudeCalls().filter(({ step }) => step === "implement").length;

const play = (implement) => computer.play({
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
});
const finished = () => [
  { write: [join(ws.worktree("product-a"), "export.txt"), "export\n"] },
  { run: ["git", "-C", ws.worktree("product-a"), "add", "-A"] },
  { run: ["git", "-C", ws.worktree("product-a"), "commit", "-q", "-m", "export"] },
  { write: [join(ws.docs, "tasks", SLUG, PLAN_NAME), PLAN.replace("## Phase 1", "## ✅ Phase 1").replace("[ ]", "[x]")] },
  { line: result({ structured_output: { result: "passed", reason: null } }) },
];

/** Run the loop until done() holds at the start of a pause; the next one goes on with the runs this one leaves open. */
async function loop(done, { onMinute = () => {}, run = runTask, folders = [ws.docs], checked = (value) => value, requested = () => null, now = () => new Date(), firstRound = () => {}, mayUpdate = () => false, updateSkills } = {}) {
  let report = "";
  let minutes = 0;
  const stop = new AbortController();
  const clock = {
    now: systemClock.now,
    after(ms, next) {
      assert.equal(ms, ROUND_MS);
      if (done()) stop.abort();
      return systemClock.after(20, () => {
        minutes += 1;
        onMinute(minutes);
        next();
      });
    },
  };
  endedFor = await runLoop(folders, {
    clock, now, stop: stop.signal,
    out: (text) => { report += text; }, save: (value) => { state = value; }, firstRound, requested, mayUpdate, updateSkills, listens: async () => false,
    openRuns: readOpenRuns(env), keep: (runs) => writeOpenRuns(env, runs), check: async (folder) => checked(await checkWorkspace(folder, env, new Date()), stop),
    turn: (folder, slug) => readTurn(folder, slug, runsOf(env, folder)),
    runTask: (folder, slug, options, _session, onStep) => run(folder, slug, { ...options, runs: runsOf(env, folder) }, {
      out: (text) => { report += text; }, session: { env, claude: join(ws.scratch, "bin", "claude"), clock: fastClock({ progressMs: 50 }) }, onStep,
    }, stop),
  });
  return report;
}

before(() => {
  ws = setupFactoryWorkspace({ slug: SLUG, plan: PLAN });
  computer = setupComputer(ws);
  ({ env } = computer);
  Object.assign(process.env, env);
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
  computer.installGh();
  for (const path of ["claude-calls", "state", "config"]) rmSync(join(ws.scratch, path), { recursive: true, force: true });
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
      ["factory:ready", "factory:running"], ["factory:running"], ["factory:running", "step:implementing"],
      ["factory:running", "step:implementing", "step:agent-review"], ["factory:running", "step:agent-review"],
      ["factory:running", "step:agent-review", "step:pr"], ["factory:running", "step:pr"],
      ["factory:running", "step:pr", "factory:review"], ["step:pr", "factory:review"],
    ]);
    assert.deepEqual(events(50), [
      { v: 1, event: "started", slug: SLUG, run: events(50)[0].run, plan: PLAN_NAME, commit: git(ws.docs, ["log", "-1", "--format=%H", bases.docs, "--", `tasks/${SLUG}/${PLAN_NAME}`], ws.env) },
      { v: 1, event: "handed_over", slug: SLUG, pulls: [{ repository: "product-a", state: "open", number: 1, url: "https://github.com/acme/product-a/pull/1" }], open_phases: [2] },
    ]);
    assert.match(issueAt(50).comments[1].body, /- product-a: https:\/\/github\.com\/acme\/product-a\/pull\/1\n\nOpen for you: phase 2\n/);
    assert.deepEqual(readdirSync(join(ws.docs, ".agentic-toolkit/bin")).filter((name) => name.startsWith("factory")), [], "the workspace has no code of the factory");
  });

  test("add refuses a folder that is no Documentation Repo", () => {
    for (const folder of [join(ws.workspace, "repos", "product-a"), ws.scratch, join(ws.scratch, "nowhere")]) {
      const done = daemon("add", folder);
      assert.equal(done.status, 2, folder);
      assert.match(done.stderr, /^factory: /);
    }
    assert.equal(existsSync(registry()), false);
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
    const said = daemon("status").stdout;
    assert.match(said, /^not running; last seen/m);
    assert.match(said, new RegExp(`^interrupted: #50, tasks/${SLUG}`, "m"));
  });

  test("GitHub is asked with the token of the account in workspace.json, and not at all without it", async () => {
    changeGh(ghState(), (value) => { value.accounts = []; });
    daemon("add", ws.docs);
    setIssues(ready(51));
    const asked = () => readGh(ghState()).calls.filter(({ args }) => args[0] === "api");
    const until = async (done) => {
      const started = await startDaemon(done);
      started.child.kill("SIGTERM");
      await started.ended;
      return started.output;
    };
    // The workspace stays out, but the factory runs on, and status names the reason.
    const status = () => daemon("status").stdout;
    assert.match(await until(() => /nothing starts here/.test(status())), /nothing starts: no GitHub token for the account alice/);
    assert.match(status(), /^agentic-factory \S+\nnot running; last seen .*\n\n\S+team-docs: nothing starts here\n {2}FAIL {2}no GitHub token for the account alice;/);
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
  test("the first complete round is reported once; one that a signal or a request cuts short does not count", async () => {
    // Its end cannot be written without a workspace, so the loop goes on; the request is canceled after the first round.
    const open = openRun(50, { end: { at: "blocked", event: { event: "blocked", slug: SLUG, reason: "no" }, commented: false } });
    for (const [cut, requests, openRuns, expected] of [
      [false, [], [], ["saved", "first round", "saved", "saved"]],
      [true, [], [], ["saved", "saved"]],
      [false, ["9.0.0"], [open], ["saved", "saved", "first round", "saved"]],
    ]) {
      const seen = [];
      const stop = new AbortController();
      let pauses = 0;
      await runLoop([ws.docs], {
        clock: { now: () => 0, after(_, next) { pauses += 1; if (pauses === 2) stop.abort(); setImmediate(next); return () => {}; } },
        now: () => new Date(), stop: stop.signal, out() {}, requested: () => requests.shift() ?? null, openRuns, keep() {}, listens: async () => false, runTask: () => assert.fail("no run"),
        save: () => { seen.push("saved"); }, firstRound: () => { seen.push("first round"); },
        check: async () => {
          if (cut) stop.abort();
          return { workspace: null, findings: [{ ok: false, what: "not in order" }] };
        },
      });
      assert.deepEqual(seen, expected);
    }
  });

  test("a round that writes the end of an earlier run asks for the issues too, so it can be the first complete one", async () => {
    const end = { event: { event: "blocked", slug: SLUG, reason: "no" }, at: "blocked", commented: false };
    for (const [what, more, left] of [["written", {}, 0], ["cannot be written", { place: "gone" }, 1]]) {
      setIssues(issue(REPO, 50, ["factory:running"], { assignees: ["alice"], comments: [started("here")] }));
      writeOpenRuns(env, [openRun(50, { end, ...more })]);
      changeGh(ghState(), (value) => { value.calls = []; });
      let minute = 0;
      let seen = null;
      await loop(() => seen !== null || minute > 5, {
        run: () => assert.fail("no run"), onMinute: (value) => { minute = value; },
        firstRound: () => { seen = [minute, readGh(ghState()).calls.some(({ args }) => args[1]?.startsWith(`repos/${REPO}/issues?`)), readOpenRuns(env).length]; },
      });
      assert.deepEqual(seen, [0, true, left], what);
    }
  });

  test("older skills: no other issue starts, and their update waits for the end of the run", async () => {
    setIssues(ready(50));
    let older = false;
    let finish;
    const order = [];
    await loop(() => issueAt(51)?.labels.join() === "factory:blocked", {
      run: () => new Promise((done) => { finish = () => done({ outcome: "handed_over", pulls: [], openForHuman: [] }); }),
      checked: (value) => (older ? { ...value, outdated: true, findings: [...value.findings, { ok: false, what: "older" }] } : value),
      onMinute(minute) {
        assert.ok(minute < 50, order.join());
        if (minute === 2) {
          older = true; // found when origin is asked before the next issue
          setIssues(issueAt(50), ready(51));
        }
        if (minute === 6) {
          order.push(`run of 50 ends, 51 is ${labels(51)}`);
          finish();
        }
      },
      mayUpdate: () => true,
      async updateSkills(folder) {
        order.push(`update of ${folder}, 50 is ${labels(50)}, 51 is ${labels(51)}`);
        older = false;
        return null;
      },
    });
    assert.deepEqual(order, ["run of 50 ends, 51 is factory:ready", `update of ${ws.docs}, 50 is factory:review, 51 is factory:ready`]);
  });

  test("a requested version without a run: the loop ends in the next round, and the issue that was released meanwhile stays", async () => {
    setIssues();
    let asked = null;
    let last = 0;
    await loop(() => last > 5, {
      requested: () => asked,
      run: () => assert.fail("no run"),
      onMinute(minute) {
        last = minute;
        if (minute !== 2) return;
        asked = "9.0.0";
        setIssues(ready(50));
      },
    });
    assert.deepEqual([endedFor, last, labels(50), events(50), state.runs], ["9.0.0", 2, ["factory:ready"], [], []]);
  });

  test("a version that is requested while the loop asks for the issues: none of them starts", async () => {
    setIssues(ready(50));
    let questions = 0;
    await loop(() => assert.fail("no pause"), {
      run: () => assert.fail("no run"),
      requested: () => { questions += 1; return questions > 1 ? "9.0.0" : null; },
    });
    assert.deepEqual([endedFor, labels(50)], ["9.0.0", ["factory:ready"]]);
  });

  test("a version that is requested while the loop asks for the issues, with an interrupted task: that one still goes on to its end", async () => {
    setIssues(issue(REPO, 50, ["factory:running"], { assignees: ["alice"] }), ready(51));
    writeOpenRuns(env, [openRun(50)]);
    let questions = 0;
    let last = 0;
    await loop(() => last > 5, {
      run: async () => ({ outcome: "handed_over", pulls: [], openForHuman: [] }),
      requested: () => { questions += 1; return questions > 1 ? "9.0.0" : null; },
      onMinute: (minute) => { last = minute; },
    });
    assert.deepEqual([endedFor, labels(50), labels(51)], ["9.0.0", ["factory:review"], ["factory:ready"]]);
  });

  test("a requested version waits for the end of the run at its issue; no other issue starts", async () => {
    const comments = `api POST repos/${REPO}/issues/50/comments`;
    setIssues(ready(50), ready(51));
    let asked = null;
    let failing = 0;
    const report = await loop(() => failing > 5, {
      requested: () => asked,
      async run() {
        asked = "9.0.0";
        changeGh(ghState(), (value) => { value.fail = { [comments]: "HTTP 502" }; });
        return { outcome: "handed_over", pulls: [], openForHuman: [] };
      },
      onMinute() {
        if (!readGh(ghState()).fail[comments]) return;
        failing += 1;
        assert.deepEqual([labels(50), labels(51), state.runs.length], [["factory:running"], ["factory:ready"], 1]);
        if (failing === 3) changeGh(ghState(), (value) => { value.fail = {}; });
      },
    });
    assert.deepEqual([endedFor, failing, labels(50), labels(51), state.runs], ["9.0.0", 3, ["factory:review"], ["factory:ready"], []]);
    assert.equal(report.split("no other task starts; the update to 9.0.0 follows").length, 2, "said once");
  });

  describe("a version is requested while a task is interrupted", () => {
    const VERSION = "9.0.0";
    const requested = () => VERSION;
    const mine = (number, more) => issue(REPO, number, ["factory:running"], { assignees: ["alice"], ...more });
    const noMinute = () => assert.fail("it ends after one round");
    const handedOver = { outcome: "handed_over", pulls: [], openForHuman: [] };

    test("the task goes on to its end, no other issue starts, then the loop ends", async () => {
      setIssues(mine(50), ready(51));
      writeOpenRuns(env, [openRun(50)]);
      const slugs = [];
      const report = await loop(() => false, { requested, run: async (_folder, slug) => { slugs.push(slug); return handedOver; } });
      assert.deepEqual([endedFor, slugs, labels(50), labels(51), events(51)], [VERSION, [SLUG], ["factory:review"], ["factory:ready"], []]);
      assert.deepEqual(readOpenRuns(env), []);
      assert.equal(report.split(`no other task starts; the update to ${VERSION} follows`).length, 2, "said once");
    });

    const config = () => join(ws.docs, ".agentic-toolkit/config.json");
    /** origin has another README than the open one here. */
    const inTheWay = () => {
      git(ws.scratch, ["clone", "-q", join(ws.scratch, "remotes", "team-docs.git"), join(ws.scratch, "other")], ws.env);
      pushCommit({ seed: join(ws.scratch, "other") }, "README.md", "from another computer\n", ws.env);
      rmSync(join(ws.scratch, "other"), { recursive: true });
      writeFileSync(join(ws.docs, "README.md"), "mine, not committed\n");
    };
    for (const [what, item, prepare = () => {}] of [
      ["is assigned to somebody else", { assignees: ["bob"] }],
      ["is closed", { state: "closed" }],
      ["was deleted", { deleted: true }],
      ["was released again", { labels: ["factory:ready"] }],
      ["was started on another computer", { comments: [started("here"), started("elsewhere")] }],
      ["may not be commented on", {}, () => changeGh(ghState(), (value) => { value.fail = { [`api POST repos/${REPO}/issues/50/comments`]: "gh: Forbidden (HTTP 403)" }; })],
      ["is in a repository that is gone", {}, () => changeGh(ghState(), (value) => { value.fail = { [`api GET repos/${REPO}/issues`]: "gh: Not Found (HTTP 404)" }; })],
      ["is in a workspace with settings nobody can use", {}, () => writeFileSync(config(), "{}")],
      ["is in a workspace that cannot take over origin", {}, inTheWay],
    ]) {
      test(`the issue ${what}: the loop ends after one round, and the next version can still find the task`, async () => {
        setIssues(mine(50, item), ready(51));
        writeOpenRuns(env, [openRun(50)]);
        prepare();
        await loop(() => false, { requested, run: () => assert.fail("no run"), onMinute: noMinute });
        assert.deepEqual([endedFor, readOpenRuns(env).map(({ ticket: { ref }, end }) => [ref, end]), labels(51)], [VERSION, [["50", null]], ["factory:ready"]]);
      });
    }

    test("two interrupted tasks go on together, and the loop ends after the last one", async () => {
      const second = SLUG.replace("50", "51");
      addTask(ws, { slug: second, number: 51, plan: PLAN });
      setIssues(mine(50), mine(51), ready(52));
      writeOpenRuns(env, [openRun(50), openRun(51, { slug: second })]);
      const begun = [];
      let both;
      const together = new Promise((done) => { both = done; });
      let minute = 0;
      await loop(() => minute > 20, {
        requested, onMinute: (value) => { minute = value; },
        async run(_folder, slug) {
          begun.push(slug);
          if (begun.length === 2) both();
          await together;
          return handedOver;
        },
      });
      assert.deepEqual([endedFor, begun, labels(50), labels(51), labels(52)], [VERSION, [SLUG, second], ["factory:review"], ["factory:review"], ["factory:ready"]]);
    });

    test("one task that cannot go on does not hold up the other", async () => {
      setIssues(mine(49, { assignees: ["bob"] }), mine(50));
      writeOpenRuns(env, [openRun(49), openRun(50)]);
      await loop(() => false, { requested, run: async () => handedOver });
      assert.deepEqual([endedFor, labels(49), labels(50)], [VERSION, ["factory:running"], ["factory:review"]]);
    });

    for (const [what, call, why] of [
      ["does not list the issues", `api GET repos/${REPO}/issues`, "HTTP 502"],
      ["does not name the last start", `api GET repos/${REPO}/issues/50/comments`, "error connecting to api.github.com"],
      ["does not answer the check", "api POST graphql", "gh: API rate limit exceeded (HTTP 403)"],
      ["does not take the comment", `api POST repos/${REPO}/issues/50/comments`, "HTTP 502"],
    ]) {
      test(`GitHub ${what}: the loop asks again every minute, and the task goes on`, async () => {
        setIssues(mine(50), ready(51));
        writeOpenRuns(env, [openRun(50)]);
        changeGh(ghState(), (value) => { value.fail = { [call]: why }; });
        let failing = 0;
        let firstRounds = 0;
        await loop(() => failing > 5, {
          requested, run: async () => handedOver, firstRound: () => { firstRounds += 1; },
          onMinute() {
            if (!readGh(ghState()).fail[call]) return;
            failing += 1;
            assert.deepEqual([labels(50), labels(51)], [["factory:running"], ["factory:ready"]]);
            if (failing === 3) changeGh(ghState(), (value) => { value.fail = {}; });
          },
        });
        assert.deepEqual([endedFor, failing, firstRounds, labels(50), labels(51)], [VERSION, 3, 1, ["factory:review"], ["factory:ready"]]);
      });
    }

    test("GitHub does not answer while origin cannot be taken over either: the loop ends only after the answer", async () => {
      inTheWay();
      setIssues(mine(50));
      writeOpenRuns(env, [openRun(50)]);
      const call = `api GET repos/${REPO}/issues`;
      let asked = null;
      let last = 0;
      await loop(() => last > 5, {
        requested: () => asked, run: () => assert.fail("no run"),
        onMinute(minute) {
          last = minute;
          if (minute === 1) {
            asked = VERSION;
            changeGh(ghState(), (value) => { value.fail = { [call]: "HTTP 502" }; });
          }
          if (minute === 3) changeGh(ghState(), (value) => { value.fail = {}; });
        },
      });
      assert.deepEqual([endedFor, last], [VERSION, 3]);
    });

    test("the fetch of the Documentation Repo gets no answer: the loop tries again every minute; an answer that says no ends it", async () => {
      const fake = join(ws.scratch, "bin", "git");
      try {
        for (const [said, passing] of [
          ["fatal: unable to access 'https://github.com/acme/team-docs.git/': Recv failure: Connection reset by peer", true],
          ["fatal: unable to access 'https://github.com/acme/team-docs.git/': The requested URL returned error: 502", true],
          ["fatal: unable to access 'https://github.com/acme/team-docs.git/': The requested URL returned error: 403", false],
          ["remote: Repository not found.", false],
        ]) {
          setIssues(mine(50));
          writeOpenRuns(env, [openRun(50)]);
          writeFileSync(fake, `#!/bin/sh\ncase "$*" in *" fetch "*) echo "${said}" >&2; exit 128;; esac\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
          let failing = 0;
          await loop(() => failing > 5, {
            requested, run: async () => handedOver,
            onMinute() {
              if (!existsSync(fake)) return;
              failing += 1;
              assert.deepEqual(labels(50), ["factory:running"]);
              if (failing === 3) rmSync(fake);
            },
          });
          assert.deepEqual([endedFor, failing, labels(50)], [VERSION, ...(passing ? [3, ["factory:review"]] : [0, ["factory:running"]])], said);
        }
      } finally {
        rmSync(fake, { force: true });
      }
    });

    test("origin brings another repository for the issues: the loop asks there before it ends", async () => {
      const other = { seed: join(ws.scratch, "other") };
      git(ws.scratch, ["clone", "-q", join(ws.scratch, "remotes", "team-docs.git"), other.seed], ws.env);
      const text = (name) => readFileSync(join(other.seed, ".agentic-toolkit", name), "utf8");
      const workspace = JSON.parse(text("workspace.json"));
      workspace.repositories.find(({ name }) => name === "product-a").account = "alice";
      const settings = text("config.json").replace('"repository":"acme/team-docs"', '"repository":"acme/product-a"');
      pushCommit(other, ".agentic-toolkit/workspace.json", JSON.stringify(workspace), ws.env);
      pushCommit(other, ".agentic-toolkit/config.json", settings, ws.env);
      rmSync(other.seed, { recursive: true });
      setIssues(mine(50));
      writeOpenRuns(env, [openRun(50)]);
      changeGh(ghState(), (value) => { value.calls = []; });
      let last = 0;
      await loop(() => last > 5, { requested, run: () => assert.fail("no run"), onMinute: (minute) => { last = minute; } });
      const asked = readGh(ghState()).calls.some(({ args }) => args[1]?.startsWith("repos/acme/product-a/issues?"));
      assert.deepEqual([endedFor, last, asked, labels(50)], [VERSION, 1, true, ["factory:running"]]);
    });

    test("the quota is used up: the loop waits for the reset before it asks for the next interrupted task", async () => {
      // Issue 51 has no task, so it is blocked as soon as it is its turn.
      setIssues(mine(50), mine(51));
      writeOpenRuns(env, [openRun(50), openRun(51)]);
      let time = new Date("2026-12-28T10:00:00Z");
      const reset = new Date("2026-12-28T12:00:00Z");
      let waited = 0;
      await loop(() => waited > 5, {
        requested, now: () => time, run: async () => ({ outcome: "quota", reason: "limit", resetsAt: reset }),
        onMinute() {
          if (state.quota_until !== reset.toISOString() || state.runs.length) return;
          waited += 1;
          assert.deepEqual([labels(50), labels(51)], [["factory:ready"], ["factory:running"]]);
          if (waited === 3) time = reset;
        },
      });
      assert.deepEqual([endedFor, waited, labels(50), labels(51)], [VERSION, 3, ["factory:ready"], ["factory:blocked"]]);
    });
  });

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
    assert.match(events(50)[0].reason, new RegExp(`2 open tasks have #50 as their first reference: ${SLUG}, 50-second; close all but one`));

    rmSync(other, { recursive: true });
    rmSync(join(ws.docs, "tasks", SLUG, PLAN_NAME));
    setIssues(ready(50));
    await loop(() => labels(50).join() === "factory:blocked");
    assert.deepEqual(events(50).map(({ event, slug }) => [event, slug]), [["blocked", SLUG]]);
    assert.match(events(50)[0].reason, /has no plan .* or structure outline .*; write a plan with \/create-plan/);
    assert.equal(implemented(), 0);
  });

  test("GitHub does not take the result: it arrives later, the task does not start again before that, and the next issue does not wait for it", async () => {
    const comments = `api POST repos/${REPO}/issues/50/comments`;
    const label = `api POST repos/${REPO}/issues/50/labels`;
    play(finished());
    setIssues(ready(50), ready(51));
    const until = (call) => changeGh(ghState(), (value) => { value.fail = call ? { [call]: "HTTP 502" } : {}; });
    let ended = 0;
    const report = await loop(() => labels(50).join() === "factory:review", {
      async run(...args) {
        const value = await runTask(...args);
        until(comments);
        return value;
      },
      onMinute() {
        // The minutes during the run do not count.
        if (!Object.keys(readGh(ghState()).fail).length) return;
        ended += 1;
        assert.deepEqual([labels(50), labels(51)], [["factory:running"], ["factory:blocked"]]);
        if (ended === 2) until(label); // now the comment arrives, but not the label
        if (ended === 4) until(null);
      },
    });
    assert.match(report, /HTTP 502; trying again in a minute/);
    assert.equal(ended, 4);
    assert.deepEqual([labels(50), events(50).map(({ event }) => event)], [["factory:review"], ["started", "handed_over"]], "one comment for the result");
    assert.equal(implemented(), 1);
  });

  test("the issue is deleted during its run: the result stands in status, and the next issue starts", async () => {
    setIssues(ready(50), ready(51));
    const given = `comments #50: gh: This issue was deleted (HTTP 410); the end of its run (tasks/${SLUG}) is only written here: blocked: npm test fails`;
    await loop(() => state?.last_error?.text === given, {
      async run() {
        changeGh(ghState(), ({ issues }) => { issues.find(({ number }) => number === 50).deleted = true; });
        return { outcome: "blocked", reason: "npm test fails", pulls: [] };
      },
      onMinute: (minute) => assert.ok(minute < 50, "the run is given up"),
    });
    assert.deepEqual([labels(51), state.runs], [["factory:blocked"], []]);
  });

  test("the comment on the start fails: the next issue does not wait for it, and the next round begins this one", async () => {
    const call = `api POST repos/${REPO}/issues/50/comments`;
    setIssues(ready(50), ready(51));
    changeGh(ghState(), (value) => { value.fail = { [call]: "HTTP 502" }; });
    let failing = 0;
    await loop(() => labels(50).join() === "factory:blocked", {
      run: async () => ({ outcome: "blocked", reason: "no", pulls: [] }),
      onMinute() {
        if (!readGh(ghState()).fail[call]) return;
        failing += 1;
        assert.deepEqual([labels(50), labels(51), state.runs], [["factory:running"], ["factory:blocked"], []]);
        if (failing === 2) changeGh(ghState(), (value) => { value.fail = {}; });
      },
    });
    assert.equal(failing, 2);
    assert.deepEqual(events(50).map(({ event }) => event), ["started", "blocked"]);
  });

  test("a label that is renamed while the factory waits counts from the next round on", async () => {
    setIssues();
    await loop(() => issueAt(50)?.labels.join() === "factory:blocked", {
      run: async () => ({ outcome: "blocked", reason: "no", pulls: [] }),
      onMinute(minute) {
        assert.ok(minute < 50, "the new label is noticed");
        if (minute !== 2) return;
        const path = join(ws.docs, ".agentic-toolkit/config.json");
        writeFileSync(path, readFileSync(path, "utf8").replace('"factory:ready"', '"go"'));
        changeGh(ghState(), (value) => {
          value.labels = value.labels.map((name) => (name === "factory:ready" ? "go" : name));
          value.issues = [issue(REPO, 50, ["go"])];
        });
      },
    });
    assert.deepEqual(events(50).map(({ event }) => event), ["started", "blocked"]);
  });

  test("the labels are renamed during a run: its end gets the new ones, and the task does not start again", async () => {
    const BOT = (text) => text.replaceAll("factory:", "bot:");
    let runs = 0;
    setIssues(ready(50));
    await loop(() => state?.runs.length === 0 && runs > 0, {
      async run() {
        runs += 1;
        assert.equal(runs, 1);
        const path = join(ws.docs, ".agentic-toolkit/config.json");
        writeFileSync(path, BOT(readFileSync(path, "utf8")));
        changeGh(ghState(), (value) => {
          value.labels = value.labels.map(BOT);
          value.issues[0].labels = value.issues[0].labels.map(BOT);
        });
        return { outcome: "handed_over", pulls: [], openForHuman: [] };
      },
    });
    assert.deepEqual(labels(50), ["bot:review"]);
  });

  test("GitHub does not take the result while the factory stops: the next start writes it, and the task does not run again", async () => {
    const until = (call) => changeGh(ghState(), (value) => { value.fail = call ? { [`api POST repos/${REPO}/issues/50/${call}`]: "HTTP 502" } : {}; });
    for (const call of ["comments", "labels"]) {
      setIssues(ready(50), ready(51));
      const report = await loop(() => false, {
        async run(_folder, _slug, _options, _deps, stop) {
          until(call);
          stop.abort("SIGTERM");
          return { outcome: "handed_over", pulls: [], openForHuman: [] };
        },
      });
      assert.match(report, /HTTP 502; trying again at the next start/);
      assert.deepEqual([labels(50), labels(51)], [["factory:running"], ["factory:ready"]]);
      until(null);
      await loop(() => labels(51).join() === "factory:blocked", { run: () => assert.fail("the run had ended") });
      assert.deepEqual([labels(50), events(50).map(({ event }) => event)], [["factory:review"], ["started", "handed_over"]], call);
      assert.deepEqual(readOpenRuns(env), []);
    }
  });

  test("an issue at running that another computer has begun is left alone; begun here it goes on, until it is released again", async () => {
    const run = async () => ({ outcome: "blocked", reason: "no", pulls: [] });
    setIssues(issue(REPO, 50, ["factory:running"], { assignees: ["alice"] }), ready(51));
    await loop(() => labels(51).join() === "factory:blocked", { run });
    await loop(() => state.waiting.length, { run });
    assert.deepEqual([labels(50), events(50)], [["factory:running"], []]);
    assert.deepEqual(state.waiting.map(({ reason }) => reason), ["stands as started, but no run of this computer works on it"]);

    // Interrupted here, then released again for bob, so it waits here.
    setIssues(ready(50));
    await loop(() => false, { run: async (_folder, _slug, _options, _deps, stop) => { stop.abort("SIGINT"); return { outcome: "stopped", reason: "SIGINT" }; } });
    assert.deepEqual(readOpenRuns(env).map(({ ticket: { ref }, end }) => [ref, end]), [["50", null]]);
    setIssues(issue(REPO, 50, ["factory:ready"], { assignees: ["bob"] }));
    await loop(() => state.waiting.length, { run });
    assert.deepEqual(readOpenRuns(env), []);
  });

  test("an interrupted issue that another computer has started since then is left alone", async () => {
    const run = async () => ({ outcome: "blocked", reason: "no", pulls: [] });
    // Interrupted at work, and cut off before its own comment: both after an earlier run elsewhere.
    for (const [comments, goesOn] of [[["earlier", "here"], true], [["earlier"], true], [["earlier", "here", "elsewhere"], false], [["earlier", "elsewhere"], false]]) {
      setIssues(issue(REPO, 50, ["factory:running"], { assignees: ["alice"], comments: comments.map(started) }));
      writeOpenRuns(env, [openRun(50, { before: "earlier" })]);
      state = undefined;
      await loop(() => state?.waiting.length || labels(50).join() === "factory:blocked", { run });
      assert.deepEqual([labels(50), events(50).length], goesOn ? [["factory:blocked"], comments.length + 2] : [["factory:running"], comments.length], comments.join());
    }
  });

  test("an end that was kept is not written once another computer has started the issue", async () => {
    const end = { event: { event: "blocked", slug: SLUG, reason: "npm test fails" }, at: "blocked", commented: false };
    for (const [comments, written] of [[["here"], true], [["here", "elsewhere"], false]]) {
      setIssues(issue(REPO, 50, ["factory:running"], { assignees: ["alice"], comments: comments.map(started) }));
      writeOpenRuns(env, [openRun(50, { end })]);
      const report = await loop(() => !readOpenRuns(env).length, { run: () => assert.fail("nothing starts") });
      assert.deepEqual([labels(50), events(50).length], written ? [["factory:blocked"], 2] : [["factory:running"], 2]);
      if (!written) assert.match(report, new RegExp(`#50 was started elsewhere since then; the end of its run \\(tasks/${SLUG}\\) is only written here: blocked: npm test fails`));
    }
  });

  test("an issue that was started before and now cannot begin ends in blocked", async () => {
    setIssues(issue(REPO, 51, ["factory:ready"], { comments: [started("earlier")] }));
    await loop(() => labels(51).join() === "factory:blocked" || !state?.runs.length, { onMinute: (minute) => assert.ok(minute < 5) });
    assert.deepEqual([labels(51), events(51).map(({ event }) => event)], [["factory:blocked"], ["started", "blocked"]]);
  });

  test("the repository of the issues changes during a run: its end waits, status names it, and it is written once the settings lead there again", async () => {
    const path = join(ws.docs, ".agentic-toolkit/config.json");
    const settings = readFileSync(path, "utf8");
    changeGh(ghState(), (value) => { value.issues = [ready(50), issue("acme/product-a", 50, ["factory:review"])]; });
    let runs = 0;
    let waited = 0;
    await loop(() => state?.runs.length === 0 && runs > 0, {
      async run() {
        runs += 1;
        writeFileSync(path, settings.replace('"repository":"acme/team-docs"', '"repository":"acme/product-a"'));
        return { outcome: "blocked", reason: "no", pulls: [] };
      },
      onMinute() {
        if (!state.runs[0]?.ended) return;
        waited += 1;
        assert.deepEqual([labels(50), events(50).length], [["factory:running"], 1]);
        assert.match(state.last_error.text, /^the end of the run of #50 waits until the settings of \S+ can be used and lead to https:\/\/github\.com\/acme\/team-docs\/issues\/50 again$/);
        if (waited === 3) writeFileSync(path, settings);
      },
    });
    assert.deepEqual([waited, labels(50), events(50).map(({ event }) => event)], [3, ["factory:blocked"], ["started", "blocked"]]);
    const other = issueAt(50, "acme/product-a");
    assert.deepEqual([other.comments, other.history, runs], [[], [], 1]);
  });

  test("an end whose repository has left the workspace waits, its issue does not start again, and the next one starts", async () => {
    const end = { event: { event: "handed_over", slug: SLUG, pulls: [], open_phases: [] }, at: "pr_ready", commented: false };
    writeOpenRuns(env, [openRun(50, { place: "gone", end })]);
    setIssues(ready(50), ready(51));
    let minutes = 0;
    const report = await loop(() => minutes === 3, { run: () => assert.fail("nothing starts"), onMinute: (minute) => { minutes = minute; } });
    assert.equal(report.split("the end of the run of #50 waits until the settings of").length, 2, "said once");
    assert.deepEqual([labels(50), labels(51), readOpenRuns(env).map((run) => run.end)], [["factory:ready"], ["factory:blocked"], [end]]);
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

  test("a signal while the run fails: the issue stays at running; an end the run has reached is still written", async () => {
    setIssues(ready(50), ready(51));
    await loop(() => false, { run: async (_folder, _slug, _options, _deps, stop) => { signal(stop); throw new Error("git was ended"); } });
    assert.deepEqual([labels(50), events(50).map(({ event }) => event), labels(51)], [["factory:running"], ["started"], ["factory:ready"]]);
    await loop(() => false, { run: async (_folder, _slug, _options, _deps, stop) => { stop.abort("SIGINT"); return { outcome: "blocked", reason: "no", pulls: [] }; } });
    assert.deepEqual([labels(50), events(50).at(-1).reason, labels(51)], [["factory:blocked"], "no", ["factory:ready"]]);
  });

  test("a signal while the plan is read: the issue stays released, whether that failed or not", async () => {
    const checked = (value, stop) => {
      const { tracker } = value.workspace;
      const { blockers } = tracker;
      // The last answer the loop waits for before it reads the plan.
      tracker.blockers = async (of) => {
        const open = await blockers(of);
        signal(stop);
        return open;
      };
      return value;
    };
    const run = () => assert.fail("nothing starts");
    for (const hasPlan of [true, false]) {
      if (!hasPlan) rmSync(join(ws.docs, "tasks", SLUG, PLAN_NAME));
      setIssues(ready(50));
      await loop(() => false, { run, checked });
      assert.deepEqual([labels(50), events(50)], [["factory:ready"], []], `plan: ${hasPlan}`);
    }
  });

  test("the limits come from config.json", async () => {
    let given;
    setIssues(ready(50));
    await loop(() => labels(50).join() === "factory:blocked", {
      run: async (_folder, _slug, { runs: _, ...options }) => {
        given = options;
        return { outcome: "blocked", reason: "no", pulls: [] };
      },
    });
    assert.deepEqual(given, { sessionMinutes: 90, idleMinutes: 20, slot: 1, begun: false });
  });

  /** Nothing begins for issue 50, which stays released. */
  const untouched = () => assert.deepEqual([implemented(), labels(50), events(50)], [0, ["factory:ready"], []]);
  const contract = () => join(ws.docs, ".agentic-toolkit/bin/shared/contract.ts");
  const problems = () => state?.workspaces[0].findings.filter((item) => !item.ok).map(({ what }) => what) ?? [];

  const PREDECESSOR = `${REPO}#40`;
  const waitsForIt = [{ ticket: "#50", url: `https://github.com/${REPO}/issues/50`, reason: `waits for #40 (Issue 40) to be closed` }];
  const closePredecessor = () => changeGh(ghState(), ({ issues }) => { issues.find(({ number }) => number === 40).state = "closed"; });

  test("an open predecessor: the issue stays as it is, a younger one runs, and once the predecessor is closed it begins on its own", async () => {
    const younger = SLUG.replace("50", "51");
    addTask(ws, { slug: younger, number: 51, plan: PLAN });
    setIssues(issue(REPO, 50, ["factory:ready"], { blockedBy: [PREDECESSOR] }), ready(51), issue(REPO, 40, []));
    const begun = [];
    let whileOpen;
    const run = async (_folder, slug) => {
      begun.push(slug);
      return { outcome: "blocked", reason: "no", pulls: [] };
    };
    let waited = 0;
    const report = await loop(() => labels(50).join() === "factory:blocked", {
      run,
      onMinute: () => {
        if (labels(51).join() !== "factory:blocked" || whileOpen) return;
        waited += 1;
        if (waited < 3) return;
        whileOpen = [begun.slice(), state.waiting, labels(50), issueAt(50).history, issueAt(50).comments];
        closePredecessor();
      },
    });
    assert.deepEqual(whileOpen, [[younger], waitsForIt, ["factory:ready"], [], []]);
    assert.deepEqual(begun, [younger, SLUG]);
    assert.deepEqual(issueAt(50).history[0], ["factory:ready", "factory:running"], "nobody has released it again");
    assert.equal(report.split("#50 is not started: it waits for #40").length, 2, "said once, not every minute");
    assert.deepEqual(state.waiting, []);
  });

  test("waiting for a predecessor takes nothing over from origin; the status command names the predecessor", async () => {
    git(ws.scratch, ["clone", "-q", join(ws.scratch, "remotes", "team-docs.git"), join(ws.scratch, "other")], ws.env);
    pushCommit({ seed: join(ws.scratch, "other") }, "README.md", "from another computer\n", ws.env);
    rmSync(join(ws.scratch, "other"), { recursive: true });
    setIssues(issue(REPO, 50, ["factory:ready"], { blockedBy: [PREDECESSOR] }), issue(REPO, 40, []));
    state = undefined;
    await loop(() => state?.waiting.length);
    assert.equal(git(ws.docs, ["rev-parse", "HEAD"], ws.env), bases.docs);
    untouched();
    assert.match(stateText(state, true, new Date()), new RegExp(`^not started:\n  #50: waits for #40 \\(Issue 40\\) to be closed$`, "m"));
  });

  test("a plan that only comes from origin waits for the predecessor too", async () => {
    without(PLAN_NAME, "research");
    git(ws.docs, ["commit", "-qam", "no plan yet"], ws.env);
    const earlier = git(ws.docs, ["rev-parse", "HEAD"], ws.env);
    git(ws.docs, ["revert", "--no-edit", earlier], ws.env);
    git(ws.docs, ["push", "-q", "origin", "main"], ws.env);
    git(ws.docs, ["reset", "-q", "--hard", earlier], ws.env);
    setIssues(issue(REPO, 50, ["factory:ready"], { blockedBy: [PREDECESSOR] }), issue(REPO, 40, []));
    state = undefined;
    await loop(() => state?.waiting.length || labels(50).join() !== "factory:ready", { run: async () => ({ outcome: "blocked", reason: "no", pulls: [] }) });
    assert.deepEqual(state.waiting, waitsForIt);
    untouched();
  });

  test("an interrupted issue goes on although a predecessor is open", async () => {
    setIssues(issue(REPO, 50, ["factory:running"], { assignees: ["alice"], blockedBy: [`${REPO}#40`] }), issue(REPO, 40, []));
    writeOpenRuns(env, [openRun(50)]);
    await loop(() => labels(50).join() === "factory:blocked", { run: async () => ({ outcome: "blocked", reason: "no", pulls: [] }) });
    assert.deepEqual(events(50).map(({ event, reason }) => [event, reason]), [["started", undefined], ["blocked", "no"]]);
  });

  test("an issue of somebody else, of nobody, or at a place the config does not know stays as it is, and a younger one starts", async () => {
    play([{ line: result({ structured_output: { result: "failed", reason: "no" } }) }]);
    const of = (assignees, number, state = "ready") => issue(REPO, number, [`factory:${state}`], { assignees });
    setIssues(of(["bob"], 41), of([], 42), of([], 44, "running"), issue(REPO, 45, ["uat"]), ready(50));
    await loop(() => labels(50).join() === "factory:blocked");
    assert.deepEqual(state.waiting.map(({ ticket, reason }) => [ticket, reason]), [
      ["#44", "is at work, but assigned to nobody; assign it to alice"],
      ["#41", "is assigned to bob, not to alice"],
      ["#42", "is released, but assigned to nobody; assign it to alice"],
    ]);
    for (const number of [41, 42, 44, 45]) assert.deepEqual([issueAt(number).comments, issueAt(number).history], [[], []]);
    assert.match(stateText(state, true, new Date()), /^ {2}#41: is assigned to bob, not to alice\n.*\n {2}#42: is released, but assigned to nobody/m);
  });

  test("released while it is still blocked: no start and no comment, status names the label; without it the issue starts", async () => {
    setIssues(issue(REPO, 50, ["factory:ready", "factory:blocked"]));
    let waited = 0;
    let begun = 0;
    await loop(() => begun && labels(50).join() === "factory:review", {
      run: async () => { begun += 1; return { outcome: "handed_over", pulls: [], openForHuman: [] }; },
      onMinute() {
        if (begun || ++waited < 3) return;
        assert.deepEqual([state.waiting.map(({ ticket, reason }) => [ticket, reason]), issueAt(50).comments, issueAt(50).history],
          [[["#50", "is released, but still blocked; take off the label factory:blocked to start it"]], [], []]);
        changeGh(ghState(), ({ issues }) => { issues[0].labels = ["factory:ready"]; });
      },
    });
    assert.deepEqual([waited, begun, state.waiting], [3, 1, []]);
  });

  test("the list still shows the issue as released, but the issue itself does not: nothing starts", async () => {
    for (const now of [{ labels: ["factory:blocked"] }, { labels: [] }, { labels: ["factory:ready"], assignees: ["bob"] }, { labels: ["factory:ready"], state: "closed" }]) {
      setIssues(issue(REPO, 50, now.labels, { ...now, listed: { labels: ["factory:ready"], assignees: ["alice"], state: "open" } }));
      let minutes = 0;
      await loop(() => minutes > 2, { run: () => assert.fail("nothing starts"), onMinute: (minute) => { minutes = minute; } });
      assert.deepEqual([issueAt(50).comments, issueAt(50).history], [[], []], JSON.stringify(now));
    }
  });

  test("in every round the issues are asked for once in each workspace, also while one is at work and one waits", async () => {
    setIssues(ready(50), issue(REPO, 51, ["factory:ready"], { assignees: ["bob"] }));
    const asked = () => readGh(ghState()).calls.filter(({ args }) => args[1]?.startsWith(`repos/${REPO}/issues?`)).length;
    const seen = [];
    let end;
    await loop(() => seen.length === 5, {
      run: () => new Promise((done) => { end = () => done({ outcome: "stopped", reason: "SIGINT" }); }),
      onMinute(minute) {
        seen.push(asked() - minute);
        if (seen.length === 5) end();
      },
    });
    assert.deepEqual(seen, [0, 0, 0, 0, 0]);
  });

  test("a task that is not that far yet is blocked before it starts, and the comment names the step", async () => {
    const path = join(ws.docs, "tasks", SLUG, "status.json");
    writeFileSync(path, readFileSync(path, "utf8").replaceAll('"state": "plan"', '"state": "design"'));
    writeFileSync(join(ws.docs, "tasks", SLUG, DRAFT), "# Design\n");
    setIssues(ready(50));
    await loop(() => labels(50).join() === "factory:blocked");
    assert.deepEqual(events(50).map(({ event }) => event), ["blocked"]);
    assert.match(events(50)[0].reason, /is at design, and the next step is yours: Clear the questions, then \/create-plan$/);
  });

  /** The task is at this state, without a plan. */
  function without(plan, state) {
    const path = join(ws.docs, "tasks", SLUG, "status.json");
    writeFileSync(path, readFileSync(path, "utf8").replaceAll('"state": "plan"', `"state": "${state}"`));
    rmSync(join(ws.docs, "tasks", SLUG, plan));
  }
  const DRAFT = "04-design-discussion-export.md";
  const linked = (name) => ({ name, url: `https://github.com/acme/team-docs/blob/main/tasks/${SLUG}/${name}` });
  const handedOver = { v: 1, event: "handed_over", slug: SLUG, pulls: [], open_phases: [], documents: [linked(DRAFT)], next: "Clear the questions, then /create-plan" };

  test("a task without a plan: the factory writes the document although a predecessor is open, and the comment links it", async () => {
    without(PLAN_NAME, "research");
    const research = "03-research-export.md";
    writeFileSync(join(ws.docs, "tasks", SLUG, research), "# Research\n");
    git(ws.docs, ["add", "-A"], ws.env);
    git(ws.docs, ["commit", "-qm", "research"], ws.env);
    const commit = git(ws.docs, ["rev-parse", "HEAD"], ws.env);
    computer.play({ design: [
      { line: init }, { write: [join(ws.docs, "tasks", SLUG, DRAFT), "# Design\n"] },
      { run: [process.execPath, join(ws.docs, ".agentic-toolkit/bin/task.ts"), "status", SLUG, "--state", "design"] },
      { line: result({ structured_output: { result: "passed", reason: null, summary: "Two ways are open." } }) },
    ] });
    setIssues(issue(REPO, 50, ["factory:ready"], { blockedBy: [`${REPO}#40`] }), issue(REPO, 40, []));
    await loop(() => ["factory:review", "factory:blocked"].includes(labels(50).join()));
    assert.deepEqual(events(50), [{ v: 1, event: "started", slug: SLUG, run: events(50)[0].run, step: "design", commit }, { ...handedOver, documents: [linked(research), linked(DRAFT)], summary: "Two ways are open." }]);
    assert.match(issueAt(50).comments[1].body, /^\*\*Factory: ready for review\*\*\n\nTwo ways are open\.\n\n- \[03-.*\n- \[04-design\S+\]\(https:\S+\)\n\nNext: Clear the questions, then \/create-plan\n/);
  });

  test("every document of a run: the issue gets the step and a comment with the summary, the last one goes into the hand-over", async () => {
    without(PLAN_NAME, "captured");
    git(ws.docs, ["commit", "-qam", "captured"], ws.env);
    const names = { questions: "02-research-questions-export.md", research: "03-research-export.md", design: DRAFT };
    computer.play(Object.fromEntries(Object.entries(names).map(([step, name]) => [step, [
      { line: init }, { write: [join(ws.docs, "tasks", SLUG, name), `# ${step}\n`] },
      { run: [process.execPath, join(ws.docs, ".agentic-toolkit/bin/task.ts"), "status", SLUG, "--state", step] },
      { line: result({ structured_output: { result: "passed", reason: null, summary: `What ${step} says.` } }) },
    ]])));
    setIssues(ready(50));
    await loop(() => ["factory:review", "factory:blocked"].includes(labels(50).join()));
    assert.deepEqual(issueAt(50).history.map((all) => all.filter((label) => label.startsWith("step:")).join(" ")).filter((now, index, all) => now !== all[index - 1]),
      ["", "step:questions", "step:questions step:research", "step:research", "step:research step:design", "step:design"]);
    const between = (state, next) => ({ v: 1, event: "step", slug: SLUG, state, document: linked(names[state]), summary: `What ${state} says.`, next });
    assert.deepEqual(events(50).slice(1), [
      between("questions", "research"), between("research", "design"),
      { ...handedOver, documents: Object.values(names).map(linked), summary: "What design says." },
    ]);
    assert.ok(issueAt(50).comments[1].body.startsWith(`**Factory: questions is done**\n\nWhat questions says.\n\n- [${names.questions}](${linked(names.questions).url})\n\nNext: research\n`));
  });

  test("GitHub does not take a step: the run goes on to its end, and status names the reason", async () => {
    setIssues(ready(50));
    const fail = (why) => changeGh(ghState(), (value) => { value.fail = why; });
    let seen;
    await loop(() => ["factory:review", "factory:blocked"].includes(labels(50).join()), {
      async run(_folder, _slug, _options, { onStep }) {
        fail({ [`api POST repos/${REPO}/issues/50/labels`]: "HTTP 502" });
        await onStep({ state: "implementing" }).finally(() => fail({}));
        seen = steps(50);
        await onStep({ state: "review" });
        return { outcome: "handed_over", pulls: [], openForHuman: [] };
      },
    });
    assert.deepEqual([seen, steps(50), labels(50)], [[], ["step:agent-review"], ["factory:review"]]);
    assert.match(stateText(state, true, new Date()), /last error, .*:\n {2}#50 does not show the step implementing: add_label .*HTTP 502/);
  });

  test("interrupted after the last document: at running it is handed over, at ready it is a person's turn", async () => {
    without(PLAN_NAME, "design");
    writeFileSync(join(ws.docs, "tasks", SLUG, DRAFT), "# Design\n");
    setIssues(issue(REPO, 50, ["factory:running"], { assignees: ["alice"] }));
    writeOpenRuns(env, [openRun(50)]);
    await loop(() => ["factory:review", "factory:blocked"].includes(labels(50).join()));
    assert.deepEqual(events(50).at(-1), handedOver);
    assert.deepEqual(computer.claudeCalls(), []);
    setIssues(ready(50));
    await loop(() => labels(50).join() === "factory:blocked");
    assert.deepEqual(events(50).map(({ event }) => event), ["blocked"], "refused before it starts");
    assert.match(events(50)[0].reason, /the next step is yours/);
  });

  test("another contract, or none: nothing starts, both versions are named, and the issue stays released", async () => {
    const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    setIssues(ready(50));
    for (const [text, said] of [["export const CONTRACT = 99;\n", "contract 99"], [null, "no contract"]]) {
      if (text) writeFileSync(contract(), text);
      else rmSync(contract());
      state = undefined;
      await loop(() => problems().length);
      assert.deepEqual(problems(), [`factory ${version} (contract ${CONTRACT}), skills ${version} (${said}) do not fit together`]);
      untouched();
    }
  });

  test("another contract that only comes from origin: found before the run, and one workspace does not hold up the other", async () => {
    git(ws.scratch, ["clone", "-q", join(ws.scratch, "remotes", "team-docs.git"), join(ws.scratch, "other")], ws.env);
    pushCommit({ seed: join(ws.scratch, "other") }, ".agentic-toolkit/bin/shared/contract.ts", "export const CONTRACT = 99;\n", ws.env);
    rmSync(join(ws.scratch, "other"), { recursive: true });
    setIssues(ready(50));
    state = undefined;
    await loop(() => problems().some((what) => /contract 99/.test(what)));
    untouched();

    git(ws.docs, ["reset", "-q", "--hard", bases.docs], ws.env);
    git(ws.docs, ["push", "-q", "--force", "origin", "main"], ws.env);
    play([{ line: result({ structured_output: { result: "failed", reason: "no" } }) }]);
    const gone = join(ws.scratch, "gone");
    const report = await loop(() => labels(50).join() === "factory:blocked", { folders: [gone, ws.docs] });
    assert.equal(implemented(), 1);
    assert.equal(report.split(`the workspace ${gone} is no longer there`).length, 2, "said once, not every minute");
  });

  test("an open file of the person is in the way of origin: nothing starts and the file stays", async () => {
    git(ws.scratch, ["clone", "-q", join(ws.scratch, "remotes", "team-docs.git"), join(ws.scratch, "other")], ws.env);
    pushCommit({ seed: join(ws.scratch, "other") }, "README.md", "from another computer\n", ws.env);
    rmSync(join(ws.scratch, "other"), { recursive: true });
    writeFileSync(join(ws.docs, "README.md"), "mine, not committed\n");
    setIssues(ready(50));
    state = undefined;
    await loop(() => problems().length);
    assert.match(problems()[0], /^cannot merge origin\/main in team-docs: .*README\.md/);
    assert.equal(readFileSync(join(ws.docs, "README.md"), "utf8"), "mine, not committed\n");
    assert.equal(git(ws.docs, ["rev-parse", "HEAD"], ws.env), bases.docs);
    untouched();
  });
});
