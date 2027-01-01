// The care of the knowledge: two computers with a clone of the same Documentation Repo each, real Git
// against local bare repositories, and stand-ins for claude, gitleaks and Python. In this process with a
// name and a clock for each computer; what keeps the command from starting, as a process of its own.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { runsOf } from "../core/bin/daemon/home.ts";
import { LIMITS, maintain, maintainText } from "../core/bin/daemon/maintain.ts";
import { MAINTENANCE_PATH } from "../core/bin/daemon/reservation.ts";
import { CONTRACT } from "../core/bin/shared/contract.ts";
import { SESSION_VARIABLE } from "../core/bin/shared/session-variable.ts";
import { SESSIONS_PATH } from "../core/bin/task/session-map.ts";
import { installKnowledgeTools, standIn } from "./fixtures/factory-config.mjs";
import { page } from "./fixtures/knowledge-repo.mjs";
import { init, quotaFar, result } from "./fixtures/session-events.mjs";
import { setupTaskWorkspace } from "./fixtures/task-workspace.mjs";
import { git, pushCommit } from "./fixtures/workspace-repos.mjs";

const fromHere = (path) => fileURLToPath(new URL(path, import.meta.url));
const DAEMON = fromHere("../core/bin/daemon.ts");
const FAKE = fromHere("fixtures/fake-claude.mjs");
const START = new Date("2026-12-07T08:00:00Z");
const later = (hours) => new Date(START.getTime() + hours * 3_600_000);
const EXPORT = "knowledge/notes/export.md";
const LOG = (...entries) => `# Log\n\n## 2026-12-07\n\n${entries.map((entry) => `- ${entry}\n`).join("")}\n## 2026-12-01\n\n- First entry.\n`;
const needsProc = { skip: !existsSync("/proc/self/environ") };
const saved = { ...process.env };

let ws;
let bin;
/** The two computers, each with a clone, a name and a state folder of its own. */
let one;
let two;
let bases;

const at = (...path) => join(ws.scratch, ...path);
const remote = (name = "team-docs") => at("remotes", `${name}.git`);
const onOrigin = (...args) => git(remote(), args, ws.env);
const since = () => onOrigin("log", "--reverse", "--format=%s", `${bases.docs}..main`).split("\n").filter(Boolean);
const filesSince = () => onOrigin("diff", "--name-only", bases.docs, "main").split("\n").filter(Boolean);
const outcome = () => JSON.parse(onOrigin("show", `main:${MAINTENANCE_PATH}`));
const RESERVED = (host) => `knowledge: Test on ${host} takes care of it`;

/** Shell lines in the worktree of the session. */
const does = (...lines) => ({ run: ["sh", "-ec", lines.join("\n")] });
const writes = (path, text) => does(`cat > '${path}' <<'END'\n${text}END`);
const answer = (more = {}) => ({ line: result({ structured_output: { result: "passed", reason: null, summary: "", open: [], ...more } }) });
const waitsFor = (name) => does(`touch '${at(`${name}.waits`)}'`, `while [ ! -e '${at(name)}' ]; do sleep 0.02; done`);
async function until(done) {
  while (!done()) await new Promise((next) => { setTimeout(next, 20); });
}
const git2 = "git -c user.name=Session -c user.email=session@example.invalid";

function computer(name, workspace) {
  const claude = join(bin, `claude-${name}`);
  const steps = at(`steps-${name}.json`);
  const calls = at(`calls-${name}`);
  standIn(bin, `claude-${name}`, `'${process.execPath}' -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }) + "\\n")' '${calls}' -- "$@"
exec '${process.execPath}' '${FAKE}' "$(cat '${steps}')" "$@"`);
  return {
    name, claude, workspace,
    docs: join(workspace, "repos", "team-docs"),
    env: { ...process.env, XDG_STATE_HOME: at("state", name) },
    play: (...list) => writeFileSync(steps, JSON.stringify({ maintain: [{ line: init }, ...list] })),
    calls: () => (existsSync(calls) ? readFileSync(calls, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line)) : []),
    output: "",
    /** Take care of the knowledge from this computer; what it has printed is in output. */
    maintain({ now = START, stop, weekly, ...options } = {}) {
      this.output = "";
      return maintain(this.docs, this.env, { out: (text) => { this.output += text; }, now: () => now, host: name, weekly, session: { claude, stop } }, options);
    },
  };
}

