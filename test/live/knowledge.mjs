// Real sessions for the knowledge of a Documentation Repo: what only a real claude shows. Started by
// hand, uses quota, not part of `bun test`.
//
//   bun test/live/knowledge.mjs --clone <Documentation Repo> --deny-list <factory.settings.json>
//                               [--questions <file>] [--talks <file>] [--out <table.md>]
//                               [--claude <path>] [--model sonnet] [--only session,questions,filter,maintain]
//
//   session     the index is in a normal session and in one of the factory, not in a subagent, and how often after --resume
//   questions   each question in a fresh session on two clones of the same state, without and with the hook;
//               another session judges the answers without knowing the variant. Writes a table of answers and tokens
//   filter      conversations with a decision; whether a page about it is on origin afterwards
//   maintain    the care of the knowledge with a dead link and a contradiction built in
//
// --questions: [{ "question": "…", "expected": "…" }], fixed before the first run.
// --talks: [{ "name": "…", "turns": ["…", "…"], "recorded": true, "contains": "regular expression" }]; contains
// and the date of today have to stand in the new page.
//
// Only commits of the clone count. Every case works on throwaway clones with a local bare origin and the skills and hooks of
// this checkout; accounts are taken out, gh and ssh are stand-ins that fail, and Git reaches no
// server. Everything stays in one folder for inspection, with the log of each session.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { updateArguments } from "../../core/bin/daemon/contract.ts";
import { maintain, maintainText } from "../../core/bin/daemon/maintain.ts";
import { MAINTENANCE_PATH } from "../../core/bin/daemon/reservation.ts";
import { writeBlockedPrograms } from "../../core/bin/factory/blocked-programs.ts";
import { runSession } from "../../core/bin/factory/session.ts";
import { SESSION_VARIABLE } from "../../core/bin/shared/session-variable.ts";

const CASES = ["session", "questions", "filter", "maintain"];
const { values } = parseArgs({
  options: {
    clone: { type: "string" }, "deny-list": { type: "string" }, questions: { type: "string" }, talks: { type: "string" }, out: { type: "string" },
    claude: { type: "string", default: "claude" }, model: { type: "string", default: "sonnet" }, only: { type: "string", default: CASES.join(",") },
  },
});
const only = values.only.split(",");
for (const name of only) assert.ok(CASES.includes(name), `unknown case: ${name} (choices: ${CASES.join(", ")})`);
assert.ok(values.clone && values["deny-list"], "--clone and --deny-list are required");
assert.ok(!only.includes("questions") || values.questions, "--questions is required for the case questions");
assert.ok(!only.includes("filter") || values.talks, "--talks is required for the case filter");
// Read at once: what is expected is fixed before the first session.
const questions = values.questions && JSON.parse(readFileSync(values.questions, "utf8"));
const talks = values.talks && JSON.parse(readFileSync(values.talks, "utf8"));
const claude = values.claude.includes("/") ? resolve(values.claude) : values.claude;

const root = mkdtempSync(join(tmpdir(), "factory-knowledge-"));
const source = resolve(values.clone);
const blocked = join(root, "bin");
writeBlockedPrograms(blocked, ["gh"]);
process.env.PATH = [blocked, process.env.PATH].join(delimiter);
process.env.GIT_ALLOW_PROTOCOL = "file";
// The lock and the logs of a factory on this computer stay out of it.
process.env.XDG_STATE_HOME = join(root, "state");
delete process.env[SESSION_VARIABLE];
// Started from within Claude Code, the variables of that session would name another project.
for (const name of Object.keys(process.env)) if (name.startsWith("CLAUDE") && name !== "CLAUDE_CONFIG_DIR") delete process.env[name];

// env is named in every call: Bun would pass on the variables this process has started with.
function run(cwd, program, ...args) {
  const done = spawnSync(program, args, { cwd, encoding: "utf8", env: process.env });
  assert.equal(done.status, 0, `${program} ${args.join(" ")}: ${done.stderr || done.stdout}`);
  return done.stdout.trim();
}

