// The three commands for a config that is not in the Documentation Repo yet: example, check
// --config and try, with both examples and with a ticket tool that knows nothing of them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { takeLock } from "../core/bin/daemon/lock.ts";
import { PROBE, trialRoute, tryTicket } from "../core/bin/daemon/try-config.ts";
import { SESSION_VARIABLE } from "../core/bin/shared/session-variable.ts";
import { configTracker } from "../core/bin/tracker/config-tracker.ts";
import { DAEMON } from "./fixtures/daemon-workspace.mjs";
import { factoryConfig, installPrograms } from "./fixtures/factory-config.mjs";
import { changeGh, installFakeGh, issue, readGh } from "./fixtures/fake-gh.mjs";
import { changeTickets, eventsIn, installFakeTickets, readTickets, ticket, ticketConfig } from "./fixtures/fake-tickets.mjs";
import { ACCOUNT, changeTwg, installFakeTwg, readTwg } from "./fixtures/fake-twg.mjs";
import { setupTaskWorkspace } from "./fixtures/task-workspace.mjs";
import { installSystem } from "./fixtures/toolkit-versions.mjs";

const REPO = "acme/team-docs";
const posix = { skip: process.platform === "win32" };
const example = (name) => readFileSync(new URL(`../examples/config.${name}.json`, import.meta.url), "utf8");
const { runs: BOARD, steps: STEPS } = JSON.parse(example("jira")).factory.tracker;
const [FIRST, SECOND] = Object.values(STEPS).map(({ label }) => label);
const path = process.env.PATH;

let ws;
let bin;
let env;
let gh;
let tickets;
let draft;
/** In the Documentation Repo, which was not added to a factory. */
const agentic = (args, more = {}) => spawnSync(process.execPath, [DAEMON, ...args], { cwd: ws.docs, encoding: "utf8", env: { ...env, ...more } });
const tryIt = (ref = "#1", more) => agentic(["try", ref, "--config", draft], more);
const only = () => readGh(gh).issues[0];
const setIssue = (labels, more) => changeGh(gh, (value) => { value.issues = [issue(REPO, 1, labels, { assignees: [], ...more })]; });
const probes = () => only().comments.map(({ body }) => JSON.parse(/<!-- agentic-factory (.*) -->$/.exec(body)[1]).probe);
const failedIn = (text) => text.split("\n").filter((line) => line.startsWith("  FAIL"));
/** The changes of a run that worked. */
const changesIn = (text) => text.split("\n").filter((line) => line.startsWith("  ok") && line.includes(" → ")).map((line) => line.slice(8));

before(() => {
  ws = setupTaskWorkspace({ slug: "1-export", user: "Test User", files: {} });
  [bin, gh, tickets, draft] = ["bin", "gh.json", "tickets.json", "draft.json"].map((name) => join(ws.scratch, name));
  env = { ...ws.env, PATH: [bin, "/usr/bin", "/bin"].join(delimiter), XDG_STATE_HOME: join(ws.scratch, "state"), XDG_CONFIG_HOME: join(ws.scratch, "config") };
  process.env.PATH = env.PATH;
});
beforeEach(() => {
  rmSync(bin, { recursive: true, force: true });
  mkdirSync(bin);
  installPrograms(bin, { login: join(ws.scratch, "login.json") });
  installFakeGh(bin, { state: gh, remotes: ws.scratch, accounts: ["alice"] });
  installFakeTickets(bin, tickets);
  writeFileSync(draft, JSON.stringify(factoryConfig(REPO)));
});
after(() => {
  process.env.PATH = path;
  rmSync(ws.scratch, { recursive: true, force: true });
});

describe("example", () => {
  test("is the file of the toolkit; another name names those that are there", () => {
    for (const name of ["github", "jira"]) {
      const done = agentic(["example", name]);
      assert.deepEqual([done.status, done.stdout], [0, example(name)]);
    }
    const none = agentic(["example", "gitlab"]);
    assert.deepEqual([none.status, none.stdout, none.stderr], [2, "", "factory: no example gitlab; there are: github, jira\n"]);
  });
});

