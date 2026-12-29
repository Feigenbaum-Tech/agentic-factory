// The update of the skills in a workspace by the factory: updateSkills() with the real installer
// of this checkout, real Git and a local bare repository. That only the active version of an
// installation does it, and when, is in factory-update.test.mjs and daemon.test.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { checkWorkspace } from "../core/bin/daemon/check.ts";
import { updateSkills } from "../core/bin/daemon/skills-update.ts";
import { TOOLKIT_VERSION } from "../lib/state/record.ts";
import { setupComputer, setupFactoryWorkspace } from "./fixtures/daemon-workspace.mjs";
import { git, pushCommit } from "./fixtures/workspace-repos.mjs";

const MANAGED = ".agentic-toolkit/managed.json";
const SKILL = ".claude/skills/create-plan/SKILL.md";
const NEW = ".claude/skills/create-task/SKILL.md";
const IGNORED = ".agentic-toolkit/sessions.jsonl";
const OBSOLETE = ".agentic-toolkit/bin/factory.ts";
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
const versionIn = (folder) => JSON.parse(readFileSync(join(folder, MANAGED), "utf8")).toolkit_version;
const isOutdated = async (folder = ws.docs) => (await checkWorkspace(folder, env, new Date())).outdated;
const update = (folder = ws.docs) => updateSkills(folder, env, () => {});
/** Every update of this version that is on origin or here. */
const updates = (run = origin) => run("log", "--format=%s", "main").split("\n").filter((line) => line === `agentic-toolkit ${TOOLKIT_VERSION}: update skills and scripts`).length;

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
  // As an older version has left it: one file of it differs, one is new since then, one is obsolete and a rule of .gitignore is missing.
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
  write(MANAGED, JSON.stringify({ ...record, toolkit_version: "1.0.0" }));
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
    assert.equal(origin("log", "-1", "--format=%s", "main"), `agentic-toolkit ${TOOLKIT_VERSION}: update skills and scripts`);
    assert.deepEqual(origin("show", "--format=", "--name-status", "main").split("\n"), [`D\t${OBSOLETE}`, `M\t${MANAGED}`, `M\t${SKILL}`, `A\t${NEW}`, "M\t.gitignore"]);
    assert.ok(origin("show", "main:.gitignore").split("\n").includes(IGNORED));
    assert.deepEqual(docs("status", "--porcelain").split("\n").map((line) => line.trim()), ["M README.md", "A  staged.md", "?? .claude/agents/hs-own.md"]);
    assert.deepEqual([versionIn(ws.docs), await isOutdated()], [TOOLKIT_VERSION, false]);
  });

  test("a managed file that a person has changed, committed or not, or whose place is taken: nothing is written, and the finding names it", async () => {
    // The installer alone would take over a changed setting, and it would get into the commit.
    const settings = ".agentic-toolkit/workspace.json";
    const workspace = JSON.parse(readFileSync(join(ws.docs, settings), "utf8"));
    workspace.repositories.find(({ name }) => name === "product-a").account = "bob";
    write(settings, `${JSON.stringify(workspace, null, 2)}\n`);
    await waits(new RegExp(`: uncommitted changes in ${settings}$`), /commit or undo all of them$/);
    docs("restore", settings);
    write(SKILL, "older\nour line\n");
    await waits(new RegExp(`: uncommitted changes in ${SKILL}$`), /^see them with: git -C \S+ status; commit or undo all of them$/);
    commit("our line");
    await waits(new RegExp(`: local changes conflict with the proposed update: ${SKILL}$`), new RegExp(`^see the change with: git -C \\S+ log -p -- ${SKILL}; undo it and commit that$`));
    docs("reset", "-q", "--hard", base);
    write(NEW, "ours\n");
    commit("our skill");
    await waits(new RegExp(`: in the place of new files there already is ${NEW}$`), /^move or delete that and commit it$/);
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
      assert.match(finding.what, /cannot commit "agentic-toolkit .*index\.lock/);
      assert.match(finding.fix, /commit or undo all of them$/);
    } finally {
      rmSync(lock);
    }
    assert.equal(await isOutdated(), true);
    await waits(new RegExp(`: uncommitted changes in ${OBSOLETE}, ${MANAGED}, ${SKILL} and 2 more$`), /commit or undo all of them$/);
  });

  test("two clones: the second takes over the commit of the first and makes none", async () => {
    const other = join(ws.scratch, "other", "team-docs");
    git(ws.scratch, ["clone", "-q", "https://github.com/acme/team-docs.git", other], ws.env);
    pushCommit({ seed: other }, "notes.md", "from the other computer\n", ws.env);
    copyFileSync(join(ws.docs, ".agentic-toolkit/local.json"), join(other, ".agentic-toolkit/local.json"));
    assert.equal(await update(other), null);
    assert.equal(await update(), null);
    assert.deepEqual([docs("rev-parse", "HEAD"), versionIn(ws.docs), updates()], [git(other, ["rev-parse", "HEAD"], ws.env), TOOLKIT_VERSION, 1]);
    assert.equal(docs("status", "--porcelain"), "");
  });

  test("not on the default branch: nothing is written", async () => {
    docs("switch", "-q", "-C", "mine");
    try {
      assert.match((await update()).what, /team-docs is on mine; a run needs main/);
      assert.equal(docs("status", "--porcelain"), "");
    } finally {
      docs("switch", "-q", "main");
    }
  });
});
