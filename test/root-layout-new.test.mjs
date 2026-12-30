// Setup in a target without a repository gives root layout: the folder itself becomes the
// Documentation Repo and the Workspace Root, guided and without questions.
// Remotes are local bare repositories; no network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import { BUNDLE, git, gitEnv, makeRemote } from "./fixtures/workspace-repos.mjs";

const BIN = fileURLToPath(new URL("../bin/agentic-toolkit.ts", import.meta.url));
const AUTHORIZED = ["--mode", "workspace", "--non-interactive", "--authorize"];

let scratch;
let env;
let target;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "agentic-toolkit-rootnew-")));
  mkdirSync(join(scratch, "home"));
  env = gitEnv(join(scratch, "home"));
  target = join(scratch, "team-werkbank");
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function setup(folder, args, input = "") {
  return spawnSync(process.execPath, [BIN, folder, ...args], { input, encoding: "utf8", env });
}

const automatic = (folder, ...extra) => setup(folder, ["--host", "claude-code", ...AUTHORIZED, ...extra]);
const listed = (folder) => JSON.parse(readFileSync(join(folder, ".agentic-toolkit/workspace.json"), "utf8"));

/** The layouts the output introduces, in order. */
const introductions = (output) => [...output.matchAll(/folder itself is your Documentation Repo|repos\/<docs>\/  Documentation Repo/g)]
  .map(([line]) => (line.startsWith("folder") ? "root" : "separate"));

/** The folder is the repository, the Workspace Root and the listed Documentation Repo. */
function assertRootLayout(folder, name) {
  for (const path of [".git", "repos", "refs", "worktrees", "WORKSPACE.md"]) assert.ok(existsSync(join(folder, path)), path);
  assert.deepEqual(readdirSync(join(folder, "repos")), [], "no second repository below repos/");
  assert.deepEqual(listed(folder), { index_file: "WORKSPACE.md", repositories: [{ name, url: folder, branch: "main", role: "documentation" }] });
  assert.equal(JSON.parse(readFileSync(join(folder, ".agentic-toolkit/local.json"), "utf8")).workspace_root, folder);
}

test("guided: the proposed answers and the approvals make a missing or empty folder the Workspace Root", () => {
  const empty = join(scratch, "empty");
  mkdirSync(empty);
  for (const [folder, name] of [[target, "team-werkbank"], [empty, "empty"]]) {
    // host, mode, URL and role: Enter; structure approval; no further repository, no details, apply, first commit
    const result = setup(folder, [], "\n\n\n\ny\n\nn\ny\ny\n");
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /How do you want to set up\? \[workspace\] \(choices: workspace, single; Enter accepts the default\): /);
    assert.doesNotMatch(result.stdout, /Primary Repository name/, "the folder gives the name");
    assert.deepEqual(introductions(result.stdout), ["root"]);
    assert.match(result.stdout, /use --layout separate\./);
    assert.match(readFileSync(join(folder, "AGENTS.md"), "utf8"), /which is the workspace root itself[\s\S]*`WORKSPACE\.md`[\s\S]*`repos\/<repository>\/`/);
    assert.ok(result.stdout.includes(`| create a new Git repository in ${folder} (branch main)`));
    assertRootLayout(folder, name);
    assert.equal(git(folder, ["status", "--porcelain"], env), "");
  }
});

test("without questions neither --workspace-root nor --primary-name is needed; Git hides clones, worktrees and the map", () => {
  const code = makeRemote(scratch, "code-a", env);
  const ref = makeRemote(scratch, "ref-x", env);
  const plain = join(scratch, "plain");
  assert.equal(automatic(plain).status, 0);
  assertRootLayout(plain, "plain");

  const result = automatic(target, "--initial-commit",
    "--workspace-repo", `code-a=${code.bare}`, "--workspace-repo", `ref-x=${ref.bare}:reference`);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(git(target, ["rev-list", "--count", "HEAD"], env), "1");
  const script = (name, ...args) => spawnSync(process.execPath, [join(target, ".agentic-toolkit/bin", name), ...args], { cwd: target, encoding: "utf8", env });
  // worktree.ts --repo needs a task with a state, and that needs the user of the Git configuration.
  git(target, ["config", "user.name", "Test"], env);
  mkdirSync(join(target, "tasks", "task-one"), { recursive: true });
  const task = script("task.ts", "status", "task-one", "--init");
  assert.equal(task.status, 0, task.stderr + task.stdout);
  const worktree = script("worktree.ts", "task-one", "--repo", "code-a");
  assert.equal(worktree.status, 0, worktree.stderr + worktree.stdout);
  for (const path of ["repos/code-a/README.md", "refs/ref-x/README.md", "worktrees/code-a/task-one/README.md", "WORKSPACE.md"]) {
    assert.ok(existsSync(join(target, path)), path);
  }
  git(target, ["add", "tasks"], env);
  git(target, ["commit", "-q", "-m", "task"], env);
  assert.equal(git(target, ["status", "--porcelain"], env), "");
});

