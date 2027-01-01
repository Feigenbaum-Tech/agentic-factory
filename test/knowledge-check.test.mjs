// The check before knowledge is committed: one violation of each rule in a throwaway repository,
// with the real gitleaks and validate.py. The secrets in here are put together at runtime.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { checkKnowledge } from "../core/bin/knowledge/check.ts";
import { deadLinks } from "../core/bin/knowledge/links.ts";
import { standIn } from "./fixtures/factory-config.mjs";
import { page, setupKnowledgeRepo } from "./fixtures/knowledge-repo.mjs";

const works = (program, ...args) => spawnSync(program, args).status === 0;
// Locally optional; the CI installs both programs, so there a missing one fails.
// Bun 1.3.3 ignores the option { skip } of node:test, so the skip is test.skip.
const realTest = process.env.CI || (works("gitleaks", "version") && works("python3", "-c", "import yaml")) ? test : test.skip;

/** Looks like a token of GitHub and is none. */
const SECRET = ["ghp", "Zk3vQ9xLw2Rt8YbN5mHc7JdF1sGp4KuA6eTo"].join("_");
const NOTE = "knowledge/notes/new.md";

let repo;
beforeEach(() => { repo = setupKnowledgeRepo(); });
afterEach(() => repo.remove());

/** save stops with exactly this output, and nothing has changed anywhere. */
function refused(files, expected, env) {
  const place = () => [repo.git("rev-parse", "HEAD"), repo.git("status", "--porcelain", "-uall"), repo.onOrigin("rev-parse", "main")];
  const was = place();
  const { status, stdout, stderr } = repo.knowledge(["save", ...files], env);
  assert.deepEqual([status, stderr], [1, ""], stdout);
  assert.equal(stdout, `${expected}\nnothing is committed\n`);
  assert.deepEqual(place(), was);
}

test("paths: only files in knowledge/ and log.md, no links and no folders", () => {
  repo.write("README.md", "changed\n");
  repo.write("knowledge/more/a.md", page("A"));
  symlinkSync("../../README.md", join(repo.root, "knowledge/notes/link.md"));
  symlinkSync("more", join(repo.root, "knowledge/linked"));
  const only = "only knowledge/ and log.md can be changed";
  for (const [file, text, shown = file] of [
    ["README.md", only],
    ["projects/shop/project.md", only],
    ["knowledge/../AGENTS.md", only, "AGENTS.md"],
    ["../outside.md", only],
    ["knowledge/notes/link.md", "is or lies behind a symbolic link"],
    ["knowledge/linked/a.md", "is or lies behind a symbolic link"],
    ["knowledge/more", "is a folder; name its files"],
    ["knowledge/none.md", "is no file"],
  ]) refused([file, "log.md"], `paths: ${shown}: ${text}`);
});

realTest("format: an error in a named file", () => {
  repo.write(NOTE, "---\ntype: note\ntype: decision\n---\n");
  refused([NOTE], `format: ${NOTE}: line 3: E007 frontmatter repeats the key 'type'; keys must be unique (section 4)`);
  repo.write("knowledge/notes/fine.md", page("Fine"));
  assert.deepEqual(repo.knowledge(["check", "knowledge/notes/fine.md"]), { status: 0, stdout: "no problem found\n", stderr: "" });
});

realTest("links: a target that is missing, or that would be missing for everybody else", () => {
  repo.write("ignored/local.md", "local\n");
  repo.write("knowledge/notes/second.md", page("Second", "[old](old.md)"));
  repo.write(NOTE, page("New", "[shop](../../projects/shop/project.md#goal)\n[gone](gone.md)\n[local](../../ignored/local.md)\n[second](second.md)"));
  const missing = (line, target) => `links: ${NOTE}: line ${line}: ${target} is not in the repository; if it is new, name it as well`;
  refused([NOTE], [missing(7, "gone.md"), missing(8, "../../ignored/local.md"), missing(9, "second.md")].join("\n"));
  repo.write(NOTE, page("New", "[second](second.md)"));
  assert.equal(repo.knowledge(["check", NOTE, "knowledge/notes/second.md"]).status, 0);
  rmSync(join(repo.root, "knowledge/notes/old.md"));
  assert.match(repo.knowledge(["check", "knowledge/notes/second.md", "knowledge/notes/old.md"]).stdout, /^links: knowledge\/notes\/second\.md: line 6: old\.md /);
});

realTest("secrets: a new line with one is named, the secret is not, also not by another rule", () => {
  repo.write(NOTE, page("New", `Some text.\ntoken: ${SECRET}\n[x](${SECRET})`));
  refused([NOTE], [7, 8].map((line) => `secrets: ${NOTE}: line ${line}: looks like a secret (github-pat)`).join("\n"));
});

