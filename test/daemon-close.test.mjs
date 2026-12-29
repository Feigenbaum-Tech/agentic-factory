// After the last merge the factory closes the issue of a task, wherever it stands. The table that decides comes first,
// without files. Then the loop runs in this process, with real Git against local bare repositories
// and a stand-in for gh. Closing works beside the rounds, so a step of a test waits until it has seen the last one.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { before, beforeEach, describe, test } from "node:test";

import { mayClose } from "../core/bin/daemon/close-merged.ts";
import { PLAN_NAME } from "./fixtures/daemon-workspace.mjs";
import { changeGh, issue, readGh } from "./fixtures/fake-gh.mjs";
import { boardConfig, changeTickets, eventsIn, installFakeTickets, readTickets, taskFor, ticket } from "./fixtures/fake-tickets.mjs";
import { REPO, parallelTasks } from "./fixtures/parallel-tasks.mjs";
import { git } from "./fixtures/workspace-repos.mjs";

describe("mayClose", () => {
  const repository = (name, state, more = {}) => ({
    name, changed: true, reviewable: true, head: "1", unmerged: null, mergedAt: null, pull: { repository: name, state, ...(state !== "none" && { number: 3 }) }, ...more,
  });
  const merged = repository("app", "merged");
  const facts = (repositories, more = {}) => ({ openPhases: [], openIn: [], openForHuman: [], repositories, ...more });
  for (const [what, given, expected] of [
    ["merged, no later commits: may be closed", facts([merged]), null],
    ["merged, then new commits", facts([merged, repository("api", "merged", { unmerged: "abc1234 late" })]), "api has commits that came after the merge of pull request #3: abc1234 late"],
    ["still open", facts([merged, repository("api", "open")]), "pull request #3 of api is not merged yet"],
    ["still a draft", facts([merged, repository("api", "draft")]), "pull request #3 of api is not merged yet"],
    ["closed without a merge", facts([merged, repository("api", "closed")]), "pull request #3 of api was closed without a merge"],
    ["no pull request, no commits: does not count", facts([merged, repository("api", "none", { changed: false })]), null],
    ["no pull request, but commits", facts([merged, repository("api", "none")]), "api has commits without a pull request"],
    ["nothing merged at all", facts([repository("app", "none", { changed: false })]), "no pull request is merged"],
    ["a code phase is open", facts([merged], { openPhases: [2] }), "phase 2 is open"],
    ["phases for a person are open", facts([merged], { openForHuman: [3, 4] }), "phases 3, 4 are open"],
  ]) test(what, () => assert.equal(mayClose(given), expected));
});

const PLAN = "# Plan\n\n## Phase 1: Export\n\nRepositories: product-a, service-b\n\n- [ ] Tests pass\n";
const FOR_HUMAN = "\n## Phase 2: Roll out\n\nRepositories: none\n\n- [ ] Done\n";
const done = (text, phase) => text.replace(`## Phase ${phase}`, `## ✅ Phase ${phase}`);
const NAMES = ["product-a", "service-b"];

const tasks = parallelTasks({ plan: PLAN });
const { at, loop, slugOf } = tasks;
const env = () => tasks.ws.env;
const worktree = (name) => join(tasks.ws.workspace, "worktrees", name, slugOf(50));
const statusPath = (folder) => join(folder, "tasks", slugOf(50), "status.json");
const planPath = (folder) => join(folder, "tasks", slugOf(50), PLAN_NAME);
const gh = () => readGh(tasks.computer.ghState);
const change = (edit) => changeGh(tasks.computer.ghState, edit);
const changeIssue = (edit) => change(({ issues }) => edit(issues.find(({ number }) => number === 50)));
const stateOf = (number = 50) => tasks.computer.issueAt(number).state;
const closings = () => tasks.computer.events(50).filter(({ event }) => event === "closed");
const review = (more = {}) => issue(REPO, 50, ["factory:review"], more);
let mains;

