// Commits and pushes of the factory with real Git against local bare repositories: one queue
// per clone, no hooks, no force, and a token only in the environment of its own call.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { pushBranch } from "../core/bin/factory/git-queue.ts";
import { runTask } from "../core/bin/factory/run-task.ts";
import { inQueue, saveTask } from "../core/bin/shared/git-queue.ts";
import { gitAsync } from "../core/bin/shared/git.ts";
import { changed } from "../core/bin/factory/implement.ts";
import { installFakeGh, readGh } from "./fixtures/fake-gh.mjs";
import { fastClock } from "./fixtures/fast-clock.mjs";
import { init, result } from "./fixtures/session-events.mjs";
import { setupTaskWorkspace } from "./fixtures/task-workspace.mjs";
import { git, gitEnv, makeRemote, pushCommit } from "./fixtures/workspace-repos.mjs";

const FAKE = fileURLToPath(new URL("fixtures/fake-claude.mjs", import.meta.url));
const posix = { skip: process.platform === "win32" };
const saved = { ...process.env };

/** An executable shell script. */
function script(path, text) {
  writeFileSync(path, `#!/bin/sh\n${text}\n`);
  chmodSync(path, 0o755);
}

after(() => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
});

describe("one clone", posix, () => {
  let scratch;
  let env;
  let remote;
  let clone;
  const path = () => clone.path;
  const local = (...args) => git(path(), args, env);
  const onOrigin = (...args) => git(remote.bare, args, env);
  const write = (file, text) => {
    mkdirSync(join(path(), file, ".."), { recursive: true });
    writeFileSync(join(path(), file), text);
  };

  beforeEach(() => {
    scratch = realpathSync(mkdtempSync(join(tmpdir(), "git-queue-")));
    mkdirSync(join(scratch, "home"));
    env = gitEnv(join(scratch, "home"));
    Object.assign(process.env, env);
    remote = makeRemote(scratch, "docs", env);
    git(scratch, ["clone", "-q", remote.bare, "clone"], env);
    clone = { name: "docs", path: join(scratch, "clone"), branch: "main" };
  });
  afterEach(() => rmSync(scratch, { recursive: true, force: true }));

  test("work for one clone runs one after another, also after a failure; another clone does not wait", async () => {
    const order = [];
    const work = (name, ms, fail = false) => async () => {
      order.push(`${name} starts`);
      await new Promise((done) => setTimeout(done, ms));
      order.push(`${name} ends`);
      if (fail) throw new Error(name);
    };
    const first = inQueue(path(), work("first", 60, true));
    const second = inQueue(join(path(), "."), work("second", 1));
    const other = inQueue(scratch, work("other", 1));
    await assert.rejects(first, /first/);
    await Promise.all([second, other]);
    assert.deepEqual(order.filter((line) => !line.startsWith("other")), ["first starts", "first ends", "second starts", "second ends"]);
    assert.ok(order.indexOf("other ends") < order.indexOf("first ends"));
  });

  test("only the task folder is committed: other changes, staged or not, stay as they are", async () => {
    write("tasks/demo/plan.md", "plan\n");
    write("tasks/other/plan.md", "other\n");
    write("staged.md", "staged\n");
    local("add", "staged.md");
    write("README.md", "changed\n");
    assert.equal(await saveTask(clone, "demo", "demo: phase 1 done"), null);
    assert.equal(onOrigin("log", "-1", "--format=%s", "main"), "demo: phase 1 done");
    assert.equal(onOrigin("show", "--format=", "--name-only", "main"), "tasks/demo/plan.md");
    assert.deepEqual(local("status", "--porcelain").split("\n").map((line) => line.trim()), ["M README.md", "A  staged.md", "?? tasks/other/"]);
    const head = local("rev-parse", "HEAD");
    assert.equal(await saveTask(clone, "demo", "again"), null);
    assert.equal(local("rev-parse", "HEAD"), head, "no empty commit");
  });

  test("a rejected push merges origin and succeeds, with a changed file of the person left open", async () => {
    pushCommit(remote, "theirs.md", "theirs\n", env);
    write("tasks/demo/plan.md", "plan\n");
    write("README.md", "changed\n");
    assert.equal(await saveTask(clone, "demo", "demo"), null);
    assert.equal(onOrigin("rev-parse", "main"), local("rev-parse", "HEAD"));
    assert.equal(onOrigin("show", "main:theirs.md"), "theirs");
    assert.equal(local("status", "--porcelain"), "M README.md");
  });

  test("a merge that conflicts is undone and named; the commit stays local", async () => {
    write("tasks/demo/plan.md", "ours\n");
    mkdirSync(join(remote.seed, "tasks", "demo"), { recursive: true });
    const theirs = pushCommit(remote, "tasks/demo/plan.md", "theirs\n", env);
    const problem = await saveTask(clone, "demo", "demo");
    assert.match(problem, /^cannot merge origin\/main in docs: .*CONFLICT/);
    assert.equal(existsSync(join(path(), ".git", "MERGE_HEAD")), false);
    assert.equal(readFileSync(join(path(), "tasks/demo/plan.md"), "utf8"), "ours\n");
    assert.equal(local("log", "-1", "--format=%s"), "demo");
    assert.equal(onOrigin("rev-parse", "main"), theirs);
  });

  test("the open merge of a person is left alone", async () => {
    write("tasks/demo/plan.md", "plan\n");
    local("add", "--all");
    local("commit", "-qm", "plan");
    pushCommit(remote, "elsewhere.md", "elsewhere\n", env);
    local("branch", "side", "HEAD~1");
    local("checkout", "-q", "side");
    write("side.md", "side\n");
    local("add", "--all");
    local("commit", "-qm", "side");
    local("checkout", "-q", "main");
    local("merge", "-q", "--no-commit", "--no-ff", "side");
    const open = local("rev-parse", "MERGE_HEAD");
    assert.match(await saveTask(clone, "demo", "demo: saved"), /another merge is not finished there/);
    assert.equal(local("rev-parse", "MERGE_HEAD"), open);
    assert.ok(existsSync(join(path(), "side.md")));
  });

  test("on another branch nothing is committed", async () => {
    local("switch", "-q", "-c", "elsewhere");
    write("tasks/demo/plan.md", "plan\n");
    assert.match(await saveTask(clone, "demo", "demo"), /docs is on elsewhere, not on main/);
    assert.equal(local("status", "--porcelain"), "?? tasks/");
  });

  test("a task branch: nothing without commits, never with force", async () => {
    local("switch", "-q", "-c", "demo");
    assert.equal(await pushBranch(clone, "demo"), null);
    assert.equal(onOrigin("branch", "--list", "demo"), "", "a branch without work is not published");
    write("a.txt", "a\n");
    local("add", "-A");
    local("commit", "-q", "-m", "a");
    local("tag", "-a", "v1", "-m", "v1");
    local("config", "push.followTags", "true");
    assert.equal(await pushBranch(clone, "demo"), null);
    const pushed = onOrigin("rev-parse", "demo");
    assert.equal(pushed, local("rev-parse", "HEAD"));
    assert.equal(onOrigin("tag"), "", "no tag");
    local("commit", "-q", "--amend", "-m", "b");
    assert.match(await pushBranch(clone, "demo"), /^cannot push demo of docs: .*rejected/);
    assert.equal(onOrigin("rev-parse", "demo"), pushed);
    assert.match(await pushBranch(clone, "missing"), /docs has no branch missing/);
  });

  test("a changed fsmonitor does not run, and only fetch and push get the token", async () => {
    const ran = join(scratch, "fsmonitor-ran");
    const seen = join(scratch, "tokens");
    const bin = join(scratch, "bin");
    mkdirSync(bin);
    script(join(scratch, "monitor"), `echo ran > '${ran}'`);
    local("config", "core.fsmonitor", join(scratch, "monitor"));
    script(join(bin, "git"), `PATH="\${PATH#*:}"; export PATH; [ "$GH_TOKEN" ] && echo "$*" >> '${seen}'; exec git "$@"`);
    const { PATH } = process.env;
    process.env.PATH = [bin, PATH].join(delimiter);
    try {
      write("tasks/demo/plan.md", "plan\n");
      pushCommit(remote, "theirs.md", "theirs\n", env);
      assert.equal(await saveTask({ ...clone, token: "secret" }, "demo", "demo"), null);
    } finally {
      process.env.PATH = PATH;
    }
    assert.equal(existsSync(ran), false);
    const commands = readFileSync(seen, "utf8").trimEnd().split("\n").map((line) => / (fetch|push|status|add|commit|merge|rev-parse|branch) /.exec(line)?.[1]);
    assert.deepEqual(commands, ["push", "fetch", "push"]);
  });

  test("a changed fsmonitor does not run either when the worktrees are checked for open files", () => {
    const ran = join(scratch, "fsmonitor-ran");
    script(join(scratch, "monitor"), `echo ran > '${ran}'`);
    local("config", "core.fsmonitor", join(scratch, "monitor"));
    write("open.md", "open\n");
    assert.equal(changed([{ repository: "docs", path: path() }], "demo").length, 1);
    assert.equal(existsSync(ran), false);
  });

  test("changed Git hooks do not run on commit, merge and push", async () => {
    const ran = join(scratch, "hook-ran");
    const hooks = join(scratch, "hooks");
    mkdirSync(hooks);
    for (const folder of [hooks, join(path(), ".git", "hooks")]) {
      for (const name of ["pre-commit", "commit-msg", "post-commit", "pre-merge-commit", "post-merge", "pre-push", "reference-transaction"]) {
        script(join(folder, name), `echo ${name} >> '${ran}'`);
      }
    }
    pushCommit(remote, "theirs.md", "theirs\n", env);
    write("tasks/demo/plan.md", "plan\n");
    assert.equal(await saveTask(clone, "demo", "in .git/hooks"), null);
    local("config", "core.hooksPath", hooks);
    write("tasks/demo/plan.md", "plan 2\n");
    assert.equal(await saveTask(clone, "demo", "in core.hooksPath"), null);
    assert.equal(existsSync(ran), false, existsSync(ran) ? readFileSync(ran, "utf8") : "");
  });

  test("a token replaces every other login for github.com and is gone after the call", async () => {
    local("config", "credential.helper", "!echo password=other; echo");
    const helper = ["config", "--get-urlmatch", "credential.helper", "https://github.com"];
    assert.equal((await gitAsync(path(), helper, { token: "secret-1" })).stdout, "!gh auth git-credential");
    assert.match((await gitAsync(path(), helper)).stdout, /password=other/);
    local("config", "alias.token", "!printf '%s' \"$GH_TOKEN\"");
    process.env.GH_TOKEN = "surrounding";
    try {
      assert.equal((await gitAsync(path(), ["token"], { token: "secret-1" })).stdout, "secret-1");
      assert.equal((await gitAsync(path(), ["token"])).stdout, "surrounding");
      assert.equal(process.env.GH_TOKEN, "surrounding");
    } finally {
      delete process.env.GH_TOKEN;
    }
  });

  test("a call without an end is stopped with everything it started", async () => {
    const pid = join(scratch, "pid");
    local("config", "alias.hang", `!sleep 60 & echo $! > '${pid}'; wait`);
    const start = performance.now();
    const ended = await gitAsync(path(), ["hang"], { timeout: 500 });
    assert.deepEqual([ended.status, ended.stderr], [null, "git hang ended after 0.5 seconds without a result"]);
    assert.ok(performance.now() - start < 4_000);
    // On a busy computer an ended process can be listed for another moment.
    const running = () => { try { return process.kill(Number(readFileSync(pid, "utf8")), 0); } catch (error) { return error.code !== "ESRCH"; } };
    for (let attempt = 0; running() && attempt < 40; attempt += 1) await new Promise((done) => setTimeout(done, 50));
    assert.equal(running(), false);
  });
});

