// The table of the workflows: what follows after each state, who starts it, and what a person reads.
// The final answers of the skills name the same step.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { STATES, nextStep, nextText } from "../core/bin/task.ts";

const step = (workflow, state) => {
  const next = nextStep(workflow, state);
  return next && [next.state, next.by, next.skill].filter(Boolean).join(" ");
};

describe("the next step", () => {
  for (const [workflow, rows] of Object.entries({
    rpi: {
      captured: "questions factory create-research-questions",
      questions: "research factory create-research",
      research: "design factory create-design-discussion",
      design: "plan human create-plan",
      outline: "implementing factory implement-outline",
      plan: "implementing factory implement-plan",
      implementing: "implementing factory", review: "review factory", pr: "pr factory",
      prd: "plan human create-plan",
      "tech-design": "plan human create-plan",
    },
    prd: {
      captured: "questions factory create-research-questions",
      questions: "research factory create-research",
      research: "prd human create-prd",
      prd: "tech-design human create-tech-design",
      "tech-design": "outline human create-structure-outline",
      outline: "implementing factory implement-outline",
      plan: "implementing factory implement-outline",
      design: "tech-design human create-tech-design",
      implementing: "implementing factory", review: "review factory", pr: "pr factory",
    },
  })) {
    for (const [state, expected] of Object.entries(rows)) test(`${workflow}, ${state}: ${expected}`, () => assert.equal(step(workflow, state), expected));
  }

  test("freestyle has none at any state; accepted, paused and closed tasks have none in any workflow", () => {
    for (const state of STATES) assert.equal(nextStep("freestyle", state), null, state);
    for (const workflow of ["rpi", "prd"]) for (const state of ["acceptance", "done", "blocked", "cancelled"]) assert.equal(nextStep(workflow, state), null, state);
  });

  test("every open state has a text in every workflow", () => {
    for (const workflow of ["rpi", "prd", "freestyle"]) {
      for (const state of STATES) assert.equal(nextText(workflow, state) === "", ["done", "blocked", "cancelled"].includes(state), `${workflow} ${state}`);
    }
  });
});

describe("the final answers name the next step of the workflow", () => {
  const OTHER = "any other workflow, or without one";

  /** The skill of each variant of a template, by the words of its heading "[With …:]". */
  function variants(path) {
    const text = readFileSync(new URL(`../core/skills/${path}`, import.meta.url), "utf8");
    return Object.fromEntries([...text.matchAll(/^\[With (.+):\]\n\n```text\n\/([a-z-]+) \{task-slug\}\n```$/gm)].map(([, heading, skill]) => [heading, skill]));
  }

  for (const verb of ["create", "iterate"]) {
    for (const [state, path] of Object.entries({
      research: `${verb}-research/references/research_final_answer.md`,
      design: `${verb}-design-discussion/references/design_discussion_final_answer_resolved.md`,
    })) {
      test(path, () => {
        const skills = variants(path);
        assert.ok(skills[OTHER], `variant "${OTHER}"`);
        for (const workflow of ["rpi", "prd"]) {
          assert.equal(skills[`the workflow ${workflow}`] ?? skills[OTHER], nextStep(workflow, state).skill, workflow);
        }
        assert.ok(nextText("freestyle", state).endsWith(`/${skills[OTHER]}`), `freestyle: /${skills[OTHER]}`);
      });
    }
  }
});
