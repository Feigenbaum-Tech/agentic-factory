// What a run does before its first step, with real Git against local bare repositories: every
// state a task branch can be in, missing worktrees, the task folder, and what stops the start.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";

import { COMMAND_MINUTES, prepare } from "../core/bin/factory/prepare.ts";
import { systemClock } from "../core/bin/factory/time-limit.ts";
import { changeGh, installFakeGh } from "./fixtures/fake-gh.mjs";
import { setupTaskWorkspace } from "./fixtures/task-workspace.mjs";
import { git, pushCommit } from "./fixtures/workspace-repos.mjs";

// findSessions looks at every process of the machine, also at those of other test runs.
const SLUG = `order-export-${randomUUID().slice(0, 8)}`;
const PLAN = `tasks/${SLUG}/02-plan.md`;
const PLAN_TEXT = "# Plan\n\n## Phase 1: Export\n\nRepositories: product-a, service-b\n\n- [ ] Tests pass\n";
const saved = { ...process.env };

let ws;
const clone = (name) => join(ws.workspace, "repos", name);
const bare = (name) => join(ws.scratch, "remotes", `${name}.git`);
const seed = (name) => ({ seed: join(ws.scratch, "seeds", name) });
const at = (path, ref) => git(path, ["for-each-ref", "--format=%(objectname)", ref], ws.env);
const here = (name) => at(clone(name), `refs/heads/${SLUG}`);
const onOrigin = (name) => at(bare(name), `refs/heads/${SLUG}`);
const statusOf = (path) => git(path, ["status", "--porcelain"], ws.env);
const originDocs = (path) => git(bare("team-docs"), ["show", `main:${path}`], ws.env);
const script = (path, text) => {
  writeFileSync(path, `#!/bin/sh\n${text}\n`);
  chmodSync(path, 0o755);
};

/** Commit a file in a working tree; returns the commit. */
function commit(path, file, text = `${file}\n`) {
  writeFileSync(join(path, file), text);
  git(path, ["add", "-A"], ws.env);
  git(path, ["commit", "-q", "-m", `add ${file}`], ws.env);
  return git(path, ["rev-parse", "HEAD"], ws.env);
}
const commitHere = (name, file, text) => commit(ws.worktree(name), file, text);
const push = (name) => git(ws.worktree(name), ["push", "-q", "origin", SLUG], ws.env);
/** A commit on the task branch from another computer; returns it. */
function commitThere(name, file, text) {
  const path = join(ws.scratch, "other", name);
  if (!existsSync(path)) git(ws.scratch, ["clone", "-q", bare(name), path], ws.env);
  git(path, ["fetch", "-q", "origin"], ws.env);
  git(path, ["checkout", "-q", "-B", SLUG, onOrigin(name) || "origin/main"], ws.env);
  const made = commit(path, file, text);
  git(path, ["push", "-q", "origin", SLUG], ws.env);
  return made;
}
/** As on a computer that has never seen the task. */
function forget(name) {
  git(clone(name), ["worktree", "remove", "--force", ws.worktree(name)], ws.env);
  git(clone(name), ["branch", "-q", "-D", SLUG], ws.env);
}

const ready = async (interrupted = false) => {
  let report = "";
  const value = await prepare(ws.docs, SLUG, { interrupted, env: process.env, out: (text) => { report += text; } });
  return { ...value, report };
};
/** The run does not start and no branch, no worktree and no task file changes. */
async function refused(reason, interrupted = false) {
  const state = () => [...["product-a", "service-b"].flatMap((name) => [here(name), onOrigin(name), existsSync(ws.worktree(name)) && statusOf(ws.worktree(name))]),
    statusOf(ws.docs), git(ws.docs, ["log", "-1", "--format=%s"], ws.env)];
  const before = state();
  await assert.rejects(ready(interrupted), (error) => {
    assert.match(error.message, reason);
    return true;
  });
  assert.deepEqual(state(), before);
}

