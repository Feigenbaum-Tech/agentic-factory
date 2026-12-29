// Tickets as GitHub issues, with a stand-in for gh: the labels after every single call, issues
// with two labels, and comments with text that nobody controls.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { commentOf as textsOf } from "../core/bin/tracker/comment.ts";
import { githubTracker } from "../core/bin/tracker/github.ts";
import { TicketGoneError } from "../core/bin/tracker/tracker.ts";
import { changeGh, installFakeGh, issue, readGh } from "./fixtures/fake-gh.mjs";

const REPO = "acme/tickets";
const STATES = ["ready", "running", "review", "blocked"];
const PLACE = { host: "laptop", folder: "~/team" };
/** The comment as an issue holds it. */
const commentOf = (...given) => {
  const { markdown, data } = textsOf(...given);
  return `${markdown}\n\n<!-- agentic-factory ${data} -->`;
};
const path = process.env.PATH;
let scratch;
let state;

const tracker = (more = {}) => githubTracker({
  repository: REPO, account: "alice", states: Object.fromEntries(STATES.map((name) => [name, { label: `factory:${name}`, description: `it's ${name}` }])),
  cwd: scratch, place: PLACE, token: () => "token-of-alice", ...more,
});
const setIssues = (...issues) => changeGh(state, (value) => { value.issues = issues; });
const named = (...states) => states.map((name) => `factory:${name}`);
const only = () => readGh(state).issues[0];
const failing = (call, why = "HTTP 502") => changeGh(state, (value) => { value.fail = call ? { [call]: why } : {}; });
const ISSUE = `repos/${REPO}/issues/1`;

before(() => {
  scratch = mkdtempSync(join(tmpdir(), "agentic-toolkit-tracker-"));
  state = join(scratch, "gh.json");
  mkdirSync(join(scratch, "bin"));
  process.env.PATH = [join(scratch, "bin"), "/usr/bin", "/bin"].join(delimiter);
});
beforeEach(() => installFakeGh(join(scratch, "bin"), { state, remotes: scratch }));
after(() => {
  process.env.PATH = path;
  rmSync(scratch, { recursive: true, force: true });
});

const posix = { skip: process.platform === "win32" };

describe("list", posix, () => {
  test("open issues with the label, the oldest first; pull requests are none", async () => {
    setIssues(
      issue(REPO, 2, named("ready")), issue(REPO, 1, ["bug", ...named("ready")]), issue(REPO, 3, named("ready"), { state: "closed" }),
      issue(REPO, 4, named("ready"), { pull_request: {} }), issue(REPO, 5, named("review")),
    );
    const tickets = await tracker().list("ready");
    assert.deepEqual(tickets.map(({ number }) => number), [1, 2]);
    assert.deepEqual(tickets[0], {
      id: `${REPO}#1`, number: 1, url: `https://github.com/${REPO}/issues/1`, title: "Issue 1", assignees: [], createdAt: "2026-12-27T10:00:01Z",
    });
    assert.ok(readGh(state).calls.every(({ token }) => token === "token-of-alice"));
  });

  test("the issues of every page: 100 older ones hide none", async () => {
    setIssues(...Array.from({ length: 101 }, (_, index) => issue(REPO, index + 1, named("ready"), { created_at: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString() })));
    assert.deepEqual((await tracker().list("ready")).map(({ number }) => number), Array.from({ length: 101 }, (_, index) => index + 1));
  });

  for (const [labels, expected] of [
    [["ready", "running"], "running"],
    [["running", "review"], "review"], [["running", "blocked"], "blocked"],
    [["ready", "review"], "ready"], [["ready", "blocked"], "ready"],
  ]) {
    test(`two labels: ${labels.join(" and ")} is ${expected}`, async () => {
      setIssues(issue(REPO, 1, named(...labels)));
      const shown = [];
      for (const name of STATES) if ((await tracker().list(name)).length) shown.push(name);
      assert.deepEqual(shown, [expected]);
    });
  }
});