/** A fresh clone of the first commit holds the whole bundle and the orientation file that names it. */
function assertCloneComplete(repository, name) {
  const clone = join(scratch, `clone-${name}`);
  git(scratch, ["clone", "-q", repository, clone], env);
  const files = git(clone, ["ls-files"], env).split("\n");
  assert.deepEqual(files.filter((path) => /^(knowledge|projects|tasks|templates|team)\/|^(index|log)\.md$/i.test(path)).sort(), [...BUNDLE].sort(), name);
  const text = readFileSync(join(clone, "CLAUDE.md"), "utf8");
  for (const pointer of ["knowledge/", "projects/<slug>/project.md", "templates/README.md", "okf-generate", "okf-consume"]) {
    assert.ok(text.includes(`\`${pointer}\``), `${name}: ${pointer}`);
  }
}

test("a fresh clone of the first commit holds the bundle, guided and without questions, in both layouts", () => {
  for (const [layout, flags, repository] of [
    ["root", [], (folder) => folder],
    ["separate", ["--layout", "separate", "--primary-name", "docs"], (folder) => join(folder, "repos", "docs")],
  ]) {
    const plain = join(scratch, `${layout}-automatic`);
    const result = automatic(plain, "--initial-commit", ...flags);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assertCloneComplete(repository(plain), `${layout}-automatic`);

    const guided = join(scratch, `${layout}-guided`);
    // the root layout asks for the URL first; role; structure approval; no further repository, no details, apply, first commit
    const asked = setup(guided, ["--host", "claude-code", "--mode", "workspace", ...flags], `${layout === "root" ? "\n" : ""}\ny\n\nn\ny\ny\n`);
    assert.equal(asked.status, 0, asked.stderr + asked.stdout);
    assertCloneComplete(repository(guided), `${layout}-guided`);
  }
});

test("with core.ignorecase the ignored map does not keep index.md out of the first commit", () => {
  git(scratch, ["config", "--global", "core.ignorecase", "true"], env);
  const result = automatic(target, "--initial-commit");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assertCloneComplete(target, "ignorecase");
});

test("files already in the folder stay unchanged; the box names the folders Git hides from then on", () => {
  mkdirSync(join(target, "repos", "alt"), { recursive: true });
  mkdirSync(join(target, "refs"));
  writeFileSync(join(target, "notes.txt"), "keep me\n");
  writeFileSync(join(target, "repos", "alt", "datei"), "keep me too\n");
  const result = automatic(target);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.ok(result.stdout.includes(`| existing files in ${target} stay unchanged`));
  assert.match(result.stdout, /\| Git will ignore repos\/: git status no longer shows the files already there/, "the empty refs/ is not named");
  assert.ok(existsSync(join(target, ".git")));
  assert.equal(readFileSync(join(target, "notes.txt"), "utf8"), "keep me\n");
  assert.equal(readFileSync(join(target, "repos", "alt", "datei"), "utf8"), "keep me too\n");
});