/** The person who works in the first clone at the same time. */
function state({ docs }) {
  return [git(docs, ["rev-parse", "HEAD"], ws.env), git(docs, ["branch", "--show-current"], ws.env), git(docs, ["status", "--porcelain"], ws.env), git(docs, ["branch", "--list"], ws.env)];
}

/** Somebody else pushes these files to the default branch while the session works. */
const pushElsewhere = (files) => does(
  `rm -rf '${at("elsewhere")}'`, `git clone -q '${remote()}' '${at("elsewhere")}'`, `cd '${at("elsewhere")}'`,
  ...Object.entries(files).map(([path, text]) => (text === null ? `git rm -q '${path}'` : `cat > '${path}' <<'END'\n${text}END`)),
  "git add -A", `${git2} commit -qm elsewhere`, "git push -q origin main",
);

/** Nothing but the failure has reached origin. */
function assertFailed(done, reason, commits = [RESERVED("one"), "knowledge: the care has failed"]) {
  assert.equal(done.outcome, "failed", JSON.stringify(done));
  assert.match(done.summary, reason);
  assert.deepEqual(since(), commits);
  const { result: value, summary, open, finished } = outcome();
  assert.deepEqual([value, summary, open, finished], ["failed", done.summary, [], START.toISOString()]);
}

before(() => {
  ws = setupTaskWorkspace({
    slug: "60-export", user: "Test User",
    files: {
      ".claude/factory.settings.json": JSON.stringify({ permissions: { deny: ["Bash(gh *)"] } }),
      [EXPORT]: page("Export"), "knowledge/notes/import.md": page("Import"), "projects/shop.md": page("Shop"), "log.md": LOG("Begin."),
      ...Object.fromEntries(Array.from({ length: LIMITS.pages + 1 }, (_, index) => [`knowledge/platform/p${index}.md`, page(`P${index}`)])),
    },
  });
  bin = at("bin");
  mkdirSync(bin);
  Object.assign(process.env, ws.env, { PATH: [bin, "/usr/bin", "/bin"].join(delimiter) });
  // The tests can run in a session of the factory.
  delete process.env[SESSION_VARIABLE];
  one = computer("one", ws.workspace);
  // The second computer has cloned only one of the code repositories.
  const other = at("other");
  mkdirSync(join(other, "repos"), { recursive: true });
  for (const name of ["team-docs", "product-a"]) git(ws.scratch, ["clone", "-q", `https://github.com/acme/${name}.git`, join(other, "repos", name)], ws.env);
  writeFileSync(join(other, "repos/team-docs/.agentic-factory/local.json"), JSON.stringify({ worktree_location: "workspace", worktree_base: null, workspace_root: other }));
  two = computer("two", other);
  bases = { docs: onOrigin("rev-parse", "main") };
});

after(() => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  rmSync(ws.scratch, { recursive: true, force: true });
});

beforeEach(() => {
  onOrigin("update-ref", "refs/heads/main", bases.docs);
  installKnowledgeTools(bin);
  for (const { docs, play } of [one, two]) {
    git(docs, ["fetch", "-q", "origin"], ws.env);
    git(docs, ["reset", "-q", "--hard", bases.docs], ws.env);
    play(answer());
  }
  for (const name of readdirSync(ws.scratch)) if (/^(calls-|go|state|pushes)/.test(name)) rmSync(at(name), { recursive: true });
});

// After every test, so after every outcome.
afterEach(() => {
  rmSync(join(bin, "git"), { force: true });
  for (const { workspace } of [one, two]) {
    for (const folder of ["worktrees/.knowledge", "worktrees/.read/.knowledge"]) assert.equal(existsSync(join(workspace, folder)), false, folder);
    for (const name of readdirSync(join(workspace, "repos"))) {
      assert.doesNotMatch(git(join(workspace, "repos", name), ["worktree", "list", "--porcelain"], ws.env), /\.knowledge|\.read/);
    }
  }
});

