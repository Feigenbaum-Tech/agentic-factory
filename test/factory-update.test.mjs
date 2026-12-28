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

const [OLDER, NEWER] = ["97.9.1", "97.10.0"];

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
    addWorkspace();
    const before = versionsText();
    assert.match(status(), new RegExp(`^agentic-factory ${OLDER}\nnewest: ${NEWER}; the next start changes to it\nthe factory has not run`));
    assert.equal(versionsText(), before, "status only looks");

    const goOn = holdFirstRound();
    const { started, stop } = await start(() => versions().trial);
    try {
      await until(() => existsSync(at("state/agentic-factory/lock.json")));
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
      await until(() => existsSync(at("state/agentic-factory/lock.json")));
      succeeds(factory(["install", VERSION]));
      assert.equal(versions().trial, undefined);
      goOn();
      await until(roundDone);
      await stop();
      assert.deepEqual(versions(), { active: VERSION, previous: null, commits: commitsOf(VERSION, NEWER) });
    } finally {
      goOn();
      await stop();
    }
  });

  test("the repository cannot be reached, or the newest version cannot be used: the active one starts and versions.json stays as it is", async () => {
    addWorkspace();
    const before = versionsText();
    const offline = { GIT_ALLOW_PROTOCOL: "none" };
    assert.match(succeeds(factory(["status"], offline)), new RegExp(`^agentic-factory ${VERSION}\nnewest: unknown: fatal: .*\n`));
    const broken = (folder) => writeFileSync(join(folder, "core/bin/daemon/loop.ts"), "export const runLoop = ;\n");
    for (const [more, said] of [[offline, /the newest version is unknown: fatal: /], [{}, /v97\.10\.0 cannot be used: it does not start: .*loop\.ts/]]) {
      if (more !== offline) remote.tag(NEWER, broken);
      rmSync(at("state"), { recursive: true, force: true });
      const { started, stop } = await start(roundDone, more);
      try {
        assert.equal(runningVersion(), VERSION);
        assert.match(started.output, said);
        assert.deepEqual([versionsText(), folders()], [before, [VERSION]]);
      } finally {
        await stop();
      }
    }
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
