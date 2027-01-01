// Entries of the factory in .claude/settings.json and .gitattributes: which text the function
// writes, and which files the setup changes in a Documentation Repo and in a single repository.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { sharedEntries } from "../lib/shared-entries.ts";
import { loadEntries } from "../lib/state/record.ts";
import { git, gitEnv, initWithCommit } from "./fixtures/workspace-repos.mjs";

const BIN = fileURLToPath(new URL("../bin/agentic-factory.ts", import.meta.url));
const SETTINGS = ".claude/settings.json";
const IDS = ["gitattributes:log-union", "hook:knowledge-index", "hook:task-prompt", "hook:task-skill"];
const command = (call) => `bun "$CLAUDE_PROJECT_DIR/.agentic-factory/bin/${call}`;
const group = (call, matcher) => ({ ...(matcher && { matcher }), hooks: [{ type: "command", command: command(call), timeout: 5 }] });
const HOOKS = {
  SessionStart: [group('knowledge.ts" index', "startup|clear|compact")],
  UserPromptSubmit: [group('task.ts" hook')],
  PreToolUse: [group('task.ts" hook', "Skill")],
};

let scratch;
let root;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "agentic-factory-entries-")));
  root = join(scratch, "docs");
  mkdirSync(join(root, ".claude"), { recursive: true });
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const read = (path) => readFileSync(join(root, path), "utf8");
const write = (path, text) => writeFileSync(join(root, path), text);

/** The new text of a settings file with this content, or null when it stays. */
function settingsOf(text, known = []) {
  write(SETTINGS, text);
  const { writes, waiting } = sharedEntries(root, known);
  assert.deepEqual(waiting, []);
  return writes.get(SETTINGS)?.toString("utf8") ?? null;
}

/** Asserts that every line of before is still there, in order, and returns the new ones. */
function addedLines(before, after) {
  const old = before.split("\n");
  const added = after.split("\n").filter((line) => (line === old[0] ? (old.shift(), false) : true));
  assert.deepEqual(old, [], "a line has changed or gone");
  return added;
}

const OWN = `{
    "permissions": { "defaultMode": "auto",

      "deny": ["Read(**/{x}[\\"hooks\\": {)"] },
    "hooks": {
        "PreToolUse": [
            {
                "matcher": "Bash",
                "hooks": [ { "type": "command", "command": "python3 guard.py" } ]
            }
        ]
    }
}
`;

describe("the text of settings.json", () => {
  test("own hooks and their formatting stay, only lines are added", () => {
    const after = settingsOf(OWN);
    assert.ok(addedLines(OWN, after).length > 0);
    const { hooks, permissions } = JSON.parse(after);
    const own = JSON.parse(OWN);
    assert.deepEqual(hooks, { ...HOOKS, PreToolUse: [...HOOKS.PreToolUse, ...own.hooks.PreToolUse] });
    assert.deepEqual(permissions, own.permissions);
    assert.match(after, /^ {4}"hooks": \{\n {8}"SessionStart": \[\n {12}\{\n {16}"matcher"/m, "indented like the file");
  });

  test("without hooks, with empty ones, on one line, with tabs and with CRLF", () => {
    for (const before of ['{\n  "model": "opus"\n}\n', '{\n\t"model": "opus",\n\t"hooks": {\n\t}\n}', '{ "model": "opus", "hooks": { "PreToolUse": [] } }', '{\r\n  "model": "opus"\r\n}\r\n']) {
      const after = settingsOf(before);
      assert.deepEqual(JSON.parse(after), { model: "opus", hooks: HOOKS }, before);
      assert.equal(/[^\r]\n/.test(after), !before.includes("\r"), "line ends as before");
      assert.equal(after.endsWith("\n"), before.endsWith("\n"));
      assert.equal(settingsOf(after), null, "nothing to add a second time");
    }
    assert.equal(addedLines('{\n  "model": "opus"\n}\n', settingsOf('{\n  "model": "opus"\n}\n')).at(-1), "  },");
  });

  test("an entry made by hand is not doubled, however it is written", () => {
    const own = { hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "bun .agentic-factory/bin/task.ts hook" }] }] } };
    const { hooks } = JSON.parse(settingsOf(JSON.stringify(own)));
    assert.deepEqual(hooks, { ...HOOKS, ...own.hooks });
  });

  test("a recorded entry is not brought again", () => {
    assert.equal(settingsOf("{}\n", ["hook:knowledge-index", "hook:task-prompt", "hook:task-skill"]), null);
    assert.deepEqual(JSON.parse(settingsOf("{}\n", ["hook:knowledge-index", "hook:task-prompt"])).hooks, { PreToolUse: HOOKS.PreToolUse });
  });
});

