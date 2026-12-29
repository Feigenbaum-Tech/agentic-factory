// The answer of a review session (core/bin/factory/review-answer.ts): what counts as an answer
// and what does not, and that schema and check agree.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { answerSchema } from "../core/bin/factory/task-session.ts";
import { REVIEW_FIELDS, reviewAnswerOf } from "../core/bin/factory/review-answer.ts";

const SCHEMA = answerSchema(REVIEW_FIELDS);
const NOTE = { file: "src/money.ts", line: 12, problem: "The class has one user.", evidence: "Only src/list.ts calls it." };
const OPEN = { ...NOTE, status: "open" };
const FIXED = { ...NOTE, status: "fixed" };
const answer = (values = {}) => ({ result: "failed", reason: "One defect is open.", defects: [OPEN], notes: [NOTE], ...values });
const without = (object, key) => Object.fromEntries(Object.entries(object).filter(([name]) => name !== key));

describe("a valid answer", () => {
  const valid = {
    "failed with an open defect": answer(),
    "passed with a fixed defect": answer({ result: "passed", reason: null, defects: [FIXED] }),
    "passed with empty lists": answer({ result: "passed", reason: null, defects: [], notes: [] }),
    "blocked with empty lists": answer({ result: "blocked", reason: "The worktree has changes.", defects: [], notes: [] }),
    "a place without a line": answer({ defects: [{ ...OPEN, line: null }], notes: [{ ...NOTE, line: null }] }),
  };
  for (const [name, value] of Object.entries(valid)) {
    test(name, () => assert.deepEqual(reviewAnswerOf(value), value));
  }

  test("unknown fields are left out", () => {
    assert.deepEqual(reviewAnswerOf(answer({ extra: 1, notes: [{ ...NOTE, extra: 1 }] })), answer());
  });
});

describe("no answer", () => {
  test("a value that is no object", () => {
    for (const value of [null, undefined, "passed", 1, [], [answer()]]) assert.equal(reviewAnswerOf(value), null, JSON.stringify(value));
  });

  for (const key of SCHEMA.required) {
    test(`${key} is missing`, () => assert.equal(reviewAnswerOf(without(answer(), key)), null));
  }

  for (const key of SCHEMA.properties.defects.items.required) {
    test(`a defect without ${key}`, () => assert.equal(reviewAnswerOf(answer({ defects: [OPEN, without(OPEN, key)] })), null));
  }

  for (const key of SCHEMA.properties.notes.items.required) {
    test(`a note without ${key}`, () => assert.equal(reviewAnswerOf(answer({ notes: [without(NOTE, key)] })), null));
  }

  test("an unknown result or status", () => {
    assert.equal(reviewAnswerOf(answer({ result: "ok" })), null);
    assert.equal(reviewAnswerOf(answer({ defects: [{ ...OPEN, status: "wontfix" }] })), null);
  });

  test("a field of the wrong type", () => {
    for (const values of [
      { reason: 1 }, { defects: {} }, { notes: null }, { notes: ["text"] },
      { defects: [{ ...OPEN, line: "12" }] }, { defects: [{ ...OPEN, line: 1.5 }] }, { notes: [{ ...NOTE, evidence: null }] },
    ]) assert.equal(reviewAnswerOf(answer(values)), null, JSON.stringify(values));
  });

  test("passed with an open defect", () => {
    assert.equal(reviewAnswerOf(answer({ result: "passed", reason: null, defects: [FIXED, OPEN] })), null);
  });
});

test("the schema names the same choices as the check", () => {
  const { result, defects } = SCHEMA.properties;
  assert.deepEqual([...result.enum], ["passed", "failed", "blocked"]);
  for (const value of result.enum) assert.ok(reviewAnswerOf(answer({ result: value, defects: [] })), value);
  for (const status of defects.items.properties.status.enum) assert.ok(reviewAnswerOf(answer({ defects: [{ ...OPEN, status }] })), status);
});