beforeEach(() => {
  ws = setupTaskWorkspace({ slug: SLUG, user: "Test User", files: { [PLAN]: PLAN_TEXT } });
  assert.equal(ws.task("status", SLUG, "--state", "plan").status, 0);
  git(ws.docs, ["commit", "-q", "-am", "approved"], ws.env);
  git(ws.docs, ["push", "-q", "origin", "main"], ws.env);
  // Every push asks for the pull request first.
  const bin = join(ws.scratch, "gh-bin");
  mkdirSync(bin);
  installFakeGh(bin, { state: join(ws.scratch, "gh.json"), remotes: join(ws.scratch, "remotes") });
  Object.assign(process.env, ws.env, { PATH: [bin, process.env.PATH].join(delimiter) });
});
const restore = () => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
};
afterEach(() => {
  restore();
  rmSync(ws.scratch, { recursive: true, force: true });
});
after(restore);

const posix = { skip: process.platform === "win32" };

describe("the task branches", posix, () => {
  test("one is behind and is fast-forwarded, the other is ahead and is pushed", async () => {
    commitHere("product-a", "one.txt");
    push("product-a");
    const newer = commitThere("product-a", "two.txt");
    commitHere("service-b", "one.txt");
    push("service-b");
    const ahead = commitHere("service-b", "two.txt");
    const { report, code } = await ready();
    assert.deepEqual([here("product-a"), here("service-b"), onOrigin("service-b")], [newer, ahead, ahead]);
    assert.equal(statusOf(ws.worktree("product-a")), "");
    assert.ok(existsSync(join(ws.worktree("product-a"), "two.txt")));
    assert.match(report, /product-a: took over new commits/);
    assert.deepEqual(code.map((item) => item.name), ["product-a", "service-b"]);

    await ready();
    assert.deepEqual([here("product-a"), onOrigin("product-a"), here("service-b"), onOrigin("service-b")], [newer, newer, ahead, ahead], "nothing left to do");
  });

  test("one exists only here and is pushed, one without work of its own is not published", async () => {
    const made = commitHere("product-a", "one.txt");
    await ready();
    assert.deepEqual([onOrigin("product-a"), onOrigin("service-b")], [made, ""]);
  });

  test("one that was deleted on origin is pushed again, whatever was fetched before", async () => {
    const made = commitHere("product-a", "one.txt");
    push("product-a");
    git(bare("product-a"), ["update-ref", "-d", `refs/heads/${SLUG}`], ws.env);
    await ready();
    assert.equal(onOrigin("product-a"), made);
  });

  test("one that was deleted after its merge is not pushed again, one with later commits is", async () => {
    const merge = (name) => {
      const headRefOid = commitHere(name, "one.txt");
      push(name);
      git(bare(name), ["update-ref", "-d", `refs/heads/${SLUG}`], ws.env);
      changeGh(join(ws.scratch, "gh.json"), (value) => value.pulls.push({
        repo: `acme/${name}`, number: 1, state: "MERGED", isDraft: false, url: `https://github.com/acme/${name}/pull/1`, head: SLUG, headRefOid, isCrossRepository: false,
      }));
    };
    merge("product-a");
    merge("service-b");
    const later = commitHere("service-b", "two.txt");
    await ready();
    assert.deepEqual([onOrigin("product-a"), onOrigin("service-b")], ["", later]);
  });

  test("a repository with Git LFS stops the run", async () => {
    mkdirSync(join(seed("service-b").seed, "assets"));
    pushCommit(seed("service-b"), "assets/.gitattributes", "*.png filter=lfs diff=lfs merge=lfs -text\n", ws.env);
    await refused(/^service-b keeps files in Git LFS, which a run cannot push$/);
  });

  test("without a worktree: one continues at origin and follows it, the other starts at the newest main", async () => {
    forget("product-a");
    forget("service-b");
    const pushed = commitThere("product-a", "one.txt");
    const main = pushCommit(seed("service-b"), "newer.txt", "newer\n", ws.env);
    await ready();
    assert.deepEqual([here("product-a"), here("service-b")], [pushed, main]);
    assert.equal(git(ws.worktree("product-a"), ["rev-parse", "--abbrev-ref", "@{upstream}"], ws.env), `origin/${SLUG}`);
    assert.ok(existsSync(join(ws.worktree("service-b"), "newer.txt")));
    assert.equal(onOrigin("service-b"), "");
  });

  test("without a worktree a local branch that is behind is brought up to origin first", async () => {
    git(clone("product-a"), ["worktree", "remove", ws.worktree("product-a")], ws.env);
    const newer = commitThere("product-a", "one.txt");
    await ready();
    assert.equal(git(ws.worktree("product-a"), ["rev-parse", "HEAD"], ws.env), newer);
    assert.equal(statusOf(ws.worktree("product-a")), "");
  });

  test("diverged: the commits of both sides are named, nothing changes, also not in the other repository", async () => {
    commitHere("product-a", "base.txt");
    push("product-a");
    commitThere("product-a", "theirs.txt");
    for (let count = 1; count <= 7; count += 1) commitHere("product-a", `ours-${count}.txt`);
    commitHere("service-b", "ahead.txt");
    await refused(new RegExp(`^${SLUG} of product-a has diverged from origin; only here: \\w+ add ours-7.txt, .* add ours-3.txt and 2 more; only on origin: \\w+ add theirs.txt$`));
  });

  test("a worktree on another branch stops the run", async () => {
    git(ws.worktree("product-a"), ["switch", "-q", "-c", "elsewhere"], ws.env);
    await refused(new RegExp(`product-a/${SLUG} is not a worktree of product-a on branch ${SLUG}; see: .*task\\.ts check`));
  });
});

