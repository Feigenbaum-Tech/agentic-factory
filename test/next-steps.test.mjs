import { test } from "node:test";
import assert from "node:assert/strict";
import { renderNextSteps } from "../lib/next-steps.ts";

test("a source repository cloned and switched to own in one run gets one worktree step", () => {
  const text = renderNextSteps({
    root: "/w/repos/team-docs",
    host: "claude-code",
    workspaceRoot: "/w",
    worktree: true,
    primaryName: "team-docs",
    primaryRole: "documentation",
    newSources: ["lib-ref", "product-a", "lib-ref"],
  });
  const steps = (name) => text.split("\n").filter((line) => line.includes(`--repo ${name} `));
  assert.equal(steps("lib-ref").length, 1, text);
  assert.equal(steps("product-a").length, 1, text);
});

test("no layout and no map name asks to change the orientation file", () => {
  const base = { host: "claude-code", worktree: true, primaryName: "team-docs", primaryRole: "documentation" };
  for (const place of [
    { root: "/w", workspaceRoot: "/w" },
    { root: "/w/repos/team-docs", workspaceRoot: "/w", indexFile: "MAP.md" },
  ]) {
    assert.doesNotMatch(renderNextSteps({ ...base, ...place }), /orientation file|by hand/);
  }
});