describe("two runs in one process", posix, () => {
  const SLUGS = ["first-export", "second-export"];
  const PLAN = "# Plan\n\n## Phase 1: Export\n\nRepositories: product-a\n\n- [ ] Tests pass\n";
  let ws;
  let log;

  before(() => {
    ws = setupTaskWorkspace({
      slug: SLUGS[0], user: "Test User",
      files: { ".claude/factory.settings.json": JSON.stringify({ permissions: { deny: ["Bash(gh *)"] } }) },
    });
    Object.assign(process.env, ws.env, { XDG_STATE_HOME: join(ws.scratch, "state") });
    mkdirSync(join(ws.docs, "tasks", SLUGS[1]), { recursive: true });
    assert.equal(ws.task("status", SLUGS[1], "--init", "--workflow", "rpi").status, 0);
    const clone = join(ws.workspace, "repos", "product-a");
    const path = join(ws.workspace, "worktrees", "product-a", SLUGS[1]);
    git(clone, ["config", "user.name", "Test User"], ws.env);
    git(clone, ["config", "user.email", "test@example.invalid"], ws.env);
    git(clone, ["worktree", "add", "-q", "-b", SLUGS[1], path, "origin/main"], ws.env);
    assert.equal(ws.task("bind", SLUGS[1], "product-a").status, 0);
    for (const slug of SLUGS) {
      writeFileSync(join(ws.docs, "tasks", slug, "02-plan.md"), PLAN);
      assert.equal(ws.task("status", slug, "--state", "plan").status, 0);
    }
    git(ws.docs, ["add", "-A"], ws.env);
    git(ws.docs, ["commit", "-q", "-m", "second task"], ws.env);
    git(ws.docs, ["push", "-q", "origin", "main"], ws.env);

    const gh = join(ws.scratch, "gh");
    mkdirSync(gh);
    installFakeGh(gh, { state: join(ws.scratch, "gh.json"), remotes: join(ws.scratch, "remotes") });

    // A git that notes the begin and end of everything that writes, and takes its time.
    const bin = join(ws.scratch, "bin");
    log = join(ws.scratch, "git-calls");
    mkdirSync(bin);
    script(join(bin, "git"), [
      "PATH=${PATH#*:}; export PATH",
      'clone="$2"; word=""',
      'for arg in "$@"; do case "$arg" in add|commit|push|fetch|merge) word="$arg"; break;; esac; done',
      '[ "$1" = -C ] && [ "$3" = -c ] && [ -n "$word" ] || exec git "$@"',
      `echo "begin $clone $word" >> '${log}'; sleep 0.1`,
      `git "$@"; code=$?; echo "end $clone $word" >> '${log}'; exit $code`,
    ].join("\n"));
    process.env.PATH = [bin, gh, process.env.PATH].join(delimiter);
  });
  after(() => rmSync(ws.scratch, { recursive: true, force: true }));

  test("their Git calls in one clone never overlap and the rejected push succeeds", async () => {
    // Someone else pushed to the documentation repository: the first push is rejected.
    const seed = join(ws.scratch, "seeds", "team-docs");
    git(seed, ["pull", "-q", "--ff-only", "origin", "main"], ws.env);
    pushCommit({ seed }, "theirs.md", "theirs\n", ws.env);
    const results = await Promise.all(SLUGS.map((slug) => {
      const claude = join(ws.scratch, `claude-${slug}`);
      const code = join(ws.workspace, "worktrees", "product-a", slug);
      script(claude, `exec '${process.execPath}' '${FAKE}' '${JSON.stringify({ implement: [
        { line: init },
        { write: [join(code, `${slug}.txt`), "csv\n"] },
        { run: ["git", "-C", code, "add", "-A"] },
        { run: ["git", "-C", code, "commit", "-q", "-m", slug] },
        { write: [join(ws.docs, "tasks", slug, "02-plan.md"), PLAN.replace("## Phase", "## ✅ Phase").replace("[ ]", "[x]")] },
        { line: result({ structured_output: { result: "passed", reason: null } }) },
      ], review: [
        { line: init },
        { run: ["sh", "-c", `echo "reviewed 2026-12-26 14:10 · product-a $(git -C "${code}" rev-parse --short HEAD)" > "${join(ws.docs, "tasks", slug, "03-review.md")}"`] },
        { line: result({ structured_output: { result: "passed", reason: null, defects: [], notes: [] } }) },
      ], pr: [
        { line: init },
        { write: [join(ws.docs, "tasks", slug, "pr-description-product-a.md"), "Why\n"] },
        { line: result({ structured_output: { result: "passed", reason: null, pulls: [{ repository: "product-a", title: slug }] } }) },
      ] })}' "$@"`);
      return runTask(ws.docs, slug, { runs: join(ws.scratch, "runs") }, { out: () => {}, session: { claude, clock: fastClock() } });
    }));
    for (const value of results) assert.equal(value.outcome, "handed_over", JSON.stringify(value));
    assert.deepEqual(readGh(join(ws.scratch, "gh.json")).pulls.map((pull) => pull.title).sort(), SLUGS);

    const bare = (name) => join(ws.scratch, "remotes", `${name}.git`);
    for (const slug of SLUGS) {
      assert.equal(git(bare("product-a"), ["log", "-1", "--format=%s", slug], ws.env), slug);
      assert.match(git(bare("team-docs"), ["show", `main:tasks/${slug}/02-plan.md`], ws.env), /## ✅ Phase 1/);
    }
    assert.equal(git(bare("team-docs"), ["show", "main:theirs.md"], ws.env), "theirs");

    const open = new Set();
    const words = new Set();
    for (const line of readFileSync(log, "utf8").trim().split("\n")) {
      const [what, clone, word] = line.split(" ");
      words.add(word);
      if (what === "begin") {
        assert.equal(open.has(clone), false, `${line} while another call runs`);
        open.add(clone);
      } else open.delete(clone);
    }
    assert.deepEqual([...words].sort(), ["add", "commit", "fetch", "merge", "push"]);
  });
});
