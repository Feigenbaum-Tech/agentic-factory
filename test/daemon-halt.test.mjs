// A person stops one run at its issue, with the label for blocked or by closing it: that run ends in
// the next round, wherever it is, and the others go on. The loop runs in this process, where a minute passes at once.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

import { runsOf } from "../core/bin/daemon/home.ts";
import { sessionLog } from "../core/bin/factory/run-log.ts";
import { runTask } from "../core/bin/factory/run-task.ts";
import { changeGh, job, readGh } from "./fixtures/fake-gh.mjs";
import { REPO, parallelTasks } from "./fixtures/parallel-tasks.mjs";
import { init } from "./fixtures/session-events.mjs";
import { git } from "./fixtures/workspace-repos.mjs";

const HANDED_OVER = { outcome: "handed_over", pulls: [], openForHuman: [] };
const tasks = parallelTasks();
const { at, code, finished, implemented, labels, loop, over, play, release, setUpWith, slugOf, until } = tasks;

const label = (number) => tasks.computer.labels(number).join();
const change = (number, edit) => changeGh(tasks.computer.ghState, ({ issues }) => edit(issues.find((item) => item.number === number)));
/** On the phone a person only adds a label. */
const add = (number, state) => change(number, (issue) => { issue.labels.push(`factory:${state}`); });
/** Released is not enough: blocked counts first. */
const releaseAgain = (number) => change(number, (issue) => { issue.labels = ["factory:ready"]; });
const isStopped = (number) => label(number) === "factory:blocked";
const lastEvent = (number) => tasks.computer.events(number).at(-1);
const alive = (file) => {
  try {
    process.kill(Number(readFileSync(at(file), "utf8")), 0);
    return true;
  } catch {
    return false;
  }
};
/** An action for onMinute that happens once, as soon as ready() holds. */
const once = (ready, action) => {
  let done = false;
  return () => {
    if (done || !ready()) return;
    done = true;
    action();
  };
};

