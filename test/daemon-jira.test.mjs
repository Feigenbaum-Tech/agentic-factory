// The loop with examples/config.jira.json and a stand-in for twg: from the column for released
// tickets to the merge, and to the documents. Pull requests stay on GitHub, with a stand-in for gh.
// Real Git and sessions of a stand-in for claude; a minute passes at once.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, test } from "node:test";

import { runTask } from "../core/bin/factory/run-task.ts";
import { PLAN_NAME, documentSession } from "./fixtures/daemon-workspace.mjs";
import { readGh } from "./fixtures/fake-gh.mjs";
import { ticket } from "./fixtures/fake-tickets.mjs";
import { ACCOUNT, changeTwg, installFakeTwg, readTwg } from "./fixtures/fake-twg.mjs";
import { parallelTasks } from "./fixtures/parallel-tasks.mjs";
import { git } from "./fixtures/workspace-repos.mjs";

const tasks = parallelTasks({ system: "jira", numbers: [111, 112] });
const { at, loop, slugOf } = tasks;
const SLUG = slugOf(111);
const DOCUMENTS = { questions: "02-research-questions-export.md", research: "03-research-export.md", design: "04-design-discussion-export.md" };

const mine = (number, status, more = {}) => ticket(`KEY-${number}`, status, [], { assignees: [ACCOUNT], ...more });
const setTickets = (...tickets) => changeTwg(at("twg.json"), (value) => { value.tickets = tickets; });
const ticketAt = (number) => readTwg(at("twg.json")).tickets.find(({ key }) => key === `KEY-${number}`);
const shown = (number) => [ticketAt(number).status, ticketAt(number).labels.join()];
const events = (number) => ticketAt(number).comments.map(({ text }) => JSON.parse(/\n```\nagentic-factory (.*)\n```$/.exec(text)[1]));
/** Where the ticket has been, without its steps; each place once. */
const places = (number) => ticketAt(number).history.map(({ status, labels }) => [status, ...labels.filter((label) => !label.startsWith("step-"))].join(" + ")).filter((place, index, all) => place !== all[index - 1]);
const noRun = () => assert.fail("nothing starts");

beforeEach(() => installFakeTwg(at("bin"), at("twg.json")));

describe("tickets in Jira", { skip: process.platform === "win32" }, () => {
  test("released for the implementation: to the pull request with a green CI, and after the merge to Done", async () => {
    tasks.play({ 111: tasks.finished(111) });
    setTickets(mine(111, "Ready for Implementation"));
    let merged = false;
    const report = await loop(() => ["Done", "factory-blocked"].some((name) => shown(111).includes(name)), runTask, {
      onMinute() {
        if (merged || ticketAt(111).status !== "Code Review") return;
        assert.deepEqual(shown(111), ["Code Review", "step-pr"]);
        merged = true;
        tasks.merge(111, "product-a");
      },
    });
    assert.deepEqual(places(111), ["Implementing", "Code Review", "Done"], report);
    const [pull] = readGh(tasks.computer.ghState).pulls;
    assert.deepEqual([pull.repo, pull.isDraft], ["acme/product-a", false], "ready once the CI is green");
    assert.match(pull.body, /\n\nRefs KEY-111\nPlan: [0-9a-f]{40}$/);
    const [started, handedOver, closed] = events(111);
    assert.deepEqual([started.event, started.slug, started.plan], ["started", SLUG, PLAN_NAME]);
    const result = { repository: "product-a", number: 1, url: pull.url };
    assert.deepEqual(handedOver, { v: 1, event: "handed_over", slug: SLUG, pulls: [{ ...result, state: "open" }], open_phases: [] });
    assert.deepEqual(closed, { v: 1, event: "closed", slug: SLUG, pulls: [{ ...result, state: "merged" }], merged_at: "2026-12-28T10:00:00.000Z" });
    assert.equal(events(111).length, 3);
  });

  test("released for the documents: one comment for each document, and then it waits in Planning without the label of a run", async () => {
    const { ws } = tasks;
    const folder = join(ws.docs, "tasks", SLUG);
    writeFileSync(join(folder, "status.json"), readFileSync(join(folder, "status.json"), "utf8").replaceAll('"state": "plan"', '"state": "captured"'));
    rmSync(join(folder, PLAN_NAME));
    git(ws.docs, ["commit", "-qam", "captured"], ws.env);
    tasks.play({ 111: Object.fromEntries(Object.entries(DOCUMENTS).map(([state, name]) => [state, documentSession(ws, SLUG, state, name, `What ${state} says.`)])) });
    setTickets(mine(111, "Ready"));
    const report = await loop(() => events(111).some(({ event }) => ["handed_over", "blocked"].includes(event)) && !shown(111)[1].includes("factory-running"), runTask);
    // The label comes before the status, and goes after it.
    assert.deepEqual(places(111), ["Ready + factory-running", "Planning + factory-running", "Planning"], report);
    assert.deepEqual(shown(111), ["Planning", "step-design"]);
    assert.deepEqual(events(111).map(({ event, state, document, documents }) => [event, state ?? null, document?.name ?? documents?.map(({ name }) => name) ?? null]), [
      ["started", null, null], ["step", "questions", DOCUMENTS.questions], ["step", "research", DOCUMENTS.research], ["handed_over", null, Object.values(DOCUMENTS)],
    ]);
    for (const [index, state] of [[1, "questions"], [2, "research"], [3, "design"]]) assert.match(ticketAt(111).comments[index].text, new RegExp(`\n\nWhat ${state} says\\.\n\n`));
  });

  test("assigned to nobody or to somebody else: nothing starts, and status names both", async () => {
    setTickets(mine(111, "Ready for Implementation", { assignees: [] }), mine(112, "Ready for Implementation", { assignees: ["bob@example.com"] }));
    let waiting = [];
    let rounds = 0;
    await loop(() => ++rounds > 3, noRun, { onMinute(state) { waiting = state.waiting.map(({ ticket: name, reason }) => [name, reason]); } });
    assert.deepEqual(waiting.toSorted(), [
      ["KEY-111", `is released, but assigned to nobody; assign it to ${ACCOUNT}`], ["KEY-112", `is assigned to bob@example.com, not to ${ACCOUNT}`],
    ]);
    assert.deepEqual([111, 112].map((number) => [ticketAt(number).comments, ticketAt(number).history]), [[[], []], [[], []]]);
  });

  test("an open predecessor holds the implementation up, a finished one does not", async () => {
    setTickets(mine(111, "Ready for Implementation", { blockedBy: ["KEY-40"] }), mine(112, "Ready for Implementation", { blockedBy: ["KEY-41"] }), ticket("KEY-40", "Planning"), ticket("KEY-41", "Done"));
    const begun = [];
    let waiting;
    let minutes = 0;
    await loop(() => events(111).length === 2 && events(112).length === 2, async (_folder, slug) => {
      begun.push(slug);
      return { outcome: "handed_over", pulls: [], openForHuman: [] };
    }, { onMinute(state) {
      minutes += 1;
      if (minutes !== 4) return;
      assert.deepEqual(begun, [slugOf(112)]);
      waiting = state.waiting.map(({ ticket: name, reason }) => [name, reason]);
      changeTwg(at("twg.json"), ({ tickets }) => { tickets.find(({ key }) => key === "KEY-40").status = "Done"; });
    } });
    assert.deepEqual(waiting, [["KEY-111", "waits for KEY-40 (Ticket KEY-40) to be closed"]]);
    assert.deepEqual(begun, [slugOf(112), SLUG]);
  });
});
