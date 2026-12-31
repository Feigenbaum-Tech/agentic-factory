// The loop with a ticket tool that knows nothing of GitHub: a board with one column to release
// documents and one for the implementation, where blocked is a label beside the status. Real
// workspaces and a stand-in for the tool; the runs only say how they ended. A minute passes at once.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { checkWorkspace } from "../core/bin/daemon/check.ts";
import { runLoop } from "../core/bin/daemon/loop.ts";
import { readOpenRuns, writeOpenRuns } from "../core/bin/daemon/open-runs.ts";
import { stateText } from "../core/bin/daemon/state-file.ts";
import { readTurn } from "../core/bin/factory/turn.ts";
import { PLAN_NAME, addTask, setupComputer, setupFactoryWorkspace } from "./fixtures/daemon-workspace.mjs";
import { boardConfig, changeTickets, eventsIn, installFakeTickets, readTickets, taskFor, ticket } from "./fixtures/fake-tickets.mjs";
import { git } from "./fixtures/workspace-repos.mjs";

const RUN = randomUUID().slice(0, 8);
/** KEY-50 is to be implemented, KEY-51 needs its documents. */
const [CODE, DOCS] = [`KEY-50-board-${RUN}`, `KEY-51-board-${RUN}`];
const PLAN = "# Plan\n\n## Phase 1: Export\n\nRepositories: product-a\n\n- [ ] Tests pass\n";
const HANDED_OVER = { outcome: "handed_over", pulls: [{ repository: "product-a", state: "open", number: 1, url: "https://github.com/acme/product-a/pull/1" }], openForHuman: [] };
const DOCUMENTS = { outcome: "handed_over", pulls: [], openForHuman: [], documents: ["04-design.md"], next: "Clear the questions" };
const saved = { ...process.env };

let ws;
let env;
let base;
let tickets;
/** What the loop saved last for `status`. */
let state;

const mine = (key, status, labels = [], more = {}) => ticket(key, status, labels, { assignees: ["alice"], ...more });
const setTickets = (...items) => changeTickets(tickets, (value) => { value.tickets = items; });
const setTool = (more) => changeTickets(tickets, (value) => { Object.assign(value, more); });
const at = (key) => readTickets(tickets).tickets.find((item) => item.key === key);
const change = (key, more) => changeTickets(tickets, (value) => { Object.assign(value.tickets.find((item) => item.key === key), more); });
const shown = (key) => [at(key).status, at(key).labels.join()];
const events = (key) => eventsIn(at(key));
const names = (key) => events(key).map(({ event }) => event);
const reasons = () => state.waiting.map(({ ticket: name, reason }) => [name, reason]);

/** Play this many rounds as one start of the factory. Every run ends with what run(slug) gives. onRound: with the number of the round that is over. Returns the tasks that were begun. */
async function rounds(count, run, onRound = () => {}) {
  const stop = new AbortController();
  const begun = [];
  let round = 0;
  await runLoop([ws.docs], {
    clock: {
      now: () => 0,
      after(_ms, next) {
        round += 1;
        onRound(round);
        if (round >= count) stop.abort();
        let cancel = () => {};
        const timer = setTimeout(next, 20);
        cancel = () => clearTimeout(timer);
        return cancel;
      },
    },
    now: () => new Date(), stop: stop.signal, out() {}, save: (value) => { state = value; }, firstRound() {}, requested: () => null, maintain: () => assert.fail("no care of the knowledge"), host: "test", runsOf: () => "/nowhere", mayUpdate: () => false,
    openRuns: readOpenRuns(env), keep: (runs) => writeOpenRuns(env, runs), listens: async () => false,
    check: (folder) => checkWorkspace(folder, env, new Date()), turn: (folder, slug) => readTurn(folder, slug, join(ws.scratch, "no-runs")),
    async runTask(_folder, slug) {
      begun.push(slug);
      return run(slug);
    },
  });
  return begun;
}
const noRun = () => assert.fail("nothing starts");

before(() => {
  ws = setupFactoryWorkspace({ slug: CODE, plan: PLAN });
  addTask(ws, { slug: DOCS, number: 51, plan: PLAN });
  const inTask = (slug, name) => join(ws.docs, "tasks", slug, name);
  writeFileSync(inTask(CODE, "01-task.md"), taskFor(CODE, "KEY-50"));
  writeFileSync(inTask(DOCS, "01-task.md"), taskFor(DOCS, "KEY-51"));
  rmSync(inTask(DOCS, PLAN_NAME));
  writeFileSync(inTask(DOCS, "03-research.md"), "# Research\n");
  writeFileSync(inTask(DOCS, "status.json"), readFileSync(inTask(DOCS, "status.json"), "utf8").replaceAll('"state": "plan"', '"state": "research"'));
  writeFileSync(join(ws.docs, ".agentic-factory/config.json"), boardConfig());
  git(ws.docs, ["add", "-A"], ws.env);
  git(ws.docs, ["commit", "-q", "-m", "board"], ws.env);
  git(ws.docs, ["push", "-q", "origin", "main"], ws.env);
  base = git(ws.docs, ["rev-parse", "HEAD"], ws.env);
  const computer = setupComputer(ws);
  computer.installGh();
  ({ env } = computer);
  Object.assign(process.env, env);
  tickets = join(ws.scratch, "tickets.json");
});

