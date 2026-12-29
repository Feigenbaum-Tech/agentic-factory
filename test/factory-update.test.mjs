// The installed factory changes to the newest tag by itself: the command as it was installed, real
// processes, and a local bare repository with tags in the place of GitHub. As in
// factory-install.test.mjs, stand-ins of getent, systemctl and loginctl keep this computer out of it.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { promisify } from "node:util";

import { takeLock } from "../core/bin/daemon/lock.ts";
import { SESSION_VARIABLE } from "../core/bin/shared/session-variable.ts";
import { CONTRACT } from "../core/bin/shared/contract.ts";
import { shellWord } from "../core/bin/task/check-run.ts";
import { FAST_CLOCK, PLAN_NAME, setupComputer, setupFactoryWorkspace } from "./fixtures/daemon-workspace.mjs";
import { issue } from "./fixtures/fake-gh.mjs";
import { init, result } from "./fixtures/session-events.mjs";
import { VERSION, copyToolkit, installSystem, makeToolkitRemote, redirectGithub } from "./fixtures/toolkit-versions.mjs";
import { git } from "./fixtures/workspace-repos.mjs";

const [OLDER, NEWER, LATER] = ["97.9.1", "97.10.0", "97.11.0"];
const PLAN = "# Plan\n\n## Phase 1: Export\n\nRepositories: product-a\n\n- [ ] Tests pass\n";
/** The line of the contract as it is, and as a version writes it that needs other skills. */
const RAISED = [`CONTRACT = ${CONTRACT};`, `CONTRACT = ${CONTRACT + 1};`];
/** As new Date().toISOString(). */
const TIME = "\\d{4}-\\S+Z";

let ws;
let slug;
let computer;
let remote;
let clone;
let bases;

const at = (...path) => join(ws.scratch, ...path);
const share = (...path) => join(computer.env.HOME, ".local/share/agentic-factory", ...path);
const command = () => join(computer.env.HOME, ".local/bin/agentic-factory");
const factory = (args, more = {}) => spawnSync(command(), args, { cwd: ws.scratch, encoding: "utf8", env: { ...computer.env, ...more } });
const succeeds = (done) => {
  assert.equal(done.status, 0, done.stderr + done.stdout);
  return done.stdout;
};
const status = () => succeeds(factory(["status"]));
const versionsText = () => readFileSync(share("versions.json"), "utf8");
const versions = () => JSON.parse(versionsText());
const loading = () => readdirSync(share()).filter((name) => name.startsWith("loading"));
const folders = () => readdirSync(share("versions")).sort();
const commitsOf = (...names) => Object.fromEntries(names.map((name) => [name, remote.commits[name]]));
/** state.json is written at the end of every round. */
const roundDone = () => existsSync(at("state/agentic-factory/state.json"));
const wholeRequest = () => (existsSync(at("state/agentic-factory/update.json")) ? JSON.parse(readFileSync(at("state/agentic-factory/update.json"), "utf8")) : null);
const request = () => wholeRequest()?.version ?? null;
const locked = () => existsSync(at("state/agentic-factory/lock.json"));
const runningVersion = () => JSON.parse(readFileSync(at("state/agentic-factory/lock.json"), "utf8")).version;

/** Start the installed command and wait until done() holds. stop() ends it. */
async function start(done, more = {}, program = command()) {
  const env = { ...computer.env };
  Object.assign(computer.env, more);
  try {
    const started = await computer.startDaemon(done, [program]);
    const stop = async () => {
      started.child.kill("SIGTERM");
      await started.ended;
    };
    return { started, stop };
  } finally {
    for (const name of Object.keys(more)) delete computer.env[name];
    Object.assign(computer.env, env);
  }
}

/** From now on the first round stands still at its first question to GitHub. Returns how to let it go on. */
function holdFirstRound() {
  const [gh, real, open] = [at("bin/gh"), at("bin/real-gh"), at("open")];
  rmSync(open, { force: true });
  renameSync(gh, real);
  writeFileSync(gh, `#!/bin/sh\ncase "$1" in api) while [ ! -e '${open}' ]; do sleep 0.05; done;; esac\nexec '${real}' "$@"\n`);
  chmodSync(gh, 0o755);
  return () => writeFileSync(open, "");
}

/** Call `choose` of the installed command; it stands still once it has fetched this version. goOn() returns what it prints. */
async function holdChoose(version) {
  const [fetched, open] = [at("fetched"), at("open")];
  for (const path of [fetched, open]) rmSync(path, { force: true });
  writeFileSync(at("bin/git"), `#!/bin/sh\n/usr/bin/git "$@" || exit\ncase "$*" in *" clone "*" v${version} "*) touch '${fetched}'; while [ ! -e '${open}' ]; do sleep 0.05; done;; esac\n`, { mode: 0o755 });
  const done = promisify(execFile)(command(), ["choose"], { cwd: ws.scratch, env: computer.env });
  await Promise.race([until(() => existsSync(fetched)), done.then(() => assert.fail("nothing was fetched"))]);
  return async () => {
    writeFileSync(open, "");
    return (await done).stdout.trim();
  };
}

const until = async (done) => {
  while (!done()) await new Promise((next) => { setTimeout(next, 50); });
};

