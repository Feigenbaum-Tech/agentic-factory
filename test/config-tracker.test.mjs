// Tickets through the calls of the config: the example for GitHub with a stand-in for gh, and a
// ticket tool that knows nothing of GitHub, where a ticket has a status and labels.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { runProgram } from "../core/bin/shared/program.ts";
import { commentOf } from "../core/bin/tracker/comment.ts";
import { configTracker } from "../core/bin/tracker/config-tracker.ts";
import { TicketGoneError, TrackerError, nameOf } from "../core/bin/tracker/tracker.ts";
import { validateTracker } from "../core/bin/workspace/tracker-config.ts";
import { changeGh, installFakeGh, issue, readGh } from "./fixtures/fake-gh.mjs";
import { changeTickets, installFakeTickets, readTickets, ticket, ticketConfig } from "./fixtures/fake-tickets.mjs";

const REPO = "acme/tickets";
const PLACE = { host: "laptop", folder: "~/team" };
const example = (name) => JSON.parse(readFileSync(new URL(`../examples/config.${name}.json`, import.meta.url), "utf8")).factory.tracker;
const GITHUB = { ...example("github"), values: { repository: REPO, account: "alice" } };
const { runs: BOARD, steps: BOARD_STEPS } = example("jira");
const path = process.env.PATH;
let scratch;
let gh;
let tickets;

const open = (config, more) => configTracker(validateTracker(config), { cwd: scratch, place: PLACE, token: async (account) => `token-of-${account}`, ...more });
const github = (more) => open(GITHUB, more);
/** A board with two columns for ready, where blocked is a label beside the status. */
const board = (more = {}) => open(ticketConfig({ runs: BOARD, steps: BOARD_STEPS, ...more }));

const named = (...states) => states.map((name) => `factory:${name}`);
const setIssues = (...issues) => changeGh(gh, (value) => { value.issues = issues; });
const only = () => readGh(gh).issues[0];
const failing = (call, why = "HTTP 502") => changeGh(gh, (value) => { value.fail = call ? { [call]: why } : {}; });
const ISSUE = `repos/${REPO}/issues/1`;
const setTickets = (...items) => changeTickets(tickets, (value) => { Object.assign(value, { tickets: items, calls: [] }); });
const setTool = (more) => changeTickets(tickets, (value) => { Object.assign(value, more); });
const onBoard = () => readTickets(tickets).tickets[0];
const calls = () => readTickets(tickets).calls.map(({ args }) => args.join(" "));
const errorOf = (done) => done.then(() => assert.fail("no error"), (error) => error);

before(() => {
  scratch = mkdtempSync(join(tmpdir(), "agentic-toolkit-config-tracker-"));
  [gh, tickets] = ["gh.json", "tickets.json"].map((name) => join(scratch, name));
  mkdirSync(join(scratch, "bin"));
  process.env.PATH = [join(scratch, "bin"), "/usr/bin", "/bin"].join(delimiter);
});
beforeEach(() => {
  installFakeGh(join(scratch, "bin"), { state: gh, remotes: scratch });
  installFakeTickets(join(scratch, "bin"), tickets);
});
after(() => {
  process.env.PATH = path;
  rmSync(scratch, { recursive: true, force: true });
});

const posix = { skip: process.platform === "win32" };

describe("the input of a program", posix, () => {
  const run = (script, input) => runProgram("sh", ["-c", script], { env: process.env, input });

  test("arrives whole, and a program that does not read it is judged by its exit code", async () => {
    const long = "ä\n".repeat(200_000);
    assert.equal((await run("wc -c", long)).stdout.trim(), String(Buffer.byteLength(long)));
    assert.equal((await run("exit 0", long)).status, 0);
    assert.equal((await run("exit 3", long)).status, 3);
  });
});