after(() => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  rmSync(ws.scratch, { recursive: true, force: true });
});

beforeEach(() => {
  git(ws.docs, ["reset", "-q", "--hard", base], ws.env);
  rmSync(join(ws.scratch, "state"), { recursive: true, force: true });
  installFakeTickets(join(ws.scratch, "bin"), tickets);
  state = undefined;
});

describe("a board with two columns to release", { skip: process.platform === "win32" }, () => {
  test("each column starts its work, and every end goes to its own place", async () => {
    setTickets(mine("KEY-50", "Ready for Implementation"), mine("KEY-51", "Ready"));
    const during = {};
    const begun = await rounds(4, (slug) => {
      const key = slug.slice(0, 6);
      during[key] = shown(key);
      return slug === CODE ? HANDED_OVER : DOCUMENTS;
    });
    assert.deepEqual(begun.sort(), [CODE, DOCS]);
    assert.deepEqual(during, { "KEY-50": ["Implementing", ""], "KEY-51": ["Planning", "factory-running"] });
    assert.deepEqual([shown("KEY-50"), shown("KEY-51")], [["Code Review", ""], ["Planning", ""]]);
    assert.deepEqual([names("KEY-50"), names("KEY-51")], [["started", "handed_over"], ["started", "handed_over"]]);
  });

  test("an empty quota: each ticket goes back to the column it came from", async () => {
    setTickets(mine("KEY-50", "Ready for Implementation"), mine("KEY-51", "Ready"));
    const quota = { outcome: "quota", reason: "limit", resetsAt: new Date(Date.now() + 3_600_000) };
    // Both have to begin before the first one says that the quota is empty.
    let both;
    const together = new Promise((done) => { both = done; });
    let count = 0;
    await rounds(4, async () => {
      if (++count === 2) both();
      await together;
      return quota;
    });
    assert.deepEqual([shown("KEY-50"), shown("KEY-51")], [["Ready for Implementation", ""], ["Ready", ""]]);
  });

  test("in the wrong column: blocked with the reason, once", async () => {
    setTickets(mine("KEY-50", "Ready"), mine("KEY-51", "Ready for Implementation"));
    await rounds(4, noRun);
    assert.deepEqual([names("KEY-50"), names("KEY-51")], [["blocked"], ["blocked"]]);
    assert.equal(events("KEY-50")[0].reason, "released for the documents, but the next step of the task is implementing");
    assert.equal(events("KEY-51")[0].reason, "released for the implementation, but the next step of the task is design");
    assert.deepEqual([shown("KEY-50"), shown("KEY-51")], [["Ready", "factory-blocked"], ["Ready for Implementation", "factory-blocked"]]);
  });

  test("a ticket at another status does not start", async () => {
    setTickets(mine("KEY-50", "UAT"), mine("KEY-51", "Planning"));
    await rounds(2, noRun);
    assert.deepEqual([at("KEY-50").history, at("KEY-51").history, reasons()], [[], [], []]);
  });
});

