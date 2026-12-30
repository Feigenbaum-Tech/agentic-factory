// The installation of the factory into a home folder: real Git against a local bare repository
// with tags in the place of GitHub, and stand-ins for everything that would reach this computer.
// PATH has the stand-ins of getent, systemctl and loginctl first in every test, so that also a
// broken guard cannot touch the real home folder or its service.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { takeLock } from "../core/bin/daemon/lock.ts";
import { writeState } from "../core/bin/daemon/state-file.ts";
import { SESSION_VARIABLE } from "../core/bin/shared/session-variable.ts";
import { shellWord } from "../core/bin/task/check-run.ts";
import { FAST_CLOCK, PLAN_NAME, setupComputer, setupFactoryWorkspace } from "./fixtures/daemon-workspace.mjs";
import { issue } from "./fixtures/fake-gh.mjs";
import { init, result } from "./fixtures/session-events.mjs";
import { VERSION, copyToolkit, installSystem, makeToolkitRemote, redirectGithub } from "./fixtures/toolkit-versions.mjs";
import { git, gitEnv } from "./fixtures/workspace-repos.mjs";

/** WRONG is the highest tag, so no start would leave an installed version for one up to it: skip. */
const [NEXT, THIRD, BROKEN, WRONG] = ["97.0.0", "98.0.0", "99.0.0", "99.0.1"];

let scratch;
let bin;
let env;
let remote;
let calls;
/** The factory of a clone of the toolkit, from which the first version is installed. */
let clone;

const at = (...path) => join(env.HOME, ...path);
const share = (...path) => at(".local/share/agentic-factory", ...path);
const command = () => at(".local/bin/agentic-factory");
const unitPath = () => at(".config/systemd/user/agentic-factory.service");
const run = (program, args, more = {}) => spawnSync(program, args, { cwd: scratch, encoding: "utf8", env: { ...env, ...more } });
const fromClone = (...args) => run(process.execPath, [join(clone, "core/bin/daemon.ts"), ...args]);
const factory = (...args) => run(command(), args);
const versions = () => JSON.parse(readFileSync(share("versions.json"), "utf8"));
const commitsOf = (...names) => Object.fromEntries(names.map((name) => [name, remote.commits[name]]));
const succeeds = (done) => {
  assert.equal(done.status, 0, done.stderr + done.stdout);
  return done.stdout;
};
/** Everything below the home folder with its size and time of change. */
const everything = () => readdirSync(env.HOME, { recursive: true }).filter((path) => !path.includes("/versions/") && statSync(at(path)).isFile())
  .map((path) => `${path} ${statSync(at(path)).size} ${statSync(at(path)).mtimeMs}`).sort();

function setup() {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "agentic-factory-install-")));
  bin = join(scratch, "bin");
  mkdirSync(bin);
  const { XDG_CONFIG_HOME: _config, XDG_STATE_HOME: _state, ...base } = gitEnv(join(scratch, "home-0"));
  env = { ...base, GIT_ALLOW_PROTOCOL: "file", PATH: [bin, "/usr/bin", "/bin"].join(delimiter) };
  mkdirSync(env.HOME);
  remote = makeToolkitRemote(scratch, env);
  remote.tag(NEXT);
  remote.tag(THIRD);
  remote.tag(BROKEN, (folder) => writeFileSync(join(folder, "core/bin/daemon/loop.ts"), "export const runLoop = ;\n"));
  remote.tag(WRONG, (folder) => writeFileSync(join(folder, "package.json"), readFileSync(join(folder, "package.json"), "utf8").replace(WRONG, "99.0.2")));
  clone = join(scratch, "clone");
  copyToolkit(clone);
}

