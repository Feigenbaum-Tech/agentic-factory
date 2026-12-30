// End-to-end delivery check (PRD AC-05): bunx installs the package from a local
// folder and runs setup in a fresh Git repository. Isolated cache, no network.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { copyToolkit, installSystem, makeToolkitRemote, redirectGithub } from "./fixtures/toolkit-versions.mjs";
import { gitEnv } from "./fixtures/workspace-repos.mjs";

const TOOLKIT = fileURLToPath(new URL("..", import.meta.url));
const PACKAGE = JSON.parse(readFileSync(join(TOOLKIT, "package.json"), "utf8"));

let scratch;
let env;
let source;

before(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "agentic-factory-bunx-")));
  // bunx installs below TMPDIR and caches in BUN_INSTALL_CACHE_DIR; the registry
  // address is unreachable on purpose.
  mkdirSync(join(scratch, "tmp"));
  env = { ...gitEnv(join(scratch, "home")), TMPDIR: join(scratch, "tmp"), BUN_INSTALL_CACHE_DIR: join(scratch, "cache"), npm_config_registry: "http://127.0.0.1:9" };
  source = join(scratch, "source");
  copyToolkit(source);
});

after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function bunxSetup(target, ...extra) {
  return spawnSync(
    "bunx",
    [`agentic-factory@file:${source}`, target, "--operation", "setup", "--host", "claude-code",
      "--non-interactive", ...extra],
    { cwd: scratch, env, encoding: "utf8" },
  );
}

test("bunx setup from a folder writes managed state with toolkit_version", () => {
  const target = join(scratch, "target");
  execFileSync("git", ["init", "-q", target]);

  const preview = bunxSetup(target);
  assert.equal(preview.status, 2, preview.stderr);
  assert.match(preview.stdout, /^create: \.claude\/skills\/setup\/SKILL\.md$/m);
  assert.equal(existsSync(join(target, ".agentic-factory")), false, "preview without --authorize writes nothing");

  const result = bunxSetup(target, "--authorize");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /Setup complete for /);
  const record = JSON.parse(readFileSync(join(target, ".agentic-factory/managed.json"), "utf8"));
  assert.equal(record.schema_version, 1);
  assert.equal(record.toolkit_version, PACKAGE.version);
  assert.ok(".claude/skills/create-task/SKILL.md" in record.files);
  assert.ok(existsSync(join(target, ".claude/agents/implementer-agent.md")));
  const ignored = spawnSync("git", ["-C", target, "check-ignore", "-q", "--", ".agentic-factory/local.json"]);
  assert.equal(ignored.status, 0, "local settings are Git-ignored");
  for (const path of [".agentic-factory/worktree.json", ".agentic-factory/bin/worktree.ts", ".claude/worktrees/.gitignore", ".claude/skills/setup-worktree/SKILL.md"]) {
    assert.ok(existsSync(join(target, path)), `default setup installs the worktree workflow: ${path}`);
  }
  const worktrees = spawnSync("git", ["-C", target, "worktree", "list", "--porcelain"], { encoding: "utf8" }).stdout;
  assert.equal(worktrees.split("\n").filter((line) => line.startsWith("worktree ")).length, 1, "setup creates no worktree");
});

test("bunx from a missing path creates a workspace with flags only (AC-01, AC-22)", () => {
  const workspace = join(scratch, "missing", "workspace");
  assert.equal(existsSync(workspace), false);
  const args = [workspace, "--mode", "workspace", "--primary-name", "product-a", "--primary-role", "own"];

  const preview = bunxSetup(...args);
  assert.equal(preview.status, 2, preview.stderr + preview.stdout);
  assert.match(preview.stdout, /Creating folders and repositories requires approval/);
  assert.equal(existsSync(join(scratch, "missing")), false, "creating the structure without --authorize creates nothing");

  const result = bunxSetup(...args, "--authorize", "--initial-commit");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.doesNotMatch(result.stdout, /\x1b\[/, "plain output without a TTY has no ANSI codes");
  assert.match(result.stdout, new RegExp(`create a new Git repository in ${join(workspace, "repos", "product-a")} \\(branch main\\)`));
  for (const folder of ["repos", "refs", "worktrees"]) assert.ok(existsSync(join(workspace, folder)), folder);
  assert.equal(existsSync(join(workspace, ".git")), false, "no repository at the Workspace Root");
  assert.ok(existsSync(join(workspace, "WORKSPACE.md")), "the workspace sync wrote WORKSPACE.md");

  const primary = join(workspace, "repos", "product-a");
  const record = JSON.parse(readFileSync(join(primary, ".agentic-factory/managed.json"), "utf8"));
  assert.equal(record.toolkit_version, PACKAGE.version);
  const config = JSON.parse(readFileSync(join(primary, ".agentic-factory/workspace.json"), "utf8"));
  assert.deepEqual(config.repositories.map((entry) => [entry.name, entry.role]), [["product-a", "own"]]);
  const local = JSON.parse(readFileSync(join(primary, ".agentic-factory/local.json"), "utf8"));
  assert.equal(local.worktree_location, "workspace");
  assert.equal(local.workspace_root, workspace);

  const log = spawnSync("git", ["-C", primary, "log", "--format=%s"], { encoding: "utf8" });
  assert.equal(log.stdout, "Add agentic-factory setup for claude-code\n", "exactly one first commit");
  assert.match(result.stdout, /^What to do next:$/m);
  assert.match(result.stdout, /\/create-task/);
});

test("bunx installs the factory in the version of the package", { skip: process.platform !== "linux" }, () => {
  const home = join(scratch, "factory-home");
  const bin = join(scratch, "bin");
  mkdirSync(bin);
  const calls = installSystem(bin, home);
  // Under bunx the session guard counts too, so the home folder is not the one getent names.
  const own = { ...env, HOME: join(scratch, "other-home"), GIT_ALLOW_PROTOCOL: "file", PATH: [bin, env.PATH].join(delimiter) };
  const { commits } = makeToolkitRemote(scratch, own);
  redirectGithub(scratch, own);
  const bunx = (...args) => spawnSync("bunx", [`agentic-factory@file:${source}`, "--operation", "install-factory", ...args], { cwd: scratch, env: own, encoding: "utf8" });

  const refused = bunx(join(scratch, "target"));
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /install-factory: takes no target/);

  const done = bunx();
  assert.equal(done.status, 0, done.stderr + done.stdout);
  const share = join(own.HOME, ".local/share/agentic-factory");
  assert.deepEqual(JSON.parse(readFileSync(join(share, "versions.json"), "utf8")), { active: PACKAGE.version, previous: null, commits: { [PACKAGE.version]: commits[PACKAGE.version] } });
  const unit = readFileSync(join(own.HOME, ".config/systemd/user/agentic-factory.service"), "utf8");
  assert.ok(unit.includes(`"PATH=${bin}:`), "without the folders bunx puts in front");
  assert.doesNotMatch(unit, /node_modules/);
  const status = spawnSync(join(own.HOME, ".local/bin/agentic-factory"), ["status"], { cwd: scratch, env: own, encoding: "utf8" });
  assert.equal(status.stdout, `agentic-factory ${PACKAGE.version}\nnewest: ${PACKAGE.version}\nthe factory has not run here yet\n`, status.stderr);
  assert.deepEqual(calls(), []);
});
