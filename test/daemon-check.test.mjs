// What daemon.ts check and status say, point by point, with stand-ins for claude and gh. The
// check only reads: every case also looks at the calls of gh and at the repository.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { stateText } from "../core/bin/daemon/state-file.ts";
import { CONTRACT } from "../core/bin/shared/contract.ts";
import { installPrograms, standIn, writeFactorySettings } from "./fixtures/factory-config.mjs";
import { changeGh, installFakeGh, readGh } from "./fixtures/fake-gh.mjs";
import { setupTaskWorkspace } from "./fixtures/task-workspace.mjs";
import { git } from "./fixtures/workspace-repos.mjs";

const DAEMON = fileURLToPath(new URL("../core/bin/daemon.ts", import.meta.url));
const PACKAGE = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const inDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString();

let ws;
let bin;
let env;
let base;
const ghState = () => join(ws.scratch, "gh.json");
const daemon = (...args) => spawnSync(process.execPath, [DAEMON, ...args], { cwd: ws.scratch, encoding: "utf8", env });
const login = (value) => writeFileSync(join(ws.scratch, "login.json"), JSON.stringify(value));
/** Change a JSON file of the Documentation Repo. */
function change(path, edit) {
  const value = JSON.parse(readFileSync(join(ws.docs, path), "utf8"));
  edit(value);
  writeFileSync(join(ws.docs, path), JSON.stringify(value));
}
const git2 = (...args) => git(ws.docs, args, ws.env);

/** Run check: exactly these points fail, and nothing has changed anywhere. */
function check(...problems) {
  const place = () => [git2("status", "--porcelain"), git2("rev-parse", "HEAD"), git2("for-each-ref"), git2("branch", "--show-current")];
  const was = place();
  const done = daemon("check");
  assert.deepEqual(place(), was);
  const reads = ({ args }) => (args[0] === "api" ? args[1] === "graphql" || !args.includes("--method") : ["--version", "auth token"].includes(args.slice(0, 2).join(" ")));
  assert.deepEqual(readGh(ghState()).calls.filter((call) => !reads(call)), []);
  const failed = done.stdout.split("\n").filter((line) => line.startsWith("  FAIL"));
  assert.equal(failed.length, problems.length, done.stdout + done.stderr);
  problems.forEach((problem, index) => assert.match(failed[index], problem));
  assert.equal(done.status, problems.length ? 1 : 0, done.stdout);
  return done.stdout;
}

before(() => {
  ws = setupTaskWorkspace({ slug: "1-export", user: "Test User", files: {} });
  writeFactorySettings(ws.docs, join(ws.scratch, "config"), join(ws.scratch, "state"));
  git2("add", "-A");
  git2("commit", "-q", "-m", "factory");
  base = git2("rev-parse", "HEAD");
  bin = join(ws.scratch, "bin");
  env = { ...ws.env, PATH: [bin, "/usr/bin", "/bin"].join(delimiter), XDG_STATE_HOME: join(ws.scratch, "state"), XDG_CONFIG_HOME: join(ws.scratch, "config") };
  assert.equal(daemon("add", ws.docs).status, 0);
});
after(() => rmSync(ws.scratch, { recursive: true, force: true }));
beforeEach(() => {
  git2("checkout", "-q", "main");
  git2("reset", "-q", "--hard", base);
  git2("clean", "-qfd");
  rmSync(bin, { recursive: true, force: true });
  mkdirSync(bin);
  installPrograms(bin, { login: join(ws.scratch, "login.json") });
  installFakeGh(bin, { state: ghState(), remotes: join(ws.scratch, "remotes"), accounts: ["alice"] });
  login({ loggedIn: true, loginExpiresAt: inDays(30) });
});