describe("uncommitted files in a worktree", posix, () => {
  beforeEach(() => {
    commitHere("product-a", "one.txt");
    push("product-a");
  });

  test("they stop a run after a failure before anything is brought up to date", async () => {
    commitThere("product-a", "two.txt");
    writeFileSync(join(ws.worktree("product-a"), "half.txt"), "half\n");
    await refused(new RegExp(`^uncommitted changes in .*product-a/${SLUG}; commit or discard them first$`));
  });

  test("files in the task folder of a worktree stop no run and stay", async () => {
    const folder = join(ws.worktree("product-a"), "tasks", SLUG);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "note.md"), "note\n");
    await ready();
    assert.equal(readFileSync(join(folder, "note.md"), "utf8"), "note\n");
  });

  test("after an interruption they stay while the branch is brought up to date", async () => {
    const newer = commitThere("product-a", "two.txt");
    writeFileSync(join(ws.worktree("product-a"), "half.txt"), "half\n");
    writeFileSync(join(ws.worktree("product-a"), "one.txt"), "changed\n");
    await ready(true);
    assert.equal(here("product-a"), newer);
    assert.equal(statusOf(ws.worktree("product-a")), "M one.txt\n?? half.txt");
    assert.equal(readFileSync(join(ws.worktree("product-a"), "one.txt"), "utf8"), "changed\n");
  });

  test("after an interruption new commits that touch the same file stop the run", async () => {
    commitThere("product-a", "one.txt", "theirs\n");
    writeFileSync(join(ws.worktree("product-a"), "one.txt"), "ours\n");
    await refused(new RegExp(`^cannot bring ${SLUG} of product-a up to origin: .*one\\.txt`), true);
  });
});

describe("the task folder", posix, () => {
  test("news of the team are merged, own changes are committed and pushed", async () => {
    git(seed("team-docs").seed, ["pull", "-q", "origin", "main"], ws.env);
    pushCommit(seed("team-docs"), "theirs.md", "theirs\n", ws.env);
    writeFileSync(join(ws.docs, "tasks", SLUG, "03-test-protocol.md"), "protocol\n");
    writeFileSync(join(ws.docs, "draft.md"), "mine\n");
    await ready();
    assert.equal(originDocs(`tasks/${SLUG}/03-test-protocol.md`), "protocol");
    assert.equal(originDocs("theirs.md"), "theirs");
    assert.equal(statusOf(ws.docs), "?? draft.md");
  });

  test("changes here and on origin in the same file stop the run", async () => {
    git(seed("team-docs").seed, ["pull", "-q", "origin", "main"], ws.env);
    pushCommit(seed("team-docs"), PLAN, `${PLAN_TEXT}theirs\n`, ws.env);
    writeFileSync(join(ws.docs, PLAN), `${PLAN_TEXT}ours\n`);
    await refused(/^cannot merge origin\/main in team-docs: .*02-plan\.md/);
  });

  test("a check mark does not reach origin while its code cannot be pushed", async () => {
    commitHere("product-a", "one.txt");
    writeFileSync(join(ws.docs, PLAN), PLAN_TEXT.replace("## Phase", "## ✅ Phase"));
    const hook = join(bare("product-a"), "hooks", "pre-receive");
    script(hook, "exit 1");
    await refused(new RegExp(`^cannot push ${SLUG} of product-a: `));
    assert.doesNotMatch(originDocs(PLAN), /✅/);
    rmSync(hook);
    await ready();
    assert.match(originDocs(PLAN), /✅/);
    assert.equal(onOrigin("product-a"), here("product-a"));
  });
});