describe("a person stops a run at its issue", { skip: !existsSync("/proc/self/environ") }, () => {
  test("blocked: its processes and containers are gone, and the run beside it reaches its pull request in the same session", async () => {
    const [begun, go] = [at("begun/51"), at("begun/go")];
    play({
      50: { implement: [{ line: init }, { detach: at("begun/detached") }, { pid: at("begun/50") }, { sleep: 60_000 }] },
      51: finished(51, [{ write: [begun, ""] }, until(go)]),
    });
    release(50, 51);
    let left;
    const halt = once(() => existsSync(at("begun/50")) && existsSync(begun), () => add(50, "blocked"));
    const goOn = once(() => isStopped(50), () => {
      left = [alive("begun/50"), alive("begun/detached"), label(51)];
      writeFileSync(go, "");
    });
    const report = await loop(() => over(50, 51), runTask, { onMinute() { halt(); goOn(); } });
    assert.deepEqual(labels().slice(0, 2), ["factory:blocked", "factory:review"], report);
    assert.deepEqual(left, [false, false, "factory:running"]);
    const [stopped] = implemented().filter(({ slug }) => slug === slugOf(50));
    assert.ok(tasks.computer.dockerCalls().includes(`ps -aq --filter label=com.docker.compose.project=${stopped.project}`));
    assert.deepEqual(tasks.computer.events(50).map(({ event }) => event), ["started", "blocked"]);
    assert.equal(lastEvent(50).reason, "stopped by a person");
    assert.match(tasks.computer.issueAt(50).comments.at(-1).body, new RegExp(`claude --resume ${init.session_id}`));
    assert.deepEqual(implemented().filter(({ slug }) => slug === slugOf(51)).map(({ how }) => how), ["--session-id"]);
  });

  test("closed: the run ends in the same way", async () => {
    play({ 50: { implement: [{ line: init }, { pid: at("begun/50") }, { sleep: 60_000 }] } });
    release(50);
    const report = await loop(() => over(50), runTask, { onMinute: once(() => existsSync(at("begun/50")), () => change(50, (issue) => { issue.state = "closed"; })) });
    assert.deepEqual([label(50), lastEvent(50).reason, alive("begun/50")], ["factory:blocked", "stopped by a person", false], report);
  });

  test("while the run waits for the CI: it ends without another session", async () => {
    play({ 50: finished(50) });
    release(50);
    changeGh(tasks.computer.ghState, (value) => { value.views = { "acme/product-a": [{ statusCheckRollup: [job("test", null)] }] }; });
    const waits = () => readGh(tasks.computer.ghState).calls.some(({ args }) => args.join(" ").startsWith("pr view"));
    const report = await loop(() => over(50), runTask, { onMinute: once(waits, () => add(50, "blocked")) });
    const { reason, session } = lastEvent(50);
    assert.deepEqual([label(50), reason, session], ["factory:blocked", "stopped by a person", undefined], report);
    assert.deepEqual(tasks.computer.claudeCalls().map(({ step }) => step), ["implement", "review", "pr"]);
  });

  test("while a worktree is set up: the setup ends first, and once it is released again the run goes on", async () => {
    const [begun, flag, complete] = ["setup", "flag", "complete"].map((name) => at(`begun/${name}`));
    setUpWith(51, `touch '${begun}'; for i in $(seq 1200); do [ -e '${flag}' ] && break; sleep 0.05; done; echo x >> '${complete}'`);
    play({ 51: finished(51) });
    release(51);
    let signal;
    const halt = once(() => existsSync(begun), () => add(51, "blocked"));
    const goOn = once(() => signal?.aborted, () => {
      assert.equal(isStopped(51), false, "the run waits for the setup");
      writeFileSync(flag, "");
    });
    let blocked;
    const again = once(() => isStopped(51), () => {
      blocked = [lastEvent(51).reason, readFileSync(complete, "utf8"), existsSync(code(51)), implemented().length];
      releaseAgain(51);
    });
    const report = await loop(() => label(51) === "factory:review", (folder, slug, options, deps) => {
      signal = deps.session.stop;
      return runTask(folder, slug, options, deps);
    }, { onMinute() { halt(); goOn(); again(); } });
    assert.deepEqual(blocked, ["stopped by a person", "x\n", true, 0], report);
    assert.equal(readFileSync(complete, "utf8"), "x\n", "nothing is set up twice");
  });

  test("released again: the same session goes on with its open files, and is told to read the plan again", async () => {
    play({ 50: { implement: [{ line: init }, { write: [join(code(50), "half.txt"), "half\n"] }, { pid: at("begun/50") }, { sleep: 60_000 }] } });
    release(50);
    const halt = once(() => existsSync(at("begun/50")), () => add(50, "blocked"));
    const again = once(() => isStopped(50), () => {
      play({ 50: finished(50) });
      releaseAgain(50);
    });
    const report = await loop(() => label(50) === "factory:review", runTask, { onMinute() { halt(); again(); } });
    const calls = implemented();
    assert.deepEqual(calls.map(({ how, session }) => [how, session]), [["--session-id", calls[0].session], ["--resume", calls[0].session]], report);
    assert.equal(git(at("remotes/product-a.git"), ["show", `${slugOf(50)}:half.txt`], tasks.ws.env), "half");
    const starts = readFileSync(sessionLog(runsOf(tasks.computer.env, tasks.ws.docs), slugOf(50), calls[0].session), "utf8").trimEnd().split("\n")
      .map((line) => JSON.parse(line)).filter(({ type, event }) => type === "factory" && event === "start");
    assert.match(starts.at(-1).args[starts.at(-1).args.indexOf("-p") + 1], /^The plan or outline may have changed since then: read it again before you go on\.$/m);
  });
});