describe("check --config", posix, () => {
  const check = () => agentic(["check", "--config", draft]);

  test("names every point of the config, and nothing about this computer or the Documentation Repo", () => {
    const { status, stdout } = check();
    assert.equal(status, 0, stdout);
    for (const point of ["gh 2.87.0", "jq 1\\.", "alice may write to the ticket tool", "label factory:ready", "status closed"]) assert.match(stdout, new RegExp(`^ {2}ok {4}${point}`, "m"));
    assert.doesNotMatch(stdout, /claude|deny list|contract/i);
  });

  test("missing labels are named and not created", () => {
    changeGh(gh, (value) => { value.labels = value.labels.filter((name) => !["factory:ready", "step:plan"].includes(name)); });
    const { labels } = readGh(gh);
    const { status, stdout } = check();
    assert.equal(status, 1);
    assert.deepEqual(failedIn(stdout), ["factory:ready", "step:plan"].map((name) => `  FAIL  label ${name} is missing in the ticket tool`));
    const { calls, labels: now } = readGh(gh);
    assert.deepEqual(now, labels);
    assert.deepEqual(calls.filter(({ args }) => args.includes("--method") || args.includes("--input")), []);
  });

  test("a config that is not valid, a file that is not there, and a program that is missing", () => {
    const config = factoryConfig(REPO);
    config.factory.tracker.calls.assign.run[0] = "no-such-tracker";
    writeFileSync(draft, JSON.stringify(config));
    assert.deepEqual(failedIn(check().stdout), ["  FAIL  no-such-tracker, which the ticket calls of the config need, is not on the PATH of the factory"]);
    delete config.factory.tracker.runs.started;
    writeFileSync(draft, JSON.stringify(config));
    const invalid = check();
    assert.deepEqual([invalid.status, failedIn(invalid.stdout)], [1, ["  FAIL  factory.tracker.runs.started is missing"]]);
    rmSync(draft);
    assert.match(failedIn(check().stdout)[0], /cannot read .*draft\.json/);
  });

  test("--config belongs to check and try, and try needs it", () => {
    for (const [args, said] of [[["status", "--config", draft], /--config applies only to check and try/], [["try", "1"], /try requires --config/]]) {
      const done = agentic(args);
      assert.equal(done.status, 2);
      assert.match(done.stderr, said);
    }
  });
});

describe("the changes of a run", () => {
  const routeOf = (runs) => trialRoute(runs).map(({ event, kind }) => `${kind} ${event}`);
  const of = (kind, ...events) => events.map((event) => `${kind} ${event}`);
  /** Refused before the start, blocked during the run, and back after the quota. */
  const all = ["released", "blocked", "released", "started", "blocked", "released", "started", "released", "started"];

  test("every event of the example, and with two places both kinds of work go back", () => {
    const { runs } = JSON.parse(example("github")).factory.tracker;
    assert.deepEqual(routeOf(runs), [...of("documents", ...all, "documents_done"), ...of("implementation", "released", "started", "pr_ready", "merged")]);
    assert.deepEqual(routeOf(BOARD), [...of("documents", ...all, "documents_done"), ...of("implementation", ...all, "pr_ready", "merged")]);
  });

  test("an event without a target is left out", () => {
    const { documents_done, pr_ready, ...runs } = BOARD;
    assert.deepEqual(routeOf(runs), [...of("documents", ...all), ...of("implementation", ...all, "merged")]);
  });
});