describe("reading issues of GitHub", posix, () => {
  test("every open issue of every page, the oldest first; pull requests are none", async () => {
    setIssues(
      issue(REPO, 2, named("ready")), issue(REPO, 1, ["bug", ...named("ready")]), issue(REPO, 3, named("ready"), { state: "closed" }),
      issue(REPO, 4, named("ready"), { pull_request: {} }), issue(REPO, 5, []), issue("acme/app", 6, named("ready")),
    );
    const found = await github().list();
    assert.deepEqual(found.map(({ ref }) => ref), ["1", "2", "5"]);
    assert.deepEqual(found[0], {
      ref: "1", url: `https://github.com/${REPO}/issues/1`, title: "Issue 1", assignees: ["alice"], createdAt: "2026-12-27T10:00:01Z",
      open: true, at: "released", releasedFor: ["documents", "implementation"],
    });
    assert.deepEqual(found.map(nameOf), ["#1", "#2", "#5"]);
    assert.ok(readGh(gh).calls.every(({ token }) => token === "token-of-alice"));
  });

  test("one issue: where it stands, also when it is closed or blocked", async () => {
    setIssues(issue(REPO, 1, named("ready", "blocked"), { state: "closed", assignees: ["bob"] }));
    const { at, open: isOpen, releasedFor, assignees } = await github().get("1");
    assert.deepEqual([at, isOpen, releasedFor, assignees], ["blocked", false, ["documents", "implementation"], ["bob"]]);
  });

  test("blockers: only the open ones, also from another repository", async () => {
    setIssues(issue(REPO, 1, named("ready"), { blockedBy: [`${REPO}#2`, `${REPO}#3`, "acme/app#7"] }), issue(REPO, 2, []), issue(REPO, 3, [], { state: "closed" }), issue("acme/app", 7, []));
    assert.deepEqual((await github().blockers({ ref: "1" })).map(({ url }) => url), [`https://github.com/${REPO}/issues/2`, "https://github.com/acme/app/issues/7"]);
  });

  test("lastStart and lastClosed: the last comment by the account; no other one counts", async () => {
    const body = (event) => {
      const { markdown, data } = commentOf({ slug: "1-export", ...event }, PLACE);
      return `${markdown}\n\n<!-- agentic-factory ${data} -->`;
    };
    const by = (login, text) => ({ user: { login }, body: text });
    const started = (run) => body({ event: "started", run, plan: "p", commit: null });
    const closed = (more) => body({ event: "closed", pulls: [], ...more });
    const asked = () => Promise.all([github().lastStart({ ref: "1" }), github().lastClosed({ ref: "1" })]);
    const setComments = (...comments) => setIssues(issue(REPO, 1, [], { comments }));
    setComments();
    assert.deepEqual(await asked(), [null, null]);
    setComments(
      by("alice", started("one")), by("bob", "Hi"), by("Alice", started("two")), by("mallory", started("three")), by("mallory", closed({ merged_at: "2027" })),
      by("alice", body({ event: "blocked", reason: started("four") })), by("alice", `${started("five")}\nquoted`), by("alice", "<!-- agentic-factory {no json} -->"),
    );
    assert.deepEqual(await asked(), ["two", null]);
    setComments(by("alice", closed()));
    assert.deepEqual(await asked(), [null, ""]);
    setComments(by("alice", closed()), by("alice", closed({ merged_at: "2026-12-28T10:00:00Z" })));
    assert.deepEqual(await asked(), [null, "2026-12-28T10:00:00Z"]);
  });

  test("an answer of another form is an error that names the call and the field", async () => {
    setIssues(issue(REPO, 1, []));
    const reading = (name, filter) => {
      const config = structuredClone(GITHUB);
      config.calls[name].read = filter;
      return open(config);
    };
    for (const [tracker, message] of [
      [reading("get", GITHUB.calls.get.read.replace("title, ", "")), /call get: the field title/],
      [reading("get", "empty"), /call get: no ticket/],
      [reading("get", ".title | keys"), /^get #1: the filter in read failed: jq: error/],
    ]) {
      const error = await errorOf(tracker.get("1"));
      assert.match(error.message, message);
      assert.deepEqual([error instanceof TrackerError, error.passing], [true, false]);
    }
    await assert.rejects(reading("list", "{}").list(), /call list: no list/);
    for (const filter of ["{}", "[1]", '[{author: "alice"}]']) await assert.rejects(reading("comments", filter).lastStart({ ref: "1" }), /call comments/, filter);
  });
});

describe("changing issues of GitHub", posix, () => {
  test("the new label comes first, then the old ones go in the order of the runs; other labels stay", async () => {
    setIssues(issue(REPO, 1, ["bug", "step:plan", ...named("running", "ready"), "Factory:Blocked"]));
    await github().setRun({ ref: "1" }, "pr_ready", "implementation");
    const rest = ["bug", "step:plan"];
    assert.deepEqual(only().history, [
      [...rest, ...named("running", "ready"), "Factory:Blocked", "factory:review"], [...rest, ...named("running", "ready", "review")],
      [...rest, ...named("running", "review")], [...rest, ...named("review")],
    ]);
  });

  test("whichever call fails, the issue keeps a label, and the next attempt finishes", async () => {
    const events = { released: "ready", started: "running", blocked: "blocked", pr_ready: "review" };
    const cases = [["ready"], ["running"], ["ready", "blocked"], ["ready", "review"], ["ready", "running"]].flatMap((from) => Object.entries(events).flatMap(([event, to]) =>
      ["POST labels", ...new Set(from)].map((failed) => ({ from, event, to, failed }))));
    // One issue for each case, so that they can run side by side.
    setIssues(...cases.map(({ from }, index) => issue(REPO, index + 1, named(...from))));
    changeGh(gh, (value) => {
      value.fail = Object.fromEntries(cases.map(({ failed }, index) => [`api ${failed === "POST labels" ? "POST" : "DELETE"} repos/${REPO}/issues/${index + 1}/labels${failed === "POST labels" ? "" : `/factory%3A${failed}`}`, "HTTP 502"]));
    });
    const attempts = async () => {
      const queue = cases.map((item, index) => ({ ...item, ref: String(index + 1) }));
      const failures = [];
      await Promise.all(Array.from({ length: 6 }, async () => {
        for (let item; (item = queue.shift());) await github().setRun(item, item.event, "implementation").catch((error) => failures.push(error.message));
      }));
      return failures;
    };
    const failures = await attempts();
    assert.ok(failures.length > cases.length / 2);
    for (const message of failures) assert.match(message, /^(add|remove)_label #\d+ factory:\w+: HTTP 502$/);
    const whatOf = (index) => JSON.stringify(cases[index]);
    readGh(gh).issues.forEach(({ labels, history }, index) => assert.ok([labels, ...history].every((item) => item.length), whatOf(index)));
    failing(null);
    assert.deepEqual(await attempts(), []);
    readGh(gh).issues.forEach(({ labels }, index) => assert.deepEqual(labels, named(cases[index].to), whatOf(index)));
  });

  test("merged closes the issue and takes the labels of the run off, not that of the step", async () => {
    setIssues(issue(REPO, 1, ["step:pr", ...named("review")]));
    await github().setRun({ ref: "1" }, "merged", "implementation");
    assert.deepEqual([only().state, only().labels], ["closed", ["step:pr"]]);
  });

  test("assign adds the account, and notices when GitHub leaves it out", async () => {
    setIssues(issue(REPO, 1, [], { assignees: [] }));
    await github().assign({ ref: "1" });
    assert.deepEqual(only().assignees, ["alice"]);
    setIssues(issue(REPO, 1, [], { assignees: [] }));
    const config = structuredClone(GITHUB);
    config.calls.assign.input.assignees = ["nobody"];
    assert.match((await errorOf(open(config).assign({ ref: "1" }))).message, /^#1 was not assigned to alice; the tool said: /);
  });
});

describe("a failed call", posix, () => {
  test("only a deleted issue is gone for good, not one that GitHub hides or refuses for the moment", async () => {
    const isGone = async () => {
      const tracker = github();
      const errors = await Promise.all([tracker.report({ ref: "1" }, { event: "quota", slug: null, resets_at: null }), tracker.setRun({ ref: "1" }, "released", "documents"), tracker.get("1")].map(errorOf));
      assert.ok(errors.every((error) => error instanceof TrackerError && !error.passing));
      return errors.map((error) => error instanceof TicketGoneError);
    };
    setIssues(issue(REPO, 1, named("running")));
    changeGh(gh, (value) => { value.issuesOff = true; });
    assert.deepEqual(await isGone(), [false, false, false], "issues are turned off");
    changeGh(gh, (value) => { value.issuesOff = false; });
    setIssues();
    assert.deepEqual(await isGone(), [false, false, false], "HTTP 404, as without access");
    setIssues(issue(REPO, 1, named("running"), { deleted: true }));
    assert.deepEqual(await isGone(), [true, true, true]);
  });

  test("an answer of GitHub is told from a failure that passes, also over several lines", async () => {
    setIssues(issue(REPO, 1, []));
    for (const [why, passing] of [
      ["HTTP 502", true], ["error connecting to api.github.com\ncheck your internet connection", true], ["gh: API Rate Limit exceeded (HTTP 403)", true],
      ["gh: Too Many Requests\n(HTTP 429)", true], ["gh: Not Found (HTTP 404)", false], ["gh: Forbidden\nSee the documentation (HTTP 403)", false],
    ]) {
      failing(`api GET ${ISSUE}`, why);
      assert.equal((await errorOf(github().get("1"))).passing, passing, why);
    }
  });

  test("without a token GitHub is not asked, and nothing is final", async () => {
    const error = await errorOf(github({ token: async () => null }).list());
    assert.match(error.message, /no GitHub token for the account alice/);
    assert.equal(error.passing, true);
    assert.deepEqual(readGh(gh).calls, []);
  });

  test("a program that is missing is an error of the tracker, and nothing is final", async () => {
    const config = ticketConfig({ runs: BOARD });
    for (const call of Object.values(config.calls)) call.run[0] = "no-such-tool";
    const error = await errorOf(open(config).list());
    assert.match(error.message, /cannot run no-such-tool/);
    assert.deepEqual([error instanceof TrackerError, error.passing], [true, true]);
  });

  test("a ref that is no name of a ticket never becomes an argument", async () => {
    for (const ref of ["--method", "-X", "", "1/../2", "1 2", "1\n--method"]) {
      const error = await errorOf(github().get(ref));
      assert.match(error.message, /^get: .* cannot name a ticket$/s, ref);
    }
    assert.ok(readGh(gh).calls.every(({ args }) => args[1] === "graphql"), "only the login was asked");
  });

  test("with an expired login nothing is final, whatever the message looks like", async () => {
    const tracker = board();
    const at = { ref: "KEY-1" };
    const works = {
      ready: () => tracker.ready(), get: () => tracker.get("KEY-1"), blockers: () => tracker.blockers(at), lastStart: () => tracker.lastStart(at), lastClosed: () => tracker.lastClosed(at),
      setRun: () => tracker.setRun(at, "started", "implementation"), setStep: () => tracker.setStep(at, "plan"), assign: () => tracker.assign(at),
      report: () => tracker.report(at, { event: "quota", slug: null, resets_at: null }),
    };
    setTickets(ticket("KEY-1", "Ready"));
    setTool({ login: false });
    for (const [name, work] of Object.entries(works)) {
      const error = await errorOf(work());
      assert.deepEqual([error instanceof TrackerError, error instanceof TicketGoneError, error.passing], [true, false, true], name);
      assert.match(error.message, /me: not logged in/, name);
    }
    assert.deepEqual((await tracker.check()).map(({ ok, passing }) => [ok, passing]), [[false, true]]);
    setTool({ login: true });
    setTickets();
    const error = await errorOf(tracker.get("KEY-1"));
    assert.deepEqual([error instanceof TicketGoneError, error.passing], [true, false], "with a valid login it is gone");
  });
});

describe("a ticket tool with statuses", posix, () => {
  test("two events with the same target, and an event without one makes no call", async () => {
    const { pr_ready, ...runs } = BOARD;
    const tracker = board({ runs: { ...runs, documents_done: { status: "Review" }, merged: { status: "Review" } } });
    for (const event of ["documents_done", "merged"]) {
      setTickets(ticket("KEY-1", "Planning", ["factory-running", "other"]));
      await tracker.setRun({ ref: "KEY-1" }, event, "documents");
      assert.deepEqual([onBoard().status, onBoard().labels], ["Review", ["other"]], event);
    }
    setTickets(ticket("KEY-1", "Planning", ["factory-running"]));
    assert.deepEqual(["pr_ready", "merged", "released"].map((event) => tracker.knows(event)), [false, true, true]);
    await tracker.setRun({ ref: "KEY-1" }, "pr_ready", "implementation");
    await tracker.setStep({ ref: "KEY-1" }, "done");
    assert.deepEqual(calls(), []);
  });

  test("each kind of work has its own targets", async () => {
    for (const [event, kind, status, labels, at, kinds] of [
      ["released", "documents", "Ready", [], "released", ["documents"]],
      ["released", "implementation", "Ready for Implementation", [], "released", ["implementation"]],
      ["started", "documents", "Planning", ["factory-running"], "started", []],
      ["started", "implementation", "Implementing", [], "started", []],
    ]) {
      setTickets(ticket("KEY-1", "Backlog", ["factory-blocked"]));
      await board().setRun({ ref: "KEY-1" }, event, kind);
      assert.deepEqual([onBoard().status, onBoard().labels], [status, labels]);
      const found = await board().get("KEY-1");
      assert.deepEqual([found.at, found.releasedFor], [at, kinds]);
    }
  });

  test("a step changes only its label", async () => {
    setTickets(ticket("KEY-1", "Implementing", ["step-outline", "factory-blocked"]));
    await board().setStep({ ref: "KEY-1" }, "plan");
    assert.deepEqual([onBoard().status, onBoard().labels], ["Implementing", ["factory-blocked", "step-plan"]]);
  });

  test("the status a ticket already has is not set again", async () => {
    setTickets(ticket("KEY-1", "planning", ["factory-running"]));
    await board().setRun({ ref: "KEY-1" }, "documents_done", "documents");
    assert.deepEqual([onBoard().status, onBoard().labels], ["planning", []]);
    assert.ok(!calls().some((call) => call.startsWith("move")));
  });

  test("whichever call fails, the next attempt finishes; with a new status a ticket never still counts as blocked", async () => {
    const tracker = board();
    for (const [event, kind, status, labels] of [["started", "implementation", "Implementing", []], ["started", "documents", "Planning", ["factory-running"]], ["pr_ready", "implementation", "Code Review", []]]) {
      const from = () => ticket("KEY-1", "Ready", ["factory-blocked", ...(event === "pr_ready" ? ["factory-running"] : [])]);
      setTickets(from());
      await tracker.setRun({ ref: "KEY-1" }, event, kind);
      const made = calls();
      assert.ok(made.length >= 4);
      for (const [index, call] of made.entries()) {
        const what = `${event}, ${call}`;
        setTickets(from());
        setTool({ failAt: index + 1 });
        assert.equal((await errorOf(tracker.setRun({ ref: "KEY-1" }, event, kind))).passing, true, what);
        if (!labels.length) for (const now of [onBoard(), ...onBoard().history]) assert.ok(now.status === "Ready" || !now.labels.includes("factory-blocked"), what);
        setTool({ failAt: null });
        await tracker.setRun({ ref: "KEY-1" }, event, kind);
        assert.deepEqual([onBoard().status, onBoard().labels], [status, labels], what);
      }
    }
  });

  test("a change that is refused, or only looks done, names the ticket, the target and the message", async () => {
    setTool({ allowed: { Ready: ["Planning"] } });
    setTickets(ticket("KEY-1", "Ready"));
    const refused = await errorOf(board().setRun({ ref: "KEY-1" }, "pr_ready", "implementation"));
    assert.deepEqual([refused.message, refused.passing], ["set_status KEY-1 Code Review: no change from Ready to Code Review is allowed", false]);
    setTool({ silent: ["move", "label", "assign"] });
    for (const [work, message] of [
      [() => board().setRun({ ref: "KEY-1" }, "pr_ready", "implementation"), "KEY-1 did not get the status Code Review; the tool said: nothing was changed"],
      [() => board().setRun({ ref: "KEY-1" }, "blocked", "implementation"), "KEY-1 did not get the label factory-blocked; the tool said: nothing was changed"],
      [() => board().assign({ ref: "KEY-1" }), "KEY-1 was not assigned to alice; the tool said: nothing was changed"],
    ]) {
      const error = await errorOf(work());
      assert.deepEqual([error.message, error.passing], [message, false]);
    }
  });

  test("a visible line of data: lastStart reads the last line, a quoted one above does not count", async () => {
    setTickets(ticket("KEY-1", "Planning"));
    const started = (run) => ({ event: "started", slug: "KEY-1-export", run, step: "design", commit: null });
    await board().report({ ref: "KEY-1" }, started("one"));
    const quoted = `agentic-factory ${commentOf(started("two"), PLACE).data}`;
    await board().report({ ref: "KEY-1" }, { event: "blocked", slug: "KEY-1-export", reason: quoted });
    assert.ok(onBoard().comments[1].text.includes(`\n${quoted}\n`));
    assert.equal(await board().lastStart({ ref: "KEY-1" }), "one");
  });
});

describe("check", posix, () => {
  const bad = (findings) => findings.filter(({ ok }) => !ok);

  test("everything is right, and it changes nothing", async () => {
    const labels = [...new Set([...Object.values(GITHUB.runs), ...Object.values(GITHUB.steps)].flatMap(({ label }) => label ?? []))];
    changeGh(gh, (value) => { value.labels = labels; });
    const findings = await github().check();
    assert.deepEqual(bad(findings), []);
    assert.deepEqual(findings.slice(1).map(({ what }) => what).sort(), [...labels.map((name) => `label ${name}`), "status closed"].sort());
    assert.ok(readGh(gh).calls.every(({ args }) => args[1] === "graphql" || !["--method", "--input"].some((flag) => args.includes(flag))));
  });

  test("every label and status that is missing, once", async () => {
    setTool({ names: { labels: [...Object.values(BOARD_STEPS).map(({ label }) => label), "Factory-Running"], statuses: ["Ready", "Planning", "Implementing", "Done"] } });
    const fix = "create it, or let /setup do it";
    assert.deepEqual(bad(await board().check()).map(({ what, fix: how }) => [what, how]), [
      ["label factory-blocked is missing in the ticket tool", fix], ["status Code Review is missing in the ticket tool", fix], ["status Ready for Implementation is missing in the ticket tool", fix],
    ]);
  });

  test("without the call names it says what was not checked", async () => {
    const config = ticketConfig({ runs: BOARD });
    delete config.calls.names;
    assert.deepEqual((await open(config).check()).map(({ ok, what }) => [ok, what]), [
      [true, "alice may write to the ticket tool"], [true, "labels and statuses are not checked: the config has no call names"],
    ]);
  });

  test("the wrong account, and an account that may not write", async () => {
    changeGh(gh, (value) => { value.logins = { "token-of-alice": "carol" }; });
    assert.match(bad(await github().check())[0].what, /logged in as carol, not as alice/);
    changeGh(gh, (value) => { Object.assign(value, { logins: {}, permissions: { alice: "read" } }); });
    assert.equal(bad(await github().check())[0].what, "alice may not write to the ticket tool");
  });
});

describe("report", posix, () => {
  const dataOf = ({ data }) => JSON.parse(data);
  const pulls = [{ repository: "app", state: "draft", number: 3, url: "https://github.com/acme/app/pull/3" }];

  test("blocked on GitHub: the reason, the way to ask and the pull requests, the same in the hidden line", async () => {
    setIssues(issue(REPO, 1, named("running")));
    await github().report({ ref: "1" }, { event: "blocked", slug: "1-export", reason: "npm test failed", session: "0d3f", pulls });
    assert.equal(only().comments[0].body, [
      "**Factory: blocked**", "```text\nnpm test failed\n```", "- app: https://github.com/acme/app/pull/3",
      "Continue asking: `claude --resume 0d3f` on laptop in `~/team`",
      `<!-- agentic-factory ${JSON.stringify({ v: 1, event: "blocked", slug: "1-export", reason: "npm test failed", session: "0d3f", pulls })} -->`,
    ].join("\n\n"));
  });

  test("text that nobody controls arrives as it is, is never an argument and runs nothing", async () => {
    const mark = join(scratch, "ran");
    const text = `$(touch ${mark}) \`touch ${mark}\` "double" 'single' @${gh} {data} {ref|uri} $& \\n --> <b>`;
    setIssues(issue(REPO, 1, [], { title: text }));
    setTickets(ticket("KEY-1", "Planning", [], { title: text }));
    for (const [tracker, ref] of [[github(), "1"], [board(), "KEY-1"]]) {
      const found = await tracker.get(ref);
      assert.equal(found.title, text);
      await tracker.report(found, { event: "blocked", slug: null, reason: text });
      await tracker.setRun(found, "blocked", "documents");
    }
    const [hidden, visible] = [only().comments[0].body, onBoard().comments[0].text];
    assert.ok(hidden.includes(`\`\`\`text\n${text}\n\`\`\``) && visible.includes(`\n\n${text}\n\n`));
    const { data } = commentOf({ event: "blocked", slug: null, reason: text }, PLACE);
    assert.ok(hidden.endsWith(`\n\n<!-- agentic-factory ${data} -->`) && visible.endsWith(`\n\nagentic-factory ${data}`));
    assert.equal(JSON.parse(data).reason, text);
    assert.ok([readGh(gh), readTickets(tickets)].every((state) => state.calls.length && state.calls.every(({ args }) => !args.some((arg) => arg.includes("touch")))));
    assert.equal(existsSync(mark), false);
  });

  test("a mention, code fences and the end of a comment in the reason stay text", () => {
    const reason = "@alice see\n````js\nx --> <b>\n````\n<!-- y -->";
    const comment = commentOf({ event: "blocked", slug: null, reason }, PLACE);
    const [, fence, inside] = /^(`+)text\n([\s\S]*?)\n\1$/m.exec(comment.markdown);
    assert.deepEqual([fence.length, inside], [5, reason]);
    assert.doesNotMatch(comment.data, /[<>\n]/);
    assert.deepEqual(dataOf(comment), { v: 1, event: "blocked", slug: null, reason });
  });

  test("a summary notifies nobody, hides nothing and is no start of a run", async () => {
    const quoted = `<!-- agentic-factory ${commentOf({ event: "started", slug: null, run: "two", plan: "p", commit: null }, PLACE).data} -->`;
    const summary = `@alice reads it.\u001b[0m ${quoted}\n<!-- open`;
    const document = { name: "a.md", url: null };
    setIssues(issue(REPO, 1, []));
    setTickets(ticket("KEY-1", "Planning"));
    for (const [tracker, ref] of [[github(), "1"], [board(), "KEY-1"]]) {
      await tracker.report({ ref }, { event: "started", slug: null, run: "one", plan: "p", commit: null });
      await tracker.report({ ref }, { event: "step", slug: null, state: "research", document, summary, next: "design" });
      await tracker.report({ ref }, { event: "handed_over", slug: null, pulls: [], open_phases: [], documents: [document], summary });
      assert.equal(await tracker.lastStart({ ref }), "one");
    }
    const texts = [...only().comments.map(({ body }) => body.slice(0, body.lastIndexOf("\n\n<!-- agentic-factory "))), ...onBoard().comments.map(({ text }) => text.slice(0, text.lastIndexOf("\n\n")))];
    for (const text of [1, 2, 4, 5].map((index) => texts[index])) {
      assert.doesNotMatch(text, /@\w|<!|\u001b/);
      assert.ok(text.replaceAll("\u200b", "").includes(summary.replace("\u001b[0m", "")), text);
    }
  });

  test("a reason that is too long or holds control characters still makes a comment GitHub takes", () => {
    const comment = commentOf({ event: "blocked", slug: "a", reason: `\u001b[31mred\u001b[0m\u0000 ${"<".repeat(100_000)}` }, PLACE);
    assert.ok(comment.markdown.length + comment.data.length < 65_000);
    assert.match(comment.markdown, /^red </m);
    assert.match(dataOf(comment).reason, /cut off/);
  });

  test("every event in both styles: plain says the same without the characters of Markdown", () => {
    const documents = [{ name: "a.md", url: "https://x/a.md" }, { name: "b.md", url: null }];
    for (const [event, markdown, plain] of [
      [{ event: "started", run: "1", plan: "05-plan.md", commit: "abc" }, "**Factory: started**\n\nPlan: `tasks/1-export/05-plan.md`, commit abc", "Factory: started\n\nPlan: tasks/1-export/05-plan.md, commit abc"],
      [{ event: "started", run: "1", step: "research", commit: null }, "**Factory: started**\n\nStep: research, with changes that are not committed yet", "Factory: started\n\nStep: research, with changes that are not committed yet"],
      [{ event: "handed_over", pulls: [], open_phases: [3], documents, next: "/create-prd" },
        "**Factory: ready for review**\n\n- [a.md](https://x/a.md)\n- b.md\n\nNext: /create-prd\n\nOpen for you: phase 3", "Factory: ready for review\n\n- a.md: https://x/a.md\n- b.md\n\nNext: /create-prd\n\nOpen for you: phase 3"],
      [{ event: "handed_over", pulls: [], open_phases: [], documents: documents.slice(1), summary: "Two ways." }, "**Factory: ready for review**\n\nTwo ways.\n\n- b.md", "Factory: ready for review\n\nTwo ways.\n\n- b.md"],
      [{ event: "step", state: "research", document: documents[0], summary: "One job runs.", next: "design" },
        "**Factory: research is done**\n\nOne job runs.\n\n- [a.md](https://x/a.md)\n\nNext: design", "Factory: research is done\n\nOne job runs.\n\n- a.md: https://x/a.md\n\nNext: design"],
      [{ event: "blocked", reason: "npm test failed", session: "0d3f", pulls },
        "**Factory: blocked**\n\n```text\nnpm test failed\n```\n\n- app: https://github.com/acme/app/pull/3\n\nContinue asking: `claude --resume 0d3f` on laptop in `~/team`",
        "Factory: blocked\n\nnpm test failed\n\n- app: https://github.com/acme/app/pull/3\n\nContinue asking: claude --resume 0d3f on laptop in ~/team"],
      [{ event: "quota", resets_at: null }, "**Factory: quota used up**\n\nResets at: unknown", "Factory: quota used up\n\nResets at: unknown"],
      [{ event: "closed", pulls, merged_at: "2026-12-28T10:00:00.000Z" }, "**Factory: finished**\n\nEvery pull request is merged, and every phase is done.\n\n- app: https://github.com/acme/app/pull/3",
        "Factory: finished\n\nEvery pull request is merged, and every phase is done.\n\n- app: https://github.com/acme/app/pull/3"],
    ]) {
      const comment = commentOf({ slug: "1-export", ...event }, PLACE);
      assert.deepEqual([comment.markdown, comment.plain], [markdown, plain]);
    }
  });
});
