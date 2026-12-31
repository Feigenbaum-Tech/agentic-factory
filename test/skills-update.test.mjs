// The update of the skills in a workspace by the factory: updateSkills() with the real installer
// of this checkout, real Git and a local bare repository. That only the active version of an
// installation does it, and when, is in factory-update.test.mjs and daemon.test.mjs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { checkWorkspace } from "../core/bin/daemon/check.ts";
import { updateSkills } from "../core/bin/daemon/skills-update.ts";
import { TOOLKIT_VERSION } from "../lib/state/record.ts";
import { setupComputer, setupFactoryWorkspace } from "./fixtures/daemon-workspace.mjs";
import { git } from "./fixtures/workspace-repos.mjs";

const MANAGED = ".agentic-factory/managed.json";
const SKILL = ".claude/skills/create-plan/SKILL.md";
const NEW = ".claude/skills/create-task/SKILL.md";
const IGNORED = ".agentic-factory/sessions.jsonl";
const OBSOLETE = ".agentic-factory/bin/factory.ts";
const SETTINGS = ".claude/settings.json";
const ATTRIBUTES = ".gitattributes";
/** With a hook of the team, and one of the factory that somebody has entered by hand. */
const OWN_SETTINGS = `{
  "hooks": {
    "PreToolUse": [
      { "matcher": "Bash", "hooks": [{ "type": "command", "command": "python3 guard.py" }] }
    ],
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "bun .agentic-factory/bin/task.ts hook" }] }
    ]
  }
}
`;
const saved = { ...process.env };

let ws;
let env;
let base;

const docs = (...args) => git(ws.docs, args, ws.env);
const origin = (...args) => git(join(ws.scratch, "remotes/team-docs.git"), args, ws.env);
const write = (path, text, folder = ws.docs) => writeFileSync(join(folder, path), text);
const commit = (message) => {
  docs("add", "-A");
  docs("commit", "-q", "-m", message);
};
const read = (path) => readFileSync(join(ws.docs, path), "utf8");
const entries = () => JSON.parse(read(MANAGED)).entries;
/** The warnings of check; no point fails, so runs may begin. */
async function warnings() {
  const { findings } = await checkWorkspace(ws.docs, env, new Date());
  assert.deepEqual(findings.filter(({ ok }) => !ok), []);
  return findings.filter(({ fix }) => fix);
}
const versionIn = (folder) => JSON.parse(readFileSync(join(folder, MANAGED), "utf8")).toolkit_version;
const isOutdated = async (folder = ws.docs) => (await checkWorkspace(folder, env, new Date())).outdated;
const update = (folder = ws.docs) => updateSkills(folder, env, () => {});
/** Every update of this version that is on origin or here. */
const updates = (run = origin) => run("log", "--format=%s", "main").split("\n").filter((line) => line === `agentic-factory ${TOOLKIT_VERSION}: update skills and scripts`).length;

/** The update waits for this reason and with this next step, and has written nothing. */
async function waits(what, fix) {
  const place = () => [docs("status", "--porcelain"), docs("rev-parse", "HEAD"), docs("diff", "HEAD"), origin("rev-parse", "main")];
  const was = place();
  const finding = await update();
  assert.equal(finding.ok, false);
  assert.match(finding.what, what);
  assert.match(finding.fix, fix);
  assert.deepEqual(place(), was);
}