describe("isHalted", posix, () => {
  test("a closed or blocked issue has stopped its run; any other label, or none, has not", async () => {
    for (const [labels, more, halted] of [
      [["blocked"], {}, true], [["running", "blocked"], {}, true], [["running"], { state: "closed" }, true], [[], { state: "closed" }, true],
      [["running"], {}, false], [["ready"], {}, false], [["ready", "blocked"], {}, false], [["review"], {}, false], [[], {}, false],
    ]) {
      setIssues(issue(REPO, 1, ["bug", ...named(...labels)], more), issue(REPO, 2, named("blocked")));
      assert.equal(await tracker().isHalted({ number: 1 }), halted, `${labels} ${more.state ?? "open"}`);
    }
  });

  test("no answer is no yes and no no", async () => {
    setIssues(issue(REPO, 1, named("blocked")));
    failing(`api GET ${ISSUE}`);
    await assert.rejects(tracker().isHalted({ number: 1 }), /HTTP 502/);
  });
});

describe("reopenedAt and close", posix, () => {
  const reopened = (at) => ({ event: "reopened", actor: { login: "alice" }, created_at: at });

  test("when it was opened again last, on whatever page that is, or null", async () => {
    setIssues(issue(REPO, 1, named("review")));
    assert.equal(await tracker().reopenedAt({ number: 1 }), null);
    setIssues(issue(REPO, 1, named("review"), { events: [reopened("2026-12-27T10:00:00Z"), { event: "closed" }, reopened("2026-12-28T10:00:00Z"), { event: "labeled", label: { name: "bug" } }] }));
    assert.equal(await tracker().reopenedAt({ number: 1 }), "2026-12-28T10:00:00Z");
    failing(`api GET ${ISSUE}/events`);
    await assert.rejects(tracker().reopenedAt({ number: 1 }), /HTTP 502/);
  });

  test("close: the issue is closed and keeps its labels; a refusal is an error", async () => {
    setIssues(issue(REPO, 1, ["bug", ...named("review")]));
    failing(`api PATCH ${ISSUE}`);
    await assert.rejects(tracker().close({ number: 1 }), /HTTP 502/);
    assert.equal(only().state, "open");
    failing(null);
    await tracker().close({ number: 1 });
    assert.deepEqual([only().state, only().labels], ["closed", ["bug", ...named("review")]]);
  });
});

describe("setState", posix, () => {
  test("the new label comes first, other labels stay", async () => {
    setIssues(issue(REPO, 1, ["bug", ...named("ready")]));
    await tracker().setState({ number: 1 }, "running");
    assert.deepEqual(only().history, [["bug", ...named("ready", "running")], ["bug", ...named("running")]]);
  });

  test("whichever call fails, the issue keeps a state, and the next attempt finishes", async () => {
    for (const from of [["ready"], ["running"], ["ready", "blocked"], ["ready", "review"], ["ready", "running"]]) {
      for (const to of STATES) {
        for (const call of [`api POST ${ISSUE}/labels`, ...STATES.map((name) => `api DELETE ${ISSUE}/labels/factory%3A${name}`)]) {
          const what = `${from} to ${to}, ${call}`;
          setIssues(issue(REPO, 1, named(...from)));
          failing(call);
          await tracker().setState({ number: 1 }, to).catch((error) => assert.match(error.message, /HTTP 502/, what));
          assert.ok([only().labels, ...only().history].every((labels) => labels.length), what);
          failing(null);
          await tracker().setState({ number: 1 }, to);
          assert.deepEqual(only().labels, named(to), what);
        }
      }
    }
  });

  test("a start that is cut off before either old label is removed counts as running", async () => {
    for (const old of ["blocked", "review"]) {
      for (const name of ["ready", old]) {
        setIssues(issue(REPO, 1, named("ready", old)));
        failing(`api DELETE ${ISSUE}/labels/factory%3A${name}`);
        await assert.rejects(tracker().setState({ number: 1 }, "running"), /HTTP 502/);
        assert.equal((await tracker().list("running")).length, 1, `ready and ${old}, ${name} stays`);
      }
    }
  });

  test("only a deleted issue is gone for good, not one that GitHub hides or refuses for the moment", async () => {
    const event = { event: "quota", slug: null, resets_at: null };
    const ticket = { number: 1 };
    const isGone = async () => {
      const errors = await Promise.all([tracker().report(ticket, event), tracker().setState(ticket, "ready")].map((done) => done.then(() => null, (error) => error)));
      return errors.map((error) => error instanceof TicketGoneError);
    };
    setIssues(issue(REPO, 1, named("running")));
    changeGh(state, (value) => { value.issuesOff = true; });
    assert.deepEqual(await isGone(), [false, false], "issues are turned off");
    changeGh(state, (value) => { value.issuesOff = false; });
    setIssues();
    assert.deepEqual(await isGone(), [false, false], "HTTP 404, as without access");
    setIssues(issue(REPO, 1, named("running"), { deleted: true }));
    assert.deepEqual(await isGone(), [true, true]);
  });

  test("a check tells an answer of GitHub from a failure that passes", async () => {
    for (const [why, passing] of [
      ["HTTP 502", true], ["error connecting to api.github.com", true], ["gh: API rate limit exceeded (HTTP 403)", true], ["gh: Too Many Requests (HTTP 429)", true],
      ["gh: Not Found (HTTP 404)", false], ["gh: Bad credentials (HTTP 401)", false], ["gh: Forbidden (HTTP 403)", false],
    ]) {
      failing("api GET user", why);
      const [finding] = await tracker().check();
      assert.deepEqual([finding.ok, finding.passing === true], [false, passing], why);
    }
    failing(null);
  });

  test("without a token GitHub is not asked", async () => {
    await assert.rejects(tracker({ token: () => null }).list("ready"), /no GitHub token for the account alice of acme\/tickets/);
    assert.deepEqual(readGh(state).calls, []);
  });
});