describe("a run that comes to its end", () => {
  test("one commit reserves, one has the pages with the result; the checkout of the person stays as it is", async () => {
    pushCommit({ seed: at("seeds", "product-a") }, "port.txt", "8080\n", ws.env);
    writeFileSync(join(one.docs, EXPORT), "open change of a person\n");
    const untouched = state(one);
    const links = join(one.docs, SESSIONS_PATH);
    const linked = existsSync(links) && readFileSync(links, "utf8");
    one.play(
      does(`cat '${ws.workspace}/worktrees/.read/.knowledge/product-a/port.txt' >> ${EXPORT}`, `cp ${EXPORT} knowledge/notes/new.md`),
      writes("log.md", LOG("Corrected.", "Begin.")), answer({ summary: "Corrected the port." }),
    );
    const done = await one.maintain();
    assert.deepEqual(done, { outcome: "changed", summary: "Corrected the port.", open: [] });
    assert.equal(maintainText(done), "factory maintain: changed\n  Corrected the port.\n");
    assert.deepEqual(since(), [RESERVED("one"), "knowledge: taken care of, changed"]);
    assert.deepEqual(onOrigin("show", "--format=", "--name-only", "main~1").split("\n"), [MAINTENANCE_PATH]);
    assert.deepEqual(JSON.parse(onOrigin("show", `main~1:${MAINTENANCE_PATH}`)), {
      schema_version: 1, by: "Test", host: "one", started: START.toISOString(), finished: null, result: null, summary: null, open: [],
    });
    assert.deepEqual(onOrigin("show", "--format=", "--name-only", "main").split("\n"), [MAINTENANCE_PATH, EXPORT, "knowledge/notes/new.md", "log.md"]);
    assert.deepEqual(outcome(), {
      schema_version: 1, by: "Test", host: "one", started: START.toISOString(), finished: START.toISOString(), result: "changed", summary: "Corrected the port.", open: [],
    });
    assert.match(onOrigin("show", `main:${EXPORT}`), /8080/, "the session reads the code as origin has it");
    assert.deepEqual(state(one), untouched);
    assert.equal(readFileSync(join(one.docs, EXPORT), "utf8"), "open change of a person\n");
    assert.equal(existsSync(links) && readFileSync(links, "utf8"), linked, "the session belongs to no task");
  });

  test("the session starts in the worktree with the deny list of the checkout and reads the code beside it", async () => {
    await one.maintain();
    const [{ cwd, args }, ...more] = one.calls();
    const code = join(ws.workspace, "worktrees/.read/.knowledge");
    const after = (name) => args[args.indexOf(name) + 1];
    assert.deepEqual([cwd, more], [join(ws.workspace, "worktrees/.knowledge"), []]);
    assert.deepEqual([after("-p"), after("--add-dir"), after("--name"), after("--settings")],
      [`/maintain-knowledge code in ${code}, unattended run`, code, ".knowledge: maintain", join(one.docs, ".claude/factory.settings.json")]);
  });

  test("clean without a change, questions with something open; a repository without a clone is only named", async () => {
    assert.deepEqual(await one.maintain(), { outcome: "clean", summary: "", open: [] });
    assert.deepEqual([filesSince(), outcome().result], [[MAINTENANCE_PATH], "clean"]);
    two.play(does(`echo more >> ${EXPORT}`), answer({ summary: "Looked.", open: ["Which one holds?"] }));
    const done = await two.maintain({ now: later(1) });
    assert.deepEqual(done, { outcome: "questions", summary: "Looked. Checked without the code of service-b.", open: ["Which one holds?"] });
    assert.match(maintainText(done), /^ {2}open: Which one holds\?$/m);
    assert.deepEqual([outcome().result, outcome().open, filesSince()], ["questions", ["Which one holds?"], [MAINTENANCE_PATH, EXPORT]]);
    assert.match(two.output, /without the code of service-b: service-b is not cloned/);
    assert.match(two.calls()[0].args.join(" "), /, without service-b, unattended run/);
  });

  test("a repository that is cloned but cannot be fetched is only named", async () => {
    renameSync(remote("product-a"), at("product-a-away"));
    let done;
    try {
      done = await one.maintain();
    } finally {
      renameSync(at("product-a-away"), remote("product-a"));
    }
    assert.deepEqual(done, { outcome: "clean", summary: "Checked without the code of product-a.", open: [] });
    assert.match(one.output, /without the code of product-a: cannot fetch main of product-a: /);
    assert.match(one.calls()[0].args.join(" "), /, without product-a, unattended run/);
  });

  test("the account of the repository in workspace.json reserves and pushes", async () => {
    const path = join(one.docs, ".agentic-factory/workspace.json");
    const list = JSON.parse(readFileSync(path, "utf8"));
    list.repositories.find(({ role }) => role === "documentation").account = "alice";
    writeFileSync(path, JSON.stringify(list));
    standIn(bin, "gh", 'echo "token-of-$4"');
    standIn(bin, "git", `PATH="\${PATH#*:}"; export PATH; case " $* " in *" push "*) echo "$GH_TOKEN" >> '${at("pushes")}';; esac; exec git "$@"`);
    assert.equal((await one.maintain()).outcome, "clean");
    rmSync(join(bin, "gh"));
    assert.deepEqual([outcome().by, readFileSync(at("pushes"), "utf8")], ["alice", "token-of-alice\ntoken-of-alice\n"]);
  });
});

