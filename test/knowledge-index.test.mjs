// `knowledge.ts index` as a process, as Claude Code calls it at the start of a session.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import { SESSION_VARIABLE } from "../core/bin/shared/session-variable.ts";

const SCRIPT = fileURLToPath(new URL("../core/bin/knowledge.ts", import.meta.url));

let root;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agentic-factory-knowledge-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
const page = (path, description, more = "") => write(path, `---\ntype: note\ndescription: "${description}"\n${more}---\n\n# Page\n`);

/** What the hook prints; it has to end with 0 and without an error. */
function index({ cwd = tmpdir(), env = { CLAUDE_PROJECT_DIR: root } } = {}) {
  // The tests themselves can run in a session of the factory.
  const { CLAUDE_PROJECT_DIR: _, [SESSION_VARIABLE]: __, ...plain } = process.env;
  const done = spawnSync(process.execPath, [SCRIPT, "index"], { cwd, encoding: "utf8", env: { ...plain, ...env } });
  assert.deepEqual([done.status, done.stderr], [0, ""]);
  return done.stdout;
}

test("rules, then every valid page by folder with its description", () => {
  page("knowledge/notes/b.md", "Second note.");
  page("knowledge/notes/a.md", "First note.", "status: stable\n");
  page("knowledge/notes/old.md", "Gone.", "status: deprecated\n");
  page("knowledge/products/shop/product.md", "The shop.", "status: draft\n");
  page("knowledge/top.md", "On top.");
  write("knowledge/platform/folded.md", "---\r\ntype: platform\r\ndescription: >\r\n  Two\r\n  lines.\r\n---\r\n");
  write("knowledge/platform/bare.md", "---\ntype: platform\n---\n");
  page("knowledge/index.md", "No page.");
  page("knowledge/notes/log.md", "No page.");
  page("knowledge/.hidden/x.md", "No page.");
  page("projects/first/project.md", "No knowledge.");
  const [head, ...sections] = index().split("\n\n");
  assert.match(head, /^Team knowledge\. .*code wins over a page\.\nSubagents do not see this list/);
  assert.deepEqual(sections, [
    "knowledge/\n- top.md: On top.",
    "knowledge/notes/\n- a.md: First note.\n- b.md: Second note.",
    "knowledge/platform/\n- bare.md\n- folded.md: Two lines.",
    "knowledge/products/shop/\n- product.md (draft): The shop.\n",
  ]);
  assert.equal(index({ cwd: root, env: {} }), index(), "without CLAUDE_PROJECT_DIR the current folder counts");
});

test("the rule to record decisions is there for a person's session, not for one of the factory", () => {
  page("knowledge/top.md", "On top.");
  const rule = `If a person makes a lasting decision about the domain that helps with other tasks too and
that the code does not show, record it now with okf-generate, then run \`knowledge.ts save\`.
A choice about only the current piece of work is not one; in doubt record nothing.
Personal preferences stay in your own memory.
`;
  const text = index();
  assert.ok(text.includes(`in their task.\n${rule}\nknowledge/\n`), text);
  const env = { CLAUDE_PROJECT_DIR: root, [SESSION_VARIABLE]: "1" };
  assert.equal(index({ env }), text.replace(rule, ""));
});

test("a config without a ticket for the knowledge is named to a person, once and within the limit", () => {
  page("knowledge/top.md", "On top.");
  const plain = index();
  const config = JSON.parse(readFileSync(new URL("../examples/config.github.json", import.meta.url), "utf8"));
  const configured = () => write(".agentic-factory/config.json", JSON.stringify(config));
  configured();
  assert.equal(index(), plain);
  delete config.factory.tracker.calls.create;
  configured();
  assert.match(index(), /Personal preferences stay in your own memory\.\nThe factory has no ticket for open questions about these pages: \.agentic-factory\/config\.json has no calls\.create\. Mention that once to the person; \/setup adds it\.\n\nknowledge\/\n/);
  assert.doesNotMatch(index({ env: { CLAUDE_PROJECT_DIR: root, [SESSION_VARIABLE]: "1" } }), /setup/);
  pages("notes", 300);
  assert.match(index(), /calls\.create/);
  assert.ok(index().length <= 9_500);
  write(".agentic-factory/config.json", "{}");
  assert.doesNotMatch(index(), /setup/);
});

test("a page that cannot be read is only missing in the list", () => {
  page("knowledge/notes/good.md", "Good.");
  write("knowledge/notes/broken.md", "---\ntype: note\ndescription: a: b\n---\n");
  write("knowledge/notes/open.md", "---\ntype: note\n");
  write("knowledge/notes/plain.md", "# No frontmatter\n");
  write("knowledge/notes/untyped.md", "---\ndescription: No type.\n---\n");
  assert.deepEqual(index().split("\n\n").slice(1), ["knowledge/notes/\n- good.md: Good.\n"]);
});

// Root reads every folder.
const asUser = process.platform === "win32" || process.getuid() === 0 ? test.skip : test;
asUser("a folder that cannot be read is only missing in the list", () => {
  page("knowledge/notes/good.md", "Good.");
  page("knowledge/locked/x.md", "Locked.");
  chmodSync(join(root, "knowledge/locked"), 0);
  try {
    assert.deepEqual(index().split("\n\n").slice(1), ["knowledge/notes/\n- good.md: Good.\n"]);
  } finally {
    chmodSync(join(root, "knowledge/locked"), 0o755);
  }
});

test("nothing without knowledge/ or without a page in it", () => {
  assert.equal(index(), "");
  page("knowledge/index.md", "No page.");
  assert.equal(index(), "");
  rmSync(join(root, "knowledge"), { recursive: true });
  write("knowledge", "a file\n");
  assert.equal(index(), "");
});

const long = "word ".repeat(30).trim();
const pages = (folder, count) => {
  for (let number = 0; number < count; number += 1) page(`knowledge/${folder}/${String(number).padStart(3, "0")}.md`, long);
};

test("too long: descriptions of 80 characters at most, every page still listed", () => {
  pages("notes", 70);
  const text = index();
  assert.ok(text.length <= 9_500, `${text.length}`);
  const lines = text.match(/^- .*$/gm);
  assert.equal(lines.length, 70);
  for (const line of lines) assert.match(line, /^- \d{3}\.md: (word ?)+…$/);
  assert.ok(lines.every((line) => line.length - "- 000.md: ".length <= 80));
});

test("300 pages: the largest folders become one line, the small ones stay", () => {
  pages("notes", 205);
  pages("runbooks", 85);
  pages("decisions", 10);
  const text = index();
  assert.ok(text.length <= 9_500, `${text.length}`);
  assert.match(text, /^knowledge\/notes\/: 205 pages, see index\.md$/m);
  assert.match(text, /^knowledge\/runbooks\/$/m, "one folder is enough");
  assert.equal(text.match(/^- /gm).length, 95);
});

test("no or an unknown command, and one without its files, is a usage error", () => {
  for (const args of [[], ["list"], ["index", "x"], ["check"], ["save"]]) {
    const done = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
    assert.deepEqual([done.status, done.stdout, done.stderr], [2, "", "usage: knowledge.ts index\n       knowledge.ts check|save <file>...\n"]);
  }
});