describe("approval, assignment and predecessors", posix, () => {
  const event = (login, name, kind = "labeled") => ({ event: kind, actor: login && { login }, label: { name } });

  test("who set ready last counts, on whatever page it is, and whether that person may write", async () => {
    const events = [event("alice", "factory:ready"), event("carol", "Factory:Ready"), event("alice", "bug"), event("alice", "factory:ready", "unlabeled")];
    setIssues(issue(REPO, 1, named("ready"), { events }));
    const approval = () => tracker().approval({ number: 1 });
    assert.deepEqual(await approval(), { by: "carol", mayWrite: false });
    for (const [login, mayWrite] of [["alice", true], ["bob", true], ["github-actions[bot]", false], [null, false]]) {
      setIssues(issue(REPO, 1, named("ready"), { events: [...events, event(login, "factory:ready")] }));
      assert.deepEqual(await approval(), { by: login ?? "a deleted account", mayWrite });
    }
    failing(`api GET repos/${REPO}/collaborators/alice/permission`);
    setIssues(issue(REPO, 1, named("ready")));
    await assert.rejects(approval(), /HTTP 502/);
  });

  test("lastStart: the last start by the account, on whatever page it is; no other comment counts", async () => {
    const by = (login, body) => ({ user: { login }, body });
    const started = (run) => commentOf({ event: "started", slug: "1-export", run, plan: "p", commit: null }, PLACE);
    setIssues(issue(REPO, 1, named("running")));
    const [ticket] = await tracker().list("running");
    assert.equal(await tracker().lastStart(ticket), null);
    setIssues(issue(REPO, 1, named("running"), { comments: [
      by("alice", started("one")), by("bob", "Hi"), by("Alice", started("two")), by("mallory", started("three")),
      by("alice", commentOf({ event: "blocked", slug: "1-export", reason: started("four") }, PLACE)), by("alice", `${started("five")}\nquoted`),
    ] }));
    assert.equal(await tracker().lastStart(ticket), "two");
  });

  test("assignToMe adds the account, and notices when GitHub leaves it out", async () => {
    setIssues(issue(REPO, 1, named("ready")));
    await tracker().assignToMe({ number: 1 });
    assert.deepEqual(only().assignees, ["alice"]);
    // bob may write, but dave may not be assigned
    await assert.rejects(tracker({ account: "dave" }).assignToMe({ number: 1 }), /was not assigned to dave/);
  });

  test("blockers: only the open ones, also from another repository", async () => {
    setIssues(issue(REPO, 1, named("ready"), { blockedBy: [`${REPO}#2`, `${REPO}#3`, "acme/app#7"] }), issue(REPO, 2, []), issue(REPO, 3, [], { state: "closed" }), issue("acme/app", 7, []));
    assert.deepEqual((await tracker().blockers({ number: 1 })).map(({ id }) => id), [`${REPO}#2`, "acme/app#7"]);
  });
});