describe("blocked is a label beside the status for released", { skip: process.platform === "win32" }, () => {
  test("without a task: one comment over several rounds; with an open predecessor: none, it only waits", async () => {
    setTickets(mine("KEY-60", "Ready"), mine("KEY-50", "Ready for Implementation", [], { blockedBy: ["KEY-40"] }), ticket("KEY-40", "Planning"));
    await rounds(5, noRun);
    assert.deepEqual([names("KEY-60"), names("KEY-50")], [["blocked"], []]);
    assert.match(events("KEY-60")[0].reason, /^no open task in tasks\/ has KEY-60 as its first reference; run \/create-task KEY-60 first$/);
    assert.deepEqual(reasons().sort(), [
      ["KEY-50", "waits for KEY-40 (Ticket KEY-40) to be closed"],
      ["KEY-60", "is released, but still blocked; take off the label factory-blocked to start it"],
    ]);
  });

  test("the tool refuses the change to started for good: one comment names it, and there is no second attempt", async () => {
    setTickets(mine("KEY-50", "Ready for Implementation"));
    setTool({ allowed: { "Ready for Implementation": ["Planning"] } });
    await rounds(4, noRun);
    assert.deepEqual(names("KEY-50"), ["blocked"]);
    assert.equal(events("KEY-50")[0].reason, "set_status KEY-50 Implementing: no change from Ready for Implementation to Implementing is allowed");
    assert.equal(readTickets(tickets).calls.filter(({ args }) => args[0] === "move").length, 1);
    assert.deepEqual(shown("KEY-50"), ["Ready for Implementation", "factory-blocked"]);
  });

  test("the tool does not answer the change to started: no comment, and the next round tries again", async () => {
    setTickets(mine("KEY-50", "Ready for Implementation"));
    setTool({ fail: { move: "HTTP 503" } });
    const begun = await rounds(6, () => HANDED_OVER, (round) => {
      if (round !== 2) return;
      assert.deepEqual([at("KEY-50").comments, at("KEY-50").history], [[], []]);
      assert.match(state.last_error.text, /^set_status KEY-50 Implementing: HTTP 503$/);
      setTool({ fail: {} });
    });
    assert.deepEqual([begun, names("KEY-50"), shown("KEY-50")], [[CODE], ["started", "handed_over"], ["Code Review", ""]]);
  });

  test("the tool refuses the place for a pull request: the result and one reason, also after a new start; released again it runs once", async () => {
    setTickets(mine("KEY-50", "Ready for Implementation"));
    setTool({ allowed: { Implementing: ["Ready for Implementation"] } });
    assert.deepEqual(await rounds(5, () => HANDED_OVER), [CODE]);
    assert.deepEqual(await rounds(3, noRun), []);
    assert.deepEqual(names("KEY-50"), ["started", "handed_over", "blocked"]);
    assert.equal(events("KEY-50")[2].reason, "set_status KEY-50 Code Review: no change from Implementing to Code Review is allowed");
    assert.deepEqual([shown("KEY-50"), readOpenRuns(env)], [["Implementing", "factory-blocked"], []]);

    setTool({ allowed: {} });
    change("KEY-50", { status: "Ready for Implementation", labels: [] });
    assert.deepEqual(await rounds(5, () => HANDED_OVER), [CODE]);
    assert.deepEqual([shown("KEY-50"), names("KEY-50").slice(3)], [["Code Review", ""], ["started", "handed_over"]]);
  });
});

test("without a place for a pull request the ticket stays as it is, and the task does not start again", { skip: process.platform === "win32" }, async () => {
  writeFileSync(join(ws.docs, ".agentic-factory/config.json"), boardConfig({ pr_ready: undefined }));
  setTickets(mine("KEY-50", "Ready for Implementation"));
  assert.deepEqual(await rounds(5, () => HANDED_OVER), [CODE]);
  assert.deepEqual(await rounds(2, noRun), []);
  assert.deepEqual([shown("KEY-50"), names("KEY-50")], [["Implementing", ""], ["started", "handed_over"]]);
});

describe("the login of the ticket tool is over", { skip: process.platform === "win32" }, () => {
  test("nothing starts, no ticket is given up, and status and check name the reason", async () => {
    setTickets(mine("KEY-50", "Ready for Implementation"), mine("KEY-60", "Ready"));
    setTool({ login: false });
    await rounds(3, noRun);
    assert.match(stateText(state, true, new Date()), /nothing starts here\n(?: {2}warn .*\n {8}-> .*\n)? {2}FAIL {2}me: not logged in\n/);
    const { findings } = await checkWorkspace(ws.docs, env, new Date());
    assert.deepEqual(findings.filter(({ ok }) => !ok).map(({ what }) => what), ["me: not logged in"]);
    // Also when it ends after a check: then the last error names it.
    setTool({ login: true });
    setTickets();
    await rounds(4, noRun, (round) => {
      if (round === 1) changeTickets(tickets, (value) => Object.assign(value, { login: false, tickets: [mine("KEY-50", "Ready for Implementation"), mine("KEY-60", "Ready")] }));
    });
    assert.equal(state.last_error.text, "me: not logged in");
    assert.deepEqual([at("KEY-50"), at("KEY-60")].map(({ comments, history }) => [comments, history]), [[[], []], [[], []]]);
  });

  test("during a run: it ends as usual, and its result is at the ticket once the login works again", async () => {
    setTickets(mine("KEY-50", "Ready for Implementation"));
    let waited = 0;
    const begun = await rounds(10, () => { setTool({ login: false }); return HANDED_OVER; }, () => {
      if (readTickets(tickets).login || ++waited < 3) return;
      assert.deepEqual([shown("KEY-50"), names("KEY-50"), state.runs.map(({ ticket: name, ended }) => [name, ended])], [["Implementing", ""], ["started"], [["KEY-50", true]]]);
      assert.equal(state.last_error.text, "me: not logged in");
      setTool({ login: true });
    });
    assert.deepEqual([begun, waited, shown("KEY-50"), names("KEY-50")], [[CODE], 3, ["Code Review", ""], ["started", "handed_over"]]);
  });
});
