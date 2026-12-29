// The documents of a run: which session starts after which, what has to be there after each, what
// is on origin, and where the run ends. With stand-ins for claude and gh, in this process.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { incompleteDocument, interruptedSession } from "../core/bin/factory/run-log.ts";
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
const docsRemote = () => join(ws.scratch, "remotes", "team-docs.git");
const originLog = () => git(docsRemote(), ["log", "--format=%s", `${base}..main`], ws.env).split("\n").filter(Boolean).reverse();

const answer = (value, reason = null) => ({ line: result({ structured_output: { result: value, reason } }) });
const setState = (value) => ({ run: [process.execPath, join(ws.docs, ".agentic-toolkit/bin/task.ts"), "status", SLUG, "--state", value] });
/** A session writes a line of Git here: what it finds when it starts. */
const seen = () => readFileSync(join(ws.scratch, "seen"), "utf8").trimEnd().split("\n");
const notes = (repository, ...args) => ({ run: ["sh", "-c", `git -C '${repository}' ${args.join(" ")} >> '${join(ws.scratch, "seen")}'`] });
/** Somebody else pushes to a branch of product-a, from its default branch. Returns the commit. */
function pushElsewhere(file, branch = "main") {
  const seed = join(ws.scratch, "elsewhere");
  rmSync(seed, { recursive: true, force: true });
  git(ws.scratch, ["clone", "-q", join(ws.scratch, "remotes", "product-a.git"), seed], ws.env);
  if (branch === "main") return pushCommit({ seed }, file, `${file}\n`, ws.env);
  writeFileSync(join(seed, file), `${file}\n`);
  git(seed, ["add", "-A"], ws.env);
  git(seed, ["commit", "-q", "-m", file], ws.env);
  git(seed, ["push", "-q", "origin", `HEAD:refs/heads/${branch}`], ws.env);
  return git(seed, ["rev-parse", "HEAD"], ws.env);
}
const headOf = (path) => git(path, ["rev-parse", "HEAD"], ws.env);
function commitIn(path, file) {
  writeFileSync(join(path, file), `${file}\n`);
  git(path, ["add", "-A"], ws.env);
  git(path, ["commit", "-q", "-m", file], ws.env);
  return headOf(path);
}
/** A hook of origin refuses every push of the task folder. */
const refusing = () => join(docsRemote(), "hooks", "pre-receive");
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
  // One line for each session: its step, its prompt and whether it was continued. With the file "lost" it has none to continue.
  writeFileSync(join(bin, "claude.mjs"), `import { appendFileSync, existsSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(ws.scratch, "calls"))}, JSON.stringify({ step: args[args.indexOf("--name") + 1].split(": ")[1], prompt: args[args.indexOf("-p") + 1], resumed: args.includes("--resume") }) + "\\n");
if (args.includes("--resume") && existsSync(${JSON.stringify(join(ws.scratch, "lost"))})) {
  process.stderr.write("No conversation found with session ID: x\\n");
  process.exit(1);
}\n`);
  writeFileSync(join(bin, "claude"), `#!/bin/sh\n'${process.execPath}' '${join(bin, "claude.mjs")}' "$@" || exit 1\nexec '${process.execPath}' '${FAKE}' "$(cat '${join(ws.scratch, "steps.json")}')" "$@"\n`);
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
  rmSync(refusing(), { force: true });
  git(ws.docs, ["reset", "-q", "--hard", base], ws.env);
  git(ws.docs, ["clean", "-qfd"], ws.env);
  git(ws.docs, ["push", "-q", "--force", "origin", "main"], ws.env);
  git(clone(), ["push", "-q", "--force", "origin", `${codeBase}:refs/heads/main`], ws.env);
  if (git(clone(), ["ls-remote", "origin", SLUG], ws.env)) git(clone(), ["push", "-q", "origin", "--delete", SLUG], ws.env);
  for (const path of [clone(), ws.worktree("product-a")]) {
    git(path, ["reset", "-q", "--hard", codeBase], ws.env);
    git(path, ["clean", "-qfd"], ws.env);
  }
  rmSync(join(ws.docs, ".agentic-toolkit/sessions.jsonl"), { force: true });
  for (const path of ["calls", "state", "seen", "lost"]) rmSync(join(ws.scratch, path), { recursive: true, force: true });
});