describe("install", { skip: process.platform !== "linux" }, () => {
  let homes = 0;
  before(setup);
  after(() => rmSync(scratch, { recursive: true, force: true }));
  beforeEach(() => {
    homes += 1;
    env.HOME = join(scratch, `home-${homes}`);
    env.PATH = [bin, "/usr/bin", "/bin"].join(delimiter);
    rmSync(join(bin, "git"), { force: true });
    redirectGithub(scratch, env);
    calls = installSystem(bin, join(scratch, "home-0"));
  });

  test("forward and back; the third version removes the oldest one", () => {
    succeeds(fromClone("install", VERSION));
    assert.deepEqual(versions(), { active: VERSION, previous: null, commits: commitsOf(VERSION), skip: WRONG });
    assert.match(succeeds(factory("install", `v${NEXT}`)), new RegExp(`agentic-factory install ${VERSION}`));
    assert.deepEqual(versions(), { active: NEXT, previous: VERSION, commits: commitsOf(NEXT, VERSION), skip: WRONG });
    assert.match(succeeds(factory("status")), new RegExp(`^agentic-factory ${NEXT}$`, "m"));
    assert.equal(succeeds(factory("example", "github")), readFileSync(new URL("../examples/config.github.json", import.meta.url), "utf8"), "the examples are installed too");

    // Back works without the repository: the folder is still there.
    const back = run(command(), ["install", VERSION], { GIT_ALLOW_PROTOCOL: "none" });
    succeeds(back);
    assert.deepEqual(versions(), { active: VERSION, previous: NEXT, commits: commitsOf(NEXT, VERSION), skip: WRONG });
    assert.match(succeeds(factory("status")), new RegExp(`^agentic-factory ${VERSION}$`, "m"));
    succeeds(factory("install", VERSION));
    assert.equal(versions().previous, NEXT, "the same one again");

    succeeds(factory("install", THIRD));
    assert.deepEqual(versions(), { active: THIRD, previous: VERSION, commits: commitsOf(VERSION, THIRD), skip: WRONG });
    assert.deepEqual(readdirSync(share("versions")).sort(), [VERSION, THIRD].sort());
    assert.deepEqual(readdirSync(share()).sort(), ["versions", "versions.json"]);
    assert.deepEqual(calls(), [], "no service for a home folder that is not the real one");
  });

  test("the installed command sets up a project; an unknown word sets up nothing", () => {
    succeeds(fromClone("install", VERSION));
    const project = join(scratch, `project-${homes}`);
    git(scratch, ["init", "-q", project], env);
    const flags = ["--host", "claude-code", "--non-interactive", "--authorize"];
    succeeds(factory("setup", project, ...flags));
    assert.equal(JSON.parse(readFileSync(join(project, ".agentic-factory/managed.json"), "utf8")).toolkit_version, VERSION);

    // With flags that would let a setup write, because only then a wrong turn into it shows.
    for (const args of [["statsu"], ["statsu", "--mode", "single", ...flags]]) {
      const typo = factory(...args);
      assert.equal(typo.status, 2, typo.stdout);
      assert.match(typo.stderr, /^usage: agentic-factory setup \[folder\]/);
      assert.equal(existsSync(join(scratch, "statsu")), false);
    }
  });

  test("a version that cannot be used changes nothing, and the message says why", () => {
    succeeds(fromClone("install", VERSION));
    const before = everything();
    for (const [version, why] of [
      ["96.0.0", /cannot fetch v96\.0\.0 from https:\/\/github\.com\/\S+: .*not found/],
      [BROKEN, /v99\.0\.0 cannot be used: it does not start: .*loop\.ts/],
      [WRONG, /v99\.0\.1 cannot be used: its package\.json names version 99\.0\.2/],
      ["main", /not a version: main/],
    ]) {
      const done = factory("install", version);
      assert.equal(done.status, 2, done.stdout);
      assert.match(done.stderr, why);
      assert.deepEqual([everything(), readdirSync(share("versions"))], [before, [VERSION]], version);
    }
    succeeds(factory("status"));
  });

  test("a clone that is cut off, also together with the installer, leaves no half version", () => {
    succeeds(fromClone("install", VERSION));
    const before = everything();
    // The stand-in writes a part of the version; then the connection breaks, or everything is killed.
    const half = (end) => {
      writeFileSync(join(bin, "git"), `#!/bin/sh\ncase "$*" in *" clone "*) for folder; do :; done; mkdir -p "$folder/core"; echo half > "$folder/package.json"; ${end};; esac\nexec /usr/bin/git "$@"\n`);
      chmodSync(join(bin, "git"), 0o755);
      return factory("install", NEXT);
    };
    const failed = half("echo 'fatal: early EOF' >&2; exit 128");
    assert.equal(failed.status, 2);
    assert.match(failed.stderr, /cannot fetch v97\.0\.0 from \S+: fatal: early EOF/);
    assert.deepEqual(everything(), before);
    assert.equal(half("kill -9 $PPID; exit 1").signal, "SIGKILL");
    const loading = () => readdirSync(share()).filter((name) => name.startsWith("loading"));
    assert.equal(loading().length, 1);
    mkdirSync(share("loading")); // of 2.1.0
    assert.deepEqual([versions().active, readdirSync(share("versions"))], [VERSION, [VERSION]]);
    rmSync(join(bin, "git"));
    succeeds(factory("install", NEXT));
    assert.deepEqual([versions().active, loading()], [NEXT, []]);
  });

  test("while a task runs nothing is changed; without one the running version stays on the disk", () => {
    succeeds(fromClone("install", VERSION));
    const state = {
      updated: new Date().toISOString(), workspaces: [], waiting: [], quota_until: null, last_error: null,
      runs: [{ ticket: "acme/team-docs#50", url: "https://x.test/50", slug: "50-export", since: new Date().toISOString(), ended: false }],
    };
    // This process stands for the running factory; its version is that of this checkout.
    const release = takeLock(env);
    try {
      writeState(env, state);
      const before = everything();
      const refused = factory("install", NEXT);
      assert.equal(refused.status, 2);
      assert.match(refused.stderr, /works on acme\/team-docs#50 \(tasks\/50-export\); nothing is changed/);
      assert.deepEqual([everything(), readdirSync(share("versions"))], [before, [VERSION]]);

      writeState(env, { ...state, runs: [] });
      // A task that begins while the version is fetched.
      const [now, busy] = [at(".local/state/agentic-factory/state.json"), join(scratch, "busy.json")];
      writeFileSync(busy, JSON.stringify(state));
      writeFileSync(join(bin, "git"), `#!/bin/sh\ncase "$*" in *" clone "*) cp '${busy}' '${now}';; esac\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
      const idle = everything().filter((path) => !path.includes("state.json"));
      const late = factory("install", NEXT);
      rmSync(join(bin, "git"));
      assert.equal(late.status, 2, late.stdout);
      assert.match(late.stderr, /works on acme\/team-docs#50/);
      assert.deepEqual([everything().filter((path) => !path.includes("state.json")), existsSync(share("versions", NEXT))], [idle, true], "fetched, but not active");

      writeState(env, { ...state, runs: [] });
      succeeds(factory("install", NEXT));
      succeeds(factory("install", THIRD));
      assert.deepEqual([versions().previous, readdirSync(share("versions")).sort()], [NEXT, [VERSION, NEXT, THIRD].sort()]);
      assert.match(succeeds(factory("status")), new RegExp(`^agentic-factory ${THIRD}, but ${VERSION} still runs \\(PID ${process.pid}\\)$`, "m"));
    } finally {
      release();
    }
    // Interrupted, but no factory runs: the way back from a version that does not work.
    writeState(env, state);
    succeeds(factory("install", NEXT));
  });

  test("the service: PATH and folders of this shell, and systemd understands every line", (t) => {
    env.PATH = [...env.PATH.split(delimiter), "/opt/node_modules/.bin", "relative", "/usr/bin", "/mnt/c/Program Files/x", '/opt/100%/a"b'].join(delimiter);
    const network = {
      HTTP_PROXY: "http://proxy.test:1", HTTPS_PROXY: "http://me:a%40b@proxy.test:2", NO_PROXY: "localhost", http_proxy: "http://proxy.test:3", https_proxy: "http://proxy.test:4", no_proxy: ".test",
      NODE_EXTRA_CA_CERTS: "/etc/ca/extra.pem", SSL_CERT_FILE: "/etc/ca/all.pem", SSL_CERT_DIR: "/etc/ca",
    };
    succeeds(run(process.execPath, [join(clone, "core/bin/daemon.ts"), "install", VERSION], {
      XDG_STATE_HOME: at("state"), GH_CONFIG_DIR: at("gh"), ...network,
    }));
    const unit = readFileSync(unitPath(), "utf8");
    const lines = unit.split("\n");
    for (const line of [
      "StartLimitIntervalSec=0", "ExecStart=%h/.local/bin/agentic-factory start", "Restart=always", "RestartSec=10", "KillMode=mixed", "WantedBy=default.target",
      `Environment="PATH=${bin}:/usr/bin:/bin:/mnt/c/Program Files/x:/opt/100%%/a\\"b"`, `Environment="XDG_STATE_HOME=${at("state")}"`,
      `Environment="GH_CONFIG_DIR=${at("gh")}"`, ...Object.entries(network).map(([name, value]) => `Environment="${name}=${value.replaceAll("%", "%%")}"`),
    ]) assert.ok(lines.includes(line), `${line}\n${unit}`);
    assert.equal(statSync(unitPath()).mode & 0o777, 0o600, "a proxy can have a password");
    // Claude has 10 s, what it leaves behind 5 times 2 s and Docker 30 s; then the push of the code and that of the task files can take 120 s each.
    assert.ok(Number(/^TimeoutStopSec=(\d+)$/m.exec(unit)[1]) > 10 + 5 * 2 + 30 + 2 * 120);
    assert.ok(readFileSync(command(), "utf8").includes(`exec ${shellWord(process.execPath)} `));

    if (spawnSync("systemd-analyze", ["--version"]).error) {
      t.skip("no systemd here");
      return;
    }
    const verified = run("systemd-analyze", ["--user", "verify", unitPath()], { XDG_RUNTIME_DIR: scratch });
    // Unknown lines are only named, the exit code stays 0.
    assert.deepEqual([verified.status, verified.stderr], [0, ""]);
  });

  describe("in the real home folder", () => {
    beforeEach(() => { calls = installSystem(bin, env.HOME); });

    test("a session of the factory may not install, add or start, also not through the XDG folders", () => {
      env[SESSION_VARIABLE] ??= randomUUID();
      const before = everything();
      for (const args of [["install", VERSION], ["add", scratch], ["start"]]) {
        const done = fromClone(...args);
        assert.equal(done.status, 2, done.stdout);
        assert.match(done.stderr, new RegExp(`^factory: ${args[0]} is not allowed in a session of the factory`));
      }
      for (const theirs of [{ XDG_CONFIG_HOME: at(".config") }, { XDG_STATE_HOME: at(".local/state") }]) {
        const elsewhere = run(process.execPath, [join(clone, "core/bin/daemon.ts"), "add", scratch], { HOME: join(scratch, "home-0"), ...theirs });
        assert.match(elsewhere.stderr, /add is not allowed/, Object.keys(theirs)[0]);
      }
      const bunx = run(process.execPath, [join(clone, "bin/agentic-factory.ts"), "install", VERSION]);
      assert.equal(bunx.status, 2);
      assert.match(bunx.stderr, /^factory: install is not allowed/);
      assert.deepEqual([everything(), calls()], [before, []]);
    });

    test("a person gets the service started, now and with the computer; what keeps it from running is named", () => {
      const session = env[SESSION_VARIABLE];
      delete env[SESSION_VARIABLE];
      try {
        const kernel = (release) => writeFileSync(join(bin, "uname"), `#!/bin/sh\necho '${release}'\n`, { mode: 0o755 });
        kernel("6.8.0-51-generic");
        assert.doesNotMatch(succeeds(fromClone("install", VERSION)), /only runs while/);
        assert.deepEqual(calls(), [
          "systemctl --user daemon-reload", "systemctl --user enable agentic-factory.service", "systemctl --user restart agentic-factory.service", "loginctl enable-linger",
        ]);
        kernel("6.6.87.2-microsoft-standard-WSL2");
        writeFileSync(join(bin, "loginctl"), "#!/bin/sh\necho 'Access denied' >&2\nexit 1\n");
        const hints = succeeds(factory("install", VERSION));
        assert.match(hints, /^factory: the service only runs while you are logged in: loginctl enable-linger: Access denied$/m);
        assert.match(hints, /^factory: the service only runs while WSL is open: /m);
        writeFileSync(join(bin, "systemctl"), "#!/bin/sh\necho 'Failed to connect to bus' >&2\nexit 1\n");
        const failed = factory("install", NEXT);
        assert.equal(failed.status, 2);
        assert.match(failed.stderr, /the version is installed, but its service does not start: systemctl --user daemon-reload: Failed to connect to bus/);
        assert.equal(versions().active, NEXT);
      } finally {
        rmSync(join(bin, "uname"), { force: true });
        if (session !== undefined) env[SESSION_VARIABLE] = session;
      }
    });

    test("a computer without systemd: the version is installed, old ones go, and the message says that there is no service", () => {
      const session = env[SESSION_VARIABLE];
      delete env[SESSION_VARIABLE];
      // Only what the installation needs: the real systemctl must not be found either.
      const tools = join(scratch, "no-systemd");
      mkdirSync(tools);
      for (const name of ["git", "sh", "sed", "uname"]) symlinkSync(join("/usr/bin", name), join(tools, name));
      symlinkSync(join(bin, "getent"), join(tools, "getent"));
      env.PATH = tools;
      try {
        for (const version of [VERSION, NEXT, THIRD]) {
          assert.match(succeeds(fromClone("install", version)), /^factory: the version is installed, but without systemd there is no service: cannot run systemctl: /m);
        }
        assert.deepEqual(readdirSync(share("versions")).sort(), [NEXT, THIRD].sort());
        assert.deepEqual(calls(), []);
      } finally {
        if (session !== undefined) env[SESSION_VARIABLE] = session;
      }
    });
  });
});

test("the installed command adds a workspace, checks it and brings an issue to its pull request; the clone is no longer needed", { skip: process.platform !== "linux" }, async () => {
  const slug = `50-installed-${randomUUID().slice(0, 8)}`;
  const plan = "# Plan\n\n## Phase 1: Export\n\nRepositories: product-a\n\n- [ ] Tests pass\n";
  const ws = setupFactoryWorkspace({ slug, plan });
  try {
    const computer = setupComputer(ws);
    env = computer.env;
    scratch = ws.scratch;
    installSystem(join(scratch, "bin"), join(scratch, "nobody"));
    remote = makeToolkitRemote(scratch, env);
    redirectGithub(scratch, env);
    computer.installGh();
    computer.setIssues(issue("acme/team-docs", 50, ["factory:ready"]));
    const source = join(scratch, "toolkit-clone");
    copyToolkit(source);
    succeeds(run(process.execPath, [join(source, "bin/agentic-factory.ts"), "install", VERSION]));
    for (const folder of [source, remote.bare]) rmSync(folder, { recursive: true });

    // The repository with the tags is gone too: status says so, and start takes the active version.
    assert.match(succeeds(factory("status")), new RegExp(`^agentic-factory ${VERSION}\nnewest: unknown: .*toolkit-remote.*\nthe factory has not run here yet\n$`));
    assert.match(factory("start").stderr, /add one with: agentic-factory add <folder>/);
    succeeds(factory("add", ws.docs));
    assert.doesNotMatch(succeeds(factory("check")), /FAIL/);

    const code = ws.worktree("product-a");
    computer.play({
      implement: [
        { line: init }, { write: [join(code, "export.txt"), "export\n"] }, { run: ["git", "-C", code, "add", "-A"] }, { run: ["git", "-C", code, "commit", "-q", "-m", "export"] },
        { write: [join(ws.docs, "tasks", slug, PLAN_NAME), plan.replace("## Phase 1", "## ✅ Phase 1")] },
        { line: result({ structured_output: { result: "passed", reason: null } }) },
      ],
      review: [
        { line: init },
        { run: ["sh", "-c", `echo "reviewed 2026-12-27 14:10 · product-a $(git -C '${code}' rev-parse --short HEAD)" > 'tasks/${slug}/07-review.md'`] },
        { line: result({ structured_output: { result: "passed", reason: null, defects: [], notes: [] } }) },
      ],
      pr: [
        { line: init }, { write: [join(ws.docs, "tasks", slug, "pr-description-product-a.md"), "## Export\n"] },
        { line: result({ structured_output: { result: "passed", reason: null, pulls: [{ repository: "product-a", title: "Export" }] } }) },
      ],
    });
    // Only the wait for the CI is short; everything else is the command as it was installed.
    const fast = join(scratch, "fast-factory");
    writeFileSync(fast, readFileSync(command(), "utf8").replace(`exec ${shellWord(process.execPath)}`, `$& --preload '${FAST_CLOCK}'`), { mode: 0o755 });
    const { child, ended } = await computer.startDaemon(() => computer.labels(50).join() === "factory:review", [fast]);
    assert.match(succeeds(factory("status")), /^running; last seen/m);
    child.kill("SIGTERM");
    assert.equal(await ended, "SIGTERM");
    const [started, end] = computer.events(50);
    assert.deepEqual([started.event, end.event, end.pulls.length], ["started", "handed_over", 1]);
    assert.equal(git(join(scratch, "remotes", "product-a.git"), ["show", `${slug}:export.txt`], env), "export");
  } finally {
    rmSync(ws.scratch, { recursive: true, force: true });
  }
});
