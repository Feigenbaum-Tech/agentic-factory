// Target state detection (PRD R2): missing, empty, folder, repository, installation.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { TargetError, describeTarget, detectTarget } from "../lib/target-state.ts";

const BIN = fileURLToPath(new URL("../bin/agentic-factory.ts", import.meta.url));

let scratch;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "agentic-factory-target-")));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const init = (path) => execFileSync("git", ["init", "-q", "-b", "main", path]);

function installed(repository, { workspace = false } = {}) {
  mkdirSync(join(repository, ".agentic-factory"), { recursive: true });
  writeFileSync(join(repository, ".agentic-factory/managed.json"), "{}\n");
  if (workspace) writeFileSync(join(repository, ".agentic-factory/workspace.json"), "{\"repositories\": []}\n");
}

describe("detectTarget", () => {
  test("a missing path, also below missing parents", () => {
    const target = join(scratch, "a", "b");
    assert.deepEqual(detectTarget(target), { kind: "missing", target });
    assert.match(describeTarget(detectTarget(target)), /does not exist yet; it is created after your approval/);
  });

  test("an empty folder", () => {
    const target = join(scratch, "empty");
    mkdirSync(target);
    assert.deepEqual(detectTarget(target), { kind: "empty", target });
  });

  test("a non-empty folder without a repository names its existing files", () => {
    const target = join(scratch, "folder");
    mkdirSync(target);
    writeFileSync(join(target, "notes.txt"), "keep\n");
    const state = detectTarget(target);
    assert.deepEqual(state, { kind: "folder", target, repositories: [] });
    assert.match(describeTarget(state), /its existing files change only with your approval/);
  });

  test("a folder with a repository in repos/ (partial stage 1) lists it", () => {
    const target = join(scratch, "ws");
    init(join(target, "repos", "product-a"));
    mkdirSync(join(target, "repos", "not-a-repo"));
    assert.deepEqual(detectTarget(target), { kind: "folder", target, repositories: [join(target, "repos", "product-a")] });
  });

  test("a subfolder of a repository resolves the repository root", () => {
    const root = join(scratch, "project");
    init(root);
    mkdirSync(join(root, "src"));
    assert.deepEqual(detectTarget(join(root, "src")), { kind: "repo", target: join(root, "src"), root, workspaceRoot: null, isNew: true });
  });

  test("a repository in <workspace>/repos/<x> names the Workspace Root", () => {
    const root = join(scratch, "ws", "repos", "product-a");
    init(root);
    assert.deepEqual(detectTarget(root), { kind: "repo", target: root, root, workspaceRoot: join(scratch, "ws"), isNew: true });
  });

  test("a repository is new until it has a commit on any branch or toolkit files", () => {
    const root = join(scratch, "project");
    init(root);
    writeFileSync(join(root, "notes.txt"), "keep\n");
    assert.equal(detectTarget(root).isNew, true);
    mkdirSync(join(root, ".agentic-factory"));
    assert.equal(detectTarget(root).isNew, false);
    rmSync(join(root, ".agentic-factory"), { recursive: true });
    const run = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args]);
    run("commit", "-q", "--allow-empty", "-m", "initial");
    run("checkout", "-q", "--orphan", "other");
    assert.equal(detectTarget(root).isNew, false);
  });

  test("a repository with managed state is an installation", () => {
    const root = join(scratch, "project");
    init(root);
    installed(root);
    assert.equal(detectTarget(root).kind, "installation");
    assert.equal(detectTarget(root).root, root);
  });

  test("setup stops at a repository with the folder of 2.x, names the instructions and changes nothing", () => {
    const root = join(scratch, "project");
    init(root);
    mkdirSync(join(root, "src"));
    mkdirSync(join(root, ".agentic-toolkit"));
    writeFileSync(join(root, ".agentic-toolkit/managed.json"), "{}\n");
    const contents = () => readdirSync(root, { recursive: true, withFileTypes: true }).map((entry) => join(entry.parentPath, entry.name)).sort()
      .map((path) => [path, statSync(path).isFile() ? readFileSync(path, "latin1") : null]);
    const before = contents();
    for (const target of [root, join(root, "src")]) {
      const done = spawnSync(process.execPath, [BIN, target, "--host", "claude-code", "--non-interactive", "--authorize"], { encoding: "utf8" });
      assert.equal(done.status, 2, done.stderr + done.stdout);
      assert.equal(done.stderr, `agentic-factory: ${root} still uses .agentic-toolkit/. Move it first, see "Moving from 2.x" in the README of agentic-factory\n`);
      assert.deepEqual(contents(), before);
    }
  });

  test("a Workspace Root with one Primary Repository is an installation of it", () => {
    const workspace = join(scratch, "ws");
    const primary = join(workspace, "repos", "product-a");
    init(primary);
    installed(primary, { workspace: true });
    init(join(workspace, "refs", "producer-x"));
    const state = detectTarget(workspace);
    assert.deepEqual(state, { kind: "installation", target: workspace, workspaceRoot: workspace, candidates: [primary], root: primary });
  });

  test("a Workspace Root with two candidates leaves the choice open", () => {
    const workspace = join(scratch, "ws");
    for (const name of ["b-repo", "a-repo"]) {
      init(join(workspace, "repos", name));
      installed(join(workspace, "repos", name), { workspace: true });
    }
    const state = detectTarget(workspace);
    assert.equal(state.kind, "installation");
    assert.equal(state.root, undefined);
    assert.deepEqual(state.candidates, [join(workspace, "repos", "a-repo"), join(workspace, "repos", "b-repo")]);
    assert.match(describeTarget(state), /2 repositories to choose from/);
  });

  test("a file is no target", () => {
    const file = join(scratch, "file.txt");
    writeFileSync(file, "x\n");
    assert.throws(() => detectTarget(file), TargetError);
  });
});