realTest("secrets: only new lines count, and the .gitleaks.toml of the team", () => {
  const old = "knowledge/notes/old.md";
  repo.write(old, page("Old note", `token: ${SECRET}`));
  repo.git("commit", "-qam", "already there");
  repo.write(old, `${repo.read(old)}More text.\n`);
  assert.equal(repo.knowledge(["check", old]).status, 0);
  repo.write(old, `${repo.read(old)}again ${SECRET}\n`);
  assert.match(repo.knowledge(["check", old]).stdout, /^secrets: \S+: line 8: /);
  repo.write(".gitleaks.toml", "[[rules]]\nid = \"team-rule\"\nregex = '''internal-\\d{4}'''\n");
  assert.equal(repo.knowledge(["check", old]).status, 0);
  repo.write(old, `${repo.read(old)}internal-1234\n`);
  assert.equal(repo.knowledge(["check", old]).stdout, `secrets: ${old}: line 9: looks like a secret (team-rule)\n`);
  repo.write(".gitleaks.toml", "[[");
  const broken = repo.knowledge(["check", old]);
  assert.deepEqual([broken.status, broken.stdout], [2, ""]);
  assert.match(broken.stderr, /^knowledge: gitleaks cannot check knowledge\/notes\/old\.md: .*config/);
});

test("tools: a missing program is named", () => {
  repo.write(NOTE, page("New"));
  const missing = (name, fix) => new RegExp(`^tools: ${name} is missing; install ${fix}.*$`, "gm");
  const said = () => repo.knowledge(["save", NOTE]);
  standIn(repo.bin, "gitleaks", "exit 127");
  standIn(repo.bin, "python3", '[ "$1" = -c ] && exit 1; exit 0');
  const both = said();
  assert.equal(both.status, 1);
  assert.equal(both.stdout.match(missing("(?:gitleaks|PyYAML)", "(?:gitleaks|PyYAML)")).length, 2);
  standIn(repo.bin, "gitleaks", "exit 0");
  standIn(repo.bin, "python3", "exit 127");
  refused([NOTE], "tools: python3 is missing; install Python 3.9 or newer");
  standIn(repo.bin, "python3", "exit 0");
  rmSync(join(repo.root, ".claude/skills"), { recursive: true });
  refused([NOTE], "tools: the skill okf-generate with its validate.py is not installed; run agentic-factory setup");
});

test("limits: too many pages and a deleted one; lists and the log do not count", async () => {
  const pages = [1, 2, 3].map((number) => `knowledge/notes/${number}.md`);
  for (const path of pages) repo.write(path, page("Page"));
  const base = repo.git("rev-parse", "HEAD");
  // A commit of the session counts too: the comparison is with base.
  repo.git("rm", "-q", "knowledge/notes/old.md");
  repo.git("commit", "-qm", "deleted");
  const files = ["log.md", "knowledge/index.md", "knowledge/notes/old.md", ...pages];
  assert.deepEqual(await checkKnowledge(repo.root, { base, files, limits: { pages: 3, deletions: false } }), [
    { rule: "limits", file: null, text: "4 pages have changed; 3 are allowed" },
    { rule: "limits", file: "knowledge/notes/old.md", text: "is deleted; set it to status: deprecated instead" },
  ]);
});

realTest("limits: as many pages as allowed are green", async () => {
  const pages = [1, 2, 3].map((number) => `knowledge/notes/${number}.md`);
  for (const path of pages) repo.write(path, page("Page"));
  assert.deepEqual(await checkKnowledge(repo.root, { base: "HEAD", files: ["log.md", "knowledge/index.md", ...pages], limits: { pages: 3, deletions: false } }), []);
});

test("which links of a page count", () => {
  const tree = new Set(["knowledge/a.md", "knowledge/notes/b c.md", "knowledge/notes/x(1).md", "log.md"]);
  const dead = (text, file = "knowledge/a.md") => deadLinks(file, text, tree).map(({ line, target }) => `${line} ${target}`);
  assert.deepEqual(dead([
    "[b](notes/b%20c.md) [b](<notes/b c.md> \"title\") [x](notes/x(1).md) [folder](notes/) [folder](notes) [up](../log.md) [root](/log.md) [top](..)",
    "[web](https://example.com/x.md) [mail](mailto:a@example.com) [here](#part) [self](a.md?x#y) [none]()",
    "`[code](no1.md)` ``[co`de](no2.md)`` <!-- [comment](no3.md) --> [^1] [text] (no4.md)",
    "", "    [block](no5.md)", "",
    "```md", "[fence](no6.md)", "~~~", "[fence](no7.md)", "```", "",
    "- item", "", "  ~~~~", "  [fence](no8.md)", "  ~~~", "  ~~~~", "",
    "[^1]: no9.md", "[Note]: this is text",
  ].join("\n")), []);
  assert.deepEqual(dead([
    "[one](gone1.md) ![image](gone2.png) [![inner](gone3.png)](gone4.md)",
    "[out](../../outside.md) [root](/gone5.md) [anchor](gone6.md#part) [case](A.md)",
    "- item", "    - [nested](gone7.md)", "",
    "[ref]: gone8.md \"title\"", "`open [after](gone9.md)", "", "`",
  ].join("\n")), ["1 gone1.md", "1 gone2.png", "1 gone3.png", "1 gone4.md", "2 ../../outside.md", "2 /gone5.md", "2 gone6.md#part", "2 A.md", "4 gone7.md", "6 gone8.md", "7 gone9.md"]);
  assert.deepEqual(dead("[a](knowledge/a.md) [b](b.md)", "log.md"), ["1 b.md"]);
});
