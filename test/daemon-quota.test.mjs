// The pause after an empty quota: the loop with real workspaces and a stand-in for gh, but with a
// played clock and runs that only say how they ended and what their sessions tell about the quota. A minute passes at once.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { checkWorkspace } from "../core/bin/daemon/check.ts";
import { ROUND_MS, runLoop } from "../core/bin/daemon/loop.ts";
import { closedUntil, mayBegin, quotaAt } from "../core/bin/daemon/quota.ts";
import { stateText } from "../core/bin/daemon/state-file.ts";
import { readTurn } from "../core/bin/factory/turn.ts";
import { addTask, setupComputer, setupFactoryWorkspace } from "./fixtures/daemon-workspace.mjs";
import { changeGh, issue } from "./fixtures/fake-gh.mjs";
import { git, pushCommit } from "./fixtures/workspace-repos.mjs";

// findSessions looks at every process of the machine, also at those of other test runs.
const SLUG = `50-quota-${randomUUID().slice(0, 8)}`;
const PLAN = "# Plan\n\n## Phase 1: Export\n\nRepositories: product-a\n\n- [ ] Tests pass\n";
const START = Date.parse("2026-12-27T12:00:00Z");
const saved = { ...process.env };
// Every played minute starts real processes. A test that hits its limit plays on and breaks the tests after it.
const LONG = { timeout: 180_000 };
const HANDED_OVER = { outcome: "handed_over", pulls: [], openForHuman: [] };
const quota = (minute) => ({ outcome: "quota", reason: "limit", resetsAt: minute === null ? null : new Date(START + minute * ROUND_MS) });

let ws;
let other;
let computer;

before(() => {
  ws = setupFactoryWorkspace({ slug: SLUG, plan: PLAN });
  other = setupFactoryWorkspace({ slug: SLUG, plan: PLAN, owner: "globex", computer: ws.scratch });
  git(ws.scratch, ["config", "--global", `url.${join(other.scratch, "remotes")}/.insteadOf`, "https://github.com/globex/"], ws.env);
  addTask(ws, { slug: SLUG.replace("50", "51"), number: 51, plan: PLAN });
  computer = setupComputer(ws);
  Object.assign(process.env, computer.env);
});

after(() => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  for (const { scratch } of [ws, other]) rmSync(scratch, { recursive: true, force: true });
});

beforeEach(() => computer.installGh());

/** Play minutes, with onMinute(minute) before each; the runs end with these results, one after another; a function gets onQuota. Returns when each began and in which workspace, and the state of every minute. */
async function played(minutes, results, onMinute = () => {}) {
  const stop = new AbortController();
  const runs = [];
  const states = [];
  let minute = 0;
  await runLoop([ws.docs, other.docs], {
    turn: (folder, slug) => readTurn(folder, slug, join(ws.scratch, "no-runs")),
    clock: {
      now: () => 0,
      after(ms, next) {
        assert.equal(ms, ROUND_MS);
        let cancelled = false;
        // The end of a run comes first, as it does when it takes less than a minute.
        setImmediate(() => {
          if (cancelled) return;
          minute += 1;
          onMinute(minute);
          if (minute > minutes) stop.abort();
          next();
        });
        return () => { cancelled = true; };
      },
    },
    now: () => new Date(START + minute * ROUND_MS), stop: stop.signal,
    out() {}, save: (state) => { states[minute] = state; }, firstRound() {}, requested: () => null, openRuns: [], keep() {}, maintain: () => assert.fail("no care of the knowledge"), host: "test", runsOf: () => "/nowhere", listens: async () => false,
    check: (folder) => checkWorkspace(folder, computer.env, new Date()),
    async runTask(folder, _slug, _options, { onQuota }) {
      runs.push([minute, folder === ws.docs ? "acme" : "globex"]);
      const next = results.shift();
      return typeof next === "function" ? next(onQuota) : next;
    },
  });
  return { runs, states };
}

