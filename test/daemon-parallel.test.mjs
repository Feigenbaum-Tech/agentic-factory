// Several tasks at the same time: every released issue begins, each run has ports of its own, and
// what happens to one run stays with it. The first two and the last test start daemon.ts as a process;
// the others run the loop in this process, where a minute passes at once.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, test } from "node:test";

import { runTask } from "../core/bin/factory/run-task.ts";
import { changeGh, issue, readGh } from "./fixtures/fake-gh.mjs";
import { NUMBERS, REPO, parallelTasks } from "./fixtures/parallel-tasks.mjs";
import { apiRetry, init, rateLimit, result } from "./fixtures/session-events.mjs";

const HANDED_OVER = { outcome: "handed_over", pulls: [], openForHuman: [] };
const tasks = parallelTasks();
const { at, finished, implemented, labels, loop, over, play, release, setUpWith, slugOf, until } = tasks;

const stop = async ({ child, ended }, signal = "SIGTERM") => {
  child.kill(signal);
  assert.equal(await ended, signal);
};

describe("several tasks at the same time", { skip: !existsSync("/proc/self/environ") }, () => {
  test("four released issues: their sessions work together, each with ports of its own, and all four reach their pull request", async () => {
    // A session goes on only when all four have begun, and gives up after a minute.
    const together = (number) => ({ run: ["sh", "-c", `touch '${at("begun")}/${number}'; for i in $(seq 1200); do [ "$(ls '${at("begun")}' | wc -l)" = 4 ] && exit 0; sleep 0.05; done; exit 1`] });
    play(Object.fromEntries(NUMBERS.map((number) => [number, finished(number, [together(number)])])));
    release(...NUMBERS);
    assert.equal(tasks.computer.daemon("add", tasks.ws.docs).status, 0);
    const started = await tasks.computer.startDaemon(() => over(...NUMBERS));
    await stop(started);
    assert.deepEqual(labels(), NUMBERS.map(() => "factory:review"), started.output);
    assert.deepEqual(readGh(tasks.computer.ghState).pulls.map(({ title }) => title).sort(), NUMBERS.map((number) => `Export ${number}`));
    const ports = implemented().map((call) => call.ports);
    assert.equal(new Set(ports).size, 4, ports.join());
    for (const range of ports) {
      const [first, last] = range.split("-").map(Number);
      assert.deepEqual([first % 10, last - first, first >= 42110], [0, 9, true], range);
    }
  });

  test("a session that waits for quota: status names the pause while its run is at work", async () => {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    // The quota is empty only once both are at work; the end of the other run brings the next round forward.
    const [other, waiting] = [at("begun/other"), at("begun/waiting")];
    play({
      50: { implement: [until(other), ...[init, rateLimit("rejected", reset, "five_hour"), apiRetry(3_600_000)].map((line) => ({ line })), { write: [waiting, ""] }, { sleep: 60_000 }] },
      51: { implement: [{ write: [other, ""] }, until(waiting), { exit: 1 }] },
    });
    release(50, 51);
    assert.equal(tasks.computer.daemon("add", tasks.ws.docs).status, 0);
    const paused = `quota used up: nothing starts before ${new Date(reset * 1000).toISOString()}`;
    const started = await tasks.computer.startDaemon(() => /last error.*\n.*#51: /.test(tasks.computer.daemon("status").stdout));
    const { stdout } = tasks.computer.daemon("status");
    await stop(started);
    assert.ok(stdout.includes(paused), stdout);
    assert.deepEqual(labels().slice(0, 2), ["factory:running", "factory:blocked"]);
  });

  test("while the worktree of one task is set up, another one commits and pushes in the same clone, and the rounds go on", async () => {
    const flag = at("begun/over");
    setUpWith(51, `touch '${at("begun")}/setup'; for i in $(seq 400); do [ -e '${flag}' ] && exit 0; sleep 0.05; done; exit 1`);
    // The session of the other task waits until the setup has begun.
    play({ 50: finished(50, [until(at("begun/setup"))]), 51: finished(51) });
    release(50, 51);
    let rounds = 0;
    const report = await loop(() => over(50, 51), runTask, { onMinute() {
      if (!existsSync(at("begun/setup")) || existsSync(flag)) return;
      rounds += 1;
      if (labels()[0] !== "factory:running") writeFileSync(flag, "");
    } });
    assert.deepEqual(labels().slice(0, 2), ["factory:review", "factory:review"], report);
    assert.ok(rounds > 2, String(rounds));
  });

  test("one run breaks and one fails: only these two are blocked, the failed one with its session", async () => {
    play({ 51: { implement: [{ line: init }, { line: result({ structured_output: { result: "failed", reason: "npm test fails" } }) }] }, 52: finished(52) });
    release(50, 51, 52);
    const report = await loop(() => !labels().some((label) => ["factory:ready", "factory:running"].includes(label)), async (folder, slug, ...rest) => {
      if (slug === slugOf(50)) throw new TypeError("x is undefined");
      return runTask(folder, slug, ...rest);
    });
    assert.deepEqual(labels(), ["factory:blocked", "factory:blocked", "factory:review", ""], report);
    assert.equal(tasks.computer.events(50).at(-1).reason, "x is undefined");
    assert.equal(tasks.computer.events(51).at(-1).reason, "npm test fails");
    assert.match(tasks.computer.issueAt(51).comments.at(-1).body, new RegExp(`claude --resume ${init.session_id}`));
  });

  test("GitHub does not take the end of one run: the others begin, and this one does not begin again", async () => {
    const call = `api POST repos/${REPO}/issues/50/comments`;
    const begun = [];
    let failing = 0;
    release(50, 51);
    await loop(() => labels()[0] === "factory:review", async (_folder, slug, { slot }) => {
      begun.push([slug, slot]);
      if (slug === slugOf(50)) changeGh(tasks.computer.ghState, (value) => { value.fail = { [call]: "HTTP 502" }; });
      return HANDED_OVER;
    }, { onMinute(state) {
      if (!readGh(tasks.computer.ghState).fail[call]) return;
      failing += 1;
      if (failing === 2) changeGh(tasks.computer.ghState, ({ issues }) => { Object.assign(issues[2], issue(REPO, 52, ["factory:ready"])); });
      if (failing < 6) return;
      assert.deepEqual(state.waiting, [], "a run whose end is open is no issue that waits");
      // Its slot is free again, although GitHub does not know its end yet.
      assert.deepEqual(state.runs.map(({ ticket, ports, ended }) => [ticket, ports, ended]), [[`${REPO}#50`, null, true]]);
      assert.deepEqual(labels(), ["factory:running", "factory:review", "factory:review", ""]);
      changeGh(tasks.computer.ghState, (value) => { value.fail = {}; });
    } });
    assert.deepEqual(begun.map(([slug]) => slug), [50, 51, 52].map(slugOf));
    assert.equal(begun[2][1], 1);
  });

  test("without free ports an issue waits, and status names it; it begins when a run has ended", async () => {
    release(50, 51);
    const begun = [];
    let end;
    let waited = 0;
    await loop(() => labels()[1] === "factory:review", (_folder, slug) => {
      begun.push(slug);
      return slug === slugOf(50) ? new Promise((done) => { end = done; }) : Promise.resolve(HANDED_OVER);
    }, {
      listens: async (port) => port > 42119, // only slot 1 is free
      onMinute({ waiting }) {
        if (!waiting.length) return;
        assert.deepEqual([begun.length, waiting[0].ticket, labels()[1]], [1, `${REPO}#51`, "factory:ready"]);
        assert.match(waiting[0].reason, /^finds no free ports; /);
        waited += 1;
        if (waited === 2) end(HANDED_OVER);
      },
    });
    assert.deepEqual([begun, waited], [[50, 51].map(slugOf), 2]);
  });

  test("SIGKILL during two sessions: after the next start both go on with the same session", async () => {
    const pid = (number) => at(`${number}.pid`);
    const pids = () => [50, 51].map((number) => (existsSync(pid(number)) ? Number(readFileSync(pid(number), "utf8")) : 0));
    play(Object.fromEntries([50, 51].map((number) => [number, { implement: [{ line: init }, { pid: pid(number) }, { sleep: 60_000 }] }])));
    release(50, 51);
    assert.equal(tasks.computer.daemon("add", tasks.ws.docs).status, 0);
    const first = await tasks.computer.startDaemon(() => pids().every(Boolean));
    const sessions = pids();
    await stop(first, "SIGKILL");
    for (const session of sessions) process.kill(session, "SIGKILL");
    assert.deepEqual(labels().slice(0, 2), ["factory:running", "factory:running"]);

    play({ 50: finished(50), 51: finished(51) });
    const second = await tasks.computer.startDaemon(() => over(50, 51));
    await stop(second);
    assert.deepEqual(labels().slice(0, 2), ["factory:review", "factory:review"], second.output);
    for (const number of [50, 51]) {
      const calls = implemented().filter(({ slug }) => slug === slugOf(number));
      assert.deepEqual(calls.map(({ how, session }) => [how, session]), [["--session-id", calls[0].session], ["--resume", calls[0].session]]);
    }
  });
});
