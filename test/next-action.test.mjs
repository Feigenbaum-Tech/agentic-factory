// The decision table of factory.ts run: one test for each row and one for their order.
import assert from "node:assert/strict";
import { test } from "node:test";

import { nextAction } from "../core/bin/factory/next-action.ts";

const repository = (name, state = "none", changed = true) => ({ name, changed, pull: { repository: name, state, ...(state !== "none" && { number: 7 }) } });
const facts = (values = {}) => ({ openPhases: [], openForHuman: [], repositories: [repository("app")], ...values });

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

test("no repository has commits and none has a pull request: block", () => {
  const repositories = [repository("app", "none", false), repository("api", "none", false)];
  assert.deepEqual(nextAction(facts({ repositories })), { do: "block", reason: "every code phase is done, but no repository was changed" });
});

test("changed repositories without a pull request: write their texts, then open the drafts", () => {
  assert.deepEqual(nextAction(facts({ repositories: [repository("app", "draft"), repository("api"), repository("docs", "none", false)] })),
    { do: "session", step: "pr", repositories: ["api"], reason: "api has no pull request" });
  assert.equal(nextAction(facts({ repositories: [repository("app"), repository("api")] })).reason, "app, api have no pull request");
});

test("every changed repository has its pull request: the run ends and names the phases left for a person", () => {
  for (const state of ["draft", "open", "merged"]) {
    const end = nextAction(facts({ repositories: [repository("app", state, state !== "merged"), repository("api", "none", false)] }));
    assert.equal(end.do, "block");
    assert.match(end.reason, /^every changed repository has its pull request, but .* does not wait for the CI yet$/);
  }
  assert.match(nextAction(facts({ repositories: [repository("app", "draft")], openForHuman: [3, 4] })).reason, /; open for you: phases 3, 4$/);
});
