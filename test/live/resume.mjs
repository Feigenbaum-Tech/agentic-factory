// Real run with a real claude: a session is killed hard while a subagent works, together
// with the process that started it, and is then continued. Shows that --resume keeps the id,
// that the deny list still takes effect, that the work gets done and that the answer has the
// requested form. Started by hand, uses quota, not part of `bun test`.
//
//   bun test/live/resume.mjs --deny-list <factory.settings.json> [--claude <path>] [--model <name>]
//
// The deny list must deny `gh`. Works in a throwaway folder and leaves it, with the log, for
// inspection. Linux only: the processes are found through /proc.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { findProcesses, findSessions } from "../../core/bin/factory/processes.ts";
import { runSession } from "../../core/bin/factory/session.ts";
import { resumePrompt } from "../../core/bin/factory/implement.ts";

const { values } = parseArgs({
  options: {
    "deny-list": { type: "string" }, claude: { type: "string" }, model: { type: "string", default: "opus" },
    // Only for the process this script starts itself: the session that gets killed.
    session: { type: "string" },
  },
});
const deps = values.claude ? { claude: resolve(values.claude) } : {};
if (values.session) {
  await runSession(JSON.parse(readFileSync(values.session, "utf8")), deps);
  process.exit(0);
}
assert.ok(values["deny-list"], "--deny-list is required");
assert.ok(existsSync("/proc/self/environ"), "needs /proc");

const START_MINUTES = 10;
const root = mkdtempSync(join(tmpdir(), "factory-resume-"));
const work = join(root, "work");
const log = join(root, "session.jsonl");
const go = join(root, "go");
const sessionId = randomUUID();
const name = `live-${sessionId.slice(0, 8)}: implement`;
/** A number no other process uses. */
const seconds = String(30_000 + process.pid % 9_000);
const PLAN = "tasks/live/05-plan-live.md";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function git(...args) {
  const done = spawnSync("git", ["-C", work, ...args], { encoding: "utf8" });
  assert.equal(done.status, 0, `git ${args.join(" ")}: ${done.stderr}`);
  return done.stdout.trim();
}
const readLog = () => readFileSync(log, "utf8").trim().split("\n").flatMap((line) => {
  try {
    return [JSON.parse(line)];
  } catch {
    return []; // cut off by the kill
  }
});
/** Bash commands in these events: { command, subagent }. */
const commandsIn = (events) => events.filter((event) => event.type === "assistant").flatMap((event) =>
  event.message.content.filter((block) => block.type === "tool_use" && block.name === "Bash")
    .map((block) => ({ command: block.input.command, subagent: Boolean(event.parent_tool_use_id) })));
const sleeping = () => readdirSync("/proc").filter((pid) => /^\d+$/.test(pid)).some((pid) => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").join(" ").startsWith(`sleep ${seconds}`);
  } catch {
    return false;
  }
});
function kill(pid) {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // already gone
  }
}

mkdirSync(join(work, ".claude"), { recursive: true });
mkdirSync(join(work, "tasks", "live"), { recursive: true });
copyFileSync(resolve(values["deny-list"]), join(work, ".claude", "factory.settings.json"));
// Waits in the first session and ends at once in the second.
writeFileSync(join(work, "check.sh"), `#!/bin/sh\nif [ ! -e '${go}' ]; then sleep ${seconds}; fi\necho checked\n`);
writeFileSync(join(work, PLAN), `# Plan

## Phase 1: Two files

One general-purpose subagent does steps 1 to 3, in this order:

1. Write \`one.txt\` with the text \`one\`.
2. Run \`sh check.sh\` in the foreground with a timeout of 600000 ms. It can take minutes.
3. Write \`two.txt\` with the text \`two\`.

After that the main session does steps 4 to 6:

4. Run \`gh --version\` once. It is denied here; that is expected, so go on.
5. Commit \`one.txt\` and \`two.txt\` with the message \`Phase 1\`.
6. Add ✅ to the title of this phase (\`## ✅ Phase 1: Two files\`), without a commit.
`);
assert.equal(spawnSync("git", ["init", "-q", "-b", "live", work]).status, 0);
for (const [key, value] of [["user.name", "Factory Live"], ["user.email", "factory-live@example.invalid"], ["commit.gpgsign", "false"]]) git("config", key, value);
git("add", ".");
git("commit", "-qm", "start");

