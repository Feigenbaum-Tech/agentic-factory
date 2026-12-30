// End-to-end delivery check (PRD AC-05): bunx installs the package from a local
// folder and runs setup in a fresh Git repository. Isolated cache, no network.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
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

const bunx = (args, own = env) => spawnSync("bunx", [`agentic-factory@file:${source}`, ...args], { cwd: scratch, env: own, encoding: "utf8" });
const bunxSetup = (target, ...extra) => bunx([target, "--host", "claude-code", "--non-interactive", ...extra]);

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

test("bunx with setup writes the same files as without a command", () => {
  const filesOf = (name, ...command) => {
    const target = join(scratch, name, "project");
    mkdirSync(target, { recursive: true });
    execFileSync("git", ["init", "-q", target]);
    const done = bunx([...command, target, "--host", "claude-code", "--non-interactive", "--authorize"]);
    assert.equal(done.status, 0, done.stderr + done.stdout);
    return readdirSync(target, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).filter((path) => !path.startsWith(join(target, ".git/")))
      .map((path) => [relative(target, path), readFileSync(path, "utf8")]).sort(([left], [right]) => (left < right ? -1 : 1));
  };
  const plain = filesOf("plain");
  assert.ok(plain.some(([path]) => path === ".agentic-factory/managed.json"));
  assert.deepEqual(filesOf("named", "setup"), plain);
});

test("bunx takes every command of the common help and shows that help itself", () => {
  // The help of setup is another one, so it tells whether bunx has put setup in front.
  const help = spawnSync(process.execPath, [join(source, "core/bin/daemon.ts"), "--help"], { env, encoding: "utf8" }).stdout;
  const commands = new Set([...help.matchAll(/^(?:usage:)? +agentic-factory (\S+)/gm)].map(([, name]) => name));
  assert.ok(commands.delete("setup") && commands.has("status"), help);
  for (const args of [["--help"], ["-h"], ...[...commands].map((name) => [name, "--help"])]) {
    const shown = bunx(args);
    assert.equal(shown.status, 0, shown.stderr);
    assert.equal(shown.stdout, help, args.join(" "));
  }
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

test("bunx with install installs this version of the factory", { skip: process.platform !== "linux" }, () => {
  const home = join(scratch, "factory-home");
  const bin = join(scratch, "bin");
  mkdirSync(bin);
  const calls = installSystem(bin, home);
  // Under bunx the session guard counts too, so the home folder is not the one getent names.
  const own = { ...env, HOME: join(scratch, "other-home"), GIT_ALLOW_PROTOCOL: "file", PATH: [bin, env.PATH].join(delimiter) };
  const { commits } = makeToolkitRemote(scratch, own);
  redirectGithub(scratch, own);

  const done = bunx(["install", PACKAGE.version], own);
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