describe("report", posix, () => {
  /** The data line of a comment, read as the daily report will. */
  const dataOf = (body) => JSON.parse(/^<!-- agentic-factory (.*) -->$/m.exec(body)[1]);

  test("blocked: the reason, the way to ask and the pull requests, the same in the data line", async () => {
    setIssues(issue(REPO, 1, named("running")));
    const pulls = [{ repository: "app", state: "draft", number: 3, url: "https://github.com/acme/app/pull/3" }];
    await tracker().report({ number: 1 }, { event: "blocked", slug: "1-export", reason: "npm test failed", session: "0d3f", pulls });
    const [{ body }] = only().comments;
    assert.equal(body, [
      "**Factory: blocked**", "```text\nnpm test failed\n```", "- app: https://github.com/acme/app/pull/3",
      "Continue asking: `claude --resume 0d3f` on laptop in `~/team`",
      `<!-- agentic-factory ${JSON.stringify({ v: 1, event: "blocked", slug: "1-export", reason: "npm test failed", session: "0d3f", pulls })} -->`,
    ].join("\n\n"));
  });

  test("a mention, code fences and the end of a comment in the reason stay text", () => {
    const reason = "@alice see\n````js\nx --> <b>\n````\n<!-- y -->";
    const body = commentOf({ event: "blocked", slug: null, reason }, PLACE);
    const [, fence, inside] = /^(`+)text\n([\s\S]*?)\n\1$/m.exec(body);
    assert.deepEqual([fence.length, inside], [5, reason]);
    const line = body.split("\n").at(-1);
    assert.equal(line.indexOf("-->"), line.length - 3, "the first --> ends the data line");
    assert.deepEqual(dataOf(body), { v: 1, event: "blocked", slug: null, reason });
  });

  test("a reason that is too long or holds control characters still makes a comment GitHub takes", () => {
    const body = commentOf({ event: "blocked", slug: "a", reason: `\u001b[31mred\u001b[0m\u0000 ${"<".repeat(100_000)}` }, PLACE);
    assert.ok(body.length < 65_536);
    assert.match(body, /^red </m);
    assert.match(dataOf(body).reason, /cut off/);
  });

  test("the other events", () => {
    const text = (event) => commentOf({ slug: "1-export", ...event }, PLACE).split("\n\n").slice(0, -1);
    assert.deepEqual(text({ event: "started", run: "1", plan: "05-plan.md", commit: "abc" }), ["**Factory: started**", "Plan: `tasks/1-export/05-plan.md`, commit abc"]);
    assert.match(text({ event: "started", run: "1", plan: "05-plan.md", commit: null })[1], /with changes that are not committed yet/);
    assert.match(text({ event: "started", run: "1", step: "research", commit: "abc" })[1], /^Step: research, commit abc$/);
    assert.deepEqual(text({ event: "handed_over", pulls: [], open_phases: [], documents: [{ name: "a.md", url: "https://x/a.md" }, { name: "b.md", url: null }], next: "/create-prd" }),
      ["**Factory: ready for review**", "- [a.md](https://x/a.md)\n- b.md", "Next: /create-prd"]);
    assert.deepEqual(text({ event: "handed_over", pulls: [], open_phases: [3] }), ["**Factory: ready for review**", "Open for you: phase 3"]);
    assert.deepEqual(text({ event: "quota", resets_at: null }), ["**Factory: quota used up**", "Resets at: unknown"]);
    assert.deepEqual(text({ event: "closed", pulls: [{ repository: "app", state: "merged", number: 3, url: "https://github.com/acme/app/pull/3" }] }),
      ["**Factory: closed**", "Every pull request is merged, and every phase is done.", "- app: https://github.com/acme/app/pull/3"]);
  });
});
