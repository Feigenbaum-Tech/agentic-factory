// The installed `task.ts release` with real Git against a local bare repository: what it commits
// and pushes, what --print tells, with whose token it pushes and what it refuses.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { SESSION_VARIABLE } from "../core/bin/shared/session-variable.ts";
import { installFakeGh } from "./fixtures/fake-gh.mjs";
import { setupTaskWorkspace } from "./fixtures/task-workspace.mjs";
import { git, gitEnv, pushCommit } from "./fixtures/workspace-repos.mjs";

const SLUG = "order-export";
const INSTALLER = fileURLToPath(new URL("../bin/agentic-factory.ts", import.meta.url));

/** The tests themselves can run in a session of the factory. */
function outside({ [SESSION_VARIABLE]: _, ...env }) {
  return env;
}

/** An executable shell script. */
function script(path, text) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${text}\n`);
  chmodSync(path, 0o755);
}

describe("task.ts release", { skip: process.platform === "win32" }, () => {
  let ws;
  let env;
  let bare;
  let base;
  const local = (...args) => git(ws.docs, args, env);
  const onOrigin = (...args) => git(bare, args, env);
  const write = (path, text) => writeFileSync(join(ws.docs, path), text);
  const release = (args = [], more = {}) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [join(ws.docs, ".agentic-factory/bin/task.ts"), "release", SLUG, ...args],
      { cwd: ws.docs, encoding: "utf8", env: { ...env, ...more } });
    return { status, stdout, stderr };
  };
  const setStatus = (...args) => assert.equal(ws.task("status", SLUG, ...args).status, 0);

  before(() => {
    ws = setupTaskWorkspace({ slug: SLUG, user: "Test User", files: {} });
    env = outside(ws.env);
    bare = join(ws.scratch, "remotes", "team-docs.git");
    base = local("rev-parse", "HEAD");
  });
  after(() => rmSync(ws.scratch, { recursive: true, force: true }));
  beforeEach(() => {
    rmSync(join(bare, "hooks"), { recursive: true, force: true });
    onOrigin("update-ref", "refs/heads/main", base);
    local("reset", "-q", "--hard", base);
    local("clean", "-qfd");
    local("update-ref", "refs/remotes/origin/main", base);
  });

  test("commits only the folder of the task and leaves other open files alone", () => {
    write(`tasks/${SLUG}/02-notes.md`, "notes\n");
    write("staged.md", "staged\n");
    local("add", "staged.md");
    write("README.md", "changed\n");
    assert.deepEqual(release(), { status: 0, stdout: `release for: documents\npushed: tasks/${SLUG}/ is on origin/main\n`, stderr: "" });
    assert.equal(onOrigin("log", "--format=%s", `${base}..main`), `${SLUG}: released`);
    assert.equal(onOrigin("show", "--format=", "--name-only", "main"), `tasks/${SLUG}/02-notes.md`);
    assert.deepEqual(local("status", "--porcelain").split("\n").map((line) => line.trim()), ["M README.md", "A  staged.md"]);
  });

  test("a push that origin refuses ends with 1 and the reason", () => {
    script(join(bare, "hooks", "pre-receive"), "echo 'main is closed' >&2; exit 1");
    write(`tasks/${SLUG}/02-notes.md`, "notes\n");
    const { status, stdout } = release();
    assert.equal(status, 1);
    assert.match(stdout, /^not pushed: cannot push main of team-docs: .*main is closed/m);
    assert.doesNotMatch(stdout, /^pushed/m);
    assert.equal(onOrigin("rev-parse", "main"), base);
  });

  test("new commits on origin are merged before the push", () => {
    const seed = join(ws.scratch, "seeds", "team-docs");
    git(seed, ["fetch", "-q", "origin"], env);
    git(seed, ["reset", "-q", "--hard", base], env);
    pushCommit({ seed }, "theirs.md", "theirs\n", env);
    write(`tasks/${SLUG}/02-notes.md`, "notes\n");
    assert.equal(release().status, 0);
    assert.equal(onOrigin("rev-parse", "main"), local("rev-parse", "HEAD"));
    assert.equal(onOrigin("show", "main:theirs.md"), "theirs");
    assert.equal(onOrigin("show", `main:tasks/${SLUG}/02-notes.md`), "notes");
  });

  test("--print names the open files of the task and every commit that goes along, and changes nothing", () => {
    assert.equal(release(["--print"]).stdout, "release for: documents\nfiles to commit: none\ncommits to push as well: none\n");
    const subjects = [1, 2, 3, 4, 5, 6, 7].map((number) => `note ${number}`);
    for (const subject of subjects) local("commit", "-q", "--allow-empty", "-m", subject);
    write(`tasks/${SLUG}/02-notes.md`, "notes\n");
    write("README.md", "changed\n");
    const seen = () => [local("rev-parse", "HEAD"), local("status", "--porcelain"), onOrigin("rev-parse", "main")];
    const earlier = seen();
    const { status, stdout } = release(["--print"]);
    assert.equal(status, 0);
    const [files, commits] = stdout.split("commits to push as well:\n");
    assert.equal(files, `release for: documents\nfiles to commit:\n  tasks/${SLUG}/02-notes.md\n`);
    assert.deepEqual(commits.trimEnd().split("\n").map((line) => line.replace(/^ {2}[0-9a-f]+ /, "")), subjects.reverse());
    assert.deepEqual(seen(), earlier);
  });

  test("tells for which kind of work the task is released", () => {
    assert.match(release(["--print"]).stdout, /^release for: documents$/m);
    setStatus("--state", "plan");
    assert.match(release(["--print"]).stdout, /^release for: implementation$/m);
    assert.match(release().stdout, /^release for: implementation$/m);
  });

  test("pushes with the token of the account in workspace.json, and not at all without one", () => {
    const path = join(ws.docs, ".agentic-factory/workspace.json");
    const workspace = JSON.parse(readFileSync(path, "utf8"));
    workspace.repositories.find(({ name }) => name === "team-docs").account = "alice";
    writeFileSync(path, JSON.stringify(workspace));
    write(`tasks/${SLUG}/02-notes.md`, "notes\n");
    const bin = join(ws.scratch, "bin");
    const pushes = join(ws.scratch, "pushes");
    script(join(bin, "git"), `PATH="\${PATH#*:}"; export PATH; case " $* " in *" push "*) echo "$GH_TOKEN" >> '${pushes}';; esac; exec git "$@"`);
    const gh = (accounts) => installFakeGh(bin, { state: join(ws.scratch, "gh.json"), remotes: join(ws.scratch, "remotes"), accounts });
    const PATH = [bin, env.PATH].join(delimiter);

    gh(["bob"]);
    const refused = release([], { PATH, GH_TOKEN: "surrounding" });
    assert.equal(refused.status, 1);
    assert.match(refused.stdout, /^not pushed: no token for the GitHub account alice; log in with: gh auth login$/m);
    assert.equal(existsSync(pushes), false);
    assert.equal(local("rev-parse", "HEAD"), base, "nothing is committed either");

    gh(["alice", "bob"]);
    assert.equal(release([], { PATH, GH_TOKEN: "surrounding" }).status, 0);
    assert.equal(readFileSync(pushes, "utf8"), "token-of-alice\n");
    assert.notEqual(onOrigin("rev-parse", "main"), base);
  });

  for (const [what, change, more, message] of [
    ["the workflow freestyle", ["--workflow", "freestyle"], {}, /has the workflow freestyle/],
    ["a task whose next step is a person's", ["--state", "design"], {}, /is at design, and the next step is yours: Clear the questions, then \/create-plan/],
    ["a finished task", ["--state", "done"], {}, /task is done; nothing is released/],
    ["a session of the factory", [], { [SESSION_VARIABLE]: "1" }, /a session of the factory releases nothing/],
  ]) {
    test(`refuses ${what}`, () => {
      if (change.length) setStatus(...change);
      write(`tasks/${SLUG}/02-notes.md`, "notes\n");
      for (const args of [[], ["--print"]]) {
        const { status, stdout, stderr } = release(args, more);
        assert.deepEqual([status, stdout], [2, ""]);
        assert.match(stderr, message);
      }
      assert.deepEqual([local("rev-parse", "HEAD"), onOrigin("rev-parse", "main")], [base, base]);
    });
  }
});

test("refuses a single repository", { skip: process.platform === "win32" }, () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "task-release-")));
  try {
    mkdirSync(join(scratch, "home"));
    const env = outside(gitEnv(join(scratch, "home")));
    const root = join(scratch, "app");
    git(scratch, ["init", "-q", "-b", "main", root], env);
    git(root, ["config", "user.name", "Test User"], env);
    const run = (...args) => spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", env });
    const setup = run(INSTALLER, root, "--host", "claude-code", "--non-interactive", "--authorize");
    assert.equal(setup.status, 0, setup.stderr + setup.stdout);
    mkdirSync(join(root, "tasks", SLUG), { recursive: true });
    const task = join(root, ".agentic-factory/bin/task.ts");
    assert.equal(run(task, "status", SLUG, "--init", "--workflow", "rpi").status, 0);
    const { status, stdout, stderr } = run(task, "release", SLUG);
    assert.deepEqual([status, stdout], [2, ""]);
    assert.match(stderr, /^task: task release needs a Documentation Repo/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