describe("try with GitHub", posix, () => {
  test("the issue is assigned, has no label of the config, one comment with the probe, and is closed", () => {
    setIssue(["bug"]);
    const done = tryIt();
    assert.equal(done.status, 0, done.stdout + done.stderr);
    assert.doesNotMatch(done.stdout, /FAIL|warn/);
    const { labels, assignees, state, history } = only();
    assert.deepEqual([labels, assignees, state], [["bug"], ["alice"], "closed"]);
    assert.deepEqual(history.slice(0, 4), [["bug", "step:captured"], ["bug", "step:captured", "step:questions"], ["bug", "step:questions"], ["bug"]]);
    const [ready, running, blocked, review] = ["ready", "running", "blocked", "review"].map((name) => `open + factory:${name}`);
    const stops = ["open", ready, blocked, ready, running, blocked, ready, running, ready, running, review, ready, running, review, "closed"];
    assert.deepEqual(changesIn(done.stdout), stops.slice(1).map((to, index) => `${stops[index]} → ${to}`));
    assert.equal(probes().length, 1);
    assert.ok(probes()[0].startsWith(`${PROBE} `));
    assert.ok(only().comments[0].body.includes(`\n${probes()[0]}\n`), "also in the text");
  });

  test("a call that fails is named with its reason, the other calls are still tried, no label stays, and no run is played", () => {
    setIssue([]);
    changeGh(gh, (value) => { value.fail = { [`api POST repos/${REPO}/issues/1/assignees`]: "HTTP 422", [`api POST repos/${REPO}/issues/1/comments`]: "HTTP 403" }; });
    const done = tryIt("1");
    assert.equal(done.status, 1);
    assert.deepEqual(failedIn(done.stdout), ["  FAIL  not assigned to alice: assign #1 alice: HTTP 422", "  FAIL  not commented, and the data came back unchanged: comment #1: HTTP 403"]);
    assert.deepEqual([only().labels, only().history.length], [[], 4]);
  });

  test("an issue that is closed or has a label of the config, a session of the factory, and another account: nothing changes", () => {
    const refused = (done, said) => {
      assert.equal(done.status, 2, done.stdout);
      assert.match(done.stderr, said);
      assert.deepEqual([only().history, only().assignees, only().comments], [[], [], []]);
    };
    setIssue([], { state: "closed" });
    refused(tryIt(), /#1 is closed/);
    setIssue(["Step:Plan"]);
    refused(tryIt(), /#1 already has the label Step:Plan of the config/);
    setIssue(["factory:review"]);
    refused(tryIt(), /#1 already has the label factory:review of the config/);
    setIssue([]);
    changeGh(gh, (value) => { value.logins = { "token-of-alice": "bob" }; });
    refused(tryIt(), /logged in as bob, not as alice/);
    changeGh(gh, (value) => { value.logins = {}; });
    installSystem(bin, env.HOME); // now it is the real home folder
    refused(tryIt("1", { [SESSION_VARIABLE]: "key" }), /^factory: try is not allowed in a session of the factory/);
  });
});

describe("try with Jira", posix, () => {
  const state = () => join(ws.scratch, "twg.json");
  const now = () => readTwg(state()).tickets[0];
  const setTicket = (more = {}) => changeTwg(state(), (value) => { Object.assign(value, { tickets: [ticket("KEY-1", "Backlog", ["other"])], ...more }); });
  beforeEach(() => {
    installFakeTwg(bin, state());
    writeFileSync(draft, JSON.stringify(factoryConfig(REPO, "jira")));
  });

  test("the ticket goes every way, each one is named, and it ends at Done without a label of the config", () => {
    setTicket();
    const done = tryIt("KEY-1");
    assert.equal(done.status, 0, done.stdout + done.stderr);
    const documents = ["Ready", "Planning + factory-running"];
    const work = ["Ready for Implementation", "Implementing"];
    const stops = ["Backlog", "Ready", "Ready + factory-blocked", ...documents, "Planning + factory-blocked", ...documents, ...documents, "Planning", "Ready for Implementation", "Ready for Implementation + factory-blocked", ...work, "Implementing + factory-blocked", ...work, ...work, "Code Review", "Done"];
    assert.deepEqual(changesIn(done.stdout), stops.slice(1).map((to, index) => `${stops[index]} → ${to}`));
    assert.deepEqual([now().status, now().labels, now().assignees, now().comments.length], ["Done", ["other"], [ACCOUNT], 1]);
  });

  test("a change the workflow forbids ends the trial, with both ends, the message and where the ticket is", () => {
    setTicket({ allowed: { Planning: ["Ready for Implementation"] } });
    const done = tryIt("KEY-1");
    assert.equal(done.status, 1, done.stderr);
    assert.deepEqual(changesIn(done.stdout), ["Backlog → Ready", "Ready → Ready + factory-blocked", "Ready + factory-blocked → Ready", "Ready → Planning + factory-running", "Planning + factory-running → Planning + factory-blocked"]);
    assert.match(done.stdout, /^ {2}FAIL {2}Planning \+ factory-blocked → Ready: set_status KEY-1 Ready: [^]*"Ready\\" is not a valid transition[^]*\n {8}-> the ticket stays at Planning; move it to a place that runs does not name before the factory starts again, also when you try another ticket next; changes not tried after this one: 15\n$/m);
    assert.deepEqual([now().status, now().labels], ["Planning", ["other"]]);
  });

  test("while the factory runs for this workspace nothing is changed; stopped or for another one it does not matter", () => {
    setTicket();
    // KEY-2 does not exist: whoever asks the ticket tool for it was not refused.
    const notRefused = () => assert.match(tryIt("KEY-2").stderr, /"statusCode\\?": 404/);
    let release = takeLock(env);
    try {
      notRefused();
      release();
      assert.equal(agentic(["add", ws.docs]).status, 0);
      notRefused();
      release = takeLock(env);
      const { calls } = readTwg(state());
      const done = tryIt("KEY-1");
      assert.deepEqual([done.status, done.stdout], [2, ""]);
      assert.match(done.stderr, /^factory: the factory runs for .* and would start KEY-1; .*systemctl --user stop agentic-factory\n$/);
      assert.deepEqual(readTwg(state()).calls, calls);
    } finally {
      release();
      rmSync(env.XDG_CONFIG_HOME, { recursive: true, force: true });
    }
  });
});

describe("try with another ticket tool", posix, () => {
  /** Returns the points that failed. */
  async function trial(state = {}, item = ticket("KEY-1", "To Do"), steps = STEPS) {
    changeTickets(tickets, (value) => { Object.assign(value, { tickets: [item], calls: [], silent: [], failAt: undefined }, state); });
    const config = ticketConfig({ runs: BOARD, steps });
    const tracker = configTracker(config, { cwd: ws.scratch, place: { host: "laptop", folder: "~/team" }, token: async () => null });
    const findings = await tryTicket(tracker, config, "KEY-1");
    return Object.assign(findings.filter(({ ok }) => !ok).map(({ what }) => what), { findings });
  }
  const now = () => readTickets(tickets).tickets[0];
  const lines = () => readTickets(tickets).calls.map(({ args }) => args.join(" "));

  test("in plain text", async () => {
    assert.deepEqual([...await trial()], []);
    assert.deepEqual([now().status, now().labels, now().assignees], ["Done", [], ["alice"]]);
    assert.ok(eventsIn(now())[0].probe.startsWith(PROBE));
  });

  test("a call for a step that is cut off once, wherever it is, leaves no label and the status", async () => {
    await trial();
    const written = lines();
    for (const line of [`label KEY-1 ${SECOND}`, `unlabel KEY-1 ${FIRST}`]) {
      const failed = await trial({ failAt: written.indexOf(line) + 1 });
      assert.equal(failed.length, 1, line);
      assert.match(failed[0], /^not at the step questions .*HTTP 503$/);
      assert.deepEqual([now().labels, now().status], [[], "To Do"], line);
    }
  });

  test("a call that ends with 0 and changes nothing is found, each one", async () => {
    assert.match((await trial({ silent: ["assign"] }))[0], /^not assigned to alice: .*nothing was changed$/);
    const kept = await trial({ silent: ["unlabel"] });
    assert.deepEqual([...kept], [
      `not at the step questions with only the label ${SECOND}: KEY-1 has the label ${FIRST}, ${SECOND} instead of ${SECOND}`,
      `not without a label of a step again: KEY-1 has the label ${FIRST}, ${SECOND}`,
    ]);
    assert.equal(kept.findings.find(({ what }) => what.startsWith("not without")).fix, "remove the labels of the config from KEY-1 by hand");
    // Without a label of a step only the changes of a run can show it.
    const [run] = await trial({ silent: ["unlabel"] }, undefined, {});
    assert.equal(run, "Ready + factory-blocked → Ready: KEY-1 has the label factory-blocked");
    // The comment of an earlier trial does not count.
    await trial();
    const { comments } = now();
    assert.match((await trial({ silent: ["comment"] }, ticket("KEY-1", "To Do", [], { comments })))[0], /the call comments does not find the comment/);
  });

  test("a ticket whose status releases it is refused; what cannot be tried is said", async () => {
    await assert.rejects(trial({}, ticket("KEY-1", "Ready")), /KEY-1 already has the status for released/);
    assert.deepEqual([now().assignees, now().history], [[], []]);
    const { findings } = await trial({}, ticket("KEY-1", "To Do", [], { assignees: ["alice"] }), {});
    assert.deepEqual(findings.slice(0, 2).map(({ ok, what }) => [ok, what]), [
      [true, "assigned to alice, as before the trial"], [true, "the label of a step is not tried: no step of the config has one"],
    ]);
    assert.ok(findings[0].fix);
  });
});
