// The installed factory changes to the newest tag by itself: the command as it was installed, real
// processes, and a local bare repository with tags in the place of GitHub. As in
// factory-install.test.mjs, stand-ins of getent, systemctl and loginctl keep this computer out of it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { SESSION_VARIABLE } from "../core/bin/factory/command.ts";
import { setupComputer, setupFactoryWorkspace } from "./fixtures/daemon-workspace.mjs";
import { VERSION, copyToolkit, installSystem, makeToolkitRemote, redirectGithub } from "./fixtures/toolkit-versions.mjs";

const [OLDER, NEWER, LATER] = ["97.9.1", "97.10.0", "97.11.0"];
/** As new Date().toISOString(). */
const TIME = "\\d{4}-\\S+Z";

let ws;
let computer;
let remote;
let clone;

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
const folders = () => readdirSync(share("versions")).sort();
const commitsOf = (...names) => Object.fromEntries(names.map((name) => [name, remote.commits[name]]));
/** state.json is written at the end of every round. */
const roundDone = () => existsSync(at("state/agentic-factory/state.json"));
const locked = () => existsSync(at("state/agentic-factory/lock.json"));
const runningVersion = () => JSON.parse(readFileSync(at("state/agentic-factory/lock.json"), "utf8")).version;

/** Start the installed command and wait until done() holds. stop() ends it. */
async function start(done, more = {}) {
  const env = { ...computer.env };
  Object.assign(computer.env, more);
  try {
    const started = await computer.startDaemon(done, [command()]);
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

const until = async (done) => {
  while (!done()) await new Promise((next) => { setTimeout(next, 50); });
};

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
    ws = setupFactoryWorkspace({ slug: `50-update-${randomUUID().slice(0, 8)}`, plan: "# Plan\n\n## Phase 1: Export\n\nRepositories: product-a\n\n- [ ] Tests pass\n" });
    computer = setupComputer(ws);
    clone = at("clone");
    copyToolkit(clone);
  });
  after(() => rmSync(ws.scratch, { recursive: true, force: true }));
  beforeEach(() => {
    for (const path of [share(), at("state"), at("config"), at("toolkit-seed"), at("toolkit-remote")]) rmSync(path, { recursive: true, force: true });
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
      assert.deepEqual([folders(), existsSync(share("loading"))], [[VERSION], false]);
      assert.match(status(), new RegExp(`\nnewest: ${NEWER}, not used: ${problem.source} \\(tried ${last.at}\\)\n  -> a newer version is tried by itself; try this one again with: agentic-factory update\n`));
    });
  }

  test("a version that fails in its first round: also without a network the old one runs again, and only a newer one is tried after it", async () => {
    remote.tag(NEWER, edit("core/bin/daemon/loop.ts", "    await round();", '    throw new TypeError("no round today");'));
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

    remote.tag(LATER);
    assert.match(status(), new RegExp(`\nnewest: ${LATER}; the next start changes to it\n`));
    await changesTo(LATER);
    assert.deepEqual(versions(), { active: LATER, previous: VERSION, commits: commitsOf(VERSION, LATER) });
  });

  test("a version that is killed in its first round has failed; the reason is in the journal", async () => {
    remote.tag(NEWER);
    addWorkspace();
    const goOn = holdFirstRound();
    const { started } = await start(() => locked() && versions().trial);
    started.child.kill("SIGKILL");
    goOn();
    await started.ended;
    await oldOneRuns();
    assert.equal(versions().skip, NEWER);
    assert.match(status(), new RegExp(`\nnewest: ${NEWER}, not used: it ended before its first round was complete; the reason is in: journalctl --user -u agentic-factory \\(tried`));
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

  test("skills of another contract: the old version stays, and the start after their update changes", async () => {
    remote.tag(NEWER, edit("core/bin/shared/contract.ts", "CONTRACT = 1;", "CONTRACT = 2;"));
    addWorkspace();
    // Nothing runs in a workspace whose folder is gone, so it does not count.
    const registry = at("config/agentic-factory/workspaces.json");
    writeFileSync(registry, JSON.stringify({ schema_version: 1, workspaces: [{ path: at("gone") }, { path: ws.docs }] }));
    await oldOneRuns();
    assert.deepEqual([versions().active, versions().skip], [VERSION, undefined]);
    assert.match(status(), new RegExp(`\nnewest: ${NEWER}, not used: it does not fit to the skills in ${ws.docs} \\(contract 1, needs 2\\) \\(tried ${TIME}\\)\n` +
      `  -> run the installer of agentic-toolkit ${NEWER} there; every start tries again\n`));
    const skills = join(ws.docs, ".agentic-toolkit/bin/shared/contract.ts");
    const text = readFileSync(skills, "utf8");
    try {
      writeFileSync(skills, text.replace("CONTRACT = 1;", "CONTRACT = 2;"));
      await changesTo(NEWER);
      assert.deepEqual(versions(), { active: NEWER, previous: VERSION, commits: commitsOf(VERSION, NEWER) });
    } finally {
      writeFileSync(skills, text);
    }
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
    assert.match(status(), new RegExp(`\nnewest: ${NEWER}, not used since ${OLDER} was installed by hand\n  -> change to it with: agentic-factory update\n`));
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
      assert.deepEqual([versionsText(), folders(), existsSync(share("loading"))], [before, [VERSION], false]);
    };
    nothing(factory(["start"]), /^factory: no workspace yet/);
    addWorkspace();
    installSystem(at("bin"), computer.env.HOME); // now it is the real home folder
    nothing(factory(["start"], { [SESSION_VARIABLE]: randomUUID() }), /^factory: choose is not allowed in a session of the factory.*\nfactory: start is not allowed/);
  });
});