describe("the quota is used up", { skip: process.platform === "win32" }, () => {
  test("a known reset: nothing starts before it in any workspace, then the released issues go on", async () => {
    computer.setIssues(issue("acme/team-docs", 50, ["factory:ready"]), issue("globex/team-docs", 50, ["factory:ready"], { created_at: "2026-12-27T11:00:00Z" }));
    const { runs, states } = await played(25, [quota(20), HANDED_OVER, HANDED_OVER]);
    assert.deepEqual([runs[0], runs[1], runs[2][1], runs.length], [[0, "acme"], [20, "acme"], "globex", 3]);
    assert.deepEqual(computer.events(50).map(({ event, resets_at }) => [event, resets_at]), [
      ["started", undefined], ["quota", "2026-12-27T12:20:00.000Z"], ["started", undefined], ["handed_over", undefined],
    ]);
    assert.equal(states[19].quota_until, "2026-12-27T12:20:00.000Z");
    assert.match(stateText(states[19], true, new Date(states[19].updated)), /^quota used up: nothing starts before 2026-12-27T12:20:00\.000Z$/m);
    assert.equal(states[20].quota_until, null);
  });

  test("an unknown reset, or one that is over already: one run after 30 minutes, and at the limit again the pause begins anew", LONG, async () => {
    computer.setIssues(issue("acme/team-docs", 50, ["factory:ready"]), issue("globex/team-docs", 50, ["factory:ready"], { created_at: "2026-12-27T11:00:00Z" }));
    const { runs } = await played(89, [quota(null), quota(30), quota(null)]);
    assert.deepEqual(runs, [[0, "acme"], [30, "acme"], [60, "acme"]]);
    assert.deepEqual(computer.labels(50), ["factory:ready"]);
    assert.deepEqual(computer.events(50).map(({ event }) => event), ["started", "quota", "started", "quota", "started", "quota"]);
    assert.deepEqual(computer.labels(50, "globex/team-docs"), ["factory:ready"]);
  });
});

describe("a session tells about the quota while its run is at work", { skip: process.platform === "win32" }, () => {
  /** A run that tells and ends when the test says so. */
  function working() {
    const run = {};
    run.begin = (onQuota) => new Promise((done) => {
      run.waits = (minute) => onQuota({ waits: true, resetsAt: quota(minute).resetsAt });
      run.answers = () => onQuota({ waits: false });
      run.end = (outcome = HANDED_OVER) => done(outcome);
    });
    return run;
  }
  /** Three issues in two workspaces, the oldest first; these are released. */
  const issues = (...released) => [["acme", 50], ["acme", 51], ["globex", 50]].map(([owner, number], index) =>
    issue(`${owner}/team-docs`, number, released.includes(index) ? ["factory:ready"] : [], { created_at: `2026-12-27T0${index}:00:00Z` }));

  test("it waits: nothing else begins in any workspace; once Claude answers, every released issue begins in the next round", async () => {
    computer.setIssues(...issues(0));
    const first = working();
    const { runs, states } = await played(12, [first.begin, HANDED_OVER, HANDED_OVER], (minute) => {
      if (minute === 1) {
        first.waits(200);
        changeGh(computer.ghState, (value) => { value.issues.splice(1, 2, ...issues(1, 2).slice(1)); });
      }
      if (minute === 10) first.answers();
      if (minute === 12) first.end();
    });
    assert.deepEqual(runs, [[0, "acme"], [10, "acme"], [10, "globex"]]);
    assert.deepEqual([states[9].quota_until, states[9].runs.length], [quota(200).resetsAt.toISOString(), 1]);
    assert.equal(states[10].quota_until, null);
  });

  test("an unknown reset with three released issues: one run after 30 minutes, the others after its first answer", LONG, async () => {
    computer.setIssues(...issues(0, 1, 2));
    const probe = working();
    const { runs } = await played(36, [quota(null), probe.begin, HANDED_OVER, HANDED_OVER], (minute) => {
      if (minute === 35) probe.answers();
      if (minute === 36) probe.end();
    });
    assert.deepEqual(runs, [[0, "acme"], [30, "acme"], [35, "acme"], [35, "globex"]]);
  });

  test("the run that tries waits again: the pause begins anew; one that ends without an answer lets the next one try", LONG, async () => {
    computer.setIssues(...issues(0, 1, 2));
    const [waiting, silent, last] = [working(), working(), working()];
    const { runs } = await played(70, [quota(null), waiting.begin, silent.begin, last.begin], (minute) => {
      if (minute === 32) waiting.waits(null);
      if (minute === 65) silent.end({ outcome: "blocked", reason: "no", sessionId: null, pulls: [] });
      if (minute === 70) for (const run of [waiting, last]) run.end?.();
    });
    assert.deepEqual(runs, [[0, "acme"], [30, "acme"], [62, "acme"], [65, "globex"]]);
  });
});

