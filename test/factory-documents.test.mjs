// The documents of a run: which session starts after which, what has to be there after each, what
// is on origin, and where the run ends. With stand-ins for claude and gh, in this process.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { interruptedSession } from "../core/bin/factory/run-log.ts";
import { runTask } from "../core/bin/factory/run-task.ts";
import { taskExit, taskText } from "../core/bin/factory/task-text.ts";
import { installFakeGh } from "./fixtures/fake-gh.mjs";
import { fastClock } from "./fixtures/fast-clock.mjs";
import { init, quotaFar, result } from "./fixtures/session-events.mjs";
import { setupTaskWorkspace } from "./fixtures/task-workspace.mjs";
import { git, pushCommit } from "./fixtures/workspace-repos.mjs";

const FAKE = fileURLToPath(new URL("fixtures/fake-claude.mjs", import.meta.url));
const SLUG = `60-export-${randomUUID().slice(0, 8)}`;
const NAMES = { questions: "02-research-questions-export.md", research: "03-research-export.md", design: "04-design-discussion-export.md" };
const saved = { ...process.env };

let ws;
let env;
let base;
let codeBase;

const folder = () => join(ws.docs, "tasks", SLUG);
const calls = () => (existsSync(join(ws.scratch, "calls")) ? readFileSync(join(ws.scratch, "calls"), "utf8").trimEnd().split("\n").map((line) => JSON.parse(line)) : []);
const steps = () => calls().map(({ step }) => step);
const state = () => JSON.parse(readFileSync(join(folder(), "status.json"), "utf8")).state;
const status = (...args) => assert.equal(ws.task("status", SLUG, ...args).status, 0);
const runs = () => join(env.XDG_STATE_HOME, "agentic-toolkit", "runs");
const clone = () => join(ws.workspace, "repos", "product-a");
const originLog = () => git(join(ws.scratch, "remotes", "team-docs.git"), ["log", "--format=%s", `${base}..main`], ws.env).split("\n").filter(Boolean).reverse();

const answer = (value, reason = null) => ({ line: result({ structured_output: { result: value, reason } }) });
const setState = (value) => ({ run: [process.execPath, join(ws.docs, ".agentic-toolkit/bin/task.ts"), "status", SLUG, "--state", value] });
/** A session that does what its skill does. */
const writes = (step, name = NAMES[step]) => [{ write: [join(folder(), name), `# ${step}\n`] }, setState(step), answer("passed")];
const all = () => ({ questions: writes("questions"), research: writes("research"), design: writes("design") });

async function run(played, options = {}) {
  writeFileSync(join(ws.scratch, "steps.json"), JSON.stringify(Object.fromEntries(Object.entries(played).map(([step, list]) => [step, [{ line: init }, ...list]]))));
  return runTask(ws.docs, SLUG, options, { out: () => {}, session: { env, claude: join(ws.scratch, "bin", "claude"), clock: fastClock({ progressMs: 50 }) } });
}
async function refused(reason, options) {
  await assert.rejects(run(all(), options), (error) => {
    assert.match(error.message, reason);
    return true;
  });
  assert.deepEqual(calls(), [], "claude is not started");
}

before(() => {
  ws = setupTaskWorkspace({
    slug: SLUG, user: "Test User",
    files: { [`tasks/${SLUG}/01-task.md`]: "# Export\n", ".claude/factory.settings.json": JSON.stringify({ permissions: { deny: ["Bash(gh *)"] } }) },
  });
  const bin = join(ws.scratch, "bin");
  mkdirSync(bin);
  // One line for each session: its step, its prompt and whether it was continued.
  writeFileSync(join(bin, "claude.mjs"), `import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(ws.scratch, "calls"))}, JSON.stringify({ step: args[args.indexOf("--name") + 1].split(": ")[1], prompt: args[args.indexOf("-p") + 1], resumed: args.includes("--resume") }) + "\\n");\n`);
  writeFileSync(join(bin, "claude"), `#!/bin/sh\n'${process.execPath}' '${join(bin, "claude.mjs")}' "$@"\nexec '${process.execPath}' '${FAKE}' "$(cat '${join(ws.scratch, "steps.json")}')" "$@"\n`);
  chmodSync(join(bin, "claude"), 0o755);
  installFakeGh(bin, { state: join(ws.scratch, "gh.json"), remotes: join(ws.scratch, "remotes") });
  env = { ...ws.env, PATH: [bin, "/usr/bin", "/bin"].join(delimiter), XDG_STATE_HOME: join(ws.scratch, "state") };
  Object.assign(process.env, env);
  base = git(ws.docs, ["rev-parse", "HEAD"], ws.env);
  codeBase = git(clone(), ["rev-parse", "HEAD"], ws.env);
});

