// The decision table of agentic-factory run: one test for each row and one for their order.
import assert from "node:assert/strict";
import { test } from "node:test";

import { nextAction as decide } from "../core/bin/factory/next-action.ts";

const repository = (name, state = "none", changed = true) => ({ name, changed, reviewable: changed, head: `${name}-1`, unmerged: null, pull: { repository: name, state, ...(state !== "none" && { number: 7 }) } });
/** Every current commit has passed a review unless a test says otherwise. */
const nextAction = (now, run = {}) => decide(now, {
  reran: false, repairs: 0, waited: {}, interrupted: null, reviewed: Object.fromEntries(now.repositories.map(({ name, head }) => [name, head])), ...run,
});
const green = (name) => ({ [name]: { head: `${name}-1`, checks: "green" } });
const red = (name) => ({ [name]: { head: `${name}-1`, checks: "red", failed: [{ name: "test" }, { name: "lint" }] } });
const facts = (values = {}) => ({ openPhases: [], openIn: [], openForHuman: [], repositories: [repository("app")], ...values });

test("a pull request closed without a merge: block, also with open phases", () => {
  const repositories = [repository("app", "draft"), repository("api", "closed")];
  for (const openPhases of [[], [2]]) {
    assert.deepEqual(nextAction(facts({ repositories, openPhases })),
      { do: "block", reason: "pull request #7 of api was closed without a merge; reopen it or open a new one" });
  }
});

test("an open code phase: implement every open code phase, whatever the pull requests are", () => {
  assert.deepEqual(nextAction(facts({ openPhases: [2, 3], openForHuman: [4] })),
    { do: "session", step: "implement", phases: [2, 3], reason: "phases 2, 3 are open" });
  assert.equal(nextAction(facts({ openPhases: [2], repositories: [repository("app", "open")] })).reason, "phase 2 is open");
});

test("an open phase in a repository whose pull request is merged: block before the work; in another one it goes on", () => {
  const repositories = [repository("app", "merged", false), repository("api", "open")];
  assert.deepEqual(nextAction(facts({ repositories, openPhases: [3], openIn: ["api", "app"] })),
    { do: "block", reason: "phase 3 is open, but pull request #7 of app is merged already; plan what is left as a new task" });
  assert.equal(nextAction(facts({ repositories, openPhases: [3], openIn: ["api"] })).step, "implement");
});

test("no repository has commits and none has a pull request: block", () => {
  const repositories = [repository("app", "none", false), repository("api", "none", false)];
  assert.deepEqual(nextAction(facts({ repositories })), { do: "block", reason: "every code phase is done, but no repository was changed" });
});

test("changed repositories without a pull request: write their texts, then open the drafts", () => {
  assert.deepEqual(nextAction(facts({ repositories: [repository("app", "draft"), repository("api"), repository("docs", "none", false)] })),
    { do: "session", step: "pr", repositories: ["api"], reason: "api has no pull request" });
  assert.equal(nextAction(facts({ repositories: [repository("app"), repository("api")] })).reason, "app, api have no pull request");
});

test("a current commit without a passed review: review before the pull request and before the checks", () => {
  const review = (repositories, reason) => ({ do: "session", step: "review", repositories, reason });
  const repositories = [repository("app"), repository("api"), repository("docs", "none", false)];
  assert.deepEqual(nextAction(facts({ repositories }), { reviewed: {} }), review(["app", "api"], "app, api have no passed review of the current commit"));
  assert.deepEqual(nextAction(facts({ repositories }), { reviewed: { app: "app-1", api: "api-0" } }), review(["api"], "api has no passed review of the current commit"));
  assert.equal(nextAction(facts({ repositories, openPhases: [2] }), { reviewed: {} }).step, "implement");
  // After a repair the pull request is a draft on a new commit; red checks of the old one do not count.
  const drafts = [repository("app", "draft"), repository("api", "open"), repository("docs", "merged")];
  assert.deepEqual(nextAction(facts({ repositories: drafts }), { reviewed: {}, waited: red("app") }).repositories, ["app", "api"]);
});

test("nothing to review: no change outside the task folder, or every pull request ready or merged", () => {
  const empty = { ...repository("app"), reviewable: false };
  assert.equal(nextAction(facts({ repositories: [empty] }), { reviewed: {} }).step, "pr");
  assert.equal(nextAction(facts({ repositories: [repository("app", "open"), repository("api", "merged")] }), { reviewed: {} }).do, "hand-over");
});