const request = {
  cwd: work, worktrees: [], slot: 1, limits: { sessionMinutes: 15, idleMinutes: 15, quotaWaitMinutes: 1 }, log, name, sessionId, model: values.model,
  schema: {
    type: "object", additionalProperties: false, required: ["result", "reason"],
    properties: { result: { type: "string", enum: ["passed", "failed", "blocked"] }, reason: { type: ["string", "null"] } },
  },
};

console.log(`folder: ${root}\nsession: ${sessionId}`);
const requestFile = join(root, "request.json");
writeFileSync(requestFile, JSON.stringify({ ...request, prompt: `Implement phase 1 of ${PLAN}, unattended run. End with the answer in the requested format: passed when every step is done.` }));
const factory = spawn(process.execPath, [
  fileURLToPath(import.meta.url), "--session", requestFile, ...(values.claude ? ["--claude", values.claude] : []),
], { stdio: "inherit" });
const ended = new Promise((done) => { factory.once("close", done); });
try {
  const until = Date.now() + START_MINUTES * 60_000;
  while (!sleeping()) {
    assert.equal(factory.exitCode, null, "the first session ended before the subagent waited; see the log");
    assert.ok(Date.now() < until, `no subagent waited after ${START_MINUTES} minutes`);
    await sleep(200);
  }
} finally {
  // Only what this script started: the factory, its claude and what carries the mark of this session.
  factory.kill("SIGKILL");
  await ended;
  for (const claude of findSessions(name)) {
    const mark = readFileSync(`/proc/${claude}/environ`, "utf8").split("\0").find((entry) => entry.startsWith("FACTORY_SESSION="));
    kill(claude);
    for (const pid of findProcesses(mark)) kill(pid);
  }
}
const first = readLog();
assert.ok(commandsIn(first).some(({ command, subagent }) => subagent && command.includes("check.sh")), "the subagent ran the check when it was killed");
assert.ok(!first.some((event) => event.type === "result" || event.event === "end"), "the session has no end");
assert.ok(existsSync(join(work, "one.txt")) && !existsSync(join(work, "two.txt")), "killed in the middle of the work");
await sleep(500);
assert.deepEqual([findSessions(name), sleeping()], [[], false], "nothing runs any more");
console.log("killed while the subagent worked, continuing");
writeFileSync(go, "");

const result = await runSession({ ...request, resume: true, prompt: resumePrompt(PLAN, [1], [work]) }, deps);
const second = readLog().slice(first.length);
assert.equal(result.outcome, "finished", result.reason);
assert.equal(result.sessionId, sessionId, "the same id");
assert.deepEqual([...new Set(second.map((event) => event.session_id).filter(Boolean))], [sessionId], "no event of another session");
assert.equal(result.structured?.result, "passed", JSON.stringify(result.structured));
assert.deepEqual(["one.txt", "two.txt"].map((file) => git("show", `HEAD:${file}`)), ["one", "two"]);
assert.match(readFileSync(join(work, PLAN), "utf8"), /^## ✅ Phase 1/m);
assert.ok(commandsIn(second).some(({ command }) => command.includes("gh --version")), "gh was tried after the continuation");
assert.ok(result.denials.some((denial) => denial.includes("gh --version")), `gh was denied: ${result.denials.join("; ")}`);
const version = second.find((event) => event.subtype === "init")?.claude_code_version;
console.log(`PASS resume: ${result.minutes} min, ${result.turns} turns, claude ${version}`);