after(() => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  rmSync(ws.scratch, { recursive: true, force: true });
});

beforeEach(() => {
  git(ws.docs, ["reset", "-q", "--hard", base], ws.env);
  git(ws.docs, ["clean", "-qfd"], ws.env);
  git(ws.docs, ["push", "-q", "--force", "origin", "main"], ws.env);
  git(clone(), ["reset", "-q", "--hard", codeBase], ws.env);
  git(clone(), ["clean", "-qfd"], ws.env);
  rmSync(join(ws.docs, ".agentic-toolkit/sessions.jsonl"), { force: true });
  for (const path of ["calls", "state"]) rmSync(join(ws.scratch, path), { recursive: true, force: true });
});

const posix = { skip: process.platform === "win32" };

describe("factory.ts run: documents", posix, () => {
  test("rpi: questions, research and the draft follow each other, each is pushed, and then it is a person's turn", async () => {
    const value = await run(all());
    assert.deepEqual(value, { outcome: "handed_over", pulls: [], openForHuman: [], documents: Object.values(NAMES), next: "Clear the questions, then /create-plan" });
    assert.deepEqual(calls(), [
      { step: "questions", prompt: `/create-research-questions ${SLUG}, unattended run`, resumed: false },
      { step: "research", prompt: `/create-research ${SLUG}, questions tasks/${SLUG}/${NAMES.questions}, unattended run`, resumed: false },
      { step: "design", prompt: `/create-design-discussion ${SLUG}, unattended run`, resumed: false },
    ]);
    assert.equal(state(), "design");
    assert.deepEqual(originLog(), [`${SLUG}: research questions`, `${SLUG}: research`, `${SLUG}: design discussion`]);
    assert.equal(taskExit(value), 0);
    assert.match(taskText(SLUG, value), new RegExp(`handed over\n  tasks/${SLUG}/02-.*\n.*\n.*\n  next: Clear the questions`));
  });

  test("prd: it ends after the research", async () => {
    status("--workflow", "prd");
    const value = await run(all());
    assert.deepEqual([value.outcome, value.documents, value.next, steps()], ["handed_over", [NAMES.questions, NAMES.research], "/create-prd", ["questions", "research"]]);
  });

  test("it begins at the state of the task; the newest questions count", async () => {
    for (const name of [NAMES.questions, "05-research-questions-again.md"]) writeFileSync(join(folder(), name), "# Q\n");
    status("--state", "questions");
    await run({ research: writes("research", "06-research-export.md"), design: writes("design", "07-design-discussion-export.md") });
    assert.deepEqual(steps(), ["research", "design"]);
    assert.match(calls()[0].prompt, /questions tasks\/\S+\/05-research-questions-again\.md, unattended run$/);
    assert.equal(originLog()[0], `${SLUG}: task files before the run`);
  });

  test("a step that fails, or says passed without its document or state: no other step starts, the reason is named", async () => {
    for (const [research, reason] of [
      [[answer("failed", "no source")], /^no source$/], [[answer("blocked", "a repository is missing")], /^a repository is missing$/],
      [[setState("research"), answer("passed")], /there is no new research in tasks\//],
      [[{ write: [join(folder(), NAMES.research), "x\n"] }, answer("passed")], /the task is at questions, not research$/],
    ]) {
      git(ws.docs, ["reset", "-q", "--hard", base], ws.env);
      git(ws.docs, ["push", "-q", "--force", "origin", "main"], ws.env);
      rmSync(join(ws.scratch, "calls"), { force: true });
      const value = await run({ ...all(), research });
      assert.equal(value.outcome, "blocked", String(reason));
      assert.match(value.reason, reason);
      assert.deepEqual(steps(), ["questions", "research"]);
      assert.equal(git(ws.docs, ["status", "--porcelain"], ws.env), "", "what is there is pushed");
    }
  });

  test("freestyle, no workflow or a step of a person: nothing starts and the message names what to do", async () => {
    status("--state", "design");
    await refused(/is at design, and the next step is yours: Clear the questions, then \/create-plan$/);
    status("--workflow", "freestyle");
    await refused(/has the workflow freestyle, .*: the factory starts nothing there\. Choose one with: .*\/task\.ts status \S+ --workflow rpi/);
    const path = join(folder(), "status.json");
    const { workflow: _, ...older } = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify(older));
    await refused(/as every task without one/);
  });

  test("a run that was begun before and has its documents hands them over; at another step of a person it does not", async () => {
    writeFileSync(join(folder(), NAMES.design), "# D\n");
    status("--state", "design");
    const value = await run({}, { begun: true });
    assert.deepEqual([value.outcome, value.documents, calls()], ["handed_over", [NAMES.design], []]);
    assert.deepEqual(originLog(), [`${SLUG}: task files before the run`], "an interrupted run had not pushed them");
    status("--workflow", "prd");
    await refused(/the next step is yours/, { begun: true });
  });
});