test("the pull request is merged, but the branch has newer commits: block, also with open phases, never a second one", () => {
  const repositories = [{ ...repository("app", "merged"), unmerged: "abc1234 late" }, repository("api")];
  for (const openPhases of [[], [2]]) {
    const { do: what, reason } = nextAction(facts({ repositories, openPhases }));
    assert.equal(what, "block");
    assert.match(reason, /^pull request #7 of app is merged already, but the task branch has newer commits: abc1234 late; /);
  }
});

test("every changed repository has a pull request and none is a draft: hand over, whatever the checks are", () => {
  for (const state of ["open", "merged"]) {
    const repositories = [repository("app", state), repository("api", "none", false)];
    assert.equal(nextAction(facts({ repositories, openForHuman: [3] }), { waited: red("app") }).do, "hand-over");
  }
});

test("a conflict: block with the files, also while other checks are unknown", () => {
  const repositories = [repository("app", "draft"), repository("api", "draft")];
  const conflict = (files) => ({ waited: { api: { head: "api-1", checks: "conflict", files } } });
  assert.deepEqual(nextAction(facts({ repositories }), conflict(["a.ts", "b.ts"])), {
    do: "block", reason: "pull request #7 of api conflicts with its base branch in a.ts, b.ts; merge that branch into the task branch and start the run again" });
  assert.match(nextAction(facts({ repositories }), conflict([])).reason, /conflicts with its base branch; merge/);
});

test("no result for the current commit: wait for the checks, also of a pull request that is ready beside a draft", () => {
  const repositories = [repository("app", "draft"), repository("api", "open"), repository("docs", "merged"), repository("web", "none", false)];
  assert.deepEqual(nextAction(facts({ repositories })), { do: "wait-for-checks", repositories: ["app", "api"], reason: "waiting for the checks of app, api" });
  const old = { app: { head: "app-0", checks: "red", failed: [] } };
  assert.deepEqual(nextAction(facts({ repositories }), { reran: true, waited: { ...old, ...green("api") } }).repositories, ["app"], "another commit does not count");
});

test("red: restart once, then at most 3 repairs, then block; the pull requests stay drafts", () => {
  const repositories = [repository("app", "draft"), repository("api", "draft")];
  const waited = { ...red("app"), ...green("api") };
  assert.deepEqual(nextAction(facts({ repositories }), { waited }), { do: "rerun-checks", repositories: ["app"], reason: "failed checks: app (test, lint)" });
  for (const repairs of [0, 2]) {
    assert.deepEqual(nextAction(facts({ repositories }), { waited, reran: true, repairs }),
      { do: "session", step: "repair", repositories: ["app"], reason: "failed checks: app (test, lint)" });
  }
  assert.deepEqual(nextAction(facts({ repositories }), { waited, reran: true, repairs: 3 }),
    { do: "block", reason: "failed checks: app (test, lint); 3 repairs did not help, app, api stay drafts" });
});

test("an interrupted repair: continue it before the CI is asked, but not when phases are open or nothing is a draft", () => {
  const interrupted = { session: "abc", step: "repair" };
  const repositories = [repository("app", "draft"), repository("api", "draft")];
  assert.deepEqual(nextAction(facts({ repositories }), { interrupted }),
    { do: "session", step: "repair", repositories: ["app", "api"], reason: "the repair of failed checks was interrupted" });
  assert.equal(nextAction(facts({ repositories }), { interrupted, reviewed: {} }).step, "repair", "its open files keep a review from starting");
  assert.equal(nextAction(facts({ repositories, openPhases: [2] }), { interrupted }).step, "implement");
  assert.equal(nextAction(facts({ repositories: [repository("app", "open")] }), { interrupted }).do, "hand-over");
  assert.equal(nextAction(facts({ repositories }), { interrupted: { session: "abc", step: "pr" } }).do, "wait-for-checks");
});

test("all green: mark every draft as ready", () => {
  const repositories = [repository("app", "draft"), repository("api", "open"), repository("docs", "merged")];
  assert.deepEqual(nextAction(facts({ repositories }), { waited: { ...green("app"), ...green("api") } }),
    { do: "mark-ready", repositories: ["app"], reason: "the checks of every pull request are green" });
});