function commit(name, file) {
  writeFileSync(join(worktree(name), file), `${file}\n`);
  git(worktree(name), ["add", "-A"], env());
  git(worktree(name), ["commit", "-q", "-m", file], env());
}

/** The task as a run leaves it: the code pushed with open pull requests, the code phase checked off. */
function delivered({ plan = PLAN, changed = NAMES } = {}) {
  for (const name of changed) {
    commit(name, "export.txt");
    git(worktree(name), ["push", "-q", "origin", slugOf(50)], env());
  }
  change((value) => {
    value.pulls = changed.map((name, index) => ({
      repo: `acme/${name}`, number: index + 1, state: "OPEN", isDraft: false, url: `https://github.com/acme/${name}/pull/${index + 1}`,
      head: slugOf(50), headRefOid: git(worktree(name), ["rev-parse", "HEAD"], env()), isCrossRepository: false,
    }));
  });
  saveDocs(tasks.ws.docs, planPath, done(plan, 1));
  setState("pr");
}

function saveDocs(folder, pathIn, text) {
  writeFileSync(pathIn(folder), text);
  git(folder, ["commit", "-qam", "task files"], env());
  git(folder, ["push", "-q", "origin", "main"], env());
}

/** A person sets the state of the task. */
function setState(state) {
  const status = JSON.parse(readFileSync(statusPath(tasks.ws.docs), "utf8"));
  saveDocs(tasks.ws.docs, statusPath, JSON.stringify({ ...status, state, history: [...status.history, { ...status.history.at(-1), state }] }));
}

/** Merge a pull request as GitHub does; squash also deletes the branch. */
function merge(name, { squash = false, at: mergedAt = "2026-12-28T10:00:00Z" } = {}) {
  const seed = at(`seeds/${name}`);
  git(seed, ["fetch", "-q", "origin"], env());
  git(seed, ["checkout", "-q", "-B", "main", "origin/main"], env());
  git(seed, ["merge", "-q", ...(squash ? ["--squash"] : ["--no-ff", "--no-edit"]), `origin/${slugOf(50)}`], env());
  if (squash) git(seed, ["commit", "-q", "-m", "squashed"], env());
  git(seed, ["push", "-q", "origin", "main", ...(squash ? [`:${slugOf(50)}`] : [])], env());
  change(({ pulls }) => { Object.assign(pulls.find(({ repo }) => repo === `acme/${name}`), { state: "MERGED", mergedAt }); });
}

/** What a person does on another computer: change the plan there and push it. */
function checkOffElsewhere(text) {
  git(at("."), ["clone", "-q", at("remotes/team-docs.git"), at("other")], env());
  saveDocs(at("other"), planPath, text);
  rmSync(at("other"), { recursive: true });
}

/** Whether a whole pass has seen what is there since the last call of the function with true. */
function passSeen() {
  let since = tasks.passes;
  return (next = false) => {
    // The first one after a step can have begun before it.
    if (tasks.passes < since + 2) return false;
    if (next) since = tasks.passes;
    return true;
  };
}

/** One pass, then each step and a pass after it. */
async function minutes(...steps) {
  const seen = { state: null };
  const run = async () => assert.fail("no run begins");
  const isSeen = passSeen();
  seen.report = await loop(() => !steps.length && isSeen(), run, { onMinute(state) {
    seen.state = state;
    if (steps.length && isSeen()) {
      steps.shift()(state);
      isSeen(true);
    }
  } });
  return seen;
}

