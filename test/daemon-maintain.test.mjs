// The weekly care of the knowledge by the service: the loop in this process, where a minute passes at once and the
// test says what time it is, with real Git against local bare repositories and stand-ins for claude and gh.
// The end in the middle of it and the next start run daemon.ts as a process. The care itself is in maintain.test.mjs.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, test } from "node:test";

import { maintain } from "../core/bin/daemon/maintain.ts";
import { MAINTENANCE_PATH, RESERVED_MS, WEEK_MS, isDue } from "../core/bin/daemon/reservation.ts";
import { stateText } from "../core/bin/daemon/state-file.ts";
import { whenText } from "../core/bin/daemon/update-request.ts";
import { issue } from "./fixtures/fake-gh.mjs";
import { writeFactorySettings } from "./fixtures/factory-config.mjs";
import { page } from "./fixtures/knowledge-repo.mjs";
import { REPO, parallelTasks } from "./fixtures/parallel-tasks.mjs";
import { init, quotaFar, result } from "./fixtures/session-events.mjs";
import { git } from "./fixtures/workspace-repos.mjs";

const START = Date.parse("2026-12-07T08:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const HANDED_OVER = { outcome: "handed_over", pulls: [], openForHuman: [] };

const tasks = parallelTasks({ numbers: [50, 51] });
const { at, loop, over, release, until } = tasks;
const noRun = async () => assert.fail("no run begins");
const onOrigin = (...args) => git(at("remotes/team-docs.git"), args, tasks.ws.env);
const known = () => JSON.parse(onOrigin("show", `main:${MAINTENANCE_PATH}`));
const commits = () => onOrigin("log", "--reverse", "--format=%s", "main").split("\n").filter((line) => line.startsWith("knowledge: "));
const sessions = () => tasks.computer.claudeCalls().filter(({ step }) => step === "maintain").length;
const answer = (more = {}) => ({ line: result({ structured_output: { result: "passed", reason: null, summary: "", open: [], ...more } }) });
const play = (...steps) => tasks.computer.play({ maintain: [{ line: init }, ...steps] });

/** Files of the Documentation Repo that every computer has. */
function commit(files) {
  const { docs, env } = tasks.ws;
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(docs, path, ".."), { recursive: true });
    writeFileSync(join(docs, path), text);
  }
  git(docs, ["add", "-A"], env);
  git(docs, ["commit", "-q", "-m", "docs"], env);
  git(docs, ["push", "-q", "origin", "main"], env);
}
const lastCare = (more) => commit({ [MAINTENANCE_PATH]: JSON.stringify({ schema_version: 1, by: "bob", host: "far", started: new Date(START - HOUR).toISOString(), finished: null, result: null, summary: null, open: [], ...more }) });
const finishedAt = (time) => ({ finished: new Date(time).toISOString(), result: "clean" });

/** A time that the test moves, and maintain() that notes when it was called. */
function clockAt(time) {
  const clock = {
    time, cared: [],
    now: () => new Date(clock.time),
    maintain: (...args) => {
      clock.cared.push(clock.time);
      return maintain(...args);
    },
  };
  return clock;
}

/** In so many rounds a care that is due would have begun. */
const ROUNDS = 5;

/** done() that holds after so many rounds. */
function counted(rounds) {
  let count = 0;
  return () => (count += 1) > rounds;
}

/**
 * One step after another: each waits until no care is at work and then for ROUNDS. Returns done() and onMinute() for the loop.
 */
