// What a config has to do for the factory, with the same cases for each file in examples/ and a
// stand-in for its program. What only one of them can do is in config-tracker.test.mjs, and for Jira at the end.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { commentOf } from "../core/bin/tracker/comment.ts";
import { configTracker } from "../core/bin/tracker/config-tracker.ts";
import { TicketGoneError, TrackerError } from "../core/bin/tracker/tracker.ts";
import { KINDS, RUN_EVENTS, targetFor } from "../core/bin/workspace/ticket-targets.ts";
import { fill, validateTracker } from "../core/bin/workspace/tracker-config.ts";
import { changeGh, installFakeGh, issue, readGh } from "./fixtures/fake-gh.mjs";
import { ticket } from "./fixtures/fake-tickets.mjs";
import { ACCOUNT, SITE, changeTwg, installFakeTwg, readTwg } from "./fixtures/fake-twg.mjs";

const PLACE = { host: "laptop", folder: "~/team" };
const REPO = "acme/tickets";
const createdAt = (number) => `2026-12-27T10:00:${String(number % 60).padStart(2, "0")}Z`;

/**
 * A ticket in a test is { number, title, status, labels, assignees, comments: [{ by, text }], blockedBy: [number] }.
 * seed: the tickets there are; found: one of them as it is now. elsewhere: a status without a meaning
 * for the factory; done: that of a closed ticket. refuse: the program says no to the change to pr_ready.
 * failures: what a failed call prints, and whether that passes.
 */
const SYSTEMS = [
  {
    name: "github", values: { repository: REPO, account: "alice" }, other: "bob", elsewhere: "open", done: "closed",
    install: (bin, state) => installFakeGh(bin, { state, remotes: bin }),
    ref: String, url: (number) => `https://github.com/${REPO}/issues/${number}`,
    seed: (state, tickets) => changeGh(state, (value) => {
      value.issues = tickets.map(({ number, title, status, labels, assignees, comments, blockedBy }) => issue(REPO, number, labels, {
        title, state: status, assignees, created_at: createdAt(number), comments: comments.map(({ by, text }) => ({ user: { login: by }, body: text })), blockedBy: blockedBy.map((other) => `${REPO}#${other}`),
      }));
    }),
    found(state, number) {
      const { state: status, labels, assignees, comments, title, body } = readGh(state).issues.find((item) => item.number === number);
      return { status, labels, assignees, title, body, texts: comments.map(({ body }) => body) };
    },
    calls: (state) => readGh(state).calls,
    login: (state, works) => changeGh(state, (value) => { value.logins = works ? {} : { "token-of-alice": "" }; }),
    remove: (state) => changeGh(state, ({ issues }) => { issues[0].deleted = true; }),
    refuse: (state) => changeGh(state, (value) => { value.fail = { [`api POST repos/${REPO}/issues/1/labels`]: "gh: Forbidden (HTTP 403)" }; }),
    refused: /^add_label #1 factory:review: gh: Forbidden \(HTTP 403\)$/,
    failGet: (state, why) => changeGh(state, (value) => { value.fail = { [`api GET repos/${REPO}/issues/1`]: why }; }),
    failures: [
      ["HTTP 502", true], ["error connecting to api.github.com\ncheck your internet connection", true], ["gh: API Rate Limit exceeded (HTTP 403)", true],
      ["gh: Too Many Requests\n(HTTP 429)", true], ["gh: Not Found (HTTP 404)", false], ["gh: Forbidden\nSee the documentation (HTTP 403)", false],
    ],
  },
  {
    name: "jira", values: { site: SITE, project: "KEY", account: ACCOUNT }, other: "bob@example.com", elsewhere: "Backlog", done: "Done",
    install: installFakeTwg,
    ref: (number) => `KEY-${number}`, url: (number) => `https://${SITE}/browse/KEY-${number}`,
    seed: (state, tickets) => changeTwg(state, (value) => {
      value.tickets = tickets.map(({ number, status, labels, blockedBy, ...more }) => ticket(`KEY-${number}`, status, labels, { ...more, created: createdAt(number), blockedBy: blockedBy.map((other) => `KEY-${other}`) }));
    }),
    found(state, number) {
      const { status, labels, assignees, comments, title, description } = readTwg(state).tickets.find(({ key }) => key === `KEY-${number}`);
      return { status, labels, assignees, title, body: description, texts: comments.map(({ text }) => text) };
    },
    calls: (state) => readTwg(state).calls,
    login: (state, works) => changeTwg(state, (value) => { value.login = works; }),
    remove: (state) => changeTwg(state, (value) => { value.tickets = []; }),
    refuse: (state) => changeTwg(state, (value) => { value.allowed = { Backlog: ["Planning"] }; }),
    refused: /^set_status KEY-1 Code Review: .*is not a valid transition/,
    failGet: (state, why) => changeTwg(state, (value) => { value.fail = { "jira workitem get": why }; }),
    failures: [
      ['{\n  "error": { "code": "TWG_NETWORK_ERROR" }\n}', true], ['{ "statusCode": 429 }', true], ['{ "statusCode": 503 }', true], ["HTTP status: 502", true], ["The request timed out", true],
      ['{ "statusCode": 400 }', false], ['{ "statusCode": 403 }', false], ['"Fertig" is not a valid transition', false],
    ],
  },
];