describe("one computer at a time", () => {
  test("two clones begin together: one session runs, the other computer names who has reserved", async () => {
    // Both have seen origin without a reservation before the first push gets through.
    mkdirSync(at("pushes"));
    standIn(bin, "git", `PATH="\${PATH#*:}"; export PATH
case " $* " in *" push "*) touch '${at("pushes")}'/$$; while [ "$(ls '${at("pushes")}' | wc -l)" -lt 2 ]; do sleep 0.02; done;; esac; exec git "$@"`);
    const ends = await Promise.all([one.maintain(), two.maintain()]);
    const winner = ends[0].outcome === "clean" ? one : two;
    const loser = winner === one ? two : one;
    assert.deepEqual(ends[loser === one ? 0 : 1], { outcome: "held", reason: `Test on ${winner.name} takes care of the knowledge since ${START.toISOString()}` });
    assert.deepEqual([ends[winner === one ? 0 : 1].outcome, winner.calls().length, loser.calls().length], ["clean", 1, 0]);
    assert.deepEqual(since(), [RESERVED(winner.name), "knowledge: taken care of, clean"]);
  });

  test("after 24 hours without a result another computer takes over; the old one throws its changes away", async () => {
    one.play(waitsFor("go"), does("echo old >> knowledge/notes/import.md"), answer({ summary: "Too late." }));
    const old = one.maintain();
    await until(() => existsSync(at("go.waits")));
    try {
      assert.equal((await two.maintain({ now: later(23.9) })).outcome, "held");
      assert.equal(two.calls().length, 0);
      two.play(does(`echo new >> ${EXPORT}`), answer({ summary: "Done." }));
      assert.equal((await two.maintain({ now: later(24) })).outcome, "changed");
    } finally {
      writeFileSync(at("go"), "");
    }
    assert.deepEqual(await old, { outcome: "lost", reason: `the reservation of ${START.toISOString()} is no longer on origin; the changes are thrown away` });
    assert.deepEqual(since(), [RESERVED("one"), RESERVED("two"), "knowledge: taken care of, changed"]);
    assert.deepEqual([outcome().host, outcome().summary, filesSince()], ["two", "Done. Checked without the code of service-b.", [MAINTENANCE_PATH, EXPORT]]);
  });

  test("an empty quota and a stop leave the reservation open: the same computer goes on with it, another one does not", async () => {
    one.play(does(`echo half >> ${EXPORT}`), ...quotaFar.slice(1).map((line) => ({ line })));
    const quota = await one.maintain();
    assert.deepEqual([quota.outcome, quota.resetsAt instanceof Date], ["quota", true]);
    assert.match(maintainText(quota), /the reservation stays/);
    assert.equal((await two.maintain({ now: later(1) })).outcome, "held");
    one.play(waitsFor("go2"));
    const stop = new AbortController();
    const stopped = one.maintain({ now: later(2), stop: stop.signal });
    await until(() => existsSync(at("go2.waits")));
    stop.abort("a person");
    assert.deepEqual(await stopped, { outcome: "stopped", reason: "stopped by a person" });
    assert.deepEqual([since(), filesSince(), outcome().finished], [[RESERVED("one")], [MAINTENANCE_PATH], null]);
    one.play(answer());
    assert.equal((await one.maintain({ now: later(3) })).outcome, "clean");
    assert.deepEqual([since(), outcome().started], [[RESERVED("one"), "knowledge: taken care of, clean"], START.toISOString()]);
  });

  test("the weekly care of another computer that has ended meanwhile counts; a person can begin one at any time", async () => {
    assert.equal((await one.maintain()).outcome, "clean");
    assert.deepEqual(await two.maintain({ now: later(1), weekly: true }), { outcome: "held", reason: `Test on one has taken care of the knowledge at ${START.toISOString()}` });
    assert.deepEqual([two.calls().length, since().length], [0, 2]);
    assert.equal((await two.maintain({ now: later(1) })).outcome, "clean");
  });

  test("on the same computer a second run is refused at once, also from another checkout", async () => {
    one.play(waitsFor("go3"), answer());
    const first = one.maintain();
    await until(() => existsSync(at("go3.waits")));
    try {
      await assert.rejects(maintain(two.docs, one.env, { out: () => {}, host: "one", session: { claude: two.claude } }), {
        message: `the care of this knowledge already runs on this computer (PID ${process.pid})`,
      });
      assert.ok(existsSync(join(ws.workspace, "worktrees/.knowledge")), "the first one keeps its worktree");
    } finally {
      writeFileSync(at("go3"), "");
    }
    assert.equal((await first).outcome, "clean");
  });

  test("a signal to the command ends the session, removes the folders and leaves the reservation", needsProc, async () => {
    const pid = at("go5.pid");
    cpSync(one.claude, join(bin, "claude"));
    one.play(does(`echo half >> ${EXPORT}`), { pid }, { sleep: 60_000 });
    const child = spawn(process.execPath, [DAEMON, "maintain"], { cwd: one.docs, env: one.env, stdio: "ignore" });
    const ended = new Promise((done) => { child.once("close", (_, signal) => done(signal)); });
    await until(() => existsSync(pid) && readFileSync(pid, "utf8"));
    child.kill("SIGTERM");
    assert.equal(await ended, "SIGTERM");
    assert.throws(() => process.kill(Number(readFileSync(pid, "utf8")), 0), { code: "ESRCH" });
    assert.deepEqual([since().length, filesSince(), outcome().finished], [1, [MAINTENANCE_PATH], null]);
  });

  test("after a kill the next run ends the session that is left before it begins", needsProc, async () => {
    const pid = at("go4.pid");
    // The command finds this one on the PATH.
    cpSync(one.claude, join(bin, "claude"));
    one.play({ pid }, { sleep: 60_000 });
    const child = spawn(process.execPath, [DAEMON, "maintain"], { cwd: one.docs, env: one.env, stdio: "ignore" });
    const ended = new Promise((done) => { child.once("close", done); });
    await until(() => existsSync(pid) && readFileSync(pid, "utf8"));
    child.kill("SIGKILL");
    await ended;
    const left = Number(readFileSync(pid, "utf8"));
    process.kill(left, 0);
    one.play(answer());
    assert.equal((await one.maintain({ now: new Date(Date.now() + 25 * 3_600_000) })).outcome, "clean");
    assert.throws(() => process.kill(left, 0), { code: "ESRCH" });
  });
});