describe("factory.ts run: clones and interruptions", posix, () => {
  test("a clone that is behind is brought up to origin; one with changes or on another branch keeps the session from starting", async () => {
    const seed = join(ws.scratch, "seed-a");
    git(ws.scratch, ["clone", "-q", join(ws.scratch, "remotes", "product-a.git"), seed], ws.env);
    const newer = pushCommit({ seed }, "newer.txt", "newer\n", ws.env);
    writeFileSync(join(clone(), "mine.txt"), "x\n");
    await refused(/^product-a has local changes in \S+product-a; commit or discard them$/);
    rmSync(join(clone(), "mine.txt"));
    git(clone(), ["switch", "-q", "-c", "mine"], ws.env);
    await refused(/^product-a is on mine, not on main/);
    git(clone(), ["switch", "-q", "main"], ws.env);
    git(clone(), ["branch", "-q", "-D", "mine"], ws.env);
    await run({ questions: [answer("failed", "no")] });
    assert.equal(git(clone(), ["rev-parse", "HEAD"], ws.env), newer);
  });

  test("interrupted after the state was set: the same session goes on, then the next step follows", async () => {
    status("--state", "questions");
    const cut = await run({ research: [...writes("research").slice(0, 2), ...quotaFar.slice(1).map((line) => ({ line })), { exit: 1 }] });
    assert.equal(cut.outcome, "quota");
    assert.equal(state(), "research");
    const value = await run({ research: [answer("passed")], design: writes("design") });
    assert.equal(value.outcome, "handed_over", value.reason);
    assert.deepEqual(calls().map(({ step, resumed }) => [step, resumed]), [["research", false], ["research", true], ["design", false]]);
  });

  test("a person has worked on a document since then: the interrupted session is not continued", () => {
    mkdirSync(runs(), { recursive: true });
    writeFileSync(join(runs(), `${SLUG}-20261228T100000.jsonl`), `${JSON.stringify({ event: "session_start", step: "research", session: "mine" })}\n`);
    const link = (session, step, more) => ({ at: "", kind: "task", slug: SLUG, session, step, ...more });
    for (const [later, expected] of [
      [[], "mine"], [[link("other", "research")], null], [[link("other", "plan")], null], [[link("other", "implement p1")], null],
      [[link("other", "design", { from: "state" })], "mine"], [[link("other", "comments")], "mine"],
    ]) assert.equal(interruptedSession(runs(), SLUG, [link("mine", "research"), ...later])?.session ?? null, expected, JSON.stringify(later));
  });
});