function steps(...list) {
  let rest = 0;
  const all = [...list];
  return {
    done: () => !all.length && rest >= ROUNDS,
    onMinute(state) {
      rest = state.knowledge.some(({ since }) => since) ? 0 : rest + 1;
      if (rest < ROUNDS || !all.length) return;
      rest = 0;
      all.shift()(state);
    },
  };
}
describe("whether the care is due", () => {
  const me = { by: "alice", host: "one" };
  const now = new Date(START);
  const ago = (ms) => new Date(START - ms).toISOString();
  const ended = (ms, value = "clean") => ({ ...me, started: ago(ms + HOUR), finished: ago(ms), result: value });
  const reserved = (ms, who) => ({ ...who, started: ago(ms), finished: null, result: null });
  for (const [what, found, expected] of [
    ["there was none yet", null, true],
    ["the last one is almost seven days old", ended(WEEK_MS - 1), false],
    ["the last one is seven days old", ended(WEEK_MS), true],
    ["the last one has failed yesterday", ended(24 * HOUR, "failed"), false],
    ["the last one has failed seven days ago", ended(WEEK_MS, "failed"), true],
    ["another computer has just reserved", reserved(0, { by: "alice", host: "two" }), false],
    ["another person has reserved on a computer of the same name", reserved(RESERVED_MS - 1, { by: "bob", host: "one" }), false],
    ["the reservation of another computer is 24 hours old", reserved(RESERVED_MS, { by: "bob", host: "two" }), true],
    ["this computer has reserved itself", reserved(HOUR, me), true],
  ]) test(what, () => assert.equal(isDue(found, me, now), expected));
});