describe("what must not reach origin", () => {
  const commits = `${git2} add -A; ${git2} commit -qm 'by the session'`;
  const eleven = "for page in knowledge/platform/p*.md; do echo more >> $page; done";
  for (const [name, lines, reason] of [
    ["AGENTS.md", [`echo x >> ${EXPORT}`, "echo x >> AGENTS.md"], /^paths: AGENTS\.md: only knowledge\/ and log\.md can be changed$/],
    ["a page in projects/", ["echo x >> projects/shop.md"], /^paths: projects\/shop\.md: /],
    ["the result itself", [`echo '{}' > ${MAINTENANCE_PATH}`], /^paths: \.agentic-factory\/knowledge-maintenance\.json: /],
    ["eleven pages", [eleven], /^limits: 11 pages have changed; 10 are allowed$/],
    ["a deleted page", [`rm ${EXPORT}`], /^limits: knowledge\/notes\/export\.md: is deleted/],
    ["a dead link", [`echo '[gone](gone.md)' >> ${EXPORT}`], /^links: knowledge\/notes\/export\.md: line \d+: gone\.md is not in the repository/],
    ["AGENTS.md, committed by the session", ["echo x >> AGENTS.md", commits], /^paths: AGENTS\.md: /],
    ["a page in projects/, committed on a branch of its own", ["git switch -qc session-branch", "echo x >> projects/shop.md", commits], /^paths: projects\/shop\.md: /],
    ["eleven pages in two commits", [eleven.replace("p*", "p?"), commits, "echo more >> knowledge/platform/p10.md", commits], /^limits: 11 pages/],
    ["a deleted page, committed by the session", [`git rm -q ${EXPORT}`, commits], /^limits: knowledge\/notes\/export\.md: is deleted/],
    ["changes without a worktree", [`echo x >> ${EXPORT}`, "rm .git"], /\.knowledge is no longer a worktree of team-docs$/],
  ]) {
    test(name, async () => {
      const untouched = state(one).slice(0, 3);
      one.play(does(...lines), answer({ summary: "All fine." }));
      assertFailed(await one.maintain(), reason);
      assert.deepEqual(filesSince(), [MAINTENANCE_PATH]);
      assert.deepEqual(state(one).slice(0, 3), untouched);
      if (name.includes("branch")) git(one.docs, ["branch", "-D", "session-branch"], ws.env);
    });
  }

  test("an allowed change that the session has committed itself is one commit with the result", async () => {
    one.play(does(`echo x >> ${EXPORT}`, commits, "echo y >> knowledge/notes/import.md"), answer({ summary: "Two." }));
    assert.equal((await one.maintain()).outcome, "changed");
    assert.deepEqual([since(), filesSince()], [[RESERVED("one"), "knowledge: taken care of, changed"], [MAINTENANCE_PATH, EXPORT, "knowledge/notes/import.md"]]);
  });

  test("the pages of a session that has failed, ran out of time or gave no answer", async () => {
    const half = does(`echo half >> ${EXPORT}`);
    one.play(half, answer({ result: "blocked", reason: "The bundle has no rules." }));
    assertFailed(await one.maintain(), /^The bundle has no rules\.$/);
    assert.deepEqual(filesSince(), [MAINTENANCE_PATH]);
    onOrigin("update-ref", "refs/heads/main", bases.docs);
    one.play(half, { line: result({ structured_output: { result: "passed", reason: null, summary: "", open: "none" } }) });
    assertFailed(await one.maintain(), /^claude gave no answer in the requested format$/);
    onOrigin("update-ref", "refs/heads/main", bases.docs);
    one.play(half, { sleep: 60_000 });
    assertFailed(await one.maintain({ idleMinutes: 0.01 }), /^idle limit: /);
    assert.deepEqual(filesSince(), [MAINTENANCE_PATH]);
  });

  test("a secret in the answer of the session", async () => {
    standIn(bin, "gitleaks", `if grep -q LEAKED; then echo '[{"StartLine":1,"RuleID":"token"}]'; exit 9; fi`);
    one.play(does(`echo x >> ${EXPORT}`), answer({ summary: "Found LEAKED." }));
    assertFailed(await one.maintain(), /^the answer of the session holds what looks like a secret/);
    assert.deepEqual(filesSince(), [MAINTENANCE_PATH]);
    onOrigin("update-ref", "refs/heads/main", bases.docs);
    one.play(answer({ result: "failed", reason: "LEAKED does not work" }));
    assertFailed(await one.maintain(), /^the answer of the session holds what looks like a secret/);
  });
});