describe("check", { skip: process.platform === "win32" }, () => {
  test("everything is in order", () => {
    const said = check();
    for (const point of [
      ".agentic-factory/config.json", "team-docs is on main", `factory .* \\(contract ${CONTRACT}\\), skills .* \\(contract ${CONTRACT}\\)`, "deny list .claude/factory.settings.json",
      "git 2\\.", "gh 2.87.0", "bun 1\\.", "claude 2.1.358", `the login of Claude ends on ${inDays(30).slice(0, 10)}`,
      "jq 1\\.", "alice may write to the ticket tool", "label factory:ready", "label factory:blocked", "label step:plan", "label factory:knowledge", "status closed",
    ]) assert.match(said, new RegExp(`^ {2}ok {4}${point}`, "m"));
    assert.doesNotMatch(said, /->/);
  });

  test("a missing label is named", () => {
    changeGh(ghState(), (value) => { value.labels = value.labels.filter((name) => name !== "factory:review"); });
    assert.match(check(/label factory:review is missing in the ticket tool/), /-> create it, or let \/setup do it$/m);
  });

  test("no token, one of another account, one that may not write, and GitHub does not answer", () => {
    changeGh(ghState(), (value) => { value.accounts = []; });
    check(/no GitHub token for the account alice; log in with: gh auth login/);
    changeGh(ghState(), (value) => Object.assign(value, { accounts: ["alice"], logins: { "token-of-alice": "bob" } }));
    check(/the ticket tool is logged in as bob, not as alice/);
    changeGh(ghState(), (value) => Object.assign(value, { logins: {}, permissions: { alice: "read" } }));
    check(/alice may not write to the ticket tool/);
    changeGh(ghState(), (value) => { value.fail["api POST graphql"] = "HTTP 502"; });
    check(/me: HTTP 502/);
  });

  test("jq: missing, too old, and a version of two numbers is enough", () => {
    const env2 = { ...env, PATH: join(ws.scratch, "few") };
    rmSync(env2.PATH, { recursive: true, force: true });
    mkdirSync(env2.PATH);
    for (const name of ["sh", "cat", "git", "which"]) symlinkSync(`/usr/bin/${name}`, join(env2.PATH, name));
    for (const name of ["bun", "claude", "gh"]) symlinkSync(join(bin, name), join(env2.PATH, name));
    const said = () => spawnSync(process.execPath, [DAEMON, "check"], { cwd: ws.scratch, encoding: "utf8", env: env2 });
    const none = said();
    assert.equal(none.status, 1);
    assert.match(none.stdout, /^ {2}FAIL {2}cannot run jq: .*\n {8}-> install jq 1\.6\.0 or newer/m);
    writeFileSync(join(env2.PATH, "jq"), "#!/bin/sh\n[ \"$1\" = --version ] && echo jq-1.5 || exec /usr/bin/jq \"$@\"\n", { mode: 0o755 });
    assert.match(said().stdout, /^ {2}FAIL {2}jq 1\.5 is too old$/m);
    writeFileSync(join(env2.PATH, "jq"), "#!/bin/sh\n[ \"$1\" = --version ] && echo jq-1.6 || exec /usr/bin/jq \"$@\"\n", { mode: 0o755 });
    assert.match(said().stdout, /^ {2}ok {4}jq 1\.6$/m);
  });

  test("a program that only the ticket calls need is missing", () => {
    change(".agentic-factory/config.json", ({ factory }) => { factory.tracker.calls.assign.run[0] = "no-such-tracker"; });
    check(/no-such-tracker, which the ticket calls of the config need, is not on the PATH/);
  });

  test("a program that is missing, also for the setup of a worktree, or too old", () => {
    rmSync(join(bin, "bun"));
    writeFileSync(join(bin, "claude"), "#!/bin/sh\n[ \"$1\" = --version ] && echo '2.1.99 (Claude Code)' || echo '{\"loggedIn\":true}'\n");
    mkdirSync(join(ws.docs, ".agentic-factory/worktree-repos"), { recursive: true });
    writeFileSync(join(ws.docs, ".agentic-factory/worktree-repos/product-a.json"), JSON.stringify({ copy: [], commands: ["git --version", "no-such-tool ci"] }));
    check(/cannot run bun/, /claude 2\.1\.99 is too old/, /no-such-tool, which sets up new worktrees/);
  });

  test("the login of Claude: none, over, or over soon, which is only a warning", () => {
    login({ loggedIn: false, loginExpiresAt: null });
    check(/Claude is not logged in/);
    login({ loggedIn: true, loginExpiresAt: inDays(-1) });
    check(/the login of Claude ended on/);
    login({ loggedIn: true, loginExpiresAt: inDays(7) });
    assert.match(check(), /^ {2}warn {2}the login of Claude ends on \d{4}-\d\d-\d\d\n {8}-> claude auth login$/m);
    login({ loggedIn: true, loginExpiresAt: inDays(8) });
    assert.match(check(), /^ {2}ok {4}the login of Claude ends on/m);
    login({ loggedIn: true, loginExpiresAt: null });
    assert.match(check(), /^ {2}ok {4}Claude is logged in$/m);
  });

  test("a gap in the deny list names the missing rules; both spellings of a path count", () => {
    const path = ".claude/factory.settings.json";
    const deny = (...rules) => change(path, ({ permissions }) => { permissions.deny = ["Bash(gh *)", ...rules]; });
    const files = [".local/share/agentic-factory/**", ".local/bin/agentic-factory", ".config/systemd/user/agentic-factory.service"];
    const outside = [join(ws.scratch, "config/agentic-factory/**"), join(ws.scratch, "state/agentic-factory/**"), `${ws.docs}/.claude/**`, `${ws.docs}/.agentic-factory/**`].map((item) => `Edit(/${item})`);
    const [config, state, ...skills] = outside;
    const [share, ...own] = files.map((item) => `Edit(~/${item})`);
    deny();
    const said = check(/lets a run change the factory/);
    assert.ok(said.includes(`-> add to permissions.deny in ${join(ws.docs, path)}: ${JSON.stringify([config, share, state, ...own, ...skills]).slice(1, -1)}\n`), said);
    deny(...outside, ...files.map((item) => `Edit(/${ws.env.HOME}/${item})`));
    check();
    rmSync(join(ws.docs, path));
    check(/deny list .* cannot be read/);
  });

  test("another branch, an open merge, another contract", () => {
    git2("checkout", "-q", "-b", "mine");
    check(/team-docs is on mine; a run needs main/);
    git2("checkout", "-q", "main");
    writeFileSync(join(ws.docs, ".git/MERGE_HEAD"), `${base}\n`);
    check(/a merge is not finished in team-docs/);
    rmSync(join(ws.docs, ".git/MERGE_HEAD"));
    for (const [number, step] of [[0, /-> run: bun \S+\/bin\/agentic-factory\.ts setup \S+team-docs --non-interactive .*; then commit and push/], [99, /use a newer version of the factory, or revert the commit/]]) {
      writeFileSync(join(ws.docs, ".agentic-factory/bin/shared/contract.ts"), `export const CONTRACT = ${number};\n`);
      assert.match(check(new RegExp(`contract ${CONTRACT}\\), skills .* do not fit together`)), step);
    }
  });

  test("skills of an older version, also with the same contract; newer ones with the same contract fit", () => {
    const managed = ".agentic-factory/managed.json";
    change(managed, (record) => { record.toolkit_version = "1.0.0"; });
    assert.match(check(new RegExp(`skills 1\\.0\\.0 are older than factory ${PACKAGE.version}$`)), /-> run: bun \S+\/bin\/agentic-factory\.ts setup \S+team-docs --non-interactive --authorize --approve-managed --no-sync; then commit and push/);
    change(managed, (record) => { record.toolkit_version = "99.0.0"; });
    check();
  });

  test("a hook that waits for a person is only a warning", () => {
    change(".agentic-factory/managed.json", (record) => { record.entries = ["gitattributes:log-union", "hook:task-prompt", "hook:task-skill"]; });
    writeFileSync(join(ws.docs, ".claude/settings.json"), "{}\n");
    assert.match(check(), /^ {2}warn {2}\.claude\/settings\.json lacks entries of the factory \(hook:knowledge-index\): it has uncommitted changes\n {8}-> commit or undo them, then run: bun .* setup \S+team-docs .*; then commit and push/m);
  });

  test("gitleaks or PyYAML is missing: only a warning, and none without knowledge/", () => {
    standIn(bin, "gitleaks", "exit 127");
    standIn(bin, "python3", '[ "$1" = -c ] && exit 1; exit 0');
    const said = check();
    assert.match(said, /^ {2}warn {2}gitleaks is missing: without it no knowledge is committed from here\n {8}-> install gitleaks: /m);
    assert.match(said, /^ {2}warn {2}PyYAML is missing: .*\n {8}-> install PyYAML, /m);
    standIn(bin, "python3", "exit 127");
    const without = check();
    assert.match(without, /^ {2}warn {2}python3 is missing/m);
    assert.doesNotMatch(without, /PyYAML/);
    rmSync(join(ws.docs, "knowledge"), { recursive: true });
    assert.doesNotMatch(check(), / is missing/);
  });

  test("no label or no call for the ticket about the knowledge: only a warning, and none without knowledge/", () => {
    const hint = (gap) => new RegExp(`^ {2}warn {2}\\.agentic-factory/config\\.json has no ${gap}: without it no ticket says what .*\\n {8}-> let /setup add it$`, "m");
    change(".agentic-factory/config.json", ({ factory }) => { delete factory.tracker.calls.create; });
    assert.match(check(), hint("calls\\.create"));
    change(".agentic-factory/config.json", ({ factory }) => { delete factory.tracker.knowledge; });
    assert.match(check(), hint("knowledge and calls\\.create"));
    rmSync(join(ws.docs, "knowledge"), { recursive: true });
    assert.doesNotMatch(check(), /no ticket says/);
  });

  test("settings the factory cannot use: an older config, and none", () => {
    change(".agentic-factory/config.json", (config) => { config.schema_version = 1; });
    check(/schema_version must be 2; let \/setup write the file anew/);
    rmSync(join(ws.docs, ".agentic-factory/config.json"));
    check(/has no \.agentic-factory\/config\.json/);
  });
});