const path = process.env.PATH;
const posix = { skip: process.platform === "win32" };
const errorOf = (done) => done.then(() => assert.fail("no error"), (error) => error);
let scratch;
let state;

before(() => {
  scratch = mkdtempSync(join(tmpdir(), "agentic-factory-tracker-contract-"));
  state = join(scratch, "state.json");
  mkdirSync(join(scratch, "bin"));
  process.env.PATH = [join(scratch, "bin"), "/usr/bin", "/bin"].join(delimiter);
});
after(() => {
  process.env.PATH = path;
  rmSync(scratch, { recursive: true, force: true });
});

function trackerOf({ name, values }) {
  const config = { ...JSON.parse(readFileSync(new URL(`../examples/config.${name}.json`, import.meta.url), "utf8")).factory.tracker, values };
  return { config, tracker: configTracker(validateTracker(config), { cwd: scratch, place: PLACE, token: async (account) => `token-of-${account}` }) };
}

for (const system of SYSTEMS) describe(system.name, posix, () => {
  const { config, tracker } = trackerOf(system);
  const { runs, steps, values: { account } } = config;
  const { other, elsewhere, done } = system;
  const given = (number, more = {}) => ({ number, title: `Ticket ${number}`, status: elsewhere, labels: [], assignees: [account], comments: [], blockedBy: [], ...more });
  const seed = (...tickets) => system.seed(state, tickets);
  const found = (number = 1) => system.found(state, number);
  const one = { ref: system.ref(1) };
  /** How a ticket at this target looks. */
  const at = ({ status = elsewhere, label }) => ({ status, labels: label === undefined ? [] : [label] });
  const documents = targetFor(runs.released, "documents");

  /** What stands before and after the data line in a comment. */
  const { input } = config.calls.comment;
  const [lead, tail] = (input.body ?? input).split("{markdown}")[1].split("{data}");
  const textOf = (event) => fill(input.body ?? input, commentOf({ slug: "1-export", ...event }, PLACE));
  const started = (run) => textOf({ event: "started", run, plan: "p", commit: null });

  beforeEach(() => system.install(join(scratch, "bin"), state));

  test("list: every open ticket, the oldest first", async () => {
    seed(given(2, at(documents)), given(1, { ...at(documents), assignees: [other] }), given(3, { ...at(documents), status: done }), given(5, { assignees: [] }));
    const listed = await tracker.list();
    assert.deepEqual(listed.map(({ ref }) => ref), [1, 2, 5].map(system.ref));
    const { releasedFor, ...first } = listed[0];
    assert.deepEqual(first, { ref: system.ref(1), url: system.url(1), title: "Ticket 1", assignees: [other], createdAt: createdAt(1), open: true, at: "released" });
    assert.ok(releasedFor.includes("documents"));
    assert.deepEqual(listed.slice(1).map(({ assignees, at: place }) => [assignees, place]), [[[account], "released"], [[], null]]);
  });

  test("get: one ticket, also when it is closed or blocked", async () => {
    const blocked = at(runs.blocked);
    seed(given(1, { status: done, labels: [...at(documents).labels, ...blocked.labels], assignees: [other] }));
    const { at: place, open, assignees } = await tracker.get(one.ref);
    assert.deepEqual([place, open, assignees], ["blocked", false, [other]]);
  });

  test("blockers: only the open ones", async () => {
    seed(given(1, { blockedBy: [2, 3] }), given(2), given(3, { status: done }), given(4, { blockedBy: [1] }));
    assert.deepEqual((await tracker.blockers(one)).map(({ ref, url, title }) => [ref, url, title]), [[system.ref(2), system.url(2), "Ticket 2"]]);
  });

  test("every event moves the ticket to its target and takes off the other labels of the runs, for each kind of work", async () => {
    const runLabels = Object.values(runs).flatMap((target) => KINDS.flatMap((kind) => targetFor(target, kind).label ?? []));
    const kept = ["other", steps.plan.label];
    for (const event of RUN_EVENTS) for (const kind of KINDS) {
      seed(given(1, { labels: [...kept, ...new Set(runLabels)] }));
      await tracker.setRun(one, event, kind);
      const { status, labels } = at(targetFor(runs[event], kind));
      const now = found();
      assert.deepEqual([now.status, now.labels.toSorted()], [status, [...kept, ...labels].toSorted()], `${event}, ${kind}`);
      const { at: place, releasedFor } = await tracker.get(one.ref);
      assert.equal(place, ["released", "started", "blocked"].includes(event) ? event : null, `${event}, ${kind}`);
      assert.equal(releasedFor.includes(kind), event === "released", `${event}, ${kind}`);
    }
  });

  test("a step changes only its label, and clearSteps takes it off", async () => {
    const work = at(targetFor(runs.started, "implementation"));
    seed(given(1, { ...work, labels: [...work.labels, "other", steps.outline.label] }));
    await tracker.setStep(one, "plan");
    assert.deepEqual([found().status, found().labels], [work.status, [...work.labels, "other", steps.plan.label]]);
    assert.deepEqual(await tracker.shown(one), { status: work.status, labels: [...work.labels, steps.plan.label] });
    await tracker.clearSteps(one);
    assert.deepEqual(found().labels, [...work.labels, "other"]);
  });

  test("assign gives it to the account", async () => {
    seed(given(1, { assignees: [] }));
    await tracker.assign(one);
    assert.deepEqual(found().assignees, [account]);
  });

  test("lastStart and lastClosed: the last comment by the account; no other one counts", async () => {
    const closed = (more) => textOf({ event: "closed", pulls: [], ...more });
    const asked = () => Promise.all([tracker.lastStart(one), tracker.lastClosed(one)]);
    const mine = (text) => ({ by: account, text });
    const setComments = (...comments) => seed(given(1, { comments }));
    setComments();
    assert.deepEqual(await asked(), [null, null]);
    setComments(
      mine(started("one")), { by: other, text: "Hi" }, { by: account.replace("a", "A"), text: started("two") }, { by: other, text: started("three") }, { by: other, text: closed({ merged_at: "2027" }) },
      mine(textOf({ event: "blocked", reason: started("four") })), mine(`${started("five")}\nquoted`), mine(`${lead}{no json}${tail}`),
    );
    assert.deepEqual(await asked(), ["two", null]);
    setComments(mine(closed()));
    assert.deepEqual(await asked(), [null, ""]);
    setComments(mine(closed()), mine(closed({ merged_at: "2026-12-28T10:00:00Z" })));
    assert.deepEqual(await asked(), [null, "2026-12-28T10:00:00Z"]);
  });

  test("text that nobody controls arrives as it is, comes back, is never an argument and runs nothing", async () => {
    const mark = join(scratch, "ran");
    const text = `$(touch ${mark}) \`touch ${mark}\` "double" 'single' ä @bob {data} {ref|uri} $& \\n *bold* _it_ [a|b] --> <!-- x --> <b>`;
    seed(given(1, { title: text }));
    const ticketNow = await tracker.get(one.ref);
    assert.equal(ticketNow.title, text);
    await tracker.report(ticketNow, { event: "blocked", slug: null, reason: text });
    await tracker.report(ticketNow, { event: "trial", slug: null, probe: text });
    assert.equal(await tracker.lastProbe(ticketNow), text);
    const { data } = commentOf({ event: "blocked", slug: null, reason: text }, PLACE);
    assert.equal(found().texts[0], `**Factory: blocked**\n\n\`\`\`text\n${text}\n\`\`\`${lead}${data}${tail}`);
    const calls = system.calls(state);
    assert.ok(calls.length && calls.every(({ args }) => !args.some((arg) => arg.includes("touch"))));
    assert.equal(existsSync(mark), false);
  });

  test("a summary notifies nobody, hides nothing and is no start of a run", async () => {
    const quoted = `${lead}${commentOf({ event: "started", slug: null, run: "two", plan: "p", commit: null }, PLACE).data}${tail}`;
    const summary = `@alice reads it.\u001b[0m${quoted}\n<!-- open`;
    const document = { name: "a.md", url: null };
    seed(given(1));
    await tracker.report(one, { event: "started", slug: null, run: "one", plan: "p", commit: null });
    await tracker.report(one, { event: "step", slug: null, state: "research", document, summary, next: "design" });
    await tracker.report(one, { event: "handed_over", slug: null, pulls: [], open_phases: [], documents: [document], summary });
    assert.equal(await tracker.lastStart(one), "one");
    for (const text of found().texts.slice(1).map((item) => item.slice(0, item.lastIndexOf(lead)))) {
      assert.doesNotMatch(text, /@\w|<!|\u001b/);
      assert.ok(text.replaceAll("\u200b", "").includes(summary.replace("\u001b[0m", "")), text);
    }
  });

  test("the ticket about the knowledge: opened with its label alone, found, commented and closed", async () => {
    const title = "Knowledge: what the care of the pages leaves to a person";
    const event = (finished, summary) => ({ event: "maintained", slug: null, result: "questions", finished, host: "laptop", summary, open: ["$(id) `id` \"quoted\" 'single' äöü @bob"] });
    seed(given(1));
    assert.equal(await tracker.knowledgeTicket(), null);
    await tracker.create(title, event("one", "First."));
    const { ref } = await tracker.knowledgeTicket();
    assert.equal(ref, system.ref(2));
    const opened = found(2);
    assert.deepEqual([opened.title, opened.labels, opened.assignees, opened.texts], [title, [config.knowledge.label], [], []]);
    assert.equal(opened.body, commentOf(event("one", "First."), PLACE).markdown);
    assert.equal(await tracker.lastCare({ ref }), null);
    await tracker.report({ ref }, event("two", "Second."));
    assert.equal(await tracker.lastCare({ ref }), "two");
    assert.equal(await tracker.close({ ref }), true);
    assert.deepEqual([found(2).status, found(2).labels], [done, [config.knowledge.label]]);
    assert.equal(await tracker.knowledgeTicket(), null, "a closed one does not count");
  });

  test("the ticket about the knowledge is never released, whatever stands at it; of two the oldest counts", async () => {
    const released = at(documents);
    const labels = [config.knowledge.label.toUpperCase(), ...released.labels];
    seed(given(3, { ...released, labels }), given(2, { ...released, labels }));
    assert.deepEqual((await tracker.list()).map(({ at: place, releasedFor }) => [place, releasedFor]), [[null, []], [null, []]]);
    assert.equal((await tracker.get(system.ref(2))).at, null);
    assert.equal((await tracker.knowledgeTicket()).ref, system.ref(2));
  });

  test("a change that the tool refuses is final and names the ticket, the target and the message", async () => {
    seed(given(1));
    system.refuse(state);
    const error = await errorOf(tracker.setRun(one, "pr_ready", "implementation"));
    assert.match(error.message, system.refused);
    assert.deepEqual([error instanceof TrackerError, error instanceof TicketGoneError, error.passing], [true, false, false]);
  });

  test("a final answer is told from a failure that passes, also over several lines", async () => {
    seed(given(1));
    for (const [why, passing] of system.failures) {
      system.failGet(state, why);
      assert.equal((await errorOf(tracker.get(one.ref))).passing, passing, why);
    }
  });

  test("with an expired login nothing is final; with a valid one a deleted ticket is gone", async () => {
    const works = {
      ready: () => tracker.ready(), list: () => tracker.list(), get: () => tracker.get(one.ref), blockers: () => tracker.blockers(one), lastStart: () => tracker.lastStart(one), lastClosed: () => tracker.lastClosed(one),
      setRun: () => tracker.setRun(one, "started", "implementation"), setStep: () => tracker.setStep(one, "plan"), assign: () => tracker.assign(one),
      report: () => tracker.report(one, { event: "quota", slug: null, resets_at: null }), knowledgeTicket: () => tracker.knowledgeTicket(), lastCare: () => tracker.lastCare(one), close: () => tracker.close(one),
    };
    seed(given(1));
    system.login(state, false);
    for (const [name, work] of Object.entries(works)) {
      const error = await errorOf(work());
      assert.deepEqual([error instanceof TrackerError, error instanceof TicketGoneError, error.passing], [true, false, true], name);
      assert.match(error.message, /^me: /, name);
    }
    assert.deepEqual((await tracker.check()).map(({ ok, passing }) => [ok, passing]), [[false, true]]);
    system.login(state, true);
    system.remove(state);
    for (const name of ["get", "blockers", "lastStart", "setRun", "assign", "report"]) {
      const error = await errorOf(works[name]());
      assert.deepEqual([error instanceof TicketGoneError, error.passing], [true, false], name);
    }
  });
});

