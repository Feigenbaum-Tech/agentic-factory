// Joining in root layout: the Documentation Repo of a URL is cloned into the target folder
// itself, which becomes the Workspace Root. Cases that do not fit stop and name the way out.
// Remotes are local bare repositories reached through file:// URLs; no network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { BUNDLE_AREAS, git, gitEnv, makeRemote, pushCommit, writeOlderWorkspace } from "./fixtures/workspace-repos.mjs";

const BIN = fileURLToPath(new URL("../bin/agentic-factory.ts", import.meta.url));
const AUTHORIZED = ["--non-interactive", "--authorize"];
const WORKSPACE_JSON = ".agentic-factory/workspace.json";
const LOCAL_JSON = ".agentic-factory/local.json";

let scratch;
let env;
let remotes;
let target;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "agentic-factory-rootjoin-")));
  mkdirSync(join(scratch, "home"));
  env = gitEnv(join(scratch, "home"));
  remotes = {
    docs: makeRemote(scratch, "team-docs", env),
    code: makeRemote(scratch, "code-a", env),
    ref: makeRemote(scratch, "ref-x", env),
  };
  target = join(scratch, "my folder");
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const url = (remote) => pathToFileURL(remote.bare).href;
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

function setup(folder, args, input = "") {
  return spawnSync(process.execPath, [BIN, folder, ...args], { input, encoding: "utf8", env });
}

