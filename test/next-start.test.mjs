// Which ticket begins next and whether it may, without Git and GitHub.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { admission, blockedBy, inOrder } from "../core/bin/daemon/next-start.ts";

const ticket = (number, more = {}) => ({
  id: `acme/tickets#${number}`, number, url: `https://github.com/acme/tickets/issues/${number}`, title: `Issue ${number}`, assignees: [], createdAt: "2026-01-01T00:00:00Z", ...more,
});

test("running before ready, then the oldest", () => {
  const at = (state, number, createdAt) => ({ state, ticket: ticket(number, { createdAt }) });
  const waiting = [at("ready", 1, "2026-01-01T00:00:00Z"), at("running", 3, "2026-03-01T00:00:00Z"), at("ready", 4, "2025-12-31T00:00:00Z"), at("running", 2, "2026-02-01T00:00:00Z")];
  assert.deepEqual(inOrder(waiting).map((item) => item.ticket.number), [2, 3, 4, 1]);
  assert.deepEqual(inOrder([]), []);
});

describe("may the factory of alice take the ticket?", () => {
  const alice = { by: "alice", mayWrite: true };
  const bob = { by: "bob", mayWrite: true };
  const carol = { by: "carol", mayWrite: false };
  for (const [what, state, assignees, approval, expected, begunHere = true] of [
    ["mine, released by me", "ready", ["alice"], alice, { assign: false }],
    ["mine, released by somebody who may write", "ready", ["bob", "Alice"], bob, { assign: false }],
    ["mine, released by somebody who may not write", "ready", ["alice"], carol, { wait: "was released by carol, who may not write to the repository" }],
    ["of nobody, released by me", "ready", [], { ...alice, by: "ALICE" }, { assign: true }],
    ["of nobody, released by somebody else", "ready", [], bob, { wait: "is assigned to nobody and was released by bob, not by alice" }],
    ["of somebody else, whoever released it", "ready", ["bob", "carol"], alice, { wait: "is assigned to bob, carol, not to alice" }],
    ["running and mine: the approval is not asked for again", "running", ["alice"], null, { assign: false }],
    ["running and mine, but begun on another computer", "running", ["alice"], null, { wait: "is running, but was not begun on this computer" }, false],
    ["running, but of somebody else", "running", ["bob"], null, { wait: "is assigned to bob, not to alice" }],
    ["running, but no longer mine", "running", [], null, { wait: "is running, but no longer assigned to alice" }],
  ]) {
    test(what, async () => {
      const asked = async () => approval ?? assert.fail("nobody should ask for the approval");
      assert.deepEqual(await admission({ state, ticket: ticket(1, { assignees }) }, "alice", begunHere, asked), expected);
    });
  }
});

test("open predecessors are named, and without one nothing blocks", () => {
  assert.equal(blockedBy([]), null);
  assert.equal(blockedBy([ticket(2), ticket(3)]), [
    "blocked by open issues:", "- acme/tickets#2 Issue 2, https://github.com/acme/tickets/issues/2", "- acme/tickets#3 Issue 3, https://github.com/acme/tickets/issues/3",
    "close them, then release this one again",
  ].join("\n"));
});
