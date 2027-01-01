// The ticket about the knowledge, with the loop, the examples for GitHub and Jira and stand-ins for claude, gh and
// twg: opened after a care that needs a person, commented by the next one, closed once nothing is open. The care
// itself is in maintain.test.mjs, when it begins in daemon-maintain.test.mjs. Real Git against local bare repositories.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, test } from "node:test";

import { runsOf } from "../core/bin/daemon/home.ts";
import { showCare } from "../core/bin/daemon/knowledge-ticket.ts";
import { maintain } from "../core/bin/daemon/maintain.ts";
import { openWorkspace } from "../core/bin/daemon/registry.ts";
import { MAINTENANCE_PATH, WEEK_MS } from "../core/bin/daemon/reservation.ts";
import { SESSION_VARIABLE } from "../core/bin/shared/session-variable.ts";
import { DAEMON } from "./fixtures/daemon-workspace.mjs";
import { changeGh, issue, readGh } from "./fixtures/fake-gh.mjs";
import { ticket } from "./fixtures/fake-tickets.mjs";
import { ACCOUNT, changeTwg, installFakeTwg, readTwg } from "./fixtures/fake-twg.mjs";
import { page } from "./fixtures/knowledge-repo.mjs";
import { REPO, parallelTasks } from "./fixtures/parallel-tasks.mjs";
import { init, result } from "./fixtures/session-events.mjs";
import { git } from "./fixtures/workspace-repos.mjs";

const START = Date.parse("2026-12-07T08:00:00Z");
const TITLE = "Knowledge: what the care of the pages leaves to a person";
const HANDED_OVER = { outcome: "handed_over", pulls: [], openForHuman: [] };

/**
 * made: what every new ticket has besides the call; it would begin a run if the factory took it. down: the
 * program opens no ticket. hidden: the list does not show it yet; show: now it does.
 */
const SYSTEMS = [
  {
    system: "github", label: "factory:knowledge", closed: "closed",
    install() {},
    made: (state, more = {}) => changeGh(state, (value) => { value.newIssue = { assignees: ["alice"], ...more }; }),
    release: (state) => changeGh(state, ({ issues }) => { issues.at(-1).labels.push("factory:ready"); }),
    tickets: (state) => readGh(state).issues.map(({ title, state: status, labels, body, comments }) => ({ title, status, labels, body, comments: comments.map((item) => item.body) })),
    opened: (state) => readGh(state).calls.filter(({ args }) => args[1] === `repos/${REPO}/issues`).length,
    down: (state, why) => changeGh(state, (value) => { value.fail = why ? { [`api POST repos/${REPO}/issues`]: why } : {}; }),
    hidden: { listed: { state: "closed" } }, refused: "gh: Validation Failed (HTTP 422)",
    show: (state) => changeGh(state, ({ issues }) => { for (const item of issues) delete item.listed; }),
    task: (state, number) => changeGh(state, ({ issues }) => { issues.push(issue(REPO, number, ["factory:ready"])); }),
    close: (state) => changeGh(state, ({ issues }) => { issues[0].state = "closed"; }),
    state: "gh.json",
  },
  {
    system: "jira", label: "factory-knowledge", closed: "Done",
    install: (bin, state) => installFakeTwg(bin, state),
    // The first status of this project is the one for released tickets.
    made: (state, more = {}) => changeTwg(state, (value) => { value.newTicket = { status: "Ready", assignees: [ACCOUNT], ...more }; }),
    release() {},
    tickets: (state) => readTwg(state).tickets.map(({ title, status, labels, description, comments }) => ({ title, status, labels, body: description, comments: comments.map(({ text }) => text) })),
    opened: (state) => readTwg(state).calls.filter(({ args }) => args[2] === "create").length,
    down: (state, why) => changeTwg(state, (value) => { value.fail = why ? { "jira workitem create": why } : {}; }),
    hidden: { listed: { status: "Done" } }, refused: '{ "statusCode": 400 }',
    show: (state) => changeTwg(state, ({ tickets }) => { for (const item of tickets) delete item.listed; }),
    task: (state, number) => changeTwg(state, ({ tickets }) => { tickets.push(ticket(`KEY-${number}`, "Ready for Implementation", [], { assignees: [ACCOUNT] })); }),
    close: (state) => changeTwg(state, ({ tickets }) => { tickets[0].status = "Done"; }),
    state: "twg.json",
  },
];