describe("somebody else pushes during the session", () => {
  test("the pages go on top of that, and both entries of log.md stay", async () => {
    one.play(does(`echo ours >> ${EXPORT}`), writes("log.md", LOG("Ours.", "Begin.")), pushElsewhere({ "README.md": "theirs\n", "log.md": LOG("Theirs.", "Begin.") }), answer());
    assert.equal((await one.maintain()).outcome, "changed");
    assert.deepEqual(since(), [RESERVED("one"), "elsewhere", "knowledge: taken care of, changed"]);
    assert.equal(onOrigin("show", "main:README.md"), "theirs");
    const log = onOrigin("show", "main:log.md");
    for (const text of ["- Ours.", "- Theirs.", "- Begin."]) assert.equal(log.split("\n").filter((line) => line === text).length, 1, log);
  });

  test("the check runs again on the new state: a link whose target is gone now fails", async () => {
    one.play(does(`echo '[import](import.md)' >> ${EXPORT}`), pushElsewhere({ "knowledge/notes/import.md": null }), answer());
    assertFailed(await one.maintain(), /^links: .*import\.md is not in the repository/, [RESERVED("one"), "elsewhere", "knowledge: the care has failed"]);
    assert.doesNotMatch(onOrigin("show", `main:${EXPORT}`), /import/);
  });

  test("the same line changed on both sides fails, and theirs stays", async () => {
    one.play(does(`echo ours >> ${EXPORT}`), pushElsewhere({ [EXPORT]: `${page("Export")}theirs\n` }), answer());
    assertFailed(await one.maintain(), /^somebody else has changed the same lines meanwhile$/, [RESERVED("one"), "elsewhere", "knowledge: the care has failed"]);
    assert.match(onOrigin("show", `main:${EXPORT}`), /theirs/);
  });
});

