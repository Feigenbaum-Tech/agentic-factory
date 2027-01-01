// `knowledge.ts save` with real Git against a local bare repository: what it commits and pushes
// once the check is green. gitleaks and Python are stand-ins that find nothing.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { SESSION_VARIABLE } from "../core/bin/shared/session-variable.ts";
import { installKnowledgeTools, standIn } from "./fixtures/factory-config.mjs";
import { page, setupKnowledgeRepo } from "./fixtures/knowledge-repo.mjs";
import { git } from "./fixtures/workspace-repos.mjs";

const NOTE = "knowledge/notes/new.md";
const pushed = (message) => ({ status: 0, stdout: `pushed: knowledge: ${message}\n`, stderr: "" });

let repo;
let base;
beforeEach(() => {
  repo = setupKnowledgeRepo();
  base = repo.git("rev-parse", "HEAD");
  installKnowledgeTools(repo.bin);
});
afterEach(() => repo.remove());

test("commits and pushes only the named files, with the title of the page", () => {
  repo.write(NOTE, page('"How \\"orders\\" $(work)"'));
  repo.write("knowledge/index.md", `${repo.read("knowledge/index.md")}\n* [New](notes/new.md)\n`);
  repo.write("log.md", "# Log\n\n## 2026-12-31\n\n- New note.\n");
  repo.write("knowledge/notes/old.md", page("Changed"));
  repo.write("README.md", "changed\n");
  repo.write("staged.md", "staged\n");
  repo.git("add", "staged.md");
  assert.deepEqual(repo.knowledge(["save", NOTE, "knowledge/index.md", "log.md"]), pushed('How "orders" $(work)'));
  assert.equal(repo.onOrigin("log", "--format=%s", `${base}..main`), 'knowledge: How "orders" $(work)');
  assert.deepEqual(repo.onOrigin("show", "--format=", "--name-only", "main").split("\n"), ["knowledge/index.md", NOTE, "log.md"]);
  assert.deepEqual(repo.git("status", "--porcelain").split("\n").map((line) => line.trim()), ["M README.md", "M knowledge/notes/old.md", "A  staged.md"]);
});

test("the message: several titles, a deleted page, and the log alone", () => {
  const files = ["B", "C", "D", "E"].map((title) => {
    repo.write(`knowledge/notes/${title}.md`, page(title));
    return `knowledge/notes/${title}.md`;
  });
  assert.deepEqual(repo.knowledge(["save", ...files]), pushed("B, C, D and 1 more"));
  rmSync(join(repo.root, "knowledge/notes/old.md"));
  assert.deepEqual(repo.knowledge(["save", "knowledge/notes/old.md"]), pushed("old"));
  repo.write("log.md", "# Log\n");
  assert.deepEqual(repo.knowledge(["save", "log.md"]), pushed("log.md"));
});

test("after a push of somebody else both entries of log.md stay", () => {
  const other = join(repo.scratch, "other");
  git(repo.scratch, ["clone", "-q", repo.bare, other], repo.env);
  const entry = (text) => `# Log\n\n## 2026-12-31\n\n- ${text}\n\n## 2026-12-01\n\n- First entry.\n`;
  writeFileSync(join(other, "log.md"), entry("Theirs."));
  git(other, ["commit", "-qam", "theirs"], repo.env);
  git(other, ["push", "-q", "origin", "main"], repo.env);
  repo.write("log.md", entry("Ours."));
  assert.equal(repo.knowledge(["save", "log.md"]).status, 0);
  assert.equal(repo.onOrigin("rev-parse", "main"), repo.git("rev-parse", "HEAD"));
  const log = repo.onOrigin("show", "main:log.md");
  for (const text of ["- Theirs.", "- Ours.", "- First entry."]) assert.equal(log.split("\n").filter((line) => line === text).length, 1, log);
  assert.doesNotMatch(log, /[<>=]{7}/);
});

test("a refused push ends with 1, and the same call pushes later", () => {
  mkdirSync(join(repo.bare, "hooks"), { recursive: true });
  const hook = join(repo.bare, "hooks", "pre-receive");
  writeFileSync(hook, "#!/bin/sh\necho 'main is closed' >&2; exit 1\n");
  chmodSync(hook, 0o755);
  repo.write(NOTE, page("New"));
  const refused = repo.knowledge(["save", NOTE]);
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /^not pushed: cannot push main of team-docs: .*main is closed/);
  rmSync(hook);
  assert.deepEqual(repo.knowledge(["save", NOTE]), pushed("New"));
  assert.equal(repo.onOrigin("log", "--format=%s", `${base}..main`), "knowledge: New");
});

test("pushes with the token of the account in workspace.json, and commits nothing without one", () => {
  repo.list({ account: "alice" });
  repo.write(NOTE, page("New"));
  standIn(repo.bin, "gh", "exit 1");
  const without = repo.knowledge(["save", NOTE], { GH_TOKEN: "surrounding" });
  assert.deepEqual([without.status, without.stdout], [1, "not pushed: no token for the GitHub account alice; log in with: gh auth login\n"]);
  assert.equal(repo.git("rev-parse", "HEAD"), base);
  standIn(repo.bin, "gh", 'echo "token-of-$4"');
  standIn(repo.bin, "git", `PATH="\${PATH#*:}"; export PATH; case " $* " in *" push "*) echo "$GH_TOKEN" >> '${repo.scratch}/pushes';; esac; exec git "$@"`);
  assert.deepEqual(repo.knowledge(["save", NOTE], { GH_TOKEN: "surrounding" }), pushed("New"));
  assert.equal(repo.read("../pushes"), "token-of-alice\n");
});

test("refused in a session of the factory and outside of the Documentation Repo", () => {
  repo.write(NOTE, page("New"));
  assert.deepEqual(repo.knowledge(["save", NOTE], { [SESSION_VARIABLE]: "1" }), { status: 2, stdout: "", stderr: "knowledge: a session of the factory saves no knowledge\n" });
  repo.list({ role: "own" });
  repo.write(".agentic-factory/local.json", JSON.stringify({ worktree_location: "workspace", worktree_base: null, workspace_root: repo.scratch }));
  const own = repo.knowledge(["save", NOTE]);
  assert.deepEqual(own, { status: 2, stdout: "", stderr: "knowledge: team-docs is not the Documentation Repo; run it from there\n" });
  assert.deepEqual([repo.git("rev-parse", "HEAD"), repo.onOrigin("rev-parse", "main")], [base, base]);
});