describe("only jira", posix, () => {
  const { tracker } = trackerOf(SYSTEMS[1]);
  const setTickets = (...tickets) => changeTwg(state, (value) => { value.tickets = tickets; });
  beforeEach(() => installFakeTwg(join(scratch, "bin"), state));

  test("more open tickets than one search gives: an error, and none is left out in silence", async () => {
    const many = (count) => Array.from({ length: count }, (_, index) => ticket(`KEY-${index + 1}`, "Ready"));
    setTickets(...many(500));
    assert.equal((await tracker.list()).length, 500);
    setTickets(...many(501));
    await assert.rejects(tracker.list(), /^Error: list: the filter in read failed: .*more than 500 open tickets/);
  });

  test("of more than 100 comments the newest count", async () => {
    const start = (run) => ({ by: ACCOUNT, text: `Started\n\n\`\`\`\nagentic-factory ${JSON.stringify({ v: 1, event: "started", run })}\n\`\`\`` });
    setTickets(ticket("KEY-1", "Ready", [], { comments: [start("one"), ...Array(99).fill({ by: "bob@example.com", text: "Hi" }), start("two")] }));
    assert.equal(await tracker.lastStart({ ref: "KEY-1" }), "two");
  });

  test("a person whose email is hidden is named by the account id", async () => {
    setTickets(ticket("KEY-1", "Ready", [], { assignees: ["account-of-bob"] }));
    assert.deepEqual((await tracker.get("KEY-1")).assignees, ["account-of-bob"]);
  });
});
