// An existing repository with the role documentation proposes itself as the Workspace Root:
// a repository with content, a clone made by hand and a repository that a cancelled setup
// left without a commit. Remotes are local bare repositories; no network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import { git, gitEnv, initWithCommit, makeRemote } from "./fixtures/workspace-repos.mjs";

const BIN = fileURLToPath(new URL("../bin/agentic-toolkit.ts", import.meta.url));
const AUTHORIZED = ["--non-interactive", "--authorize"];
const HOST = ["--host", "claude-code"];

let scratch;
let env;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "agentic-toolkit-rootexisting-")));
  mkdirSync(join(scratch, "home"));
  env = gitEnv(join(scratch, "home"));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function setup(folder, args, input = "") {
  return spawnSync(process.execPath, [BIN, folder, ...args], { input, encoding: "utf8", env });
}

function succeeds(result) {
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout;
}

const text = (folder, name) => readFileSync(join(folder, ".agentic-toolkit", name), "utf8");
const listed = (folder) => JSON.parse(text(folder, "workspace.json")).repositories;
const workspaceRoot = (folder) => JSON.parse(text(folder, "local.json")).workspace_root;

/** An existing repository with a commit at a path below the scratch folder. */
function repository(...path) {
  const root = join(scratch, ...path);
  mkdirSync(join(root, ".."), { recursive: true });
  initWithCommit(root, env);
  return root;
}

test("the role documentation proposes the repository itself, beside and below repos/; own keeps the proposals", () => {
  for (const [place, mode] of [["plain", "single"], ["ws/repos", "workspace"]]) {
    const automatic = repository(place, "docs");
    succeeds(setup(automatic, [...HOST, "--mode", "workspace", ...AUTHORIZED]));
    assert.equal(workspaceRoot(automatic), automatic);
    assert.deepEqual(listed(automatic).map((entry) => [entry.name, entry.role]), [["docs", "documentation"]]);

    const guided = repository(place, "guided");
    // mode; role and workspace root: Enter; no further repository, no details, apply; no first commit is offered
    const output = succeeds(setup(guided, HOST, "workspace\n\n\n\nn\ny\n"));
    assert.ok(output.includes(`How do you want to set up? [${mode}]`), output);
    assert.ok(output.includes(`workspace root [${guided}] (Enter accepts the default): `), output);
    assert.doesNotMatch(output, /First commit/);
    assert.equal(workspaceRoot(guided), guided);
  }

  const spaced = repository("my docs");
  const unnamed = setup(spaced, [...HOST, "--mode", "workspace", ...AUTHORIZED]);
  assert.equal(unnamed.status, 2);
  assert.match(unnamed.stderr, /the folder name my docs cannot be a repository name; .*pass --workspace-repo NAME=URL:documentation/);
  succeeds(setup(spaced, [...HOST, "--mode", "workspace", "--workspace-repo", `docs=${spaced}:documentation`, ...AUTHORIZED]));
  assert.deepEqual([workspaceRoot(spaced), listed(spaced)[0].name], [spaced, "docs"]);

  const own = ["--mode", "workspace", "--primary-role", "own"];
  const inside = repository("ws", "repos", "app");
  succeeds(setup(inside, [...HOST, ...own, "--no-sync", ...AUTHORIZED]));
  assert.equal(workspaceRoot(inside), join(scratch, "ws"));
  const outside = setup(repository("app"), [...HOST, ...own, ...AUTHORIZED]);
  assert.equal(outside.status, 2);
  assert.match(outside.stderr, /missing required value: workspace root/);
});