before(() => {
  ws = setupFactoryWorkspace({ slug: "50-export", plan: "# Plan\n" });
  const computer = setupComputer(ws);
  computer.installGh();
  ({ env } = computer);
  Object.assign(process.env, env);
  // As an older version has left it: one file of it differs, one is new since then, one is obsolete a rule of .gitignore is missing, and no hook has been brought.
  const record = JSON.parse(readFileSync(join(ws.docs, MANAGED), "utf8"));
  const older = (path, text) => {
    write(path, text);
    record.files[path] = { profile_id: "claude-code", output_sha256: createHash("sha256").update(text).digest("hex") };
  };
  older(SKILL, "older\n");
  older(OBSOLETE, "obsolete\n");
  delete record.files[NEW];
  rmSync(join(ws.docs, NEW));
  write(".gitignore", readFileSync(join(ws.docs, ".gitignore"), "utf8").replace(`${IGNORED}\n`, ""));
  write(MANAGED, JSON.stringify({ ...record, entries: undefined, toolkit_version: "1.0.0" }));
  write(SETTINGS, OWN_SETTINGS);
  rmSync(join(ws.docs, ATTRIBUTES));
  commit("older skills");
  base = docs("rev-parse", "HEAD");
});
after(() => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  rmSync(ws.scratch, { recursive: true, force: true });
});
beforeEach(() => {
  docs("reset", "-q", "--hard", base);
  docs("clean", "-qfd");
  docs("push", "-q", "--force", "origin", "main");
});

