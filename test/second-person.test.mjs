// The second person of a team: a clone of a Documentation Repo that is set up already needs
// only workspace.ts sync. Remotes are local bare repositories; no network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import { git, gitEnv, makeRemote, writeOlderWorkspace } from "./fixtures/workspace-repos.mjs";

const BIN = fileURLToPath(new URL("../bin/agentic-toolkit.ts", import.meta.url));
const AUTHORIZED = ["--non-interactive", "--authorize"];
const LOCAL = ".agentic-toolkit/local.json";

let scratch;
let env;
let founder;
let clone;

/** The first person sets the workspace up and pushes it with a task; the second one has only cloned it. */
beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "agentic-toolkit-second-")));
  mkdirSync(join(scratch, "home"));
  env = gitEnv(join(scratch, "home"));
  const [docs, code, ref] = ["team-docs", "code-a", "ref-x"].map((name) => makeRemote(scratch, name, env));
  founder = join(scratch, "founder");
  succeeds(setup(founder, [
    "--host", "claude-code", "--primary-repo", docs.bare,
    "--workspace-repo", `code-a=${code.bare}`, "--workspace-repo", `ref-x=${ref.bare}:reference`, ...AUTHORIZED,
  ]));
  git(founder, ["config", "--global", "user.name", "Test"], env);
  mkdirSync(join(founder, "tasks", "demo-task"), { recursive: true });
  succeeds(script(founder, "task.ts", "status", "demo-task", "--init"));
  git(founder, ["add", "-A"], env);
  git(founder, ["commit", "-q", "-m", "install agentic-toolkit"], env);
  git(founder, ["push", "-q", "origin", "main"], env);
  clone = join(scratch, "my clone");
  git(scratch, ["clone", "-q", docs.bare, clone], env);
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function setup(folder, args) {
  return spawnSync(process.execPath, [BIN, folder, ...args], { encoding: "utf8", env });
}

function script(folder, name, ...args) {
  return spawnSync(process.execPath, [join(folder, ".agentic-toolkit/bin", name), ...args], { cwd: folder, encoding: "utf8", env });
}

function succeeds(result) {
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout;
}

function stopsWithoutWriting(result, message) {
  assert.equal(result.status, 2, result.stdout);
  assert.match(result.stderr, message);
  for (const path of [LOCAL, "repos", "refs", "worktrees"]) assert.equal(existsSync(join(clone, path)), false, path);
}

test("after git clone, sync alone gives a workspace to work in, and setup has nothing to change", () => {
  const output = succeeds(script(clone, "workspace.ts", "sync"));
  assert.match(output, /^wrote \.agentic-toolkit\/local\.json: this clone is the workspace root$/m);
  for (const path of ["repos/code-a/README.md", "refs/ref-x/README.md", "worktrees", "WORKSPACE.md"]) assert.ok(existsSync(join(clone, path)), path);
  assert.equal(readFileSync(join(clone, LOCAL), "utf8"), readFileSync(join(founder, LOCAL), "utf8").replace(founder, clone));
  assert.equal(git(clone, ["status", "--porcelain"], env), "");
  assert.doesNotMatch(succeeds(script(clone, "workspace.ts", "sync")), /^wrote/m, "only once");

  assert.match(succeeds(setup(clone, AUTHORIZED)), /^Nothing to change: /m);

  succeeds(script(clone, "worktree.ts", "demo-task", "--repo", "code-a"));
  assert.ok(existsSync(join(clone, "worktrees", "code-a", "demo-task", "README.md")));
});

test("before the first sync the other scripts name it and write nothing", () => {
  for (const call of [
    ["workspace.ts", "status"], ["workspace.ts", "lock", "tasks/demo-task"],
    ["worktree.ts", "demo-task", "--repo", "code-a"], ["task.ts", "start", "demo-task"],
  ]) {
    stopsWithoutWriting(script(clone, ...call), /no \.agentic-toolkit\/local\.json; run bun \.agentic-toolkit\/bin\/workspace\.ts sync/);
    assert.equal(git(clone, ["status", "--porcelain", "--ignored"], env), "", call.join(" "));
  }
});

test("without a documentation repository sync names the setup as before", () => {
  const path = join(clone, ".agentic-toolkit/workspace.json");
  writeFileSync(path, readFileSync(path, "utf8").replace('"documentation"', '"own"'));
  stopsWithoutWriting(script(clone, "workspace.ts", "sync"), /no \.agentic-toolkit\/local\.json; run agentic-toolkit setup with --worktree-location workspace/);
});

test("without the ignore rules, or only the one for local.json, sync stops", () => {
  const path = join(clone, ".gitignore");
  const rules = readFileSync(path, "utf8");
  for (const [text, missing] of [
    ["", /local\.json, repos\/x, refs\/x, worktrees\/x, WORKSPACE\.md not ignored by Git/],
    [rules.replace(`${LOCAL}\n`, ""), /root layout: \.agentic-toolkit\/local\.json not ignored by Git .*; add \.agentic-toolkit\/local\.json, \/repos\//],
  ]) {
    writeFileSync(path, text);
    const result = script(clone, "workspace.ts", "sync");
    stopsWithoutWriting(result, missing);
    assert.match(result.stderr, /outside this clone run agentic-toolkit setup with --workspace-root/);
  }
});

test("a file of the user in the place of the map stops the first sync before local.json is written", () => {
  // A workspace from before index_file: its map is INDEX.md.
  const { repositories } = JSON.parse(readFileSync(join(clone, ".agentic-toolkit/workspace.json"), "utf8"));
  writeOlderWorkspace(clone, repositories);
  writeFileSync(join(clone, "INDEX.md"), "# mine\n");
  stopsWithoutWriting(script(clone, "workspace.ts", "sync"), /INDEX\.md is no generated workspace map/);
  assert.equal(readFileSync(join(clone, "INDEX.md"), "utf8"), "# mine\n");
});