const posix = { skip: process.platform === "win32" };

describe("factory.ts run: documents", posix, () => {
  test("rpi: questions, research and the draft follow each other, each is pushed, and then it is a person's turn", async () => {
    const played = all();
    const pushed = notes(docsRemote(), "log", "-1", "--format=%s", "main");
    const value = await run({ ...played, research: [pushed, ...played.research], design: [pushed, ...played.design] });
    assert.deepEqual(seen(), [`${SLUG}: research questions`, `${SLUG}: research`], "before the next one starts");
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
      assert.equal(git(ws.docs, ["status", "--porcelain"], ws.env), "", "what is there is committed");
      assert.equal(git(docsRemote(), ["rev-parse", "main"], ws.env), headOf(ws.docs), "and pushed");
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

  test("released for the documents only, and a plan comes from origin meanwhile: it is not implemented", async () => {
    status("--state", "plan");
    await refused(/was released for the documents, and tasks\/\S+ is at plan meanwhile; release it again for the implementation$/, { documents: true });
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
    const newer = pushElsewhere("newer.txt");
    writeFileSync(join(clone(), "mine.txt"), "x\n");
    await refused(/^product-a has local changes in \S+product-a; commit or discard them$/);
    rmSync(join(clone(), "mine.txt"));
    git(clone(), ["switch", "-q", "-c", "mine"], ws.env);
    await refused(/^product-a is on mine, not on main/);
    git(clone(), ["switch", "-q", "main"], ws.env);
    git(clone(), ["branch", "-q", "-D", "mine"], ws.env);
    const mine = commitIn(clone(), "own.txt");
    await refused(/^cannot bring main of product-a up to origin/);
    assert.equal(headOf(clone()), mine, "diverged: nothing is merged");
    git(clone(), ["reset", "-q", "--hard", codeBase], ws.env);
    await run({ questions: [answer("failed", "no")] });
    assert.equal(headOf(clone()), newer);
  });

  test("the worktree of a bound repository is brought up to origin too; with changes or diverged it keeps the session from starting", async () => {
    const path = ws.worktree("product-a");
    const newer = pushElsewhere("newer.txt");
    writeFileSync(join(path, "mine.txt"), "x\n");
    await refused(/^uncommitted changes in \S+product-a\S+; commit or discard them first$/);
    assert.equal(readFileSync(join(path, "mine.txt"), "utf8"), "x\n");
    rmSync(join(path, "mine.txt"));
    const mine = commitIn(path, "own.txt");
    await refused(new RegExp(`^cannot bring ${SLUG} of product-a up to origin/main: .*; merge origin/main in ${path}$`));
    assert.equal(headOf(path), mine);
    git(path, ["reset", "-q", "--hard", codeBase], ws.env);
    await run({ questions: [notes(path, "rev-parse", "HEAD"), answer("failed", "no")] });
    assert.deepEqual(seen(), [newer]);
  });

  test("commits of the task branch from another computer come into the worktree first", async () => {
    const theirs = pushElsewhere("theirs.txt", SLUG);
    await run({ questions: [answer("failed", "no")] });
    assert.equal(headOf(ws.worktree("product-a")), theirs);
  });

  test("interrupted after the state was set: the same session goes on, then the next step follows", async () => {
    status("--state", "questions");
    const read = notes(clone(), "rev-parse", "HEAD");
    const cut = await run({ research: [...writes("research").slice(0, 2), ...quotaFar.slice(1).map((line) => ({ line })), { exit: 1 }] });
    assert.equal(cut.outcome, "quota");
    assert.equal(state(), "research");
    const newer = pushElsewhere("newer.txt");
    const value = await run({ research: [read, answer("passed")], design: [read, ...writes("design")] });
    assert.equal(value.outcome, "handed_over", value.reason);
    assert.deepEqual(seen(), [codeBase, newer], "a continued session goes on with the code it has read");
    assert.deepEqual(calls().map(({ step, resumed }) => [step, resumed]), [["research", false], ["research", true], ["design", false]]);
  });

  test("interrupted, and Claude no longer has the session: a new one writes the document again, also after a start that failed in between", async () => {
    const NEW = "05-design-discussion-export.md";
    status("--state", "research");
    const cut = await run({ design: [...writes("design").slice(0, 2), ...quotaFar.slice(1).map((line) => ({ line })), { exit: 1 }] });
    assert.deepEqual([cut.outcome, state()], ["quota", "design"]);
    writeFileSync(join(ws.scratch, "lost"), "");
    // The clone is in the way of the new session, not of the one that is gone.
    writeFileSync(join(clone(), "mine.txt"), "x\n");
    await assert.rejects(run({ design: writes("design", NEW) }), /has local changes/);
    rmSync(join(clone(), "mine.txt"));
    const value = await run({ design: writes("design", NEW) });
    assert.deepEqual(calls().map(({ resumed }) => resumed), [false, true, true, false]);
    assert.deepEqual([value.outcome, value.documents], ["handed_over", [NEW]], value.reason);
  });

  test("failed after the state was set: the document is written again by a new session, and the next step waits for it", async () => {
    status("--state", "questions");
    const failed = await run({ research: [setState("research"), answer("passed")] });
    assert.deepEqual([failed.outcome, state()], ["blocked", "research"]);
    const NEW = "05-design-discussion-export.md";
    const late = await run({ research: writes("research"), design: [...writes("design").slice(0, 2), answer("failed", "no time")] });
    assert.deepEqual([late.reason, state()], ["no time", "design"]);
    const value = await run({ design: writes("design", NEW) });
    assert.deepEqual([value.outcome, value.documents], ["handed_over", [NAMES.research, NEW]], value.reason);
    assert.deepEqual(calls().map(({ step, resumed }) => [step, resumed]), [["research", false], ["research", false], ["design", false], ["design", false]]);
    await assert.rejects(run({}), /the next step is yours/);
  });

  test("a document is incomplete until its session has passed or a person has worked on it", () => {
    mkdirSync(runs(), { recursive: true });
    const link = (session, step, more) => ({ at: "", kind: "task", slug: SLUG, session, step, ...more });
    for (const [step, end, later, expected] of [
      ["design", { outcome: "timeout" }, [], "design"], ["design", { outcome: "session_failed" }, [], "design"], ["design", null, [], "design"],
      ["design", { outcome: "passed" }, [], null], ["implement", { outcome: "timeout" }, [], null],
      ["design", { outcome: "timeout" }, [link("other", "design")], null], ["design", { outcome: "timeout" }, [link("other", "design", { from: "state" })], "design"],
    ]) {
      writeFileSync(join(runs(), `${SLUG}-20261228T100000.jsonl`), [
        { event: "session_start", step, session: "mine" }, ...(end ? [{ event: "session_end", session: "mine", ...end }] : []),
      ].map((entry) => `${JSON.stringify(entry)}\n`).join(""));
      assert.equal(incompleteDocument(runs(), SLUG, [link("mine", step), ...later]), expected, JSON.stringify([step, end, later]));
    }
  });

  test("the push of the last document fails: the same command hands it over, and after that it is a person's turn", async () => {
    status("--state", "research");
    git(ws.docs, ["commit", "-qam", "research"], ws.env);
    git(ws.docs, ["push", "-q", "origin", "main"], ws.env);
    writeFileSync(join(ws.scratch, "hook"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const cut = await run({ design: [...writes("design").slice(0, 2), { run: ["cp", join(ws.scratch, "hook"), refusing()] }, answer("passed")] });
    assert.equal(cut.outcome, "blocked");
    assert.match(cut.reason, /^cannot push main of team-docs/);
    await assert.rejects(run({}), /cannot push main of team-docs/, "still no connection");
    rmSync(refusing());
    const value = await run({});
    assert.deepEqual([value.outcome, value.documents, steps()], ["handed_over", [NAMES.design], ["design"]]);
    assert.equal(git(docsRemote(), ["rev-parse", "main"], ws.env), headOf(ws.docs));
    await assert.rejects(run({}), /the next step is yours/);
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