test("a clone made by hand gives the local.json of joining, guided and without questions; --mode single goes first", () => {
  const docs = makeRemote(scratch, "team-docs", env);
  const code = makeRemote(scratch, "code-a", env);
  const clone = (remote, name) => {
    const folder = join(scratch, name);
    git(scratch, ["clone", "-q", remote, folder], env);
    return folder;
  };
  const founder = clone(docs.bare, "founder");
  succeeds(setup(founder, [...HOST, "--mode", "workspace", "--workspace-repo", `code-a=${code.bare}`, ...AUTHORIZED]));
  git(founder, ["add", "-A"], env);
  git(founder, ["commit", "-q", "-m", "install agentic-toolkit"], env);
  const published = join(scratch, "published.git");
  git(scratch, ["clone", "-q", "--bare", founder, published], env);

  const joined = join(scratch, "joined");
  succeeds(setup(joined, ["--primary-repo", published, ...AUTHORIZED]));
  const same = (folder) => {
    assert.equal(text(folder, "local.json").replaceAll(folder, joined), text(joined, "local.json"));
    assert.ok(existsSync(join(folder, "repos", "code-a", "README.md")), folder);
    assert.equal(git(folder, ["status", "--porcelain"], env), "");
  };
  const automatic = clone(published, "automatic");
  succeeds(setup(automatic, AUTHORIZED));
  same(automatic);

  const guided = clone(published, "guided");
  // menu and workspace root: Enter; apply
  const output = succeeds(setup(guided, [], "\n\ny\n"));
  assert.match(output, /choose an action \[update\] \(choices: update, settings, exit;/, "nothing left to convert");
  assert.doesNotMatch(output, /How do you want to set up/);
  same(guided);

  const single = clone(published, "single");
  succeeds(setup(single, ["--mode", "single", ...AUTHORIZED]));
  assert.equal(JSON.parse(text(single, "local.json")).worktree_location, "repo");
  assert.equal(existsSync(join(single, "repos")), false);
});

test("declined after the new repository: the same call gives the root layout with its name and one commit", () => {
  const folder = join(scratch, "team werkbank");
  mkdirSync(folder);
  writeFileSync(join(folder, "notes.txt"), "keep me\n");
  const call = [...HOST, "--mode", "workspace", "--primary-name", "docs", "--initial-commit"];
  // URL is not asked with a name; role: Enter; structure approval; no further repository, no details, no apply
  const declined = setup(folder, call, "\ny\n\nn\nn\n");
  assert.equal(declined.status, 2, declined.stderr + declined.stdout);
  assert.match(declined.stdout, /Cancelled; no toolkit files written/);
  assert.ok(existsSync(join(folder, ".git")));

  const elsewhere = setup(folder, [...call, "--primary-role", "own", "--workspace-root", join(scratch, "ws"), ...AUTHORIZED]);
  assert.equal(elsewhere.status, 2);
  assert.match(elsewhere.stderr, /--primary-name applies to an existing repository only when it is the Workspace Root itself/);

  succeeds(setup(folder, [...call, ...AUTHORIZED]));
  assert.deepEqual(listed(folder), [{ name: "docs", url: folder, branch: "main", role: "documentation" }]);
  assert.equal(workspaceRoot(folder), folder);
  assert.equal(git(folder, ["rev-list", "--count", "HEAD"], env), "1");
  assert.equal(git(folder, ["status", "--porcelain"], env), "?? notes.txt");
});

test("guided, a repository without a commit proposes a workspace, asks for a usable name and offers the first commit", () => {
  const folder = join(scratch, "zweite werkbank");
  git(scratch, ["init", "-q", "-b", "main", folder], env);
  // mode, role, workspace root: Enter; name; no further repository, no details, apply, first commit
  const output = succeeds(setup(folder, HOST, "\n\n\ndocs\n\nn\ny\ny\n"));
  assert.match(output, /How do you want to set up\? \[workspace\]/);
  assert.match(output, /Once the repository has an online address, record it/, "named as on the first run");
  assert.equal(listed(folder)[0].name, "docs");
  assert.equal(git(folder, ["status", "--porcelain"], env), "");
});

test("the clone of an empty repository goes on like a new one, with the name of its URL", () => {
  const bare = join(scratch, "team-docs.git");
  git(scratch, ["init", "-q", "--bare", "-b", "main", bare], env);
  const folder = join(scratch, "my folder");
  const call = [...HOST, "--initial-commit"];
  // structure approval; no further repository, no details, no apply
  const declined = setup(folder, [...call, "--primary-repo", bare], "y\n\nn\nn\n");
  assert.equal(declined.status, 2, declined.stderr + declined.stdout);
  const repeated = setup(folder, [...call, "--primary-repo", bare, "--primary-name", "docs", ...AUTHORIZED]);
  assert.equal(repeated.status, 2);
  assert.match(repeated.stderr, /rerun without --primary-repo\.$/m, "--primary-name stays and gives the workspace");
  succeeds(setup(folder, [...call, "--mode", "workspace", ...AUTHORIZED]));
  assert.deepEqual(listed(folder), [{ name: "team-docs", url: bare, branch: "main", role: "documentation" }]);
  assert.equal(git(folder, ["rev-list", "--count", "HEAD"], env), "1");
});
