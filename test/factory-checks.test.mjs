// How agentic-factory run judges the checks of a pull request and how long it waits for them. The
// answers of gh are played, the clock moves only with the waiting.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { checksOf, currentChecks, waitForChecks } from "../core/bin/factory/checks.ts";
import { commitStatus, job } from "./fixtures/fake-gh.mjs";

const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);
const GREEN = [job("test", "SUCCESS")];
const view = (rollup, more = {}) => ({ state: "OPEN", head: HEAD, conflict: false, checks: checksOf(rollup), ...more });

/** A clock that only moves when somebody waits. */
function playedClock() {
  let now = 0;
  return { now: () => now, after(ms, fn) { now += ms; const timer = setImmediate(fn); return () => clearImmediate(timer); } };
}

/** Wait with these answers for each repository, the last one stays; a function gets the number of the question. */
async function wait(answers, { old = [], stop = new AbortController().signal, conflictFiles = async () => ["a.txt"] } = {}) {
  const clock = playedClock();
  const asked = {};
  const told = [];
  const targets = Object.entries(answers).map(([name, views]) => ({
    name, number: 7, head: HEAD, old: new Set(old), conflictFiles,
    async read() {
      const index = asked[name] = (asked[name] ?? 0) + 1;
      return typeof views === "function" ? views(index) : views[Math.min(index, views.length) - 1];
    },
  }));
  const ended = await waitForChecks(targets, { clock, stop, tell: (line) => told.push(line) });
  return { ...ended, minutes: clock.now() / 60_000, asked, told };
}
const idOf = (entry) => checksOf([entry])[0].id;

describe("one check", () => {
  test("every result GitHub knows, for check runs and commit statuses; an unknown one is red", () => {
    const state = (entry) => checksOf([entry])[0].state;
    for (const [expected, conclusions] of Object.entries({
      green: ["SUCCESS"], skipped: ["SKIPPED", "NEUTRAL"],
      red: ["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE", "SOMETHING_NEW"],
    })) for (const conclusion of conclusions) assert.equal(state(job("test", conclusion)), expected, conclusion);
    for (const status of ["QUEUED", "IN_PROGRESS", "WAITING", "PENDING", "REQUESTED"]) assert.equal(state(job("test", null, { status })), "open", status);
    for (const [name, expected] of [["SUCCESS", "green"], ["PENDING", "open"], ["EXPECTED", "open"], ["FAILURE", "red"], ["ERROR", "red"]]) {
      assert.equal(state(commitStatus("ci/build", name)), expected, name);
    }
  });

  test("names, the run that can be restarted, and answers in another form", () => {
    const [own, other, status] = checksOf([job("test", "FAILURE", { run: 42 }), job("scan", "FAILURE", { workflowName: "", detailsUrl: "https://scan.example.test/actions/runs/9" }), commitStatus("ci/build", "ERROR")]);
    assert.deepEqual([own.name, own.run], ["CI / test", "42"]);
    assert.deepEqual([other.name, other.run], ["scan", null]);
    assert.deepEqual([status.name, status.run], ["ci/build", null]);
    assert.deepEqual(checksOf(null), []);
    for (const wrong of [undefined, {}, "x", [null], [{}], [job("test", null, { status: "COMPLETED" })]]) assert.equal(checksOf(wrong), null);
  });

  test("the newer attempt counts; the same job in two runs counts twice, a cancelled one only without a newer run", () => {
    const states = (...entries) => currentChecks(checksOf(entries), new Set()).map((check) => check.state);
    const later = { id: 2, startedAt: "2026-12-26T11:00:00Z" };
    assert.deepEqual(states(job("test", "FAILURE"), job("test", "SUCCESS", later)), ["green"]);
    assert.deepEqual(states(job("test", "FAILURE"), job("test", null, { id: 2, startedAt: "0001-01-01T00:00:00Z" })), ["open"], "a queued job has no start yet");
    assert.deepEqual(states(job("test", "FAILURE"), job("test", "SUCCESS", { ...later, run: 2 })), ["red", "green"]);
    assert.deepEqual(states(job("test", "CANCELLED"), job("test", "SUCCESS", { ...later, run: 2 })), ["green"]);
    assert.deepEqual(states(job("test", "SUCCESS"), job("test", "CANCELLED", { ...later, run: 2 })), ["green", "red"]);
  });

  test("two jobs of the same name are no two attempts: at the same time in one run, or of another service", () => {
    const states = (entries, old = []) => currentChecks(checksOf(entries), new Set(old)).map((check) => check.state);
    const failed = job("test", "FAILURE");
    const beside = job("test", "SUCCESS", { id: 2, startedAt: "2026-12-26T10:01:00Z" });
    assert.deepEqual(states([failed, beside]), ["red", "green"]);
    assert.deepEqual(states([failed, beside], [idOf(failed)]), ["open"], "restarted, the new attempt is not there yet");
    assert.deepEqual(states([failed, beside, job("test", "SUCCESS", { id: 3, startedAt: "2026-12-26T11:00:00Z" })], [idOf(failed)]).includes("red"), false);
    const other = (conclusion, startedAt) => job("build", conclusion, { workflowName: "", startedAt, detailsUrl: `https://${conclusion}.example.test/1` });
    assert.deepEqual(states([other("FAILURE", "2026-12-26T10:00:00Z"), other("SUCCESS", "2026-12-26T11:00:00Z")]), ["red", "green"]);
  });
});