for (const on of SYSTEMS) describe(on.system, { skip: process.platform === "win32" }, () => {
  const tasks = parallelTasks({ system: on.system, numbers: [50] });
  const { at, loop } = tasks;
  const state = () => at(on.state);
  const noRun = async () => assert.fail("no run begins");
  const tickets = () => on.tickets(state());
  const failure = { result: "failed", reason: "The skill is gone." };
  const waiting = () => existsSync(join(runsOf(tasks.computer.env, tasks.ws.docs), "knowledge-ticket.json"));

  function known() {
    try {
      return JSON.parse(git(at("remotes/team-docs.git"), ["show", `main:${MAINTENANCE_PATH}`], tasks.ws.env));
    } catch {
      return null; // no care yet
    }
  }
  function play(more) {
    tasks.computer.play({ maintain: [{ line: init }, { line: result({ structured_output: { result: "passed", reason: null, summary: "", open: [], ...more } }) }] });
  }
  /** Files of the Documentation Repo that every computer has. */
  function commit(path, text) {
    const { docs, env } = tasks.ws;
    mkdirSync(join(docs, path, ".."), { recursive: true });
    writeFileSync(join(docs, path), text);
    git(docs, ["add", "-A"], env);
    git(docs, ["commit", "-q", "-m", "docs"], env);
    git(docs, ["push", "-q", "origin", "main"], env);
  }

  /** The service in this week, with this answer of the session: until the care has ended, until() holds and for some rounds more. */
  async function week(number, answer, { runOne = noRun, until = () => true } = {}) {
    if (answer) play(answer);
    const now = new Date(START + number * WEEK_MS);
    let since = 0;
    let shown;
    const report = await loop(() => since > 3, runOne, {
      maintain, now: () => now,
      onMinute(status) {
        shown = status;
        if (known()?.finished !== now.toISOString() || status.knowledge.some((item) => item.since) || !until()) return;
        since += 1;
      },
    });
    return { report, status: shown };
  }

  beforeEach(() => {
    on.install(at("bin"), state());
    on.made(state());
    commit("knowledge/notes/export.md", page("Export"));
  });

  test("the first failure opens a ticket, the next care comments there, a clean one closes it; the factory starts nothing for it", async () => {
    await week(0, {});
    assert.deepEqual(tickets(), [], "nothing is open, so nobody needs a ticket");

    const first = await week(1, failure);
    const [opened, ...others] = tickets();
    assert.deepEqual([opened.title, opened.labels, opened.comments, others], [TITLE, [on.label], [], []], first.report);
    assert.match(opened.body, /^\*\*Knowledge: the care has failed\*\*\n\n```text\nThe skill is gone\.\n```\n/);
    assert.deepEqual(first.status.waiting, []);

    // Also when a person releases it by mistake.
    on.release(state());
    const second = await week(2, { summary: "One link.", open: ["Which port holds?"] });
    const [commented, ...more] = tickets();
    assert.deepEqual([commented.comments.length, commented.status, more], [1, opened.status, []], second.report);
    assert.match(commented.comments[0], /^\*\*Knowledge: questions for a person\*\*\n\nOne link\.\n\n- Which port holds\?\n/);
    assert.deepEqual(second.status.waiting, []);

    const third = await week(3, { summary: "All fine." });
    assert.deepEqual([tickets().length, tickets()[0].status, tickets()[0].comments.length], [1, on.closed, 2], third.report);
    assert.match(tickets()[0].comments[1], /^\*\*Knowledge: nothing is open any more\*\*\n\nAll fine\./);

    await week(4, failure);
    assert.deepEqual(tickets().map(({ status }) => status === on.closed), [true, false], "a closed one stays closed");
    assert.equal(on.opened(state()), 2);
  });

  test("the ticket tool does not answer: the result is on origin, every round tries again, also after a restart, and one ticket is opened", async () => {
    on.down(state(), "HTTP status: 502");
    const down = await week(0, failure, { until: () => on.opened(state()) > 2 });
    assert.deepEqual([known().result, tickets(), waiting()], ["failed", [], true], down.report);
    assert.equal(down.report.match(/trying again in every round/g).length, 1);
    assert.match(down.status.last_error.text, /^the ticket about the knowledge of .*: create .*502/);
    on.down(state(), null);
    // Opened, but the list does not show it yet: no second one.
    on.made(state(), on.hidden);
    const calls = on.opened(state());
    const hidden = await week(0, null, { until: () => !waiting() });
    assert.deepEqual([on.opened(state()) - calls, tickets().length, waiting()], [1, 1, false], hidden.report);
    assert.match(hidden.report, /is not in the list of open tickets; look whether it has the label/);
    assert.equal(tasks.computer.claudeCalls().length, 1, "one care");
  });

  test("a new ticket that the list shows a round later is the one; what the tool refuses for good is not tried again", async () => {
    on.made(state(), on.hidden);
    const { tracker } = openWorkspace(tasks.ws.docs);
    const runs = runsOf(tasks.computer.env, tasks.ws.docs);
    const care = { by: "alice", host: "one", finished: new Date(START).toISOString(), result: "failed", summary: "no", open: [] };
    await assert.rejects(showCare(runs, tracker, care), { passing: true });
    on.show(state());
    assert.match(await showCare(runs, tracker, null), / is opened$/);
    assert.equal(await showCare(runs, tracker, null), null);
    assert.deepEqual([on.opened(state()), tickets().map(({ comments }) => comments)], [1, [[]]]);
    // Its comment is there although the call has failed: not a second time.
    for (const _ of [1, 2]) assert.match(await showCare(runs, tracker, { ...care, finished: "later" }), / is commented$/);
    assert.equal(tickets()[0].comments.length, 1);

    on.close(state());
    on.down(state(), on.refused);
    const refused = await week(1, failure);
    assert.deepEqual([on.opened(state()), waiting(), known().result], [2, false, "failed"], refused.report);
  });

  test("without the call create the care goes through and holds up no run", async () => {
    const path = ".agentic-factory/config.json";
    const config = JSON.parse(readFileSync(join(tasks.ws.docs, path), "utf8"));
    delete config.factory.tracker.calls.create;
    commit(path, JSON.stringify(config));
    on.task(state(), 50);
    const begun = [];
    const { report, status } = await week(0, failure, { runOne: async (_folder, slug) => {
      begun.push(slug);
      return HANDED_OVER;
    } });
    assert.deepEqual([begun, known().result, tickets().map(({ title }) => title).includes(TITLE)], [[tasks.slugOf(50)], "failed", false], report);
    assert.match(report, /config\.json has no calls\.create: without it no ticket says/);
    assert.ok(status.workspaces[0].findings.every(({ ok }) => ok));
  });

  test("a care by hand writes to the ticket as well, and one that it cannot write is left to the service", async () => {
    const { env } = tasks.computer;
    const byHand = () => {
      const { [SESSION_VARIABLE]: _, ...plain } = env;
      return spawnSync(process.execPath, [DAEMON, "maintain"], { cwd: tasks.ws.docs, encoding: "utf8", env: plain });
    };
    play({ open: ["Which port holds?"] });
    const first = byHand();
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /\n {2}open: Which port holds\?\n {2}ticket: (#|KEY-)\d+ is opened\n$/);
    assert.deepEqual(tickets().map(({ labels }) => labels), [[on.label]]);
    play({});
    assert.match(byHand().stdout, /factory maintain: clean\n {2}ticket: (#|KEY-)\d+ is closed\n$/);

    on.down(state(), "HTTP status: 502");
    play(failure);
    assert.match(byHand().stdout, /\nwarning: the ticket about the knowledge: create .*502.*; the service tries it again\n$/s);
    on.down(state(), null);
    const report = await loop(() => !waiting(), noRun, { now: () => new Date() });
    assert.deepEqual(tickets().map(({ status }) => status === on.closed), [true, false], report);
  });
});