describe("the update of the skills", { skip: process.platform === "win32" }, () => {
  test("one commit on origin with the files of the installer; what else is open, staged or not, stays", async () => {
    write("README.md", "mine\n");
    write("staged.md", "mine\n");
    docs("add", "staged.md");
    write(".claude/agents/hs-own.md", "Our role.\n");
    assert.equal(await isOutdated(), true);
    assert.equal(await update(), null);
    assert.equal(origin("rev-parse", "main~1"), base);
    assert.equal(origin("log", "-1", "--format=%s", "main"), `agentic-factory ${TOOLKIT_VERSION}: update skills and scripts`);
    assert.deepEqual(origin("show", "--format=", "--name-status", "main").split("\n"), [`D\t${OBSOLETE}`, `M\t${MANAGED}`, `M\t${SETTINGS}`, `M\t${SKILL}`, `A\t${NEW}`, `A\t${ATTRIBUTES}`, "M\t.gitignore"]);
    // The hook that was there already is not new.
    assert.equal(origin("log", "-1", "--format=%b", "main"), `New in ${SETTINGS}: hook:knowledge-index, hook:task-skill\nNew in ${ATTRIBUTES}: gitattributes:log-union`);
    assert.deepEqual(entries(), ["gitattributes:log-union", "hook:knowledge-index", "hook:task-prompt", "hook:task-skill"]);
    assert.match(origin("show", `main:${SETTINGS}`), /knowledge\.ts[^]*guard\.py/);
    assert.deepEqual(await warnings(), []);
    assert.ok(origin("show", "main:.gitignore").split("\n").includes(IGNORED));
    assert.deepEqual(docs("status", "--porcelain").split("\n").map((line) => line.trim()), ["M README.md", "A  staged.md", "?? .claude/agents/hs-own.md"]);
    assert.deepEqual([versionIn(ws.docs), await isOutdated()], [TOOLKIT_VERSION, false]);
  });

  test("open changes in settings.json, staged or not: only its hooks wait, and check says how to get them", async () => {
    const mine = OWN_SETTINGS.replace("guard.py", "mine.py");
    for (const staged of [true, false]) {
      docs("reset", "-q", "--hard", base);
      docs("push", "-q", "--force", "origin", "main");
      write(SETTINGS, mine);
      if (staged) docs("add", SETTINGS);
      assert.equal(await update(), null);
      assert.equal(origin("log", "-1", "--format=%b", "main"), `New in ${ATTRIBUTES}: gitattributes:log-union`);
      assert.equal(origin("show", `main:${SETTINGS}`), OWN_SETTINGS.trimEnd());
      assert.equal(read(SETTINGS), mine);
      assert.equal(docs("status", "--porcelain").trim(), `${staged ? "M " : "M"} ${SETTINGS}`);
      assert.deepEqual([versionIn(ws.docs), await isOutdated(), entries()], [TOOLKIT_VERSION, false, ["gitattributes:log-union"]]);
    }
    const [waiting, ...others] = await warnings();
    assert.deepEqual(others, []);
    assert.equal(waiting.what, `${SETTINGS} lacks entries of the factory (hook:knowledge-index, hook:task-prompt, hook:task-skill): it has uncommitted changes`);
    assert.match(waiting.fix, /^commit or undo them, then run: bun \S+\/bin\/agentic-factory\.ts setup \S+ .*--approve-managed --no-sync; then commit and push/);

    // Committed, the hint stays with the command, and the command brings them.
    commit("mine");
    const [ready] = await warnings();
    assert.equal(ready.what, `${SETTINGS} lacks entries of the factory (hook:knowledge-index, hook:task-skill)`);
    const done = spawnSync("sh", ["-c", /^run: (.*); then commit/.exec(ready.fix)[1]], { encoding: "utf8", env });
    assert.equal(done.status, 0, done.stderr + done.stdout);
    assert.match(read(SETTINGS), /knowledge\.ts[^]*mine\.py/);
    assert.deepEqual(await warnings(), []);
  });

  test("a settings.json that is no valid JSON keeps every byte and holds up only its hooks", async () => {
    const broken = '{ "hooks": {}, }\r\n';
    write(SETTINGS, broken);
    commit("broken");
    assert.equal(await update(), null);
    assert.equal(read(SETTINGS), broken);
    assert.equal(docs("status", "--porcelain"), "");
    assert.deepEqual([origin("rev-parse", "main"), entries()], [docs("rev-parse", "HEAD"), ["gitattributes:log-union"]]);
    assert.equal(updates(), 1);
    const [waiting, ...others] = await warnings();
    assert.deepEqual(others, []);
    assert.match(waiting.what, /^\.claude\/settings\.json lacks entries of the factory \(.*\): \S/);
    assert.match(waiting.fix, /^repair it and commit that, then run: bun /);
  });

  test("a managed file that a person has changed, committed or not: nothing is written, and the finding names it", async () => {
    // The installer alone would take over a changed setting, and it would get into the commit.
    const settings = ".agentic-factory/workspace.json";
    const workspace = JSON.parse(readFileSync(join(ws.docs, settings), "utf8"));
    workspace.repositories.find(({ name }) => name === "product-a").account = "bob";
    write(settings, `${JSON.stringify(workspace, null, 2)}\n`);
    await waits(new RegExp(`: uncommitted changes in ${settings}$`), /commit or undo all of them$/);
    docs("restore", settings);
    write(SKILL, "older\nour line\n");
    await waits(new RegExp(`: uncommitted changes in ${SKILL}$`), /^see them with: git -C \S+ status; commit or undo all of them$/);
    commit("our line");
    await waits(new RegExp(`: .*local changes conflict with the proposed update: ${SKILL}$`), /^see all of it with: bun \S+\/bin\/agentic-factory\.ts /);
  });

  test("a push that is refused: the commit stays, and the next attempt only pushes it", async () => {
    const hook = join(ws.scratch, "remotes/team-docs.git/hooks/pre-receive");
    writeFileSync(hook, "#!/bin/sh\necho 'main is protected' >&2\nexit 1\n", { mode: 0o755 });
    try {
      const finding = await update();
      assert.match(finding.what, /cannot push main of team-docs: .*main is protected/);
      assert.equal(finding.fix, "the factory tries again every minute");
    } finally {
      rmSync(hook);
    }
    const head = docs("rev-parse", "HEAD");
    assert.deepEqual([updates(docs), updates(), await isOutdated()], [1, 0, true]);
    write(SKILL, "mine\n");
    assert.equal(await update(), null);
    assert.deepEqual([origin("rev-parse", "main"), await isOutdated()], [head, false]);
  });

  test("a commit that fails: all files of the update wait for a person, also the new and the deleted one, and do not count as updated", async () => {
    const lock = join(ws.docs, ".git/index.lock");
    writeFileSync(lock, "");
    try {
      const finding = await update();
      assert.match(finding.what, /cannot commit "agentic-factory .*index\.lock/);
      assert.match(finding.fix, /commit or undo all of them$/);
    } finally {
      rmSync(lock);
    }
    assert.equal(await isOutdated(), true);
    await waits(new RegExp(`: uncommitted changes in ${OBSOLETE}, ${MANAGED}, ${SETTINGS} and 4 more$`), /commit or undo all of them$/);
  });
});