test("status: never run, working, waiting, and silent for too long", () => {
  assert.equal(daemon("status").stdout, `agentic-factory ${PACKAGE.version}\nthe factory has not run here yet\n`);
  const now = new Date("2026-12-27T12:00:00Z");
  const state = {
    updated: "2026-12-27T11:59:00Z",
    runs: [{ ticket: "acme/t#1", url: "https://x.test/1", slug: "1-export", since: "2026-12-27T11:00:00Z", ports: "42110-42119", ended: false }],
    workspaces: [{ folder: "/a", findings: [] }, { folder: "/b", findings: [{ ok: false, what: "b is on mine; a run needs main" }] }, { folder: "/c", findings: [{ ok: true, what: "login ends", fix: "log in" }] }],
    waiting: [{ ticket: "acme/t#2", url: "https://x.test/2", reason: "is assigned to bob, not to alice" }],
    quota_until: null,
    last_error: { at: "2026-12-27T10:00:00Z", text: "acme/t#3: no\nplan" },
  };
  assert.equal(stateText(state, true, now), [
    "running; last seen 2026-12-27T11:59:00Z", "",
    "working on: acme/t#1, tasks/1-export, since 2026-12-27T11:00:00Z, ports 42110-42119", "  https://x.test/1", "",
    "/a: ready", "", "/b: nothing starts here", "  FAIL  b is on mine; a run needs main", "", "/c: ready", "  warn  login ends", "        -> log in", "",
    "not started:", "  acme/t#2: is assigned to bob, not to alice", "    https://x.test/2", "",
    "last error, 2026-12-27T10:00:00Z:", "  acme/t#3: no", "  plan", "",
  ].join("\n"));
  const later = stateText(state, true, new Date("2026-12-27T12:10:00Z"));
  // The process has ended; its last state is a minute old.
  for (const text of [later, stateText(state, false, now)]) {
    assert.match(text, /^not running; last seen/);
    assert.match(text, /^interrupted: acme\/t#1, tasks\/1-export, since 2026-12-27T11:00:00Z$/m);
  }
});