test("a file that cannot be changed safely is left out, the other one is not", () => {
  const left = (reason) => {
    const { writes, ids, waiting } = sharedEntries(root, []);
    assert.deepEqual([[...writes.keys()], ids], [[".gitattributes"], ["gitattributes:log-union"]]);
    assert.equal(waiting.length, 1);
    assert.match(waiting[0].what, reason);
    assert.equal(waiting[0].open, false);
  };
  for (const [text, reason] of [
    ['{ "model": "opus", }', /settings\.json lacks entries of the factory \(hook:knowledge-index, hook:task-prompt, hook:task-skill\): /],
    ["[]", /no JSON object/], ['{"hooks": []}', /hooks is no object/], ['{"hooks": {"PreToolUse": {}}}', /hooks\.PreToolUse is no list/],
  ]) {
    write(SETTINGS, text);
    left(reason);
  }
  rmSync(join(root, SETTINGS));
  symlinkSync(join(scratch, "elsewhere.json"), join(root, SETTINGS));
  left(/no regular file/);
});

test(".gitattributes: the line is added once, and a merge rule of the team stays the only one", () => {
  const attributes = (text) => {
    write(".gitattributes", text);
    return sharedEntries(root, []).writes.get(".gitattributes")?.toString("utf8") ?? null;
  };
  assert.equal(attributes("*.png binary"), "*.png binary\nlog.md merge=union\n");
  assert.equal(attributes("*.png binary\r\n"), "*.png binary\r\nlog.md merge=union\r\n");
  assert.equal(attributes("log.md text\n"), "log.md text\nlog.md merge=union\n");
  for (const own of ["log.md merge=union\n", "/log.md text merge=ours\n", "log.md -merge\n"]) assert.equal(attributes(own), null, own);
});

