// Which ticket begins next and whether it may, without Git and a ticket tool.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { inOrder, refusal, waitsFor } from "../core/bin/daemon/next-start.ts";

const ticket = (ref, more = {}) => ({ ref, title: `Issue ${ref}`, assignees: [], createdAt: "2026-01-01T00:00:00Z", at: "released", ...more });

test("started before released, then the oldest", () => {
  const of = (at, ref, createdAt) => ({ ticket: ticket(ref, { at, createdAt }) });
  const waiting = [of("released", "1", "2026-01-01T00:00:00Z"), of("started", "3", "2026-03-01T00:00:00Z"), of("released", "4", "2025-12-31T00:00:00Z"), of("started", "2", "2026-02-01T00:00:00Z")];
  assert.deepEqual(inOrder(waiting).map((item) => item.ticket.ref), ["2", "3", "4", "1"]);
  assert.deepEqual(inOrder([]), []);
});

describe("what keeps the factory of alice from taking the ticket?", () => {
  for (const [what, at, assignees, expected, begunHere = true] of [
    ["mine", "released", ["alice"], null],
    ["mine, beside somebody else and in other letters", "released", ["bob", "Alice"], null],
    ["of nobody", "released", [], "is released, but assigned to nobody; assign it to alice"],
    ["of somebody else", "released", ["bob", "carol"], "is assigned to bob, carol, not to alice"],
    ["started here and mine", "started", ["alice"], null],
    ["started, but not on this computer", "started", ["alice"], "stands as started, but no run of this computer works on it", false],
    ["started, but of somebody else", "started", ["bob"], "is assigned to bob, not to alice"],
    ["started, but no longer mine", "started", [], "is at work, but assigned to nobody; assign it to alice"],
  ]) test(what, () => assert.equal(refusal(ticket("1", { at, assignees }), "alice", begunHere), expected));
});

test("open predecessors are named, and without one nothing waits", () => {
  assert.equal(waitsFor([]), null);
  assert.equal(waitsFor([ticket("2")]), "waits for #2 (Issue 2) to be closed");
  assert.equal(waitsFor([ticket("2"), ticket("KEY-3")]), "waits for #2 (Issue 2) and KEY-3 (Issue KEY-3) to be closed");
});