describe("a missing worktree", posix, () => {
  const bootstrap = (commands, copy = []) => {
    mkdirSync(join(ws.docs, ".agentic-toolkit/worktree-repos"), { recursive: true });
    writeFileSync(join(ws.docs, ".agentic-toolkit/worktree-repos/product-a.json"), JSON.stringify({ copy, commands }));
  };
  /** Prepare in a process of its own. */
  const PREPARE = `
    const { prepare } = await import(${JSON.stringify(new URL("../core/bin/factory/prepare.ts", import.meta.url).href)});
    await prepare(process.cwd(), "${SLUG}", { interrupted: false, env: process.env, out() {} });
  `;

  /** Start PREPARE in a process group of its own and wait until this file has content; returns the process. */
  async function prepareUntil(file) {
    const child = spawn(process.execPath, ["-e", PREPARE], { cwd: ws.docs, env: process.env, stdio: "ignore", detached: true });
    while (!existsSync(file) || !readFileSync(file, "utf8")) {
      assert.equal(child.exitCode, null);
      await new Promise((next) => { setTimeout(next, 20); });
    }
    return child;
  }
  const killed = (child, pid) => new Promise((done) => {
    child.once("exit", done);
    process.kill(pid, "SIGKILL");
  });
  const needsProc = { skip: !existsSync("/proc/self/environ") };

  test("the setup commands see no token and no login, and no Git hook runs", async () => {
    forget("product-a");
    const seen = join(ws.scratch, "seen");
    const hook = join(ws.scratch, "hook-ran");
    script(join(clone("product-a"), ".git", "hooks", "post-checkout"), `echo ran > '${hook}'`);
    bootstrap([`env > '${seen}'`, `ls -A "$GH_CONFIG_DIR" > '${seen}-gh'`, `cat > '${seen}-stdin'`]);
    Object.assign(process.env, { GH_TOKEN: "secret-1", GITHUB_TOKEN: "secret-2", SSH_AUTH_SOCK: "/secret-3", GH_CONFIG_DIR: join(ws.scratch, "secret-4") });
    await ready();
    const env = readFileSync(seen, "utf8");
    assert.doesNotMatch(env, /secret-|^(GH_TOKEN|GITHUB_TOKEN|SSH_AUTH_SOCK)=/m);
    assert.match(env, /^PATH=/m);
    assert.match(env, /^GH_CONFIG_DIR=.*factory-gh-/m);
    assert.deepEqual([readFileSync(`${seen}-gh`, "utf8"), readFileSync(`${seen}-stdin`, "utf8")], ["", ""]);
    assert.equal(existsSync(hook), false);
  });

  test("a folder deleted by hand is created again; a branch checked out elsewhere is not taken", async () => {
    const work = commitHere("product-a", "export.txt");
    rmSync(ws.worktree("product-a"), { recursive: true });
    await ready();
    assert.equal(git(ws.worktree("product-a"), ["rev-parse", "HEAD"], ws.env), work);

    rmSync(ws.worktree("product-a"), { recursive: true });
    git(clone("product-a"), ["worktree", "add", "-q", "--force", join(ws.scratch, "elsewhere"), SLUG], ws.env);
    await assert.rejects(ready(), /already (checked out|used by worktree)|already registered/);
  });

  test("a failed setup command stops the run and names the worktree", async () => {
    forget("product-a");
    bootstrap(["exit 3"]);
    await assert.rejects(ready(), new RegExp(`the worktree .*product-a/${SLUG} was created, but its setup failed`));
  });

  test("a setup in which the run was killed is repeated, one that has failed or is complete is not", async () => {
    forget("product-a");
    const ran = join(ws.scratch, "ran");
    const times = () => readFileSync(ran, "utf8").trimEnd().split("\n").length;
    bootstrap([`echo run >> '${ran}'; kill -9 $PPID`]);
    const killed = spawnSync(process.execPath, ["-e", PREPARE], { cwd: ws.docs, encoding: "utf8", env: process.env });
    assert.deepEqual([killed.signal, times(), existsSync(ws.worktree("product-a"))], ["SIGKILL", 1, true], killed.stderr);

    bootstrap([`echo run >> '${ran}'`]);
    assert.match((await ready()).report, /product-a: the setup of its worktree was interrupted and is repeated/);
    assert.equal(times(), 2);
    await ready();
    assert.equal(times(), 2, "complete");

    forget("product-a");
    bootstrap([`echo run >> '${ran}'; exit 3`]);
    await assert.rejects(ready(), /its setup failed/);
    await ready();
    assert.equal(times(), 3, "a person finishes it");
  });

  test("only the run was killed: its setup command is ended before the setup is repeated", needsProc, async () => {
    forget("product-a");
    const [pid, seen] = [join(ws.scratch, "pid"), join(ws.scratch, "seen")];
    bootstrap([`echo $$ > '${pid}'; sleep 30; true`]);
    const child = await prepareUntil(pid);
    await killed(child, child.pid);
    const orphan = Number(readFileSync(pid, "utf8"));
    process.kill(orphan, 0); // throws when it has ended
    bootstrap([`kill -0 ${orphan} && echo both > '${seen}' || echo alone > '${seen}'`]);
    try {
      assert.match((await ready()).report, /the setup of its worktree was interrupted and is repeated/);
      assert.equal(readFileSync(seen, "utf8"), "alone\n");
    } finally {
      try {
        process.kill(-orphan, "SIGKILL");
      } catch {
        // ended, as it should be
      }
    }
  });

  test("a run killed while Git checks out the worktree: a half checkout is repeated, and a Git that still works is waited for", needsProc, async () => {
    const [started, ran] = [join(ws.scratch, "started"), join(ws.scratch, "ran")];
    pushCommit(seed("product-a"), "slow.txt", "slow\n", ws.env);
    git(clone("product-a"), ["config", "filter.slow.smudge", `echo x > '${started}'; sleep 2; cat`], ws.env);
    writeFileSync(join(clone("product-a"), ".git", "info", "attributes"), "slow.txt filter=slow\n");
    bootstrap([`echo run >> '${ran}'`]);
    for (const group of [true, false]) {
      forget("product-a");
      for (const path of [started, ran]) rmSync(path, { force: true });
      const child = await prepareUntil(started);
      await killed(child, group ? -child.pid : child.pid);
      assert.equal(existsSync(join(ws.worktree("product-a"), "slow.txt")), false, "not complete");
      const { report } = await ready();
      // Without its reader Git can also give up and remove the worktree itself.
      if (group) assert.match(report, /the checkout of its worktree was interrupted and is repeated/);
      assert.deepEqual([readFileSync(join(ws.worktree("product-a"), "slow.txt"), "utf8"), statusOf(ws.worktree("product-a")), readFileSync(ran, "utf8")], ["slow\n", "", "run\n"]);
      assert.doesNotMatch((await ready()).report, /interrupted/);
    }
  });

  test("a setup command that hangs is ended after the time limit, with what it has started", needsProc, async () => {
    forget("product-a");
    const pid = join(ws.scratch, "pid");
    bootstrap([`setsid sh -c 'echo $$ > "${pid}"; exec sleep 30' & sleep 30; true`]);
    let limits = 0;
    const clock = {
      now: systemClock.now,
      after(ms, fn) {
        if (ms !== COMMAND_MINUTES * 60_000) return systemClock.after(ms, fn);
        limits += 1;
        return systemClock.after(500, fn);
      },
    };
    const begun = Date.now();
    let report = "";
    await assert.rejects(prepare(ws.docs, SLUG, { interrupted: false, env: process.env, clock, out: (text) => { report += text; } }), /its setup failed/);
    assert.ok(Date.now() - begun < 15_000);
    assert.equal(limits, 1);
    assert.match(report, /command failed \(time limit: ended after 60 minutes\)/);
    assert.throws(() => process.kill(Number(readFileSync(pid, "utf8")), 0), { code: "ESRCH" });
  });

  test("this process goes on while a setup command runs", async () => {
    forget("product-a");
    const flag = join(ws.scratch, "flag");
    bootstrap([`n=0; until [ -e '${flag}' ]; do n=$((n+1)); [ $n -lt 50 ] || exit 1; sleep 0.1; done`]);
    const timer = setInterval(() => { if (existsSync(ws.worktree("product-a"))) writeFileSync(flag, ""); }, 20);
    try {
      await ready();
    } finally {
      clearInterval(timer);
    }
  });

  test("a signal ends the setup command at once, and the next run repeats the setup", async () => {
    forget("product-a");
    const [pid, more] = [join(ws.scratch, "pid"), join(ws.scratch, "more")];
    bootstrap([`echo $$ > '${pid}'; sleep 30; true`, `echo run > '${more}'`]);
    const child = spawn(process.execPath, ["-e", PREPARE], { cwd: ws.docs, env: process.env, stdio: "ignore" });
    const ended = new Promise((done) => { child.once("close", (_, signal) => done(signal)); });
    while (!existsSync(pid) || !readFileSync(pid, "utf8")) {
      assert.equal(child.exitCode, null);
      await new Promise((next) => { setTimeout(next, 20); });
    }
    const begun = Date.now();
    child.kill("SIGTERM");
    assert.equal(await ended, "SIGTERM");
    assert.ok(Date.now() - begun < 8_000, "nobody waits for the end of the command");
    assert.throws(() => process.kill(Number(readFileSync(pid, "utf8")), 0), { code: "ESRCH" });
    assert.equal(existsSync(more), false);
    bootstrap([]);
    assert.match((await ready()).report, /the setup of its worktree was interrupted and is repeated/);
  });

  test("a copy that is cut off does not pass for the configured file", async () => {
    forget("product-a");
    writeFileSync(join(clone("product-a"), "large.bin"), Buffer.alloc(5_000_000));
    bootstrap([], ["large.bin"]);
    // The limit for the size of a file ends the copy in the middle, as a full disk or SIGKILL does.
    const failed = spawnSync("sh", ["-c", 'ulimit -f 2048; exec "$0" -e "$1"', process.execPath, PREPARE], { cwd: ws.docs, encoding: "utf8", env: process.env });
    assert.match(failed.stderr, /its setup failed/);
    assert.deepEqual([existsSync(join(ws.worktree("product-a"), "large.bin")), readdirSync(join(ws.worktree("product-a"), ".."))], [false, [SLUG]]);
    forget("product-a");
    await ready();
    assert.equal(readFileSync(join(ws.worktree("product-a"), "large.bin")).length, 5_000_000);
  });

  test("a worktree made by hand after a failed start does not count as interrupted", async () => {
    forget("product-a");
    const ran = join(ws.scratch, "ran");
    bootstrap([`echo run >> '${ran}'`]);
    const steps = join(ws.docs, ".agentic-toolkit/worktree-repos/product-a.json");
    const valid = readFileSync(steps, "utf8");
    writeFileSync(steps, "{");
    await assert.rejects(ready(), /product-a\.json/);
    assert.equal(existsSync(ws.worktree("product-a")), false);

    writeFileSync(steps, valid);
    git(clone("product-a"), ["worktree", "add", "-q", "-b", SLUG, ws.worktree("product-a"), "origin/main"], ws.env);
    writeFileSync(join(ws.worktree("product-a"), "open.txt"), "of an interrupted session\n");
    assert.doesNotMatch((await ready(true)).report, /was interrupted and is repeated/);
    assert.equal(existsSync(ran), false);
  });

  test("a repository that only a phase names is bound, with and without a worktree", async () => {
    const path = join(ws.docs, "tasks", SLUG, "status.json");
    const status = JSON.parse(readFileSync(path, "utf8"));
    status.binding = { branch: null, repositories: [] };
    writeFileSync(path, `${JSON.stringify(status, null, 2)}\n`);
    forget("service-b");
    const { task } = await ready();
    assert.deepEqual(task.binding, { branch: SLUG, repositories: ["product-a", "service-b"] });
    assert.deepEqual(JSON.parse(originDocs(`tasks/${SLUG}/status.json`)).binding, task.binding);
    assert.ok(existsSync(ws.worktree("service-b")));
  });

  test("a repository outside github.com stops the run: its pull request could not be opened", async () => {
    const path = join(ws.docs, ".agentic-toolkit", "workspace.json");
    const text = readFileSync(path, "utf8").replace("https://github.com/acme/service-b.git", "https://git.example.test/acme/service-b.git");
    writeFileSync(path, text);
    await refused(/^service-b is not on github\.com \(https:\/\/git\.example\.test\/acme\/service-b\.git\); a run opens its pull request there$/);
  });

  test("a repository that is not cloned or not in the workspace is named", async () => {
    rmSync(ws.worktree("product-a"), { recursive: true });
    rmSync(clone("product-a"), { recursive: true });
    await assert.rejects(ready(), /product-a is not cloned at .*; run: bun .*workspace\.ts sync/);
    writeFileSync(join(ws.docs, PLAN), PLAN_TEXT.replace("product-a", "unknown"));
    await assert.rejects(ready(), /names unknown, which is not an own repository/);
  });
});