describe("waiting", () => {
  test("green counts the second time in a row", async () => {
    const { waited, problem, minutes, told } = await wait({ app: [view(null), view([job("test", null)]), view([...GREEN, job("docs", "SKIPPED")])] });
    assert.deepEqual([waited, problem], [{ app: { head: HEAD, checks: "green" } }, null]);
    assert.equal(minutes, 1.5, "none, open, green, green");
    assert.deepEqual(told, ["app: waiting for CI / test", "app: checks are green"]);
  });

  test("a workflow that starts after the first green is waited for", async () => {
    const late = (conclusion) => job("deploy", conclusion, { run: 2, id: 9 });
    const { waited, asked } = await wait({ app: [view(GREEN), view([...GREEN, late(null)]), view([...GREEN, late("FAILURE")])] });
    assert.deepEqual([waited.app.checks, waited.app.failed.map((check) => check.name), asked.app], ["red", ["CI / deploy"], 3]);
  });

  test("red counts when no check is open any more, also a cancelled one", async () => {
    const { waited, asked } = await wait({ app: [view([job("lint", "CANCELLED"), job("test", null)]), view([job("lint", "CANCELLED"), job("test", "SUCCESS")])] });
    assert.deepEqual([waited.app.checks, waited.app.failed.map((check) => check.name), asked.app], ["red", ["CI / lint"], 2]);
  });

  test("the checks and the conflict of another commit do not count", async () => {
    const old = view([job("test", "FAILURE")], { head: OTHER, conflict: true });
    assert.equal((await wait({ app: [old, view(GREEN)] })).waited.app.checks, "green");
    const never = await wait({ app: [old] });
    assert.deepEqual([never.waited, never.minutes], [{}, 10]);
    assert.equal(never.problem, "pull request #7 of app does not show the pushed commit aaaaaaa after 10 minutes");
  });

  test("after a restart the failed attempt does not count, until the new one is there", async () => {
    const failed = job("test", "FAILURE");
    const old = [idOf(failed)];
    const again = (conclusion) => job("test", conclusion, { id: 2, startedAt: "2026-12-26T11:00:00Z" });
    const green = await wait({ app: [view([failed]), view([failed, again(null)]), view([failed, again("SUCCESS")])] }, { old });
    assert.deepEqual([green.waited.app.checks, green.asked.app], ["green", 4]);
    const red = await wait({ app: [view([failed]), view([again("FAILURE")])] }, { old });
    assert.deepEqual([red.waited.app.checks, red.asked.app], ["red", 2]);
    // A second run of the same workflow is no new attempt of this one.
    const other = await wait({ app: [view([failed, job("test", "SUCCESS", { run: 2 })])] }, { old });
    assert.match(other.problem, /^checks of app are still open \(CI \/ test\) after 60 minutes$/);
  });

  test("a conflict ends the wait at once and names the files, UNKNOWN is none", async () => {
    const { waited, problem, minutes } = await wait({ app: [view(null, { conflict: true })], api: [view([job("test", null)])] });
    assert.deepEqual([waited, problem, minutes], [{ app: { head: HEAD, checks: "conflict", files: ["a.txt"] } }, null, 0]);
  });

  test("no check for 10 minutes ends it, skipped ones alone prove nothing", async () => {
    const none = await wait({ app: [view(null)] });
    assert.deepEqual([none.waited, none.minutes, none.problem], [{}, 10, "no check has started for commit aaaaaaa of app after 10 minutes"]);
    const skipped = await wait({ app: [view([job("test", "SKIPPED"), job("docs", "NEUTRAL")])] });
    assert.deepEqual([skipped.waited, skipped.minutes], [{}, 10]);
    assert.match(skipped.problem, /^every check of app was skipped for commit aaaaaaa/);
  });

  test("open checks end it after 60 minutes and are named", async () => {
    const { waited, problem, minutes } = await wait({ app: [view([...GREEN, job("e2e", null), commitStatus("ci/build", "PENDING")])] });
    assert.deepEqual([waited, minutes, problem], [{}, 60, "checks of app are still open (CI / e2e, ci/build) after 60 minutes"]);
  });

  test("a failed question is asked again until the limit that applies", async () => {
    const down = { problem: "HTTP 502" };
    const between = await wait({ app: [down, view(GREEN), down, view(GREEN)] });
    assert.deepEqual([between.waited.app.checks, between.asked.app], ["green", 4]);
    const never = await wait({ app: [down] });
    assert.deepEqual([never.minutes, never.problem], [10, "no check has started for commit aaaaaaa of app after 10 minutes; the last question failed: HTTP 502"]);
    const later = await wait({ app: [view([job("test", null)]), down] });
    assert.deepEqual([later.minutes, later.problem], [60, "checks of app are still open (CI / test) after 60 minutes; the last question failed: HTTP 502"]);
  });

  test("two repositories: one call each at a time, the red one waits for the other and is not asked again", async () => {
    const { waited, asked } = await wait({ app: [view([job("test", "FAILURE")])], api: [view([job("test", null)]), view(GREEN)] });
    assert.deepEqual([waited.app.checks, waited.api.checks, asked], ["red", "green", { app: 1, api: 3 }]);
  });

  test("a pull request that is merged or closed meanwhile ends the wait without a result", async () => {
    for (const state of ["MERGED", "CLOSED"]) {
      const { waited, problem, asked } = await wait({ app: [view([job("test", null)]), view(GREEN, { state })] });
      assert.deepEqual([waited, problem, asked.app], [{}, null, 2]);
    }
  });

  test("a stop ends it at once, between two questions and during one", { timeout: 5_000 }, async () => {
    for (const during of [true, false]) {
      const stop = new AbortController();
      const clock = { now: () => 0, after: () => { if (!during) setImmediate(() => stop.abort("SIGINT")); return () => {}; } };
      const read = () => (during ? new Promise(() => { setImmediate(() => stop.abort("SIGINT")); }) : Promise.resolve(view(null)));
      const target = { name: "app", number: 7, head: HEAD, old: new Set(), read, conflictFiles: async () => [] };
      assert.deepEqual(await waitForChecks([target], { clock, stop: stop.signal, tell: () => {} }), { waited: {}, problem: null });
    }
  });
});