/** The first member's setup from the repository's URL, committed and pushed; returns its checkout. */
function publish(...flags) {
  const folder = join(scratch, "founder");
  const result = setup(folder, [
    "--host", "claude-code", "--primary-repo", url(remotes.docs), ...flags,
    "--workspace-repo", `code-a=${url(remotes.code)}:own`, "--workspace-repo", `ref-x=${url(remotes.ref)}:reference`, ...AUTHORIZED,
  ]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const checkout = existsSync(join(folder, ".git")) ? folder : join(folder, "repos", "team-docs");
  git(checkout, ["add", "-A"], env);
  git(checkout, ["commit", "-q", "-m", "install agentic-factory"], env);
  git(checkout, ["push", "-q", "origin", "main"], env);
  return checkout;
}

/** The folder is the clone and the Workspace Root, with the listed repositories below it. */
function assertJoined(folder, listed, map = "WORKSPACE.md") {
  assert.deepEqual(readdirSync(join(folder, "repos")), ["code-a"], "the Documentation Repo is not below repos/");
  for (const path of ["repos/code-a/README.md", "refs/ref-x/README.md", "worktrees", map]) assert.ok(existsSync(join(folder, path)), path);
  assert.equal(readFileSync(join(folder, WORKSPACE_JSON), "utf8"), listed);
  assert.equal(readJson(join(folder, LOCAL_JSON)).workspace_root, folder);
  assert.equal(git(folder, ["status", "--porcelain"], env), "");
}

test("a URL is cloned into the folder itself, guided and without questions; the folder's name changes nothing", () => {
  const listed = readFileSync(join(publish(), WORKSPACE_JSON), "utf8");
  const automatic = setup(target, ["--primary-repo", url(remotes.docs), ...AUTHORIZED]);
  assert.equal(automatic.status, 0, automatic.stderr + automatic.stdout);
  assert.ok(automatic.stdout.includes(`| download ${url(remotes.docs)} into ${target} (branch main)`));
  assert.doesNotMatch(automatic.stdout, /Renamed|^(create|update): /m);
  assertJoined(target, listed);

  const guided = join(scratch, "guided");
  mkdirSync(guided);
  // host, mode: Enter; URL; branch: Enter; structure approval; apply
  const result = setup(guided, [], `\n\n${url(remotes.docs)}\n\ny\ny\n`);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.doesNotMatch(result.stdout, /Documentation Repo\?|Primary Repository name|repos\/<docs>\/ {2}Documentation Repo/, "neither role, name nor the other layout");
  assertJoined(guided, listed);
});

test("joining an older workspace keeps its workspace.json and the map INDEX.md and adds no bundle", () => {
  const { repositories } = readJson(join(publish(), WORKSPACE_JSON));
  const founder = join(scratch, "founder");
  writeOlderWorkspace(founder, repositories);
  git(founder, ["rm", "-q", "-r", ...BUNDLE_AREAS], env);
  git(founder, ["commit", "-q", "-am", "older workspace"], env);
  git(founder, ["push", "-q", "origin", "main"], env);
  const joined = setup(target, ["--primary-repo", url(remotes.docs), ...AUTHORIZED]);
  assert.equal(joined.status, 0, joined.stderr + joined.stdout);
  assertJoined(target, readFileSync(join(founder, WORKSPACE_JSON), "utf8"), "INDEX.md");
  for (const name of ["WORKSPACE.md", ...BUNDLE_AREAS]) assert.equal(existsSync(join(target, name)), false, name);
});

test("a repository without workspace.json becomes the Documentation Repo without a role question", () => {
  // branch: Enter; structure approval; no further repository, no details, apply
  const result = setup(target, ["--host", "claude-code", "--primary-repo", url(remotes.docs)], "\ny\n\nn\ny\n");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.doesNotMatch(result.stdout, /Documentation Repo\?/);
  assert.deepEqual(readJson(join(target, WORKSPACE_JSON)).repositories, [
    { name: "team-docs", url: url(remotes.docs), branch: "main", role: "documentation" },
  ], "the URL gives the shared name, not the folder of one member");
  assert.equal(readJson(join(target, LOCAL_JSON)).workspace_root, target);
  assert.equal(git(target, ["rev-parse", "HEAD"], env), git(remotes.docs.seed, ["rev-parse", "HEAD"], env));
});

test("a folder with files stops before the clone; a repository that cannot be cloned leaves no folder", () => {
  mkdirSync(target);
  writeFileSync(join(target, "notes.txt"), "keep me\n");
  const result = setup(target, ["--host", "claude-code", "--primary-repo", url(remotes.docs), ...AUTHORIZED]);
  assert.equal(result.status, 2, result.stderr + result.stdout);
  assert.ok(result.stderr.includes(`${target} already holds files; joining clones into this folder. Choose an empty or new folder. Nothing was changed.`), result.stderr);
  assert.deepEqual(readdirSync(target), ["notes.txt"]);
  assert.equal(readFileSync(join(target, "notes.txt"), "utf8"), "keep me\n");

  const missing = join(scratch, "missing");
  const failed = setup(missing, ["--host", "claude-code", "--primary-repo", `${url(remotes.docs)}.gone`, ...AUTHORIZED]);
  assert.equal(failed.status, 2, failed.stderr + failed.stdout);
  assert.match(failed.stderr, /Nothing was created\./);
  assert.equal(existsSync(missing), false);
});

test("a list without a documentation repository stops after the clone; --primary-role own in an empty folder works", () => {
  publish("--primary-role", "own");
  const result = setup(target, ["--primary-repo", url(remotes.docs), ...AUTHORIZED]);
  assert.equal(result.status, 2, result.stderr + result.stdout);
  assert.match(result.stderr, /workspace\.json lists no documentation repository; this repository cannot be the workspace root\./);
  assert.match(result.stderr, /Rerun setup in an empty folder with --primary-role own\./);
  assert.ok(result.stderr.includes(`The clone in ${target} stays; no toolkit files were written.`), result.stderr);
  assert.ok(existsSync(join(target, "README.md")));
  assert.equal(git(target, ["status", "--porcelain", "--ignored"], env), "", "no new file in the clone");

  const other = join(scratch, "other");
  const own = setup(other, ["--host", "claude-code", "--primary-repo", url(remotes.docs), "--primary-role", "own", ...AUTHORIZED]);
  assert.equal(own.status, 0, own.stderr + own.stdout);
  assert.ok(existsSync(join(other, "repos", "team-docs", LOCAL_JSON)));
  assert.equal(existsSync(join(other, ".git")), false);
});

test("a repository with the folder of 2.x stops after the clone and names the instructions, in both layouts", () => {
  mkdirSync(join(remotes.docs.seed, ".agentic-toolkit"));
  pushCommit(remotes.docs, ".agentic-toolkit/managed.json", "{}\n", env);
  const separate = join(scratch, "separate");
  for (const [folder, clone, flags, kept] of [
    [target, target, [], `The clone in ${target} stays; no toolkit files were written.`],
    [separate, join(separate, "repos", "team-docs"), ["--layout", "separate"], "The folders and repositories created before stay; no toolkit files were written."],
  ]) {
    const result = setup(folder, ["--mode", "workspace", "--host", "claude-code", "--primary-repo", url(remotes.docs), ...flags, ...AUTHORIZED]);
    assert.equal(result.status, 2, result.stderr + result.stdout);
    assert.equal(result.stderr, `agentic-factory: ${clone} still uses .agentic-toolkit/. Move it first, see "Moving from 2.x" in the README of agentic-factory\n  ${kept}\n`);
    assert.equal(git(clone, ["status", "--porcelain", "--ignored"], env), "", "no new file in the clone");
  }
});

test("a list with a single own repository stops the same way; the clone is not renamed to it", () => {
  const checkout = publish("--primary-role", "own");
  const path = join(checkout, WORKSPACE_JSON);
  const list = readJson(path);
  writeFileSync(path, JSON.stringify({ repositories: list.repositories.filter((entry) => entry.name !== "code-a") }));
  git(checkout, ["commit", "-q", "-am", "one own repository"], env);
  git(checkout, ["push", "-q", "origin", "main"], env);
  const result = setup(target, ["--primary-repo", url(remotes.docs), ...AUTHORIZED]);
  assert.equal(result.status, 2, result.stderr + result.stdout);
  assert.match(result.stderr, /lists no documentation repository; this repository cannot be the workspace root\./);
  assert.equal(git(target, ["status", "--porcelain", "--ignored"], env), "", "the clone stays in the folder");
});

test("a Documentation Repo set up in the separate layout stops after the clone; --layout separate joins without a change", () => {
  const listed = readFileSync(join(publish("--layout", "separate"), WORKSPACE_JSON), "utf8");
  const result = setup(target, ["--mode", "workspace", "--primary-repo", url(remotes.docs), ...AUTHORIZED]);
  assert.equal(result.status, 2, result.stderr + result.stdout);
  assert.match(result.stderr, /Rerun setup in an empty folder with --layout separate\./);
  assert.ok(result.stderr.includes(`The clone in ${target} stays; no toolkit files were written.`), result.stderr);
  assert.equal(git(target, ["status", "--porcelain", "--ignored"], env), "");

  const other = join(scratch, "other");
  const joined = setup(other, ["--layout", "separate", "--primary-repo", url(remotes.docs), ...AUTHORIZED]);
  assert.equal(joined.status, 0, joined.stderr + joined.stdout);
  const docs = join(other, "repos", "team-docs");
  assert.equal(git(docs, ["status", "--porcelain"], env), "");
  assert.equal(readFileSync(join(docs, WORKSPACE_JSON), "utf8"), listed);
  assert.ok(existsSync(join(other, "repos", "code-a", "README.md")));
});

test("cancelled after the clone: the same call stops and names the one without --primary-repo, which completes the setup", () => {
  const interrupted = (folder, answers, flags, { resume, rest = [], input }) => {
    const clone = ["--primary-repo", url(remotes.docs)];
    const declined = setup(folder, [...clone, ...flags], answers);
    assert.equal(declined.status, 2, declined.stderr + declined.stdout);
    assert.match(declined.stdout, /Cancelled; no toolkit files written\. The folders and repositories created before stay/);
    assert.equal(existsSync(join(folder, LOCAL_JSON)), false);
    const repeated = setup(folder, [...clone, ...flags, ...AUTHORIZED]);
    assert.equal(repeated.status, 2, repeated.stderr + repeated.stdout);
    assert.ok(repeated.stderr.includes(`--primary-repo applies only to a target without a Git repository; ${folder} is one already.`), repeated.stderr);
    assert.ok(repeated.stderr.includes(`To go on with a setup that was interrupted, rerun ${resume}.`), repeated.stderr);
    const completed = setup(folder, [...flags, ...rest, ...(input === undefined ? AUTHORIZED : [])], input);
    assert.equal(completed.status, 0, completed.stderr + completed.stdout);
  };
  // branch: Enter; structure approval; no further repository, no details; no apply
  const first = join(scratch, "first");
  interrupted(first, "\ny\n\nn\nn\n", ["--host", "claude-code"], {
    resume: "without --primary-repo and with --mode workspace", rest: ["--mode", "workspace"],
  });
  const [entry] = readJson(join(first, WORKSPACE_JSON)).repositories;
  assert.deepEqual([entry.name, entry.role], ["team-docs", "documentation"], "the name of the URL, as without the interruption");
  assert.equal(readJson(join(first, LOCAL_JSON)).workspace_root, first);

  const listed = readFileSync(join(publish(), WORKSPACE_JSON), "utf8");
  // branch: Enter; structure approval; no apply
  interrupted(target, "\ny\nn\n", [], { resume: "without --primary-repo" });
  assertJoined(target, listed);
  // menu, workspace root: Enter; apply
  const guided = join(scratch, "guided");
  interrupted(guided, "\ny\nn\n", [], { resume: "without --primary-repo", input: "\n\ny\n" });
  assertJoined(guided, listed);
});