describe("the service", { skip: !existsSync("/proc/self/environ") }, () => {
  beforeEach(() => {
    release();
    play(answer());
  });

  test("in a new Documentation Repo, which has no page, nothing begins; with one the care begins once and not again before seven days, also when it has failed", async () => {
    await loop(counted(ROUNDS), noRun);
    assert.equal(sessions(), 0);
    commit({ "knowledge/notes/export.md": page("Export") });
    for (const [value, played] of [["clean", answer()], ["failed", answer({ result: "failed", reason: "the skill is gone" })]]) {
      play(played);
      const clock = clockAt(START);
      // In the second turn the last care is a week ago.
      if (value === "failed") clock.time += 2 * WEEK_MS;
      const from = clock.time;
      const seen = [];
      const { done, onMinute } = steps(
        (state) => { seen.push(state); clock.time = from + 2 * HOUR; },
        () => { clock.time = from + WEEK_MS - 1; },
        () => { clock.time = from + WEEK_MS; },
      );
      const report = await loop(done, noRun, { ...clock, now: clock.now, onMinute });
      assert.deepEqual(clock.cared, [from, from + WEEK_MS], report);
      const [state] = seen;
      assert.deepEqual([state.knowledge[0].last.result, known().result], [value, value]);
      assert.match(stateText(state, true, new Date(state.updated)), new RegExp(`^knowledge of ${tasks.ws.docs}: ${value}, .*, by alice on one$`, "m"));
      if (value === "failed") assert.match(state.last_error.text, /the care of the knowledge of .* has failed: the skill is gone/);
    }
    assert.equal(sessions(), 4);
  });

  test("two services for the same origin: one care in a week, and one in the next", async () => {
    commit({ "knowledge/notes/export.md": page("Export") });
    const { ws, computer } = tasks;
    const other = at("other");
    const docs = join(other, "repos/team-docs");
    mkdirSync(join(other, "repos"), { recursive: true });
    git(ws.scratch, ["clone", "-q", `https://github.com/${REPO}.git`, docs], ws.env);
    writeFileSync(join(docs, ".agentic-factory/local.json"), JSON.stringify({ worktree_location: "workspace", worktree_base: null, workspace_root: other }));
    writeFactorySettings(docs, join(other, "config"), join(other, "state"), REPO);
    const env = { ...computer.env, XDG_STATE_HOME: join(other, "state"), XDG_CONFIG_HOME: join(other, "config") };
    // A session that lasts for some rounds of both.
    play({ sleep: 500 }, answer());
    const clock = clockAt(START);
    const both = [{ host: "one" }, { host: "two", folder: docs, env }].map((computerOf) => ({ ...computerOf, rounds: 0, asked: new Set() }));
    let expected = 1;
    const everyone = (more) => both.forEach((item) => { item.rounds = more; });
    const rested = () => both.every(({ rounds }) => rounds >= ROUNDS);
    let finished = false;
    const onMinute = (item) => (state) => {
      // Its own clone knows this care only when this service has asked origin or has done it; a day later it has asked again.
      const seen = (field) => state.knowledge[0]?.last?.[field] === known()[field];
      const care = commits().length === 2 * expected && known().finished && seen("started") && (clock.time !== START + 24 * HOUR || seen("finished"));
      if (care) item.asked.add(known().started);
      item.rounds = care && !state.knowledge.some(({ since }) => since) ? item.rounds + 1 : 0;
      if (!rested()) return;
      // Later than the hour in which a computer asks origin only once.
      if (clock.time === START) clock.time += 24 * HOUR;
      else if (expected === 1) [clock.time, expected] = [START + WEEK_MS, 2];
      else finished = true;
      everyone(0);
    };
    const reports = await Promise.all(both.map((item) => loop(() => finished, noRun, { ...item, now: clock.now, maintain, onMinute: onMinute(item) })));
    assert.equal(sessions(), 2, reports.join("\n---\n"));
    assert.equal(commits().length, 4);
    const weeks = [START, START + WEEK_MS].map((time) => new Date(time).toISOString());
    for (const { host, asked } of both) assert.deepEqual([...asked], weeks, `${host} has seen the care of both weeks`);
    assert.deepEqual([known().started, known().result], [new Date(START + WEEK_MS).toISOString(), "clean"]);
    rmSync(other, { recursive: true, force: true });
    git(join(ws.workspace, "repos/team-docs"), ["worktree", "prune"], ws.env);
  });

  test("a task begins and ends while the care is at work; an update of the factory waits for its end", async () => {
    commit({ "knowledge/notes/export.md": page("Export") });
    const [begun, go] = [at("begun/care"), at("begun/go")];
    play({ write: [begun, ""] }, until(go), answer());
    let released = false;
    let during = null;
    let waited = 0;
    let requested = null;
    const report = await loop(() => false, async () => {
      assert.deepEqual([existsSync(begun), existsSync(go)], [true, false], "the session of the care works");
      return HANDED_OVER;
    }, {
      maintain, requested: () => requested,
      onMinute(state) {
        if (!released && existsSync(begun) && state.knowledge[0]?.since) {
          assert.deepEqual(state.runs, []);
          released = true;
          release(50);
        }
        if (!over(50) || existsSync(go)) return;
        during ??= state;
        requested = "9.0.0";
        waited += 1;
        // The loop still has its rounds and says what it waits for.
        if (waited === 4) {
          assert.ok(state.knowledge[0].since);
          writeFileSync(go, "");
        }
      },
    });
    assert.deepEqual([released, tasks.computer.labels(50), waited, known().result, sessions()], [true, ["factory:review"], 4, "clean", 1], report);
    assert.match(stateText(during, true, new Date(during.updated)), /^takes care of the knowledge of .*, since /m);
    assert.match(report, /no other task starts; the update to 9\.0\.0 follows/);
  });

  test("while the quota is used up no care begins; after the reset it does", async () => {
    commit({ "knowledge/notes/export.md": page("Export") });
    lastCare(finishedAt(START - WEEK_MS + HOUR));
    release(50);
    const clock = clockAt(START);
    const reset = START + 3 * HOUR;
    const seen = [];
    const { done, onMinute } = steps(
      () => { clock.time = START + 2 * HOUR; },
      (state) => { seen.push(state.quota_until); clock.time = reset; },
    );
    const report = await loop(done, async () => {
      // A release would begin it again after the reset.
      release();
      return { outcome: "quota", reason: "limit", resetsAt: new Date(reset) };
    }, { ...clock, now: clock.now, onMinute });
    assert.deepEqual([clock.cared, seen, sessions()], [[reset], [new Date(reset).toISOString()], 1], report);
  });

  test("a care that uses up the quota leaves its reservation open, keeps tasks from beginning, and goes on after the reset", async () => {
    commit({ "knowledge/notes/export.md": page("Export") });
    const reset = START + 5 * HOUR;
    play(...quotaFar.slice(1).map((line) => ({ line: line.rate_limit_info ? { ...line, rate_limit_info: { ...line.rate_limit_info, resetsAt: reset / 1000 } } : line })));
    const clock = clockAt(START);
    const begun = [];
    const { done, onMinute } = steps(
      (state) => {
        assert.deepEqual([state.quota_until, known().finished], [new Date(reset).toISOString(), null]);
        tasks.computer.setIssues(issue(REPO, 50, ["factory:ready"]));
      },
      () => {
        play(answer());
        clock.time = reset;
      },
    );
    const report = await loop(done, async () => {
      begun.push(clock.time);
      return HANDED_OVER;
    }, { ...clock, now: clock.now, onMinute });
    assert.deepEqual([clock.cared, begun], [[START, reset], [reset]], report);
    assert.deepEqual([known().started, known().result, commits().length], [new Date(START).toISOString(), "clean", 2]);
  });

  test("after an unknown reset the care can be the one that tries: tasks wait for its first answer", async () => {
    commit({ "knowledge/notes/export.md": page("Export") });
    lastCare(finishedAt(START - WEEK_MS + HOUR));
    release(50);
    const clock = clockAt(START);
    let answers;
    let end;
    let runs = 0;
    let rounds = 0;
    const report = await loop(() => over(51), async () => {
      runs += 1;
      if (runs > 1) return HANDED_OVER;
      release();
      return { outcome: "quota", reason: "limit", resetsAt: null };
    }, {
      now: clock.now,
      maintain: (_folder, _env, { session }) => {
        release(51);
        answers = () => session.onQuota({ waits: false });
        return new Promise((done) => { end = () => done({ outcome: "clean", summary: "", open: [] }); });
      },
      onMinute(state) {
        if (state.quota_until) clock.time = START + HOUR;
        if (!answers) return;
        rounds += 1;
        if (rounds !== ROUNDS) return;
        assert.equal(runs, 1, "one session tries");
        answers();
        end();
      },
    });
    assert.equal(runs, 2, report);
  });

  test("a care that cannot begin names the reason and is tried again after an hour, not in every round", async () => {
    commit({ "knowledge/notes/export.md": page("Export") });
    const clock = clockAt(START);
    const told = [];
    const failing = (...args) => {
      clock.cared.push(clock.time);
      return maintain(args[0], { ...args[1], PATH: "/nowhere" }, ...args.slice(2));
    };
    const { done, onMinute } = steps(
      ({ last_error }) => { told.push(last_error.text); clock.time += HOUR - 1; },
      () => { clock.time += 1; },
    );
    await loop(done, noRun, { now: clock.now, maintain: failing, onMinute });
    assert.deepEqual([clock.cared, commits(), sessions()], [[START, START + HOUR], [], 0]);
    assert.match(told[0], /^cannot take care of the knowledge of .*: .* is missing; /);
  });

  test("ended in the middle: the reservation stays, another computer leaves it alone, and the next start here ends it", async () => {
    commit({ "knowledge/notes/export.md": page("Export") });
    play({ write: [at("begun/care"), ""] }, { sleep: 60_000 });
    assert.equal(tasks.computer.daemon("add", tasks.ws.docs).status, 0);
    // What status shows is written after each round.
    tasks.computer.env.FAST_ROUNDS_MS = "100";
    const stop = async ({ child, ended }) => {
      child.kill("SIGTERM");
      assert.equal(await ended, "SIGTERM");
    };
    const first = await tasks.computer.startDaemon(() => existsSync(at("begun/care")) && /^takes care of the knowledge of /m.test(tasks.computer.daemon("status").stdout));
    assert.equal(whenText(tasks.computer.env), "after the care of the knowledge");
    await stop(first);
    const open = known();
    assert.deepEqual([open.finished, commits().length], [null, 1], first.output);
    assert.match(first.output, /has ended: stopped: stopped by SIGTERM/);
    assert.equal(existsSync(join(tasks.ws.workspace, "worktrees/.knowledge")), false);

    await loop(counted(ROUNDS), noRun, { host: "somebody-else" });

    play(answer({ summary: "Done." }));
    const second = await tasks.computer.startDaemon(() => commits().length === 2);
    await stop(second);
    assert.deepEqual([known().started, known().summary, known().host, sessions()], [open.started, "Done.", open.host, 2], second.output);
    assert.match(tasks.computer.daemon("status").stdout, /^knowledge of .*: clean, .*, by alice on .*\n {2}Done\.$/m);
  });
});