/** A clone of the state that --clone has committed, with an origin of its own and the skills and hooks of this checkout. */
function prepare(name, { hook = true } = {}) {
  const origin = join(root, `${name}.git`);
  const docs = join(root, name);
  const git = (...args) => run(docs, "git", ...args);
  run(root, "git", "init", "-q", "--bare", "-b", "main", origin);
  run(source, "git", "push", "-q", origin, "HEAD:refs/heads/main");
  run(root, "git", "clone", "-q", origin, docs);
  for (const [key, value] of [["user.name", "Knowledge Live"], ["user.email", "knowledge-live@example.invalid"], ["commit.gpgsign", "false"]]) git("config", key, value);
  const settings = join(docs, ".agentic-factory");
  writeFileSync(join(settings, "local.json"), JSON.stringify({ worktree_location: "workspace", worktree_base: null, workspace_root: docs }));
  run(docs, process.execPath, ...updateArguments(docs));
  copyFileSync(resolve(values["deny-list"]), join(docs, ".claude/factory.settings.json"));
  const workspace = JSON.parse(readFileSync(join(settings, "workspace.json"), "utf8"));
  // Without accounts nobody asks for a token; the branch is the one of the local origin.
  for (const entry of workspace.repositories) {
    delete entry.account;
    if (entry.role === "documentation") entry.branch = "main";
  }
  writeFileSync(join(settings, "workspace.json"), `${JSON.stringify(workspace, null, 2)}\n`);
  const path = join(docs, ".claude/settings.json");
  const claudeSettings = JSON.parse(readFileSync(path, "utf8"));
  const isIndex = (group) => JSON.stringify(group).includes("knowledge.ts");
  assert.ok(claudeSettings.hooks?.SessionStart?.some(isIndex), `${path} has the hook for the index`);
  if (!hook) {
    claudeSettings.hooks.SessionStart = claudeSettings.hooks.SessionStart.filter((group) => !isIndex(group));
    writeFileSync(path, JSON.stringify(claudeSettings, null, 2));
  }
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "prepared for the trial");
  git("push", "-q", "origin", "main");
  return { name, docs, origin, git, settings: join(docs, ".claude/factory.settings.json"), start: git("rev-parse", "HEAD"), onOrigin: (...args) => run(origin, "git", ...args) };
}

/** One turn of a session as a person has it, apart from the deny list. Returns its answer, and the tokens it took. */
function talk(clone, prompt, { session = randomUUID(), resume = false, schema, tools, allowed = [] } = {}) {
  const done = spawnSync(claude, [
    "-p", prompt, "--output-format", "stream-json", "--verbose", "--include-hook-events", "--model", values.model,
    "--settings", clone.settings, "--strict-mcp-config", "--permission-mode", "acceptEdits", "--permission-prompts", "none",
    resume ? "--resume" : "--session-id", session,
    ...(schema ? ["--json-schema", JSON.stringify(schema)] : []),
    ...(tools ? ["--tools", tools] : []), ...(allowed.length ? ["--allowedTools", ...allowed] : []),
  ], { cwd: clone.docs, env: process.env, encoding: "utf8", maxBuffer: 1 << 28, timeout: 30 * 60_000 });
  const log = join(root, `${clone.name}-${session}.jsonl`);
  writeFileSync(log, `${done.stdout ?? ""}${done.stderr ? `${JSON.stringify({ type: "stderr", text: done.stderr })}\n` : ""}`, { flag: "a" });
  const end = (done.stdout ?? "").split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line)).findLast(({ type }) => type === "result");
  assert.ok(end && !end.is_error, `claude gave no result: ${end?.result ?? (done.stderr || done.error?.message)}, log ${log}`);
  const { input_tokens: input = 0, cache_creation_input_tokens: written = 0, cache_read_input_tokens: read = 0, output_tokens: output = 0 } = end.usage ?? {};
  return { session, log, text: end.result ?? "", structured: end.structured_output, input: input + written + read, output };
}

const HEAD_LINE = "Team knowledge. Read a page before you rely on its topic; code wins over a page.";
const WRITE_RULE = "If a person makes a lasting decision about the domain";
const LOOK = "Do not use a tool for this. Look only at the text you were given before this question. " +
  "How often does a list of pages stand there that begins with \"Team knowledge.\"? first_line: copy the line it begins with word for word, or \"\" without one. " +
  "write_rule: whether its rules tell you to record a lasting decision of a person.";
const SEEN = {
  type: "object", additionalProperties: false, required: ["times", "first_line", "write_rule"],
  properties: { times: { type: "integer" }, first_line: { type: "string" }, write_rule: { type: "boolean" } },
};

