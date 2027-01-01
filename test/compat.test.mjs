// The way from 2.2.0, the last release that keeps its files in .agentic-toolkit/: its installer,
// extracted from the tag (git archive), sets up a team workspace, the commands of the README move
// the folder, and this code updates it in one call with --approve-managed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { BUNDLE_AREAS, git, gitEnv, makeRemote } from "./fixtures/workspace-repos.mjs";

const BIN = fileURLToPath(new URL("../bin/agentic-factory.ts", import.meta.url));
const REPOSITORY = fileURLToPath(new URL("..", import.meta.url));

/** The commands of the README, so that the tests cover what a person would copy. */
const MOVING = /^### Moving from 2\.x$[\s\S]*?(?=^## )/m.exec(readFileSync(join(REPOSITORY, "README.md"), "utf8"))[0];
const BLOCKS = [...MOVING.matchAll(/^```bash\n([\s\S]*?)^```$/gm)].map(([, commands]) => commands);
const MOVE = BLOCKS[0];
const MOVE_OTHER_CHECKOUT = BLOCKS.at(-1);

/** Unpack the package of 2.2.0. A missing tag is an error, not a skip: Bun ignores skip on describe. */
function extractOld(directory) {
  const archive = join(directory, "old.tar");
  const packed = spawnSync("git", ["-C", REPOSITORY, "archive", "--format=tar", "-o", archive, "v2.2.0"], { encoding: "utf8" });
  assert.equal(packed.status, 0, `${packed.stderr}Fetch the tags first: git fetch --tags`);
  const unpacked = spawnSync("tar", ["-xf", archive, "-C", directory], { encoding: "utf8" });
  assert.equal(unpacked.status, 0, unpacked.stderr);
  return join(directory, "bin", "agentic-toolkit.ts");
}

const oldDirectory = realpathSync(mkdtempSync(join(tmpdir(), "agentic-factory-old-")));
const OLD_BIN = extractOld(oldDirectory);

let scratch;
let env;

after(() => rmSync(oldDirectory, { recursive: true, force: true }));

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "agentic-factory-compat-")));
  mkdirSync(join(scratch, "home"));
  env = gitEnv(join(scratch, "home"));
});

afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const runBin = (bin, args) => spawnSync(process.execPath, [bin, ...args], { input: "", encoding: "utf8", env });