describe("the settings of a workspace break", { skip: process.platform === "win32" }, () => {
  test("during its run: its end waits until they are right again, and another workspace works on", async () => {
    const path = join(ws.docs, ".agentic-factory/config.json");
    const settings = readFileSync(path, "utf8");
    computer.setIssues(issue("acme/team-docs", 50, ["factory:ready"]), issue("globex/team-docs", 50, ["factory:ready"], { created_at: "2026-12-27T11:00:00Z" }));
    let meanwhile;
    const { runs, states } = await played(20, [() => { writeFileSync(path, "{"); return HANDED_OVER; }, HANDED_OVER], (minute) => {
      if (minute !== 5) return;
      meanwhile = [computer.labels(50), computer.labels(50, "globex/team-docs")];
      writeFileSync(path, settings);
    });
    assert.deepEqual(meanwhile, [["factory:running"], ["factory:review"]]);
    assert.match(states[4].last_error.text, /^the end of the run of #50 waits until the settings of /);
    assert.deepEqual(runs, [[0, "acme"], [0, "globex"]]);
    assert.deepEqual([computer.labels(50), computer.labels(50, "globex/team-docs")], [["factory:review"], ["factory:review"]]);
    assert.deepEqual(computer.events(50).map(({ event }) => event), ["started", "handed_over"]);
    assert.deepEqual(states.at(-1).runs, []);
  });

  test("of another one: while a run is at work or the quota pause lasts, status notices within a minute that they are right again", async () => {
    const path = join(other.docs, ".agentic-factory/config.json");
    const settings = readFileSync(path, "utf8");
    const missing = ({ workspaces }) => workspaces[1].findings.filter((item) => !item.ok).length;
    let end;
    for (const result of [quota(90), () => new Promise((done) => { end = () => done(HANDED_OVER); })]) {
      computer.setIssues(issue("acme/team-docs", 50, ["factory:ready"]));
      writeFileSync(path, "{");
      const { runs, states } = await played(8, [result], (minute) => {
        if (minute === 5) writeFileSync(path, settings);
        if (minute === 8) end?.();
      });
      assert.deepEqual([runs.length, missing(states[4]), missing(states[5])], [1, 1, 0]);
    }
  });

  test("an open file in the way of origin stays a finding while another workspace works, until it is gone", async () => {
    const seed = join(ws.scratch, "seed");
    git(ws.scratch, ["clone", "-q", join(other.scratch, "remotes", "team-docs.git"), seed], ws.env);
    pushCommit({ seed }, "news.md", "theirs\n", ws.env);
    const mine = join(other.docs, "news.md");
    writeFileSync(mine, "mine\n");
    computer.setIssues(issue("globex/team-docs", 50, ["factory:ready"]), issue("acme/team-docs", 50, ["factory:ready"], { created_at: "2026-12-27T11:00:00Z" }));
    let end;
    const { runs, states } = await played(8, [() => new Promise((done) => { end = () => done(HANDED_OVER); }), HANDED_OVER], (minute) => {
      if (minute === 5) rmSync(mine);
      if (minute === 8) end();
    });
    const missing = ({ workspaces }) => workspaces[1].findings.filter((item) => !item.ok).map(({ what }) => what);
    assert.equal(runs[0][1], "acme");
    assert.match(missing(states[4]).join(), /^cannot merge origin\/main in team-docs: .*news\.md/);
    assert.deepEqual([missing(states[5]), readFileSync(mine, "utf8")], [[], "theirs\n"]);
  });
});

test("after a reset Claude has named every run may begin at once; after an unknown one only one tries", () => {
  const at = (minute) => new Date(START + minute * ROUND_MS);
  const named = closedUntil(at(90), at(0));
  assert.deepEqual([quotaAt(named, at(89)), quotaAt(named, at(90))], [named, { is: "open" }]);
  assert.equal(mayBegin(quotaAt(named, at(90)), ["one that has not answered yet"]), true);
  const unknown = closedUntil(null, at(0));
  assert.deepEqual([quotaAt(unknown, at(29)), quotaAt(unknown, at(30))], [unknown, { is: "probe", run: null }]);
});