describe("when a run is stopped", { skip: process.platform === "win32" }, () => {
  /** A run that works until it is stopped or the test ends it, with the signal that stops it. result: how it ends once it is stopped. */
  function working(result = { outcome: "stopped", reason: "stopped by a person" }) {
    const run = { signal: null, end: null };
    run.runOne = (_folder, _slug, _options, { session }) => new Promise((done) => {
      Object.assign(run, { signal: session.stop, onQuota: session.onQuota, end: done });
      // Later than the next round, as a real session.
      session.stop.addEventListener("abort", () => { setTimeout(() => done(result), 100); });
    });
    return run;
  }

  for (const what of ["the quota is used up", "an update is requested"]) {
    test(`while ${what}: in the next round`, async () => {
      release(50);
      const run = working();
      let minute = 0;
      const seen = [];
      const report = await loop(() => over(50), run.runOne, {
        requested: () => (run.signal && what.startsWith("an update") ? "9.9.9" : null),
        onMinute({ quota_until }) {
          minute += 1;
          if (minute === 1) run.onQuota({ waits: what.startsWith("the quota"), resetsAt: null });
          if (minute === 3) add(50, "blocked");
          if (minute === 3 || minute === 4) seen.push([quota_until !== null, run.signal.aborted]);
        },
      });
      const paused = what.startsWith("the quota");
      assert.deepEqual(seen, [[paused, false], [paused, true]], report);
      assert.deepEqual([label(50), lastEvent(50).reason], ["factory:blocked", "stopped by a person"]);
    });
  }

  test("the list still shows old labels, or GitHub does not answer: the run goes on, until GitHub says that it is blocked", async () => {
    release(50);
    const run = working();
    const failing = (call) => changeGh(tasks.computer.ghState, (value) => { value.fail = call !== null ? { [`api GET repos/${REPO}/issues${call}`]: "HTTP 502" } : {}; });
    const steps = [
      () => change(50, (issue) => { issue.listed = { labels: ["factory:ready"] }; }),
      () => { add(50, "blocked"); failing("/50"); },
      () => { change(50, (issue) => { delete issue.listed; }); failing(""); },
      () => failing(null),
    ];
    const aborted = [];
    let minute = 0;
    // Every step holds for two rounds.
    await loop(() => over(50), run.runOne, { onMinute() {
      minute += 1;
      if (minute % 2) return;
      if (aborted.length < 5) aborted.push(run.signal.aborted);
      steps.shift()?.();
    } });
    assert.deepEqual(aborted.slice(0, 4), [false, false, false, false]);
    assert.deepEqual([label(50), run.signal.aborted, run.signal.reason], ["factory:blocked", true, "a person"]);
  });

  test("the issue of another run is deleted: that error is told, and the run after it is still stopped", async () => {
    release(50, 51);
    const runs = {};
    let goesOn;
    const report = await loop(() => {
      if (!over(51)) return false;
      goesOn = !runs[slugOf(50)].signal.aborted;
      runs[slugOf(50)].end(HANDED_OVER);
      return true;
    }, (folder, slug, options, deps) => {
      runs[slug] = working();
      return runs[slug].runOne(folder, slug, options, deps);
    }, { onMinute: once(() => runs[slugOf(51)], () => {
      change(50, (issue) => { issue.deleted = true; });
      add(51, "blocked");
    }) });
    assert.deepEqual([label(51), lastEvent(51).reason, goesOn], ["factory:blocked", "stopped by a person", true], report);
    assert.match(report, /get #50: .*HTTP 410.*; trying again/);
  });

  test("a run that has come to its own end meanwhile keeps its result", async () => {
    release(50);
    const run = working(HANDED_OVER);
    await loop(() => over(50), run.runOne, { onMinute: once(() => run.signal, () => add(50, "blocked")) });
    assert.deepEqual([label(50), lastEvent(50).event, run.signal.aborted], ["factory:review", "handed_over", true]);
  });
});