/** The task brings issue 50 to its pull request, after these steps. Returns the installed command with a short wait for the CI. */
function playTask(before = []) {
  const code = ws.worktree("product-a");
  computer.play({
    implement: [
      { line: init }, ...before,
      { write: [join(code, "export.txt"), "export\n"] }, { run: ["git", "-C", code, "add", "-A"] }, { run: ["git", "-C", code, "commit", "-q", "-m", "export"] },
      { write: [join(ws.docs, "tasks", slug, PLAN_NAME), PLAN.replace("## Phase 1", "## ✅ Phase 1")] },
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
  const fast = at("fast-factory");
  writeFileSync(fast, readFileSync(command(), "utf8").replace(`exec ${shellWord(process.execPath)}`, `$& --preload '${FAST_CLOCK}'`), { mode: 0o755 });
  return fast;
}

/** The subjects and files of the commits on origin that the workspace did not have at the beginning of a test. */
const newOnOrigin = (bare = at("remotes/team-docs.git"), base = bases.docs) =>
  git(bare, ["log", "--format=> %s", "--name-only", `${base}..main`], ws.env).split("\n").filter(Boolean);
const updateOf = (version) => `> agentic-toolkit ${version}: update skills and scripts`;
const SKILL = "skills/create-plan/SKILL.md";
/** A change for tag(): the version brings another text of this skill. */
const newSkill = (folder) => appendFileSync(join(folder, "core", SKILL), "\nWritten by the new version.\n");
/** The workspace gets the skills of the version that was tagged last, as when another computer has updated them. */
function updateSkillsByHand() {
  succeeds(spawnSync(process.execPath, [at("toolkit-seed/bin/agentic-toolkit.ts"), ws.docs, "--non-interactive", "--authorize", "--approve-managed", "--no-sync"], { encoding: "utf8", env: ws.env }));
  git(ws.docs, ["commit", "-qam", "skills"], ws.env);
}
/** With playTask() and this environment a round follows at once and not after a minute. */
const ROUNDS = { FAST_ROUNDS_MS: "50" };

/** Start the factory; after its first round the version still is the active one and runs. Returns what it has printed. */
async function oldOneRuns(more = {}, version = VERSION) {
  rmSync(at("state/agentic-factory/state.json"), { force: true });
  const { started, stop } = await start(roundDone, more);
  try {
    assert.deepEqual([runningVersion(), versions().active, versions().trial], [version, version, undefined]);
    return started.output;
  } finally {
    await stop();
  }
}

/** Start the factory and wait until it has changed to this version. */
async function changesTo(version) {
  const { stop } = await start(() => versions().active === version);
  try {
    assert.equal(runningVersion(), version);
  } finally {
    await stop();
  }
}

/** A change for tag(): replace this text in one file of the version. */
const edit = (path, from, to) => (folder) => {
  const text = readFileSync(join(folder, path), "utf8");
  assert.notEqual(text.replace(from, to), text, path);
  writeFileSync(join(folder, path), text.replace(from, to));
};

describe("start", { skip: process.platform !== "linux" }, () => {
  before(() => {
    slug = `50-update-${randomUUID().slice(0, 8)}`;
    ws = setupFactoryWorkspace({ slug, plan: PLAN });
    computer = setupComputer(ws);
    clone = at("clone");
    copyToolkit(clone);
    bases = { docs: git(ws.docs, ["rev-parse", "HEAD"], ws.env), code: git(ws.worktree("product-a"), ["rev-parse", "HEAD"], ws.env) };
  });
  after(() => rmSync(ws.scratch, { recursive: true, force: true }));
  beforeEach(() => {
    for (const [folder, base] of [[ws.worktree("product-a"), bases.code], [ws.docs, bases.docs]]) {
      git(folder, ["reset", "-q", "--hard", base], ws.env);
      git(folder, ["clean", "-qfd"], ws.env);
    }
    git(ws.docs, ["push", "-q", "--force", "origin", "main"], ws.env);
    if (git(at("remotes/product-a.git"), ["branch", "--list", slug], ws.env)) git(at("remotes/product-a.git"), ["branch", "-D", slug], ws.env);
    git(ws.worktree("product-a"), ["fetch", "-q", "--prune", "origin"], ws.env);
    for (const path of [at("claude-calls"), share(), at("state"), at("config"), at("toolkit-seed"), at("toolkit-remote")]) rmSync(path, { recursive: true, force: true });
    installSystem(at("bin"), at("nobody"));
    computer.installGh();
    rmSync(at("bin/git"), { force: true });
    remote = makeToolkitRemote(ws.scratch, computer.env);
    redirectGithub(ws.scratch, computer.env);
    succeeds(spawnSync(process.execPath, [join(clone, "core/bin/daemon.ts"), "install", VERSION], { cwd: ws.scratch, encoding: "utf8", env: computer.env }));
  });
  const addWorkspace = () => succeeds(factory(["add", ws.docs]));

  test("changes to the highest tag; it is on trial during its first round and active after it", async () => {
    remote.tag(OLDER);
    succeeds(factory(["install", OLDER]));
    assert.match(status(), new RegExp(`^agentic-factory ${OLDER}\nnewest: ${OLDER}\nthe factory has not run`));
    remote.tag(NEWER);
    // Neither a release candidate nor any other tag is a version to change to.
    for (const name of ["98.0.0-rc.1", "foo"]) remote.tag(name);
    assert.match(status(), new RegExp(`\nnewest: ${NEWER}; a start changes to it once a workspace is added\n`));
    addWorkspace();
    const before = versionsText();
    assert.match(status(), new RegExp(`^agentic-factory ${OLDER}\nnewest: ${NEWER}; the next start changes to it\nthe factory has not run`));
    assert.equal(versionsText(), before, "status only looks");

    const goOn = holdFirstRound();
    const { started, stop } = await start(() => versions().trial);
    try {
      await until(locked);
      const { trial, ...rest } = versions();
      assert.deepEqual(rest, { active: OLDER, previous: VERSION, commits: commitsOf(VERSION, OLDER, NEWER) });
      assert.equal(trial.version, NEWER);
      assert.match(status(), new RegExp(`^agentic-factory ${OLDER}\nnewest: ${NEWER}\n${NEWER} is on trial since ${trial.since} \\(PID ${started.child.pid}\\)\n`));
      goOn();
      await until(() => versions().active === NEWER);
      assert.deepEqual(versions(), { active: NEWER, previous: OLDER, commits: commitsOf(OLDER, NEWER) });
      await until(() => folders().length === 2);
      assert.deepEqual(folders(), [NEWER, OLDER]);
      assert.match(status(), new RegExp(`^agentic-factory ${NEWER}\nnewest: ${NEWER}\nrunning; last seen`));
    } finally {
      goOn();
      await stop();
    }
  });

  test("a version that a person installs during the trial stays the active one", async () => {
    remote.tag(NEWER);
    addWorkspace();
    const goOn = holdFirstRound();
    const { stop } = await start(() => versions().trial);
    try {
      await until(locked);
      succeeds(factory(["install", VERSION]));
      assert.equal(versions().trial, undefined);
      goOn();
      await until(roundDone);
      await stop();
      assert.deepEqual(versions(), { active: VERSION, previous: null, commits: commitsOf(VERSION, NEWER), skip: NEWER });
    } finally {
      goOn();
      await stop();
    }
  });

  test("the repository cannot be reached: the active version starts and versions.json stays as it is", async () => {
    addWorkspace();
    const before = versionsText();
    const offline = { GIT_ALLOW_PROTOCOL: "none" };
    assert.match(succeeds(factory(["status"], offline)), new RegExp(`^agentic-factory ${VERSION}\nnewest: unknown: fatal: .*\nthe factory has not run`));
    const output = await oldOneRuns(offline);
    assert.match(output, /the newest version is unknown: fatal: /);
    assert.deepEqual([versionsText(), folders()], [before, [VERSION]]);
  });

  test("without git status still shows what the factory works on", async () => {
    addWorkspace();
    await oldOneRuns();
    // Only the stand-ins, and no shell: the installed command itself needs sed.
    const done = spawnSync(process.execPath, [share("versions", VERSION, "core/bin/daemon.ts"), "status"], { cwd: ws.scratch, encoding: "utf8", env: { ...computer.env, PATH: at("bin") } });
    assert.match(succeeds(done), new RegExp(`^agentic-factory ${VERSION}\nnewest: unknown: cannot run git: .*\nnot running; last seen `));
  });

  test("a damaged list of workspaces: status names it and still shows what the factory works on", async () => {
    addWorkspace();
    await oldOneRuns();
    remote.tag(NEWER);
    succeeds(factory(["update"]));
    const registry = at("config/agentic-factory/workspaces.json");
    writeFileSync(registry, "{");
    assert.match(status(), new RegExp(`^agentic-factory ${VERSION}\ncannot read ${registry}: .*\n  -> repair it; until then no start works\n` +
      `newest: ${NEWER}; the next start changes to it\nupdate to ${NEWER} at the next start\nnot running; last seen `));
  });

  test("a clone that is cut off is tried again by the next start", async () => {
    remote.tag(NEWER);
    addWorkspace();
    writeFileSync(at("bin/git"), "#!/bin/sh\ncase \"$*\" in *\" clone \"*) echo 'fatal: early EOF' >&2; exit 128;; esac\nexec /usr/bin/git \"$@\"\n", { mode: 0o755 });
    await oldOneRuns();
    assert.equal(versions().skip, undefined);
    assert.match(status(), new RegExp(`\nnewest: ${NEWER}, not used: cannot fetch v${NEWER} from \\S+: fatal: early EOF \\(tried ${TIME}\\)\n  -> every start tries again\n`));
    rmSync(at("bin/git"));
    await changesTo(NEWER);
    assert.deepEqual(versions(), { active: NEWER, previous: VERSION, commits: commitsOf(VERSION, NEWER) });
  });

  for (const [what, change, problem] of [
    ["does not load", edit("core/bin/daemon/loop.ts", "export async function runLoop(", "export function = ("), /it does not start: .*loop\.ts:\d+:\d+/],
    ["names another version", edit("package.json", `"${NEWER}"`, '"97.10.1"'), /its package\.json names version 97\.10\.1/],
    ["needs a newer Bun", edit("package.json", /"bun": ".*"/, '"bun": ">=99.0.0"'), new RegExp(`it needs Bun 99\\.0\\.0 or newer, and this is ${process.versions.bun}`)],
    ["fails its self-test", edit("core/bin/daemon.ts", "return selfTest();", 'throw new TypeError("no test today");'), /its self-test fails: TypeError: no test today .*/],
  ]) {
    test(`a version that ${what} is given up; only a newer one is tried after it`, async () => {
      remote.tag(NEWER, change);
      addWorkspace();
      assert.match(await oldOneRuns(), new RegExp(`factory: ${NEWER} is not used: ${problem.source}; ${VERSION} starts\n`));
      const { last_attempt: last, ...rest } = versions();
      assert.deepEqual(rest, { active: VERSION, previous: null, commits: commitsOf(VERSION), skip: NEWER });
      assert.equal(last.version, NEWER);
      assert.match(last.problem, new RegExp(`^${problem.source}$`));
      assert.deepEqual([folders(), loading()], [[VERSION], []]);
      assert.match(status(), new RegExp(`\nnewest: ${NEWER}, not used: ${problem.source} \\(tried ${last.at}\\)\n  -> a newer version is tried by itself; try this one again with: agentic-factory update\n`));
    });
  }

  test("a version that fails in its first round: also without a network the old one runs again, and only a newer one is tried after it", async () => {
    remote.tag(NEWER, (folder) => {
      newSkill(folder);
      edit("core/bin/daemon/loop.ts", "const result = await round();", 'await round(); throw new TypeError("no round today");')(folder);
    });
    addWorkspace();
    const crashed = factory(["start"]);
    assert.equal(crashed.status, 1, crashed.stderr);
    const { trial } = versions();
    assert.deepEqual([versions().active, trial.version, trial.problem], [VERSION, NEWER, "no round today"]);
    assert.match(status(), new RegExp(`\n${NEWER} was started on trial at ${trial.since} and does not run: no round today; the next start goes back to ${VERSION}\n`));

    assert.match(await oldOneRuns({ GIT_ALLOW_PROTOCOL: "none" }), new RegExp(`factory: ${NEWER} has failed its trial: no round today; ${VERSION} starts\n`));
    const given = { active: VERSION, previous: null, commits: commitsOf(VERSION), skip: NEWER, last_attempt: { version: NEWER, at: trial.since, problem: "no round today" } };
    assert.deepEqual([versions(), folders()], [given, [VERSION]]);
    await oldOneRuns();
    assert.deepEqual([versions(), folders()], [given, [VERSION]], "not tried again");
    assert.deepEqual([newOnOrigin(), git(ws.docs, ["rev-parse", "HEAD"], ws.env), git(ws.docs, ["status", "--porcelain"], ws.env)], [[], bases.docs, ""], "the skills are as before");

    remote.tag(LATER);
    assert.match(status(), new RegExp(`\nnewest: ${LATER}; the next start changes to it\n`));
    await changesTo(LATER);
    assert.deepEqual(versions(), { active: LATER, previous: VERSION, commits: commitsOf(VERSION, LATER) });
  });

  test("a version that is killed in its first round has failed; the reason is in the journal", async () => {
    remote.tag(NEWER);
    addWorkspace();
    const goOn = holdFirstRound();
    const { started } = await start(() => versions().trial?.begun);
    started.child.kill("SIGKILL");
    goOn();
    await started.ended;
    await oldOneRuns();
    assert.equal(versions().skip, NEWER);
    assert.match(status(), new RegExp(`\nnewest: ${NEWER}, not used: it ended before its first round was complete; the reason is in: journalctl --user -u agentic-factory \\(tried`));
  });

  test("a start that ends before the new version holds the lock says nothing about it: the next start tries it again", async () => {
    remote.tag(NEWER);
    remote.tag(LATER);
    addWorkspace();
    const before = versions();
    // `choose` has written the trial, and nothing follows: as with a signal, or for a second start right after it.
    const choose = () => assert.equal(succeeds(factory(["choose"])).trim(), NEWER);
    succeeds(factory(["update", NEWER]));
    choose();
    assert.deepEqual([versions().trial.version, request()], [NEWER, null]);
    assert.match(status(), new RegExp(`\n${NEWER} was started on trial at ${TIME} and does not run; the next start tries it again\n`));
    assert.equal(succeeds(factory(["update", VERSION])), `factory: ${VERSION} is the active version already; the update to ${NEWER} is canceled\n`);
    assert.deepEqual(versions(), { ...before, commits: commitsOf(VERSION, NEWER) });

    // The request of a person is not lost, although it is not for the newest version.
    succeeds(factory(["update", NEWER]));
    choose();
    await changesTo(NEWER);
    assert.deepEqual(versions(), { active: NEWER, previous: VERSION, commits: commitsOf(VERSION, NEWER), skip: LATER });

    // Without a network the active version runs, and no trial is left behind.
    remote.tag("97.12.0");
    assert.equal(succeeds(factory(["choose"])).trim(), "97.12.0");
    await oldOneRuns({ GIT_ALLOW_PROTOCOL: "none" }, NEWER);
    await changesTo("97.12.0");
  });

  test("a version that always ends before it holds the lock: after the second time in a row it is given up, and only a newer one is tried after it", async () => {
    remote.tag(NEWER, edit("core/bin/daemon.ts", "const release = takeLock(process.env);", 'throw new TypeError("no lock today");'));
    addWorkspace();
    for (const again of [undefined, true]) {
      assert.equal(factory(["start"]).status, 1);
      assert.deepEqual([versions().trial.version, versions().trial.again], [NEWER, again]);
    }
    assert.match(await oldOneRuns(), new RegExp(`factory: ${NEWER} has failed its trial: it ended twice before its first round had begun; .*; ${VERSION} starts\n`));
    const given = versions();
    const { at: _at, problem, ...last } = given.last_attempt;
    assert.deepEqual({ ...given, last_attempt: last }, { active: VERSION, previous: null, commits: commitsOf(VERSION), skip: NEWER, last_attempt: { version: NEWER } });
    assert.match(problem, /^it ended twice before its first round had begun; /);
    assert.deepEqual(folders(), [VERSION]);
    assert.match(status(), new RegExp(`\nnewest: ${NEWER}, not used: it ended twice .*\n  -> a newer version is tried by itself; try this one again with: agentic-factory update\n`));
    await oldOneRuns();
    assert.deepEqual([versions(), folders()], [given, [VERSION]], "not tried again");
    remote.tag(LATER);
    await changesTo(LATER);
  });

  test("a signal in the first round ends the trial and says nothing about the version", async () => {
    remote.tag(NEWER);
    addWorkspace();
    const before = versions();
    const goOn = holdFirstRound();
    const { started, stop } = await start(() => locked() && versions().trial);
    const stopped = stop();
    try {
      await until(() => !versions().trial);
      assert.equal(started.child.exitCode, null, "the trial is over before the process is");
    } finally {
      goOn();
      await stopped;
    }
    assert.deepEqual(versions(), { ...before, commits: commitsOf(VERSION, NEWER) });
    await changesTo(NEWER);
  });

  test("skills with a higher contract: the old version stays, and a start changes once they fit again", async () => {
    remote.tag(NEWER);
    addWorkspace();
    // Nothing runs in a workspace whose folder is gone, so it does not count.
    const registry = at("config/agentic-factory/workspaces.json");
    writeFileSync(registry, JSON.stringify({ schema_version: 1, workspaces: [{ path: at("gone") }, { path: ws.docs }] }));
    edit(".agentic-toolkit/bin/shared/contract.ts", ...RAISED)(ws.docs);
    await oldOneRuns();
    assert.deepEqual([versions().active, versions().skip], [VERSION, undefined]);
    assert.match(status(), new RegExp(`\nnewest: ${NEWER}, not used: it is too old for the skills in ${ws.docs} \\(contract ${CONTRACT + 1}, needs ${CONTRACT}\\) \\(tried ${TIME}\\)\n  -> every start tries again\n`));
    git(ws.docs, ["restore", ".agentic-toolkit"], ws.env);
    await changesTo(NEWER);
    assert.deepEqual(versions(), { active: NEWER, previous: VERSION, commits: commitsOf(VERSION, NEWER) });
  });

  test("a version that cannot read the settings of a workspace is tried again by every start", async () => {
    remote.tag(NEWER, edit("core/bin/workspace/factory-config.ts", "config.schema_version !== 1", "config.schema_version !== 2"));
    addWorkspace();
    await oldOneRuns();
    const first = versions().last_attempt.at;
    assert.equal(versions().skip, undefined);
    assert.match(status(), new RegExp(`not used: it does not fit to the settings in ${ws.docs}: .*schema_version must be 1 \\(tried ${first}\\)\n  -> repair them; every start tries again\n`));
    await oldOneRuns();
    assert.notEqual(versions().last_attempt.at, first);
  });

  test("a person goes back to an older version: a start stays there until there is a newer tag, also when the way back was without a network", async () => {
    remote.tag(OLDER);
    remote.tag(NEWER);
    addWorkspace();
    succeeds(factory(["install", NEWER]));
    assert.equal(versions().skip, undefined);
    succeeds(factory(["install", VERSION], { GIT_ALLOW_PROTOCOL: "none" }));
    assert.equal(versions().skip, NEWER);
    assert.match(succeeds(factory(["install", OLDER])), new RegExp(`^factory: a start only changes to a version newer than ${NEWER}$`, "m"));
    const back = versions();
    assert.deepEqual(back, { active: OLDER, previous: VERSION, commits: commitsOf(VERSION, OLDER), skip: NEWER });
    assert.match(status(), new RegExp(`\nnewest: ${NEWER}, not used: a start only changes to a version newer than ${NEWER}\n  -> change to it with: agentic-factory update\n`));
    await oldOneRuns({}, OLDER);
    assert.deepEqual(versions(), back);
    remote.tag(LATER);
    await changesTo(LATER);
    assert.deepEqual(versions(), { active: LATER, previous: OLDER, commits: commitsOf(OLDER, LATER) });
  });

  test("without a workspace, and in a session of the factory, nothing is fetched", () => {
    remote.tag(NEWER);
    const before = versionsText();
    const nothing = (done, said) => {
      assert.equal(done.status, 2, done.stdout);
      assert.match(done.stderr, said);
      assert.deepEqual([versionsText(), folders(), loading()], [before, [VERSION], []]);
    };
    nothing(factory(["start"]), /^factory: no workspace yet/);
    addWorkspace();
    installSystem(at("bin"), computer.env.HOME); // now it is the real home folder
    nothing(factory(["start"], { [SESSION_VARIABLE]: randomUUID() }), /^factory: choose is not allowed in a session of the factory.*\nfactory: start is not allowed/);
  });

  describe("update", () => {
    const update = (args = [], more = {}) => factory(["update", ...args], more);
    const refused = (done, said) => {
      assert.equal(done.status, 2, done.stdout);
      assert.match(done.stderr, said);
      assert.equal(request(), null);
    };

    test("during a task: it ends with its pull request, no other issue starts, and the next start runs the new version", async () => {
      addWorkspace();
      const [going, goOn] = [at("session"), at("go-on")];
      computer.setIssues(issue("acme/team-docs", 50, ["factory:ready"]));
      const fast = playTask([{ run: ["sh", "-c", `touch '${going}'; while [ ! -e '${goOn}' ]; do sleep 0.05; done`] }]);
      const { started, stop } = await start(() => existsSync(going) && roundDone(), {}, fast);
      try {
        remote.tag(NEWER);
        assert.equal(succeeds(update()), `factory: ${NEWER} follows after acme/team-docs#50\n`);
        assert.equal(request(), NEWER);
        assert.match(status(), new RegExp(`\nupdate to ${NEWER} after acme/team-docs#50\nrunning; `));
        assert.deepEqual([runningVersion(), versions().active, versions().trial], [VERSION, VERSION, undefined]);
        computer.setIssues(computer.issueAt(50), issue("acme/team-docs", 51, ["factory:ready"])); // released after the request
        writeFileSync(goOn, "");
        assert.equal(await started.ended, null, "no signal has ended it");
      } finally {
        writeFileSync(goOn, "");
        await stop();
      }
      assert.equal(started.child.exitCode, 0, started.output);
      assert.match(started.output, new RegExp(`factory: ends for the update to ${NEWER}; start it again with: agentic-factory start\n$`));
      assert.deepEqual([computer.labels(50), computer.labels(51), computer.events(51)], [["factory:review"], ["factory:ready"], []]);
      assert.equal(computer.events(50).at(-1).pulls.length, 1);
      assert.equal(git(at("remotes/product-a.git"), ["show", `${slug}:export.txt`], ws.env), "export");

      computer.setIssues();
      await changesTo(NEWER);
      assert.deepEqual([request(), versions()], [null, { active: NEWER, previous: VERSION, commits: commitsOf(VERSION, NEWER) }]);
    });

    test("a factory that waits: within a minute; as a service it leaves the new start to systemd", async () => {
      addWorkspace();
      const { stop } = await start(roundDone);
      try {
        remote.tag(NEWER);
        assert.equal(succeeds(update()), `factory: ${NEWER} follows within a minute\n`);
        assert.match(status(), new RegExp(`\nupdate to ${NEWER} within a minute\n`));
      } finally {
        await stop();
      }
      // Without `choose` the request is still there in the first round. exec keeps the PID, as in the installed command.
      const service = at("service");
      writeFileSync(service, `#!/bin/sh\nexport SYSTEMD_EXEC_PID=$$\nexec ${shellWord(process.execPath)} '${share("versions", VERSION, "core/bin/daemon.ts")}' "$@"\n`, { mode: 0o755 });
      const ended = spawnSync(service, ["start"], { cwd: ws.scratch, encoding: "utf8", env: computer.env });
      assert.match(succeeds(ended), new RegExp(`factory: ends for the update to ${NEWER}; systemd starts it again\n$`));
      assert.equal(request(), NEWER);
    });

    test("while a version runs that does not know a request: it says that a person has to end that one", () => {
      remote.tag(NEWER);
      addWorkspace();
      const release = takeLock(computer.env);
      try {
        const lock = at("state/agentic-factory/lock.json");
        writeFileSync(lock, JSON.stringify({ ...JSON.parse(readFileSync(lock, "utf8")), version: "2.1.0" }));
        const when = `once 2.1.0, which still runs (PID ${process.pid}) and cannot make room by itself, was ended by hand`;
        assert.equal(succeeds(update()), `factory: ${NEWER} follows ${when}\n`);
        assert.ok(status().includes(`\nupdate to ${NEWER} ${when}\n`));
      } finally {
        release();
      }
    });

    test("a request for a version that does not know the way back is none", async () => {
      addWorkspace();
      await oldOneRuns(); // creates the state folder
      writeFileSync(at("state/agentic-factory/update.json"), JSON.stringify({ version: "2.1.0", at: new Date().toISOString() }));
      assert.doesNotMatch(status(), /update to/);
      assert.equal(succeeds(factory(["choose"])).trim(), VERSION);
      assert.deepEqual([versions().last_attempt, folders()], [undefined, [VERSION]]);
    });

    test("tries a version again that has failed; when it fails again, the old one runs on and takes tasks", async () => {
      remote.tag(NEWER, edit("core/bin/daemon/loop.ts", "const result = await round();", 'throw new TypeError("no round today");'));
      addWorkspace();
      const crashes = () => {
        const crashed = factory(["start"]);
        assert.equal(crashed.status, 1, crashed.stderr);
        assert.deepEqual([versions().active, versions().trial.version, versions().trial.problem, request()], [VERSION, NEWER, "no round today", null]);
      };
      crashes();
      // Before a start has noted the failure, and after it.
      assert.equal(succeeds(update()), `factory: ${NEWER} follows at the next start\n`);
      crashes();
      await oldOneRuns();
      assert.equal(versions().skip, NEWER);
      succeeds(update([NEWER]));
      crashes();
      // Issue 51 has no task, so the factory that takes it blocks it.
      computer.setIssues(issue("acme/team-docs", 51, ["factory:ready"]));
      const { started, stop } = await start(() => computer.labels(51).join() === "factory:blocked");
      await stop();
      assert.match(started.output, new RegExp(`factory: ${NEWER} has failed its trial: no round today; ${VERSION} starts\n`));
      const { last_attempt: last, ...rest } = versions();
      assert.deepEqual(rest, { active: VERSION, previous: null, commits: commitsOf(VERSION), skip: NEWER });
      assert.deepEqual([last.version, last.problem, last.requested], [NEWER, "no round today", true]);
      assert.match(status(), new RegExp(`\nnewest: ${NEWER}, not used: no round today \\(tried ${last.at}\\)\n  -> .*agentic-factory update ${NEWER}\n`));
    });

    test("back to an older version: the next starts stay with it until there is a newer tag", async () => {
      remote.tag(OLDER);
      remote.tag(NEWER);
      addWorkspace();
      succeeds(factory(["install", NEWER]));
      assert.equal(succeeds(update([`v${OLDER}`])), `factory: ${OLDER} follows at the next start\n`);
      await changesTo(OLDER);
      const back = { active: OLDER, previous: NEWER, commits: commitsOf(OLDER, NEWER), skip: NEWER };
      assert.deepEqual([versions(), request()], [back, null]);
      await oldOneRuns({}, OLDER);
      assert.deepEqual(versions(), back);

      // Without a version it is the newest one again, also when a signal ends its trial.
      succeeds(update());
      const goOn = holdFirstRound();
      const { stop } = await start(() => locked() && versions().trial);
      let stopped;
      try {
        assert.equal(request(), null);
        assert.equal(succeeds(update()), `factory: ${NEWER} runs on trial already; nothing to do\n`);
        refused(update([VERSION]), new RegExp(`^factory: ${NEWER} is on trial until its first round is complete; try again after it\n$`));
        stopped = stop();
        await until(() => !versions().trial);
        assert.deepEqual([request(), versions()], [NEWER, back]);
      } finally {
        goOn();
        await (stopped ?? stop());
      }
      await changesTo(NEWER);
      assert.equal(versions().skip, undefined);
    });

    test("the requested version stays on the disk while the trial of another one is cleaned up", async () => {
      remote.tag(NEWER, edit("core/bin/daemon/loop.ts", "const result = await round();", 'throw new TypeError("no round today");'));
      addWorkspace();
      assert.equal(factory(["start"]).status, 1);
      remote.tag(LATER);
      succeeds(update());
      assert.deepEqual(folders(), [LATER, NEWER, VERSION].sort());
      // Without a network it could not be fetched again.
      const { stop } = await start(() => versions().active === LATER, { GIT_ALLOW_PROTOCOL: "none" });
      await stop();
      assert.deepEqual([request(), versions()], [null, { active: LATER, previous: VERSION, commits: commitsOf(VERSION, LATER) }]);
    });

    test("a request in the first round of a trial: the trial ends without a failure, and the next start answers the request", async () => {
      remote.tag(NEWER);
      updateSkillsByHand();
      addWorkspace();
      succeeds(update());
      computer.setIssues(issue("acme/team-docs", 51, ["factory:ready"]));
      const before = versions();
      const goOn = holdFirstRound();
      const { started, stop } = await start(() => locked() && versions().trial);
      try {
        remote.tag(LATER);
        // `update` refuses it now, but can have written it right before this start took the lock.
        writeFileSync(at("state/agentic-factory/update.json"), JSON.stringify({ version: LATER, at: new Date().toISOString() }));
        goOn();
        assert.equal(await started.ended, null, "no signal has ended it");
      } finally {
        goOn();
        await stop();
      }
      assert.equal(started.child.exitCode, 0, started.output);
      assert.deepEqual([versions(), request(), computer.labels(51)], [{ ...before, commits: commitsOf(VERSION, NEWER) }, LATER, ["factory:ready"]]);
      computer.setIssues();
      await changesTo(LATER);
      assert.deepEqual([request(), versions()], [null, { active: LATER, previous: VERSION, commits: commitsOf(VERSION, LATER) }]);
    });

    test("a factory that a person starts while \"choose\" fetches the requested version: the request stays for it", async () => {
      remote.tag(NEWER);
      addWorkspace();
      succeeds(update());
      rmSync(share("versions", NEWER), { recursive: true });
      const before = versionsText();
      const goOn = await holdChoose(NEWER);
      const release = takeLock(computer.env);
      try {
        assert.equal(await goOn(), VERSION);
        assert.deepEqual([request(), versionsText()], [NEWER, before]);
      } finally {
        release();
      }
    });

    test("during the fetch of a start: neither disturbs the other", async () => {
      remote.tag(NEWER);
      addWorkspace();
      const goOn = await holdChoose(NEWER);
      remote.tag(LATER);
      try {
        assert.equal(succeeds(update()), `factory: ${LATER} follows at the next start\n`);
      } finally {
        assert.equal(await goOn(), NEWER);
      }
      assert.deepEqual([versions().trial.version, versions().skip, versions().last_attempt, request()], [NEWER, undefined, undefined, LATER]);
      assert.deepEqual([folders(), loading()], [[LATER, NEWER, VERSION].sort(), []]);
    });

    test("what cannot be used is refused at once, without a request, and nothing is changed", () => {
      remote.tag(OLDER, edit("core/bin/daemon.ts", "return selfTest();", 'throw new TypeError("no test today");'));
      remote.tag(NEWER, edit("core/bin/shared/contract.ts", `CONTRACT = ${CONTRACT};`, `CONTRACT = ${CONTRACT - 1};`));
      const before = versionsText();
      const no = (done, said) => {
        refused(done, said);
        assert.equal(versionsText(), before);
      };
      no(update(), /^factory: no workspace yet; add one with/);
      addWorkspace();
      no(update(["2.0.0"]), /^factory: update only knows versions from 2\.2\.0 on; use: agentic-factory install 2\.0\.0\n$/);
      no(update(["96.0.0"]), /^factory: 96\.0\.0 is not used: cannot fetch v96\.0\.0 from \S+: .*not found/);
      no(update(["main"]), /factory: not a version: main\n$/);
      no(update([OLDER]), new RegExp(`^factory: ${OLDER} is not used: its self-test fails: TypeError: no test today .*; nothing is changed\n$`));
      assert.deepEqual(folders(), [VERSION], "fetched again the next time");
      no(update(), new RegExp(`^factory: ${NEWER} is not used: it is too old for the skills in ${ws.docs} \\(contract ${CONTRACT}, needs ${CONTRACT - 1}\\); nothing is changed\n$`));
      no(update([], { GIT_ALLOW_PROTOCOL: "none" }), /^factory: the newest version is unknown: fatal: /);

      const text = readFileSync(command(), "utf8");
      writeFileSync(command(), text.replace(" choose)", " other)"));
      no(update([NEWER]), new RegExp(`is of an older version and cannot update; write it again with: agentic-factory install ${VERSION}\n$`));
      writeFileSync(command(), text);

      installSystem(at("bin"), computer.env.HOME); // now it is the real home folder
      no(update([NEWER], { [SESSION_VARIABLE]: randomUUID() }), /^factory: update is not allowed in a session of the factory/);
    });

    test("a request that names a path instead of a version: nothing outside of the versions folder runs", async () => {
      addWorkspace();
      const evil = "../../../../../outside";
      const folder = share("versions", evil);
      const ran = at("outside-ran");
      copyToolkit(folder);
      writeFileSync(join(folder, "package.json"), JSON.stringify({ version: evil }));
      writeFileSync(join(folder, "core/bin/daemon.ts"), `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "");\n`);
      try {
        await oldOneRuns(); // creates the state folder
        writeFileSync(at("state/agentic-factory/update.json"), JSON.stringify({ version: evil, at: new Date().toISOString() }));
        assert.equal(succeeds(factory(["choose"])).trim(), VERSION);
        assert.equal(existsSync(ran), false);
        assert.doesNotMatch(status(), /update to/);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    });

    test("the active version: nothing to do, and an earlier request is canceled; so it is by an installation", () => {
      addWorkspace();
      for (const args of [[], [VERSION]]) assert.equal(succeeds(update(args)), `factory: ${VERSION} is the active version already; nothing to do\n`);
      remote.tag(NEWER);
      succeeds(update());
      assert.equal(succeeds(update([VERSION])), `factory: ${VERSION} is the active version already; the update to ${NEWER} is canceled\n`);
      assert.equal(request(), null);
      succeeds(update());
      assert.equal(request(), NEWER);
      succeeds(factory(["install", VERSION]));
      assert.equal(request(), null);
    });
  });

  describe("the skills of the workspaces", () => {
    const taken = (number, repo = "acme/team-docs") => issue(repo, number, ["factory:ready"]);
    /** What the factory says about the workspaces, for `status`. */
    const problems = () => (roundDone() ? JSON.parse(readFileSync(at("state/agentic-factory/state.json"), "utf8")).workspaces.flatMap(({ findings }) => findings.map(({ what }) => what)) : []);
    const rounds = async (count) => {
      for (let round = 0; round < count; round += 1) {
        const { updated } = JSON.parse(readFileSync(at("state/agentic-factory/state.json"), "utf8"));
        await until(() => JSON.parse(readFileSync(at("state/agentic-factory/state.json"), "utf8")).updated !== updated);
      }
    };

    test("once the trial is passed: one commit with the files of the installer is on origin, and only then the issue that waits starts", async () => {
      remote.tag(NEWER, newSkill);
      addWorkspace();
      computer.setIssues(taken(50));
      writeFileSync(join(ws.docs, "README.md"), "mine, not committed\n");
      const seen = at("seen");
      const { started, stop } = await start(() => computer.labels(50).join() === "factory:review", ROUNDS,
        playTask([{ run: ["sh", "-c", `git -C '${at("remotes/team-docs.git")}' show main:.agentic-toolkit/managed.json | grep toolkit_version > '${seen}'`] }]));
      await stop();
      assert.match(readFileSync(seen, "utf8"), new RegExp(`"${NEWER}"`), started.output);
      // The commits of the task follow after it.
      assert.deepEqual(newOnOrigin().slice(-3), [updateOf(NEWER), ".agentic-toolkit/managed.json", `.claude/${SKILL}`]);
      assert.equal(newOnOrigin().filter((line) => line === updateOf(NEWER)).length, 1);
      assert.equal(git(ws.docs, ["status", "--porcelain"], ws.env), "M README.md");
    });

    test("a skill that a person has changed: status names it, nothing is written there, and another workspace is updated and goes on", async () => {
      const other = setupFactoryWorkspace({ slug, plan: PLAN, owner: "globex", computer: ws.scratch });
      const base = git(other.docs, ["rev-parse", "HEAD"], ws.env);
      git(ws.scratch, ["config", "--global", `url.${join(other.scratch, "remotes")}/.insteadOf`, "https://github.com/globex/"], ws.env);
      try {
        remote.tag(NEWER, newSkill);
        appendFileSync(join(ws.docs, ".claude", SKILL), "ours\n");
        git(ws.docs, ["commit", "-qam", "our skill"], ws.env);
        addWorkspace();
        succeeds(factory(["add", other.docs]));
        const head = git(ws.docs, ["rev-parse", "HEAD"], ws.env);
        // Issue 51 has no task, so the factory that takes it blocks it.
        computer.setIssues(taken(51), taken(51, "globex/team-docs"));
        const { stop } = await start(() => computer.labels(51, "globex/team-docs").join() === "factory:blocked", ROUNDS, playTask());
        try {
          await rounds(2);
          assert.match(status(), new RegExp(`\n${ws.docs}: nothing starts here\n(  .*\n)*  FAIL  the update of the skills to ${NEWER} waits: local changes conflict with the proposed update: .claude/${SKILL}\n        -> .*undo it and commit that\n`));
        } finally {
          await stop();
        }
        assert.deepEqual([computer.labels(51), git(ws.docs, ["rev-parse", "HEAD"], ws.env), git(ws.docs, ["status", "--porcelain"], ws.env)], [["factory:ready"], head, ""]);
        assert.equal(newOnOrigin(join(other.scratch, "remotes/team-docs.git"), base)[0], updateOf(NEWER));
      } finally {
        rmSync(other.scratch, { recursive: true, force: true });
      }
    });

    test("a push that is refused: nothing starts, and after a restart only the push follows", async () => {
      remote.tag(NEWER);
      addWorkspace();
      computer.setIssues(taken(51));
      const hook = at("remotes/team-docs.git/hooks/pre-receive");
      writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      try {
        const { stop } = await start(() => problems().some((what) => what.includes("cannot push main of team-docs")), ROUNDS, playTask());
        await rounds(3);
        await stop();
      } finally {
        rmSync(hook);
      }
      const head = git(ws.docs, ["rev-parse", "HEAD"], ws.env);
      assert.deepEqual([computer.labels(51), newOnOrigin()], [["factory:ready"], []]);
      const { stop } = await start(() => computer.labels(51).join() === "factory:blocked", ROUNDS, playTask());
      await stop();
      assert.deepEqual([git(at("remotes/team-docs.git"), ["rev-parse", "main"], ws.env), newOnOrigin()], [head, [updateOf(NEWER), ".agentic-toolkit/managed.json"]]);
    });

    test("a clone of the toolkit changes no workspace, also when the same version is installed; it says how to do it by hand, the installed one that it does it itself", async () => {
      remote.tag(NEWER);
      succeeds(factory(["install", NEWER]));
      addWorkspace();
      assert.match(factory(["check"]).stdout, new RegExp(`skills ${VERSION} are older than factory ${NEWER}\n +-> the factory updates them itself while it runs and no task works there\n`));
      computer.setIssues(taken(51));
      const program = at("clone-factory");
      writeFileSync(program, `#!/bin/sh\nexec '${process.execPath}' --preload '${FAST_CLOCK}' '${at("toolkit-seed/core/bin/daemon.ts")}' "$@"\n`, { mode: 0o755 });
      const { stop } = await start(roundDone, ROUNDS, program);
      try {
        await rounds(3);
      } finally {
        await stop();
      }
      assert.deepEqual(problems(), [`skills ${VERSION} are older than factory ${NEWER}`]);
      assert.ok(status().includes(`        -> run: bun ${at("toolkit-seed/bin/agentic-toolkit.ts")} ${ws.docs} --non-interactive --authorize --approve-managed --no-sync; then commit and push`), status());
      assert.deepEqual([computer.labels(51), git(ws.docs, ["rev-parse", "HEAD"], ws.env), git(ws.docs, ["status", "--porcelain"], ws.env)], [["factory:ready"], bases.docs, ""]);
    });
  });

  describe("a task that was interrupted", () => {
    const implemented = () => computer.claudeCalls().filter(({ step }) => step === "implement");
    /** The process ends by itself, for the update. */
    async function endsForUpdate(program) {
      const { started, stop } = await start(locked, {}, program);
      try {
        assert.equal(await started.ended, null, "no signal has ended it");
      } finally {
        await stop();
      }
      assert.equal(started.child.exitCode, 0, started.output);
      assert.match(started.output, new RegExp(`factory: ends for the update to ${NEWER}; `));
      return started.output;
    }
    /** SIGTERM while the session of issue 50 works. */
    async function interrupt() {
      addWorkspace();
      computer.setIssues(issue("acme/team-docs", 50, ["factory:ready"]));
      const pid = at("claude.pid");
      rmSync(pid, { force: true });
      computer.play({ implement: [{ line: init }, { pid }, { sleep: 60_000 }] });
      const { stop } = await start(() => existsSync(pid));
      await stop();
      assert.deepEqual([computer.labels(50), implemented().map(({ how }) => how)], [["factory:running"], ["--session-id"]]);
    }
    /** The same session was continued once and has brought the issue to its pull request. */
    function isDone() {
      const [first, second, ...more] = implemented();
      assert.deepEqual([second.how, second.session, more], ["--resume", first.session, []]);
      assert.deepEqual([computer.labels(50), computer.events(50).at(-1).event], [["factory:review"], "handed_over"]);
    }
    const FIRST = "once acme/team-docs#50, which was interrupted, has ended or cannot go on";

    test("the old version brings it to its end in the same session, nothing else starts, and the start after that changes", async () => {
      await interrupt();
      remote.tag(NEWER);
      computer.setIssues(computer.issueAt(50), issue("acme/team-docs", 51, ["factory:ready"]));
      const before = versionsText();
      const output = await endsForUpdate(playTask());
      assert.match(output, new RegExp(`^factory: ${NEWER} follows ${FIRST}; ${VERSION} starts\n`));
      isDone();
      assert.deepEqual([computer.labels(51), versionsText()], [["factory:ready"], before]);
      const { at: _at, ...left } = wholeRequest();
      assert.deepEqual(left, { version: NEWER, automatic: true, tried: true });
      computer.setIssues();
      await changesTo(NEWER);
      assert.deepEqual([request(), versions()], [null, { active: NEWER, previous: VERSION, commits: commitsOf(VERSION, NEWER) }]);
    });

    test("the skills only fit to the new version: it takes over at once and goes on in the same session", async () => {
      await interrupt();
      remote.tag(NEWER, edit("core/bin/shared/contract.ts", ...RAISED));
      updateSkillsByHand();
      const { started, stop } = await start(() => computer.labels(50).join() === "factory:review", {}, playTask());
      try {
        assert.deepEqual([runningVersion(), versions().active, request()], [NEWER, NEWER, null]);
        assert.match(started.output, new RegExp(`^factory: ${NEWER} starts on trial; `));
        isDone();
      } finally {
        await stop();
      }
    });

    test("it cannot go on: the old version ends after one round, and the new one follows, also without a network and after a signal in its trial", async () => {
      await interrupt();
      remote.tag(NEWER);
      computer.setIssues({ ...computer.issueAt(50), assignees: ["bob"] });
      const before = versionsText();
      await endsForUpdate();
      assert.deepEqual([wholeRequest().tried, versionsText(), implemented().length], [true, before, 1]);
      const offline = { GIT_ALLOW_PROTOCOL: "none" };
      const goOn = holdFirstRound();
      const { stop } = await start(() => locked() && versions().trial, offline);
      const stopped = stop();
      try {
        await until(() => !versions().trial);
        const { at: _at, ...left } = wholeRequest();
        assert.deepEqual(left, { version: NEWER, automatic: true, tried: true });
      } finally {
        goOn();
        await stopped;
      }
      const { stop: end } = await start(() => versions().active === NEWER, offline);
      await end();
      assert.deepEqual([request(), computer.labels(50)], [null, ["factory:running"]]);
      const open = JSON.parse(readFileSync(at("state/agentic-factory/open-runs.json"), "utf8"));
      assert.deepEqual(open.map(({ ticket, end: result }) => [ticket.number, result]), [[50, null]], "a later version can go on with it");
    });

    test("a request of a person waits for it too, and stays one of a person", async () => {
      await interrupt();
      remote.tag(NEWER, edit("core/bin/daemon/loop.ts", "const result = await round();", 'throw new TypeError("no round today");'));
      assert.equal(succeeds(factory(["update"])), `factory: ${NEWER} follows ${FIRST}\n`);
      assert.match(status(), new RegExp(`\nupdate to ${NEWER} ${FIRST}\n`));
      const { at: asked } = wholeRequest();
      await endsForUpdate(playTask());
      isDone();
      assert.deepEqual(wholeRequest(), { version: NEWER, at: asked, tried: true });
      assert.match(status(), new RegExp(`\nupdate to ${NEWER} at the next start\n`));
      computer.setIssues();
      assert.equal(factory(["start"]).status, 1);
      await oldOneRuns();
      assert.deepEqual([request(), versions().skip, versions().last_attempt.requested], [null, NEWER, true]);
    });

    test("a change that a start has planned and that fails does not count as a request of a person", async () => {
      await interrupt();
      remote.tag(NEWER, edit("core/bin/daemon/loop.ts", "const result = await round();", 'throw new TypeError("no round today");'));
      computer.setIssues();
      await endsForUpdate();
      assert.equal(factory(["start"]).status, 1);
      await oldOneRuns();
      assert.equal(request(), null);
      assert.deepEqual(versions().last_attempt, { version: NEWER, at: versions().last_attempt.at, problem: "no round today" });
      await oldOneRuns();
    });

    test("the old version is killed when it goes on: the new one follows; after a signal the old one still goes first", async () => {
      await interrupt();
      remote.tag(NEWER);
      const first = new RegExp(`^factory: ${NEWER} follows ${FIRST}; ${VERSION} starts\n`);
      const going = () => locked() && wholeRequest()?.begun;
      const left = () => {
        const { at: _at, ...rest } = wholeRequest();
        return rest;
      };
      /** Start it, and end it with this signal in its first round. */
      async function endWith(signal, goOn) {
        rmSync(at("state/agentic-factory/state.json"), { force: true });
        const { started } = await start(going);
        try {
          assert.match(status(), new RegExp(`\nupdate to ${NEWER} ${FIRST}\n`));
        } finally {
          started.child.kill(signal);
          goOn();
          await started.ended;
        }
        assert.match(started.output, first);
      }
      const goOn = holdFirstRound();
      await endWith("SIGTERM", goOn);
      assert.deepEqual(left(), { version: NEWER, automatic: true });

      rmSync(at("open")); // holds the first round again
      await endWith("SIGKILL", goOn);
      assert.deepEqual(left(), { version: NEWER, automatic: true, begun: true });
      assert.match(status(), new RegExp(`\nupdate to ${NEWER} at the next start\n`));
      computer.setIssues();
      await changesTo(NEWER);
    });

    test("the old version crashes when it goes on: the new one follows all the same", async () => {
      await interrupt();
      remote.tag(NEWER);
      computer.setIssues();
      edit("core/bin/daemon/loop.ts", "const result = await round();", 'throw new TypeError("no round today");')(share("versions", VERSION));
      const crashed = factory(["start"]);
      assert.equal(crashed.status, 1, crashed.stderr);
      assert.deepEqual([request(), wholeRequest().tried, versions().trial], [NEWER, true, undefined]);
      await changesTo(NEWER);
    });
  });
});