test("a folder name that is no repository name needs another name; the folder keeps its own", () => {
  const spaced = join(scratch, "team werkbank");
  const stopped = automatic(spaced);
  assert.equal(stopped.status, 2);
  assert.match(stopped.stderr, /the folder name team werkbank cannot be a repository name; .*pass --primary-name NAME/);
  assert.equal(existsSync(spaced), false, "stopped before the folder was created");

  const named = automatic(spaced, "--primary-name", "docs");
  assert.equal(named.status, 0, named.stderr + named.stdout);
  assertRootLayout(spaced, "docs");

  const guided = join(scratch, "zweite werkbank");
  // URL and role: Enter; name; structure approval; no further repository, no details, apply, no first commit
  const asked = setup(guided, ["--host", "claude-code", "--mode", "workspace"], "\n\ndocs\ny\n\nn\ny\nn\n");
  assert.equal(asked.status, 0, asked.stderr + asked.stdout);
  assert.match(asked.stdout, /The folder name zweite werkbank cannot be a repository name/);
  assert.match(asked.stdout, /Primary Repository name \(required\): /);
  assertRootLayout(guided, "docs");
});

test("--layout separate and the role own keep the repository in repos/<name>/", () => {
  for (const [folder, flags, role] of [
    ["separate", ["--layout", "separate"], "documentation"],
    ["own", ["--primary-role", "own"], "own"],
  ]) {
    const workspace = join(scratch, folder);
    const result = automatic(workspace, "--primary-name", "app", ...flags);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.equal(existsSync(join(workspace, ".git")), false, folder);
    assert.ok(existsSync(join(workspace, "repos", "app", ".git")), folder);
    const { index_file: map, repositories } = listed(join(workspace, "repos", "app"));
    assert.deepEqual([map, repositories[0].role], ["WORKSPACE.md", role]);
  }

  // The answer "no" gives own and with it the separate layout: URL, role, name; the structure is declined.
  const declined = setup(target, ["--host", "claude-code", "--mode", "workspace"], "\nn\napp\nn\n");
  assert.equal(declined.status, 2, declined.stderr + declined.stdout);
  assert.ok(declined.stdout.includes(`| create a new Git repository in ${join(target, "repos", "app")} (branch main)`));
  assert.equal(existsSync(target), false);
  assert.deepEqual(introductions(declined.stdout), ["root", "separate"], "the other layout is introduced once");
});

test("the orientation file has the paths of the layout and the name of the map; no step asks to change it", () => {
  const separate = readFileSync(new URL("./fixtures/orientation-separate.md", import.meta.url), "utf8");
  for (const indexFile of ["WORKSPACE.md", "MAP.md"]) {
    const flags = indexFile === "WORKSPACE.md" ? [] : ["--workspace-index-file", indexFile];
    const root = join(scratch, `root-${indexFile}`);
    const parent = join(scratch, `separate-${indexFile}`);
    for (const result of [automatic(root, ...flags), automatic(parent, "--layout", "separate", "--primary-name", "docs", ...flags)]) {
      assert.equal(result.status, 0, result.stderr + result.stdout);
      assert.doesNotMatch(result.stdout, /by hand|orientation file/);
    }
    assert.equal(readFileSync(join(parent, "repos", "docs", "CLAUDE.md"), "utf8"), separate.replace("INDEX.md", indexFile));
    const text = readFileSync(join(root, "CLAUDE.md"), "utf8");
    assert.ok(text.includes(`\`${indexFile}\``) && text.includes("`worktrees/<repository>/<slug>/`"), text);
    assert.doesNotMatch(text, /\.\.\/|\{\{/);
  }
});

test("an existing repository is introduced to the layout its Workspace Root gives, without the option it cannot use", () => {
  // The role, then no at the approval or Enter where none is reached.
  for (const [folder, flags, answers, expected] of [
    ["plain", (root) => ["--workspace-root", root], "\n\nn\nn\n", ["root"]],
    ["beside", () => ["--workspace-root", join(scratch, "ws")], "\n\nn\nn\n", ["separate"]],
    ["code", () => ["--mode", "workspace"], `n\n${join(scratch, "ws")}\n\nn\nn\n`, ["root", "separate"]],
    ["ws/repos/app", () => ["--mode", "workspace"], "n\n\n\nn\nn\n", ["root", "separate"]],
  ]) {
    const root = join(scratch, folder);
    mkdirSync(root, { recursive: true });
    git(root, ["init", "-q", "-b", "main"], env);
    const result = setup(root, ["--host", "claude-code", ...flags(root)], answers);
    assert.match(result.stdout, /Cancelled; no target files written/, result.stderr + result.stdout);
    assert.deepEqual(introductions(result.stdout), expected, folder);
    assert.doesNotMatch(result.stdout, /--layout/, folder);
  }
});