describe("accounts", posix, () => {
  test("every repository is fetched with the token of its account; a missing one is named and no other is tried", () => {
    const path = join(ws.docs, ".agentic-toolkit", "workspace.json");
    const accounts = (values) => {
      const config = JSON.parse(readFileSync(path, "utf8"));
      for (const entry of config.repositories) entry.account = values[entry.name];
      writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
    };
    const bin = join(ws.scratch, "bin");
    const asked = join(ws.scratch, "asked");
    const fetched = join(ws.scratch, "fetched");
    mkdirSync(bin);
    script(join(bin, "gh"), `echo "$4" >> '${asked}'; [ "$4" = carol ] && exit 1; echo "token-of-$4"`);
    script(join(bin, "git"), `PATH="\${PATH#*:}"; export PATH; case " $* " in *" fetch "*) echo "$(basename "$2") $GH_TOKEN" >> '${fetched}';; esac; exec git "$@"`);
    // A process of its own: Bun looks for gh in the PATH it was started with.
    const start = () => spawnSync(process.execPath, ["-e", `
      const { prepare } = await import(${JSON.stringify(new URL("../core/bin/factory/prepare.ts", import.meta.url).href)});
      await prepare(process.cwd(), "${SLUG}", { interrupted: false, env: process.env, out() {} }).catch((error) => { console.error(error.message); process.exitCode = 2; });
    `], { cwd: ws.docs, encoding: "utf8", env: { ...process.env, PATH: [bin, process.env.PATH].join(delimiter) } });

    accounts({ "team-docs": "alice", "product-a": "bob" });
    const done = start();
    assert.equal(done.status, 0, done.stderr);
    assert.deepEqual(readFileSync(fetched, "utf8").trimEnd().split("\n"), ["team-docs token-of-alice", "product-a token-of-bob", "service-b"]);

    rmSync(asked);
    accounts({ "team-docs": "alice", "product-a": "carol" });
    const failed = start();
    assert.equal(failed.status, 2);
    assert.match(failed.stderr, /^no token for the GitHub account carol of product-a/);
    assert.deepEqual(readFileSync(asked, "utf8").trim().split("\n"), ["alice", "carol"]);
  });
});