describe("setup", () => {
  let env;
  beforeEach(() => {
    mkdirSync(join(scratch, "home"));
    env = gitEnv(join(scratch, "home"));
    rmSync(root, { recursive: true });
  });

  const setup = (args = []) => spawnSync(process.execPath, [BIN, root, ...args, "--non-interactive", "--authorize"], { encoding: "utf8", env });
  function done(args) {
    const result = setup(args);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return result.stdout;
  }
  /** Setup, then once more with the approval of every diff the first run shows. */
  function approved() {
    const first = setup();
    assert.equal(first.status, 2, first.stdout);
    return done([...first.stdout.matchAll(/^approval required: (\S+)\n[\s\S]*?^ {2}before_sha256=(\w+)\n {2}after_sha256=(\w+)$/gm)]
      .flatMap(([, path, before, after]) => ["--approve-change", `${path}=${before}:${after}`]));
  }
  const NEW = ["--host", "claude-code", "--mode", "workspace", "--primary-name", "docs", "--initial-commit"];
  const RECORD = ".agentic-factory/managed.json";
  const forget = () => write(RECORD, `${JSON.stringify({ ...JSON.parse(read(RECORD)), entries: undefined }, null, 2)}\n`);

  test("a new Documentation Repo has all entries, and the installed hook lists its pages", () => {
    done(NEW);
    assert.deepEqual(JSON.parse(read(SETTINGS)), { hooks: HOOKS });
    assert.deepEqual(Object.keys(JSON.parse(read(SETTINGS)).hooks), Object.keys(HOOKS));
    assert.equal(read(".gitattributes"), "log.md merge=union\n");
    assert.deepEqual(loadEntries(root), IDS);
    assert.equal(git(root, ["ls-files", SETTINGS, ".gitattributes"], env), `${SETTINGS}\n.gitattributes`, "part of the first commit");
    assert.match(done(), /Nothing to change/);

    write("knowledge/notes/first.md", "---\ntype: note\ndescription: What we know first.\n---\n");
    const hook = spawnSync("sh", ["-c", JSON.parse(read(SETTINGS)).hooks.SessionStart[0].hooks[0].command],
      { cwd: scratch, encoding: "utf8", env: { ...env, CLAUDE_PROJECT_DIR: root } });
    assert.equal(hook.status, 0, hook.stderr);
    assert.match(hook.stdout, /^knowledge\/notes\/\n- first\.md: What we know first\.$/m);
  });

  test("an existing Documentation Repo gets them once: what the team removes stays away", () => {
    done(NEW);
    // As a setup before this entry left it, with hooks of the team.
    forget();
    write(SETTINGS, OWN);
    rmSync(join(root, ".gitattributes"));
    approved();
    addedLines(OWN, read(SETTINGS));
    assert.deepEqual(Object.keys(JSON.parse(read(SETTINGS)).hooks), ["SessionStart", "UserPromptSubmit", "PreToolUse"]);
    assert.deepEqual(loadEntries(root), IDS);

    write(SETTINGS, OWN);
    rmSync(join(root, ".gitattributes"));
    assert.match(done(), /Nothing to change/);
    assert.equal(read(SETTINGS), OWN);
    assert.equal(existsSync(join(root, ".gitattributes")), false);
  });

  test("a broken settings.json holds up only its own entries", () => {
    done(NEW);
    forget();
    write(SETTINGS, "{ broken\n");
    assert.match(approved(), /^skipped: \.claude\/settings\.json lacks entries of the factory .*; the file is left unchanged$/m);
    assert.equal(read(SETTINGS), "{ broken\n");
    assert.deepEqual(loadEntries(root), ["gitattributes:log-union"]);
  });

  test("--approve-managed: without a question into a committed file, not into one with uncommitted changes", () => {
    done(NEW);
    forget();
    write(SETTINGS, OWN);
    git(root, ["rm", "-q", "--cached", ".gitattributes"], env);
    git(root, ["commit", "-q", "-m", "own hooks", "--", SETTINGS, RECORD, ".gitattributes"], env);
    write(".gitattributes", "*.png binary\n"); // new, and not known to Git
    const update = () => done(["--approve-managed", "--no-sync"]);
    assert.match(update(), /^skipped: \.gitattributes lacks entries of the factory \(gitattributes:log-union\): it has uncommitted changes; the file is left unchanged$/m);
    assert.ok(addedLines(OWN, read(SETTINGS)).length > 0);
    assert.equal(read(".gitattributes"), "*.png binary\n");
    assert.deepEqual(loadEntries(root), IDS.slice(1));

    git(root, ["add", "-A"], env);
    git(root, ["commit", "-q", "-m", "all"], env);
    update();
    assert.equal(read(".gitattributes"), "*.png binary\nlog.md merge=union\n");
    assert.deepEqual(loadEntries(root), IDS);
  });

  test("a single repository and another host get none", () => {
    initWithCommit(root, env);
    done(["--host", "claude-code"]);
    for (const path of [SETTINGS, ".gitattributes"]) assert.equal(existsSync(join(root, path)), false, path);
    assert.equal("entries" in JSON.parse(read(RECORD)), false);

    rmSync(root, { recursive: true });
    done(["--host", "codex-cli", ...NEW.slice(2)]);
    for (const path of [SETTINGS, ".gitattributes"]) assert.equal(existsSync(join(root, path)), false, path);
  });
});