describe("what keeps the command from starting", () => {
  const command = (args = [], { cwd = one.docs, env = {} } = {}) => spawnSync(process.execPath, [DAEMON, "maintain", ...args], { cwd, encoding: "utf8", env: { ...one.env, ...env } });
  function refused(done, reason) {
    assert.deepEqual([done.status, done.stdout], [2, ""], done.stderr);
    assert.match(done.stderr, reason);
    assert.deepEqual([one.calls(), since()], [[], []], "no session and no reservation");
  }
  /** The skills of the checkout, or of origin too, have this contract. */
  function contract(value, { pushed }) {
    const path = join(one.docs, ".agentic-factory/bin/shared/contract.ts");
    writeFileSync(path, readFileSync(path, "utf8").replace(/CONTRACT = \d+;/, `CONTRACT = ${value};`));
    if (!pushed) return;
    git(one.docs, ["commit", "-qam", "skills"], ws.env);
    git(one.docs, ["push", "-q", "origin", "main"], ws.env);
    git(one.docs, ["reset", "-q", "--hard", bases.docs], ws.env);
  }
  beforeEach(() => { cpSync(one.claude, join(bin, "claude")); });

  test("without a reason against it the command works, exit 0; with a failure exit 1", () => {
    const done = command();
    assert.deepEqual([done.status, done.stdout.split("\n").slice(-2)], [0, ["factory maintain: clean", ""]], done.stderr);
    one.play(answer({ result: "failed", reason: "no" }));
    const failed = command([], { cwd: join(one.docs, "knowledge") });
    assert.deepEqual([failed.status, failed.stdout.endsWith("factory maintain: failed\n  no\n")], [1, true], failed.stdout);
    assert.ok(readdirSync(runsOf(one.env, one.docs)).every((name) => name.startsWith(".knowledge-")));
  });

  test("a session of the factory", () => {
    // With the home folder of the user: the stand-in for getent names this one.
    standIn(bin, "getent", 'echo "me:x:1:1::$HOME:/bin/sh"');
    const done = command([], { env: { [SESSION_VARIABLE]: "key" } });
    rmSync(join(bin, "getent"));
    refused(done, /^factory: maintain is not allowed in a session of the factory/);
  });

  test("skills with another contract, in the checkout or only on origin", () => {
    contract(CONTRACT - 1, { pushed: false });
    refused(command(), /^factory: .*\(contract \d+\), skills .* do not fit together; run: bun /);
    git(one.docs, ["reset", "-q", "--hard", bases.docs], ws.env);
    contract(CONTRACT + 1, { pushed: true });
    const done = command();
    assert.deepEqual([done.status, one.calls(), since()], [2, [], ["skills"]]);
    assert.match(done.stderr, /^factory: the skills on origin and this factory do not fit together/);
  });

  test("a missing program, another repository, no page, more arguments, and a branch that takes no push", () => {
    standIn(bin, "gitleaks", "exit 127");
    refused(command(), /^factory: gitleaks is missing; install gitleaks/);
    installKnowledgeTools(bin);
    refused(command([], { cwd: join(ws.workspace, "repos/product-a") }), /^factory: /);
    refused(command(["now"]), /^usage: agentic-factory /);
    mkdirSync(join(remote(), "hooks"), { recursive: true });
    standIn(join(remote(), "hooks"), "pre-receive", "echo 'main is closed' >&2; exit 1");
    const closed = command();
    rmSync(join(remote(), "hooks/pre-receive"));
    refused(closed, /^factory: cannot push main of team-docs: .*main is closed/);
    git(one.docs, ["rm", "-rq", "knowledge"], ws.env);
    git(one.docs, ["commit", "-qm", "empty"], ws.env);
    git(one.docs, ["push", "-q", "origin", "main"], ws.env);
    const empty = command();
    assert.deepEqual([empty.status, one.calls()], [2, []]);
    assert.match(empty.stderr, /^factory: team-docs has no page below knowledge\/ on origin/);
  });
});