describe("after the last merge", { skip: process.platform === "win32" }, () => {
  before(() => {
    for (const name of NAMES) for (const [key, value] of [["user.name", "Test"], ["user.email", "test@example.invalid"]]) git(worktree(name), ["config", key, value], env());
    mains = Object.fromEntries(NAMES.map((name) => [name, git(at(`remotes/${name}.git`), ["rev-parse", "main"], env())]));
  });

  beforeEach(() => {
    for (const name of NAMES) {
      const remote = at(`remotes/${name}.git`);
      git(remote, ["update-ref", "refs/heads/main", mains[name]], env());
      if (git(remote, ["branch", "--list", slugOf(50)], env())) git(remote, ["branch", "-D", slugOf(50)], env());
      git(worktree(name), ["reset", "-q", "--hard", mains[name]], env());
      git(worktree(name), ["fetch", "-q", "--prune", "origin"], env());
    }
    tasks.computer.setIssues(review());
  });

  test("two repositories: open after the first merge, closed after the second, with one comment", async () => {
    delivered();
    const seen = [];
    const { report } = await minutes(
      () => { seen.push(stateOf()); merge("product-a"); },
      () => { seen.push(stateOf()); merge("service-b", { squash: true }); },
      // GitHub can still list it for a moment.
      () => { seen.push(stateOf()); changeIssue((item) => { item.state = "open"; }); },
    );
    assert.deepEqual(seen, ["open", "open", "closed"], report);
    assert.deepEqual(closings(), [{
      v: 1, event: "closed", slug: slugOf(50), pulls: NAMES.map((repository, index) => ({ repository, state: "merged", number: index + 1, url: `https://github.com/acme/${repository}/pull/${index + 1}` })),
      merged_at: "2026-12-28T10:00:00.000Z",
    }]);
    assert.match(report, /#50 stays open: pull request #1 of product-a is not merged yet\n[^]*#50 stays open: pull request #2 of service-b is not merged yet\n[^]*#50 is finished/);
    assert.deepEqual(tasks.computer.labels(50), []);
  });

  test("closing fails: no comment yet, and the next round does both", async () => {
    delivered();
    for (const name of NAMES) merge(name);
    change((value) => { value.fail = { [`api PATCH repos/${REPO}/issues/50`]: "HTTP 502" }; });
    const { report } = await minutes(({ last_error }) => {
      assert.match(last_error.text, /#50 is not closed: set_status #50 closed: HTTP 502/);
      assert.deepEqual([stateOf(), closings().length], ["open", 0]);
      change((value) => { value.fail = {}; });
    });
    assert.deepEqual([stateOf(), closings().length], ["closed", 1], report);
  });

  test("a phase for a person: open until its check mark is on origin/main, wherever it was made", async () => {
    saveDocs(tasks.ws.docs, planPath, PLAN + FOR_HUMAN);
    delivered({ plan: PLAN + FOR_HUMAN });
    for (const name of NAMES) merge(name);
    let before;
    const { state, report } = await minutes(() => {
      before = [stateOf(), closings().length];
      // A ticket that rests asks once about each pull request.
      const asked = gh().calls.filter(({ args }) => args[0] === "pr").length;
      assert.ok(asked <= tasks.passes * NAMES.length, `${asked} questions in ${tasks.passes} passes`);
      checkOffElsewhere(done(done(PLAN + FOR_HUMAN, 1), 2));
    });
    assert.deepEqual([before, stateOf()], [["open", 0], "closed"], report);
    assert.match(report, /#50 stays open: phase 2 is open\n/);
    assert.equal(state.last_error, null, "waiting for a person is no error");
  });

  test("the task is set to done: closed, but not with an open phase, and never when it is cancelled", async () => {
    const plan = PLAN + FOR_HUMAN;
    delivered({ plan });
    for (const name of NAMES) merge(name);
    const seen = [];
    const { report } = await minutes(
      () => { seen.push(stateOf()); setState("done"); },
      () => {
        seen.push(stateOf());
        // In this order: a pass at work must not see the last check mark at done.
        setState("cancelled");
        saveDocs(tasks.ws.docs, planPath, done(done(plan, 1), 2));
      },
      () => { seen.push(stateOf()); setState("done"); },
    );
    assert.deepEqual([seen, stateOf(), closings().length], [["open", "open", "open"], "closed", 1], report);
  });

  test("a released ticket whose task is done begins no run", async () => {
    setState("done");
    tasks.computer.setIssues(issue(REPO, 50, ["factory:ready"]));
    const report = await loop(() => tasks.over(50), async () => assert.fail("no run begins"));
    assert.deepEqual(tasks.computer.labels(50), ["factory:blocked"], report);
    assert.match(tasks.computer.events(50).at(-1).reason, /no open task in tasks\//);
  });

  for (const [what, call] of [["about the pull requests", "pr list acme/service-b"], ["about the issue", `api GET repos/${REPO}/issues/50/comments`]]) {
    test(`GitHub does not answer ${what}: open, and closed one round later`, async () => {
      delivered();
      for (const name of NAMES) merge(name);
      change((value) => { value.fail = { [call]: "HTTP 502" }; });
      const { report } = await minutes(({ last_error }) => {
        assert.match(last_error.text, /HTTP 502/);
        assert.deepEqual([stateOf(), closings().length], ["open", 0]);
        change((value) => { value.fail = {}; });
      });
      assert.equal(stateOf(), "closed", report);
    });
  }

  test("opened again after the merge: stays open, also when a comment of an older version names no merge; a later merge closes it again", async () => {
    delivered();
    merge("product-a", { at: "2026-12-28T10:00:00Z" });
    merge("service-b", { at: "2026-12-28T11:00:00Z" });
    const seen = [];
    const { report } = await minutes(
      () => { seen.push(stateOf()); changeIssue((item) => { item.state = "open"; }); },
      () => {
        seen.push(stateOf());
        changeIssue(({ comments }) => { comments[0].body = comments[0].body.replace(/,"merged_at":"[^"]*"/, ""); });
      },
      () => {
        seen.push(stateOf());
        changeIssue(({ comments }) => { comments[0].body = comments[0].body.replace(/} -->$/, ',"merged_at":"2026-12-28T11:00:00Z"} -->'); });
        change(({ pulls }) => { pulls[1].mergedAt = "2026-12-28T12:00:00Z"; });
      },
    );
    assert.deepEqual([seen, stateOf(), closings().map(({ merged_at }) => merged_at)], [["closed", "open", "open"], "closed", ["2026-12-28T11:00:00Z", "2026-12-28T12:00:00.000Z"]], report);
    assert.doesNotMatch(report, /stays open/);
  });

  test("at blocked, without a label, also when the factory has never worked on it: closed; the issue of somebody else or of nobody is left alone", async () => {
    delivered();
    for (const name of NAMES) merge(name);
    for (const labels of [["factory:blocked"], [], ["factory:ready", "factory:blocked"]]) {
      tasks.computer.setIssues(issue(REPO, 50, labels));
      const { report } = await minutes();
      assert.deepEqual([stateOf(), tasks.computer.events(50).map(({ event }) => event), tasks.computer.labels(50)], ["closed", ["closed"], []], report);
    }
    change((value) => { value.calls = []; });
    const others = [review({ assignees: ["bob"] }), review({ assignees: [] })];
    const after = [];
    tasks.computer.setIssues(others[0]);
    const { report } = await minutes(...others.map((_, index) => () => {
      after.push(tasks.computer.issueAt(50));
      if (others[index + 1]) tasks.computer.setIssues(others[index + 1]);
    }));
    assert.deepEqual(after, others, report);
    assert.ok(gh().calls.every(({ args }) => args[0] !== "pr" && !(args[0] === "api" && args.includes("PATCH"))));
  });

  test("a task that is not at pr yet, or an issue without a task: nobody is asked, and nothing is said", async () => {
    delivered();
    for (const name of NAMES) merge(name);
    setState("review");
    tasks.computer.setIssues(review(), issue(REPO, 77, []));
    const { report, state } = await minutes(() => {});
    assert.deepEqual([stateOf(), stateOf(77), state.last_error], ["open", "open", null], report);
    assert.doesNotMatch(report, /stays open/);
    assert.ok(gh().calls.every(({ args }) => args[0] !== "pr"));
  });

  test("each repository is asked with the token of its own account", async () => {
    const path = join(tasks.ws.docs, ".agentic-toolkit/workspace.json");
    const config = JSON.parse(readFileSync(path, "utf8"));
    for (const [name, account] of [["product-a", "bob"], ["service-b", "carol"]]) config.repositories.find((item) => item.name === name).account = account;
    saveDocs(tasks.ws.docs, () => path, JSON.stringify(config));
    change((value) => { value.accounts.push("bob", "carol"); });
    delivered();
    for (const name of NAMES) merge(name);
    const { report } = await minutes();
    assert.equal(stateOf(), "closed", report);
    const { calls } = gh();
    const asked = calls.filter(({ args }) => args[0] === "pr").map(({ args, token }) => [args[args.indexOf("--repo") + 1], token]).sort();
    assert.deepEqual(asked, [["acme/product-a", "token-of-bob"], ["acme/service-b", "token-of-carol"]]);
    assert.ok(calls.filter(({ args }) => args[0] === "api").every(({ token }) => token === "token-of-alice"));
  });

  test("commits after the merge keep it open, here or only on origin; a repository without commits does not count", async () => {
    delivered({ changed: ["product-a"] });
    merge("product-a");
    const merged = git(worktree("product-a"), ["rev-parse", "HEAD"], env());
    commit("product-a", "late.txt");
    // As if it had been committed on another computer.
    git(worktree("product-a"), ["push", "-q", "origin", slugOf(50)], env());
    git(worktree("product-a"), ["reset", "-q", "--hard", merged], env());
    const { report } = await minutes(
      () => {
        assert.equal(stateOf(), "open");
        assert.equal(git(worktree("product-a"), ["rev-parse", "HEAD"], env()), merged, "the worktree stays as it is");
        // Here first: a pass at work finds the commit in one of the two places.
        git(worktree("product-a"), ["merge", "-q", "--ff-only", `origin/${slugOf(50)}`], env());
        git(at("remotes/product-a.git"), ["update-ref", `refs/heads/${slugOf(50)}`, merged], env());
      },
      () => {
        assert.equal(stateOf(), "open");
        git(worktree("product-a"), ["reset", "-q", "--hard", merged], env());
      },
    );
    assert.match(report, /stays open: product-a has commits that came after the merge of pull request #1: \w+ late\.txt\n/);
    assert.equal(stateOf(), "closed", report);
  });

  test("only documents are handed over: stays open, and nobody is asked for pull requests", async () => {
    git(tasks.ws.docs, ["rm", "-q", planPath(".")], env());
    git(tasks.ws.docs, ["commit", "-q", "-m", "no plan yet"], env());
    const { state, report } = await minutes(() => {});
    assert.deepEqual([stateOf(), closings().length, state.last_error], ["open", 0, null], report);
    assert.doesNotMatch(report, /stays open/);
    assert.ok(gh().calls.every(({ args }) => args[0] !== "pr"));
  });

  test("a board where merged goes to UAT: one change and one comment; moved on by a person it stays, until a later merge", async () => {
    const state = at("tickets.json");
    installFakeTickets(at("bin"), state);
    writeFileSync(join(tasks.ws.docs, ".agentic-toolkit/config.json"), boardConfig({ merged: { status: "UAT" } }));
    saveDocs(tasks.ws.docs, (folder) => join(folder, "tasks", slugOf(50), "01-task.md"), taskFor(slugOf(50), "KEY-50"));
    delivered();
    for (const name of NAMES) merge(name);
    const onBoard = () => readTickets(state).tickets[0];
    const changeTicket = (more) => changeTickets(state, (value) => { Object.assign(value.tickets[0], more); });
    changeTickets(state, (value) => { value.tickets = [ticket("KEY-50", "Code Review", [], { assignees: ["alice"] })]; });
    const seen = [];
    const see = () => { const { status, history, comments } = onBoard(); seen.push([status, history.length, comments.length]); };
    const { report } = await minutes(
      see,
      () => { see(); changeTicket({ status: "Release" }); },
      () => { see(); change(({ pulls }) => { pulls[0].mergedAt = "2026-12-28T12:00:00Z"; }); },
    );
    see();
    assert.deepEqual(seen, [["UAT", 1, 1], ["UAT", 1, 1], ["Release", 1, 1], ["UAT", 2, 2]], report);
    assert.deepEqual(eventsIn(onBoard()).map(({ event, merged_at }) => [event, merged_at]), [["closed", "2026-12-28T10:00:00.000Z"], ["closed", "2026-12-28T12:00:00.000Z"]]);
  });

  test("a closing pass that hangs keeps no released issue from starting, and no second one begins", async () => {
    delivered();
    for (const name of NAMES) merge(name);
    tasks.computer.setIssues(review(), issue(REPO, 51, ["factory:ready"]));
    // Git asks this program for the branches of origin; it answers a few minutes after the run has begun.
    const answer = at("answer");
    const hanging = at("hanging");
    writeFileSync(at("slow-upload-pack"), `#!/bin/sh\necho x >> '${hanging}'\nfor i in $(seq 400); do [ -e '${answer}' ] && break; sleep 0.05; done\nexec git-upload-pack "$@"\n`, { mode: 0o755 });
    const clone = join(tasks.ws.workspace, "repos/product-a");
    git(clone, ["config", "remote.origin.uploadpack", at("slow-upload-pack")], env());
    const before = tasks.passes;
    let begun = null;
    let later = 0;
    try {
      const report = await loop(() => existsSync(answer), async () => {
        begun = { hangs: existsSync(hanging) && !existsSync(answer), state: stateOf() };
        return { outcome: "blocked", reason: "enough", sessionId: null, pulls: [] };
      }, { onMinute() {
        if (begun && existsSync(hanging) && ++later === 3) {
          assert.equal(tasks.passes - before, 1);
          assert.deepEqual(tasks.computer.labels(51), ["factory:blocked"], "its end is written meanwhile");
          writeFileSync(answer, "");
        }
      } });
      assert.deepEqual(begun, { hangs: true, state: "open" }, report);
      assert.equal(tasks.passes - before, 1, report);
    } finally {
      writeFileSync(answer, "");
      git(clone, ["config", "--unset", "remote.origin.uploadpack"], env());
    }
  });

  test("a chain: the first task is merged and checked off, its issue closes, and the next one begins, also after a pause for the quota", async () => {
    const plan = PLAN + FOR_HUMAN;
    saveDocs(tasks.ws.docs, planPath, plan);
    tasks.computer.setIssues(
      issue(REPO, 50, ["factory:ready"]), issue(REPO, 51, ["factory:ready"], { blockedBy: [`${REPO}#50`] }), issue(REPO, 52, ["factory:ready"]),
    );
    const begun = [];
    let end;
    let onQuota;
    const isSeen = passSeen();
    const steps = [
      () => { merge("product-a"); merge("service-b"); },
      () => { onQuota({ waits: true, resetsAt: null }); checkOffElsewhere(done(done(plan, 1), 2)); },
      ({ quota_until }) => {
        assert.deepEqual([quota_until !== null, stateOf(), begun], [true, "closed", [slugOf(50), slugOf(52)]]);
        onQuota({ waits: false, resetsAt: null });
      },
    ];
    const report = await loop(() => begun.includes(slugOf(51)), async (_folder, slug, _options, { session }) => {
      begun.push(slug);
      if (slug === slugOf(50)) delivered({ plan });
      // Works on until the last one has begun.
      if (slug === slugOf(52)) {
        ({ onQuota } = session);
        await new Promise((finish) => { end = finish; });
      }
      if (slug === slugOf(51)) end();
      return { outcome: "handed_over", pulls: [], openForHuman: [2] };
    }, { onMinute(state) {
      if (["factory:ready", "factory:running"].includes(tasks.computer.labels(50).join())) return;
      if (steps.length > 1) assert.equal(stateOf(), "open");
      if (!steps.length || !isSeen()) return;
      steps.shift()(state);
      isSeen(true);
    } });
    assert.deepEqual(begun, [slugOf(50), slugOf(52), slugOf(51)], report);
    assert.deepEqual(tasks.computer.events(50).map(({ event }) => event), ["started", "handed_over", "closed"]);
    assert.equal(existsSync(at("other")), false);
  });
});
