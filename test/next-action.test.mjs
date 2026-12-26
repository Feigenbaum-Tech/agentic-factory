// The decision table of factory.ts run: one test for each row and one for their order.
import assert from "node:assert/strict";
import { test } from "node:test";

import { nextAction } from "../core/bin/factory/next-action.ts";

const facts = (values = {}) => ({ openPhases: [], openForHuman: [], ...values });

test("an open code phase: implement every open code phase", () => {
  assert.deepEqual(nextAction(facts({ openPhases: [2, 3] })),
    { do: "session", step: "implement", phases: [2, 3], reason: "phases 2, 3 are open" });
  assert.equal(nextAction(facts({ openPhases: [2] })).reason, "phase 2 is open");
});

test("no code phase is open: the run ends and names the phases left for a person", () => {
  const all = nextAction(facts());
  assert.equal(all.do, "block");
  assert.match(all.reason, /every code phase is done, but .* cannot open the pull request yet$/);
  assert.match(nextAction(facts({ openForHuman: [3, 4] })).reason, /; open for you: phases 3, 4$/);
});

test("order: an open code phase comes before the end, whatever is left for a person", () => {
  assert.equal(nextAction(facts({ openPhases: [1], openForHuman: [2] })).do, "session");
});