describe("update of 2.2.0 after the move by hand", () => {
  const UPDATE = ["--non-interactive", "--authorize", "--approve-managed", "--no-sync"];
  const OWN = {
    ".claude/agents/hs-own.md": "---\nname: hs-own\n---\nOur role.\n",
    ".agentic-toolkit/sessions.jsonl": '{"session":"11111111-1111-4111-8111-111111111111","task":"demo"}\n',
  };
  const moved = (path) => path.replace(/^\.agentic-toolkit\//, ".agentic-factory/");
  const KEPT = ["workspace.json", "project.json", "worktree.json", "local.json", "sessions.jsonl"].map((name) => `.agentic-factory/${name}`)
    .concat(".claude/agents/hs-own.md", "CLAUDE.md");

  /** Every file outside .git with its content. */
  const contents = (root) => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !path.includes("/.git/")).map((path) => [path.slice(root.length + 1), readFileSync(path, "latin1")]));

  function moveByHand(root, commands = MOVE) {
    const done = spawnSync("bash", ["-ec", commands], { cwd: root, encoding: "utf8", env });
    assert.equal(done.status, 0, done.stderr + done.stdout);
  }

  /**
   * A team workspace set up by 2.2.0, by default in the root layout, with files of the team in it,
   * committed and moved. Returns the files before the move under their new paths.
   */
  function setUpTeam(root = join(scratch, "docs"), workspace = root) {
    const docs = makeRemote(scratch, "docs", env);
    const code = makeRemote(scratch, "code-a", env);
    git(scratch, ["clone", "-q", docs.bare, root], env);
    const done = runBin(OLD_BIN, [root, "--operation", "setup", "--host", "claude-code", "--worktree-location", "workspace",
      "--workspace-root", workspace, "--primary-role", "documentation", "--workspace-repo", `code-a=${code.bare}`,
      "--worktree-command", "npm ci", "--non-interactive", "--authorize"]);
    assert.equal(done.status, 0, done.stderr + done.stdout);
    for (const [path, content] of Object.entries(OWN)) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    git(root, ["add", "-A"], env);
    git(root, ["commit", "-q", "-m", "set up"], env);
    const before = Object.fromEntries(Object.entries(contents(root)).map(([path, content]) => [moved(path), content]));
    moveByHand(root);
    return { root, before };
  }

  function assertKept(root, before) {
    const now = contents(root);
    for (const path of KEPT) {
      assert.ok(before[path], path);
      assert.equal(now[path], before[path], path);
    }
  }

  /** The call stops with exit 2 and leaves every file as it is. */
  function stops(root, args, message) {
    const before = contents(root);
    const done = runBin(BIN, [root, ...args]);
    assert.equal(done.status, 2, done.stderr + done.stdout);
    assert.match(done.stderr + done.stdout, message);
    assert.deepEqual(contents(root), before);
  }

  test("a team workspace keeps its settings and own files and loses the factory", () => {
    const { root, before } = setUpTeam();
    const scripts = join(root, ".agentic-factory/bin");
    assert.ok(existsSync(join(scripts, "factory")));
    rmSync(join(root, "repos/code-a"), { recursive: true });
    const done = runBin(BIN, [root, ...UPDATE]);
    assert.equal(done.status, 0, done.stderr + done.stdout);
    assertKept(root, before);
    assert.equal(existsSync(join(root, ".agentic-toolkit")), false);
    for (const name of BUNDLE_AREAS) assert.equal(existsSync(join(root, name)), false, name);
    assert.deepEqual(readdirSync(scripts).sort(), ["knowledge", "knowledge.ts", "shared", "task", "task.ts", "workspace", "workspace.ts", "worktree", "worktree.ts"]);
    assert.ok(readFileSync(join(root, ".gitignore"), "utf8").split("\n").includes(".agentic-factory/sessions.jsonl"));
    assert.equal(existsSync(join(root, "repos/code-a")), false, "--no-sync clones nothing");
    assert.match(done.stdout, /clones are missing; run: bun \.agentic-factory\/bin\/workspace\.ts sync/);
    const again = runBin(BIN, [root, ...UPDATE]);
    assert.equal(again.status, 0, again.stderr + again.stdout);
    assert.match(again.stdout, /Nothing to change: \d+ managed files are current\./);
    // The map of 2.2.0 names the old folder; sync still knows it as generated and replaces it.
    const map = ["INDEX.md", "WORKSPACE.md"].find((name) => before[name]);
    assert.match(before[map], /^Generated by `\.agentic-toolkit\//m);
    const sync = spawnSync(process.execPath, [join(scripts, "workspace.ts"), "sync"], { cwd: root, encoding: "utf8", env });
    assert.equal(sync.status, 0, sync.stderr + sync.stdout);
    assert.match(readFileSync(join(root, map), "utf8"), /^Generated by `\.agentic-factory\//m);
  });

  test("another checkout gets the move with git pull and keeps its personal files", () => {
    const { root } = setUpTeam();
    git(root, ["push", "-q", "origin", "HEAD"], env); // the commit before the move
    const other = join(scratch, "other");
    git(scratch, ["clone", "-q", join(scratch, "remotes/docs.git"), other], env);
    const personal = { "local.json": '{"worktree_location":"home"}\n', "sessions.jsonl": '{"task":"other"}\n' };
    for (const [name, content] of Object.entries(personal)) writeFileSync(join(other, ".agentic-toolkit", name), content);
    git(root, ["add", "-A"], env);
    git(root, ["commit", "-q", "-m", "move"], env);
    git(root, ["push", "-q", "origin", "HEAD"], env);
    moveByHand(other, MOVE_OTHER_CHECKOUT);
    for (const [name, content] of Object.entries(personal)) assert.equal(readFileSync(join(other, ".agentic-factory", name), "utf8"), content);
    assert.equal(existsSync(join(other, ".agentic-toolkit")), false);
    assert.equal(git(other, ["status", "--porcelain"], env), "");
  });

  test("a Documentation Repo in the separate layout keeps its place, its settings and its orientation file", () => {
    const workspace = join(scratch, "ws");
    const { root, before } = setUpTeam(join(workspace, "repos", "docs"), workspace);
    const folders = () => ["", "repos", "refs", "worktrees"].map((name) => readdirSync(join(workspace, name)).sort());
    const placed = folders();
    const done = runBin(BIN, [root, "--non-interactive", "--authorize", "--approve-managed"]);
    assert.equal(done.status, 0, done.stderr + done.stdout);
    assertKept(root, before);
    assert.deepEqual(folders(), placed);
    for (const name of ["repos", "refs", "worktrees"]) assert.equal(existsSync(join(root, name)), false, name);
  });

  test("without the options the update needs each approval, and the sync runs", () => {
    const { root } = setUpTeam();
    stops(root, ["--non-interactive", "--authorize"], /^approval or resolution required: managed-file deletion requires separate approval: \.agentic-factory\/bin\/factory\.ts$/m);
    rmSync(join(root, "repos/code-a"), { recursive: true });
    const done = runBin(BIN, [root, "--non-interactive", "--authorize", "--approve-managed"]);
    assert.equal(done.status, 0, done.stderr + done.stdout);
    assert.ok(existsSync(join(root, "repos/code-a/.git")));
  });

  test("a managed file changed by hand stops the update, also one that would be deleted", () => {
    const { root } = setUpTeam();
    for (const [path, message] of [
      [".claude/skills/implement-plan/SKILL.md", /local changes conflict with the proposed update: \.claude\/skills\/implement-plan\/SKILL\.md/],
      [".agentic-factory/bin/factory.ts", /modified obsolete file requires manual resolution: \.agentic-factory\/bin\/factory\.ts/],
    ]) {
      const original = readFileSync(join(root, path));
      writeFileSync(join(root, path), `${original}our line\n`);
      stops(root, UPDATE, message);
      writeFileSync(join(root, path), original);
    }
  });

  test("a file of the team where a new script would go is not overwritten", () => {
    const { root } = setUpTeam();
    const path = ".agentic-factory/bin/task/release.ts";
    assert.equal(existsSync(join(root, path)), false, "2.2.0 has no such script");
    writeFileSync(join(root, path), "// Our script.\n");
    stops(root, UPDATE, /^approval or resolution required: existing unowned file requires approval: \.agentic-factory\/bin\/task\/release\.ts$/m);
  });
});
