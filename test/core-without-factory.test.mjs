// Every command a skill or the hook calls, in a fresh team workspace on a computer without the
// factory: only the installed scripts, and no agentic-factory in the PATH.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { SESSION_VARIABLE } from "../core/bin/shared/session-variable.ts";
import { setupTaskWorkspace } from "./fixtures/task-workspace.mjs";

const SLUG = "order-export";
const PLAN = "# Plan\n\n## Phase 1: Export\n\nRepositories: product-a\n\n- [ ] Tests pass\n";

let ws;
let env;

const script = (name, args, input) =>
  spawnSync(process.execPath, [join(ws.docs, ".agentic-factory/bin", name), ...args], { cwd: ws.docs, encoding: "utf8", env, input });
function works(name, args, output, input) {
  const done = script(name, args, input);
  assert.equal(done.status, 0, `${name} ${args.join(" ")}: ${done.stderr}${done.stdout}`);
  assert.match(done.stdout, output, `${name} ${args.join(" ")}`);
}

before(() => {
  ws = setupTaskWorkspace({ slug: SLUG, user: "Test User", files: { [`tasks/${SLUG}/05-plan-export.md`]: PLAN } });
  // In a session of the factory the hook is silent.
  const { [SESSION_VARIABLE]: _, ...plain } = ws.env;
  env = { ...plain, PATH: "/usr/bin:/bin" };
});

after(() => rmSync(ws.scratch, { recursive: true, force: true }));

test("every command of the skills works", { skip: process.platform === "win32" }, () => {
  assert.notEqual(spawnSync("sh", ["-c", "command -v agentic-factory"], { env }).status, 0);
  assert.deepEqual(readdirSync(join(ws.docs, ".agentic-factory/bin")).sort(),
    ["knowledge", "knowledge.ts", "shared", "task", "task.ts", "workspace", "workspace.ts", "worktree", "worktree.ts"]);

  mkdirSync(join(ws.docs, "tasks/second"));
  works("task.ts", ["status", "second", "--init"], /captured/);
  works("task.ts", ["status", SLUG, "--state", "plan"], /plan/);
  works("task.ts", ["check", SLUG], /worktree present, branch order-export/);
  works("task.ts", ["use", SLUG, "--step", "plan", "--session", "11111111-1111-4111-8111-111111111111"], /order-export/);
  works("task.ts", ["hook"], /"sessionTitle":"order-export: /, JSON.stringify({
    hook_event_name: "UserPromptSubmit", session_id: "22222222-2222-4222-8222-222222222222", prompt: `/implement-plan ${SLUG}`, cwd: ws.docs,
  }));
  mkdirSync(join(ws.docs, "knowledge/notes"), { recursive: true });
  writeFileSync(join(ws.docs, "knowledge/notes/export.md"), "---\ntype: note\ndescription: How the export works.\n---\n");
  works("knowledge.ts", ["index"], /^knowledge\/notes\/\n- export\.md: How the export works\.$/m);
  works("task.ts", ["list"], /order-export/);
  works("task.ts", ["start", SLUG, "--print"], /^cd .* claude /);
  works("task.ts", ["release", SLUG, "--print"], /^release for: implementation$/m);
  works("workspace.ts", ["status"], /product-a/);
  works("worktree.ts", ["second", "--repo", "product-a"], /second/);
  assert.ok(existsSync(join(ws.workspace, "worktrees/product-a/second")));
});

test("run and review name the command of the factory and change nothing", () => {
  const path = join(ws.docs, "tasks", SLUG, "status.json");
  const status = readFileSync(path, "utf8");
  for (const [args, command] of [[["run", SLUG, "--json"], "implement"], [["review", SLUG], "review"]]) {
    const done = script("task.ts", args);
    assert.deepEqual([done.status, done.stdout, done.stderr],
      [2, "", `task: task.ts ${args[0]} is now a command of the installed factory: agentic-factory ${command} <slug>\n`]);
  }
  assert.equal(readFileSync(path, "utf8"), status);
});