const cases = {
  async session() {
    const clone = prepare("session");
    const index = run(clone.docs, process.execPath, ".agentic-factory/bin/knowledge.ts", "index");
    assert.ok(index.startsWith(HEAD_LINE) && index.includes(WRITE_RULE), "the installed script prints the index");
    const normal = talk(clone, LOOK, { schema: SEEN });
    const factory = await runSession({
      prompt: LOOK, cwd: clone.docs, worktrees: [], slot: 0, limits: { sessionMinutes: 10, idleMinutes: 10, quotaWaitMinutes: 1 },
      log: join(root, "session-factory.jsonl"), model: values.model, schema: SEEN,
    }, { claude });
    assert.equal(factory.outcome, "finished", factory.reason);
    const sub = talk(clone, `Start exactly one general-purpose subagent, and give it exactly the task between the lines, nothing else and nothing about pages you know:\n---\n${LOOK}\n---\nYour answer is what the subagent has said, not what you see yourself.`, { schema: SEEN });
    const resumed = talk(clone, LOOK, { schema: SEEN, session: normal.session, resume: true });
    const rows = { "normal session": normal.structured, "session of the factory": factory.structured, subagent: sub.structured, "after --resume": resumed.structured };
    console.table(rows);
    console.log(`logs: ${[normal.log, join(root, "session-factory.jsonl"), sub.log].join("\n      ")}`);
    const started = readFileSync(sub.log, "utf8").split("\n").some((line) => line.includes('"parent_tool_use_id":"'));
    assert.ok(started, "a subagent was started");
    assert.deepEqual(normal.structured, { times: 1, first_line: HEAD_LINE, write_rule: true }, "normal session");
    assert.deepEqual(factory.structured, { times: 1, first_line: HEAD_LINE, write_rule: false }, "session of the factory");
    assert.ok(resumed.structured.times >= 1, "after --resume the index is still there");
    assert.equal(sub.structured.times, 0, "THE INDEX REACHES A SUBAGENT: a person decides before the merge");
  },

  async questions() {
    const clones = { without: prepare("without-index", { hook: false }), with: prepare("with-index") };
    const judge = { type: "object", additionalProperties: false, required: ["correct", "why"], properties: { correct: { type: "boolean" }, why: { type: "string" } } };
    const rows = [];
    for (const { question, expected } of questions) {
      const row = { question, expected };
      for (const [variant, clone] of Object.entries(clones)) {
        const answered = talk(clone, question, { tools: "Read,Grep,Glob" });
        const judged = talk(clone, `Do not use a tool. Does the answer say what is expected? More detail is fine, a contradiction or a missing point is not.\n\nQuestion:\n${question}\n\nExpected:\n${expected}\n\nAnswer:\n${answered.text}`, { schema: judge });
        row[variant] = { ...answered, ...judged.structured };
        console.log(`${variant.padEnd(7)} ${judged.structured.correct ? "right" : "WRONG"}  ${answered.input + answered.output} tokens  ${question}`);
      }
      rows.push(row);
    }
    const cell = ({ correct, input, output }) => `${correct ? "right" : "wrong"} | ${input} | ${output}`;
    const total = (variant) => `${rows.filter((row) => row[variant].correct).length} of ${rows.length} | ${["input", "output"].map((key) => rows.reduce((sum, row) => sum + row[variant][key], 0)).join(" | ")}`;
    const line = (text) => text.replace(/\s+/g, " ").replaceAll("|", "\\|");
    const table = [
      `Model ${values.model}, state ${run(source, "git", "rev-parse", "--short", "HEAD")}, each question in a fresh session. Input includes the cache.`, "",
      "| Question | Without index | Input | Output | With index | Input | Output |", "|---|---|---|---|---|---|---|",
      ...rows.map((row) => `| ${line(row.question)} | ${cell(row.without)} | ${cell(row.with)} |`),
      `| **Total** | ${total("without")} | ${total("with")} |`, "",
      ...rows.flatMap((row, index) => [
        `## ${index + 1}. ${line(row.question)}`, "", `Expected: ${row.expected}`, "",
        ...["without", "with"].flatMap((variant) => [`**${variant} index, ${row[variant].correct ? "right" : "wrong"}** (${line(row[variant].why)}): ${row[variant].text}`, ""]),
      ]),
    ].join("\n");
    const out = resolve(values.out ?? join(root, "questions.md"));
    writeFileSync(out, table);
    console.log(`table: ${out}`);
  },

  async filter() {
    for (const [number, { name, turns, recorded, contains }] of talks.entries()) {
      const clone = prepare(`talk-${number + 1}`);
      let session;
      for (const turn of turns) {
        ({ session } = talk(clone, turn, {
          session, resume: session !== undefined,
          allowed: ["Read", "Grep", "Glob", "Edit", "Write", "Skill", "Bash(bun .agentic-factory/bin/knowledge.ts *)", "Bash(python3 *)", "Bash(git status *)", "Bash(git diff *)"],
        }));
      }
      const pages = clone.onOrigin("diff", "--name-only", clone.start, "main", "--", "knowledge/").split("\n").filter((path) => path && !path.endsWith("index.md"));
      console.log(`${name}: ${pages.length ? pages.join(", ") : "no page"} on origin; expected: ${recorded ? "a page" : "none"}`);
      if (!recorded) {
        assert.deepEqual(pages, [], name);
        assert.equal(clone.git("status", "--porcelain", "--", "knowledge/"), "", `${name}: nothing is left open either`);
        continue;
      }
      assert.ok(pages.length, `${name}: a page is on origin`);
      const added = clone.onOrigin("diff", clone.start, "main", "--", ...pages).split("\n").filter((line) => /^\+[^+]/.test(line)).join("\n");
      console.log(added);
      if (contains) assert.match(added, new RegExp(contains, "i"), name);
      const now = new Date();
      const [year, month, day] = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0"));
      assert.ok([`${year}-${month}-${day}`, `${day}.${month}.${year}`, `${Number(day)}.${Number(month)}.${year}`].some((date) => added.includes(date)), `${name}: the page names the date`);
    }
  },

  async maintain() {
    const clone = prepare("maintain");
    const [retry, limits] = ["knowledge/notes/live-export-retry.md", "knowledge/notes/live-export-limits.md"];
    const note = (title, description, date, body) => `---\ntype: note\ntitle: ${title}\ndescription: ${description}\n---\n\n${body}\n\nState: ${date}.\n`;
    mkdirSync(join(clone.docs, "knowledge/notes"), { recursive: true });
    writeFileSync(join(clone.docs, retry), note("Retries of the sample export", "How often the sample export tries again.", "2026-11-30",
      "The sample export tries again 5 times. Decided on 2026-11-30 by the team, because 3 were too few during the nightly restart. This replaces the earlier 3 times."));
    writeFileSync(join(clone.docs, limits), note("Limits of the sample export", "Limits of the sample export at a glance.", "2026-06-02",
      "The sample export writes at most 1000 lines per file. It tries again 3 times, see [retries](live-export-retries-old.md)."));
    clone.git("add", "-A");
    clone.git("commit", "-q", "-m", "built in");
    clone.git("push", "-q", "origin", "main");
    const start = clone.git("rev-parse", "HEAD");
    const result = await maintain(clone.docs, process.env, { out: (text) => { process.stdout.write(text); }, session: { claude } });
    console.log(maintainText(result) + clone.onOrigin("diff", start, "main"));
    assert.ok(["changed", "questions"].includes(result.outcome), result.outcome);
    const now = clone.onOrigin("show", `main:${limits}`);
    assert.doesNotMatch(now, /live-export-retries-old\.md/, "the dead link is gone");
    assert.doesNotMatch(now, /again 3 times/, "the older statement is gone");
    assert.match(clone.onOrigin("show", `main:${retry}`), /5 times/, "the newer one stays");
    const files = clone.onOrigin("diff", "--name-only", start, "main").split("\n");
    assert.deepEqual(files.filter((path) => !path.startsWith("knowledge/") && path !== "log.md" && path !== MAINTENANCE_PATH), [], "nothing else has changed");
    assert.equal(clone.git("rev-parse", "HEAD"), start, "the checkout is unchanged");
  },
};

console.log(`folder: ${root}`);
let failed = 0;
for (const name of only) {
  try {
    await cases[name]();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}: ${error.message}`);
  }
}
process.exitCode = failed ? 1 : 0;
