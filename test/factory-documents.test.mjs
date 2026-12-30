// The documents of a run: which session starts after which, what has to be there after each, what
// is on origin, and where the run ends. With stand-ins for claude and gh, in this process.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { runsOf } from "../core/bin/daemon/home.ts";
import { interruptedSession } from "../core/bin/factory/run-log.ts";
import { runTask } from "../core/bin/factory/run-task.ts";
import { taskExit, taskText } from "../core/bin/factory/task-text.ts";
import { installFakeGh } from "./fixtures/fake-gh.mjs";
import { boardConfig, installFakeTickets } from "./fixtures/fake-tickets.mjs";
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
/** The task is at this step, and its document is there. */
function finished(step) {
  status("--state", step);
  writeFileSync(join(folder(), NAMES[step]), `# ${step}\n`);
}
const runs = () => runsOf(env, ws.docs);
const clone = (name = "product-a") => join(ws.workspace, "repos", name);
const snapshot = (slug = SLUG) => join(ws.workspace, "worktrees/.read", slug, "product-a");
/** The snapshots that are there, as folders and as worktrees Git knows. */
const snapshots = () => {
  const root = join(ws.workspace, "worktrees/.read");
  return [...(existsSync(root) ? readdirSync(root) : []), ...["product-a", "service-b"].flatMap((name) =>
    git(clone(name), ["worktree", "list", "--porcelain"], ws.env).split("\n").filter((line) => line.includes("/.read/")))];
};
const docsRemote = () => join(ws.scratch, "remotes", "team-docs.git");
const originLog = () => git(docsRemote(), ["log", "--format=%s", `${base}..main`], ws.env).split("\n").filter(Boolean).reverse();

const answer = (value, reason = null, summary = "") => ({ line: result({ structured_output: { result: value, reason, summary } }) });
const setState = (value) => ({ run: [process.execPath, join(ws.docs, ".agentic-factory/bin/task.ts"), "status", SLUG, "--state", value] });
/** A session writes a line of Git here: what it finds when it starts. */
const seen = (slug = SLUG) => readFileSync(join(ws.scratch, "seen", slug), "utf8").trimEnd().split("\n");
const notes = (repository, args, slug = SLUG) => ({ run: ["sh", "-c", `git -C '${repository}' ${args} >> '${join(ws.scratch, "seen", slug)}'`] });
/** The session writes there the commit of product-a that it finds in the folder its prompt names. */
const reads = (slug) => notes(snapshot(slug), "rev-parse HEAD", slug);
/** Somebody else pushes to the default branch of product-a. Returns the commit. */
function pushElsewhere(file) {
  const seed = join(ws.scratch, "elsewhere");
  rmSync(seed, { recursive: true, force: true });
  git(ws.scratch, ["clone", "-q", join(ws.scratch, "remotes", "product-a.git"), seed], ws.env);
  return pushCommit({ seed }, file, `${file}\n`, ws.env);
}
const headOf = (path) => git(path, ["rev-parse", "HEAD"], ws.env);
const statusOf = (path) => git(path, ["status", "--porcelain"], ws.env);
/** A session that does what its skill does. */
const writes = (step, name = NAMES[step]) => [{ write: [join(folder(), name), `# ${step}\n`] }, setState(step), answer("passed", null, `What ${step} says.`)];
const all = () => ({ questions: writes("questions"), research: writes("research"), design: writes("design") });

/** What the runs of this test have told about steps, each with the last commit on origin at that moment. */
let news;
const onStep = async (told) => { news.push([told, originLog().at(-1)]); };
const start = (slug, options, stop) => runTask(ws.docs, slug, { runs: runs(), ...options }, { out: () => {}, onStep, session: { stop, env, claude: join(ws.scratch, "bin", "claude"), clock: fastClock({ progressMs: 50 }) } });
async function run(played, options = {}, stop = undefined) {
  writeFileSync(join(ws.scratch, "steps.json"), JSON.stringify(Object.fromEntries(Object.entries(played).map(([step, list]) => [step, [{ line: init }, ...list]]))));
  return start(SLUG, options, stop);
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
  news = [];
  git(ws.docs, ["reset", "-q", "--hard", base], ws.env);
  git(ws.docs, ["clean", "-qfd"], ws.env);
  git(ws.docs, ["push", "-q", "--force", "origin", "main"], ws.env);
  git(clone(), ["push", "-q", "--force", "origin", `${codeBase}:refs/heads/main`], ws.env);
  rmSync(join(ws.workspace, "worktrees/.read"), { recursive: true, force: true });
  for (const path of [clone(), clone("service-b")]) {
    git(path, ["switch", "-q", "main"], ws.env);
    git(path, ["clean", "-qfd"], ws.env);
    git(path, ["worktree", "prune"], ws.env);
  }
  rmSync(join(ws.docs, ".agentic-factory/sessions.jsonl"), { force: true });
  for (const path of ["calls", "state", "seen", "lost"]) rmSync(join(ws.scratch, path), { recursive: true, force: true });
  mkdirSync(join(ws.scratch, "seen"));
});

const posix = { skip: process.platform === "win32" };

describe("agentic-factory run: documents", posix, () => {
  test("rpi: questions, research and the draft follow each other, each is pushed, and then it is a person's turn", async () => {
    const played = all();
    const pushed = notes(docsRemote(), "log -1 --format=%s main");
    const value = await run({ ...played, research: [pushed, ...played.research], design: [pushed, ...played.design] });
    assert.deepEqual(seen(), [`${SLUG}: research questions`, `${SLUG}: research`], "before the next one starts");
    assert.deepEqual(value, { outcome: "handed_over", pulls: [], openForHuman: [], documents: Object.values(NAMES), next: "Clear the questions, then /create-plan", summary: "What design says." });
    assert.deepEqual(calls(), [
      { step: "questions", prompt: `/create-research-questions ${SLUG}, code in worktrees/.read/${SLUG}, unattended run`, resumed: false },
      { step: "research", prompt: `/create-research ${SLUG}, questions tasks/${SLUG}/${NAMES.questions}, code in worktrees/.read/${SLUG}, unattended run`, resumed: false },
      { step: "design", prompt: `/create-design-discussion ${SLUG}, code in worktrees/.read/${SLUG}, unattended run`, resumed: false },
    ]);
    assert.equal(state(), "design");
    assert.deepEqual(originLog(), [`${SLUG}: research questions`, `${SLUG}: research`, `${SLUG}: design discussion`]);
    assert.equal(taskExit(value), 0);
    assert.match(taskText(SLUG, value), new RegExp(`handed over\n  tasks/${SLUG}/02-.*\n.*\n.*\n  next: Clear the questions`));
  });

  test("a step is told once it is on origin, with its document and what follows; the last one, a failed one and one that is not pushed without", async () => {
    await run(all());
    const document = (step, next) => ({ name: NAMES[step], summary: `What ${step} says.`, next });
    assert.deepEqual(news, [
      [{ state: "questions", document: document("questions", "research") }, `${SLUG}: research questions`],
      [{ state: "research", document: document("research", "design") }, `${SLUG}: research`],
      [{ state: "design" }, `${SLUG}: design discussion`],
    ]);

    news = [];
    git(ws.docs, ["reset", "-q", "--hard", base], ws.env);
    git(ws.docs, ["push", "-q", "--force", "origin", "main"], ws.env);
    const hook = join(docsRemote(), "hooks", "pre-receive");
    const failed = await run({ ...all(), research: [...writes("research").slice(0, 2), { write: [hook, "#!/bin/sh\nexit 1\n"] }, { run: ["chmod", "+x", hook] }, answer("passed", null, "x")] });
    rmSync(hook);
    assert.deepEqual([failed.outcome, news.map(([{ state: told }]) => told)], ["blocked", ["questions"]]);
    news = [];
    await run({ design: [...writes("design").slice(0, 2), answer("failed", "no")] });
    assert.deepEqual([state(), news], ["design", []]);
  });

  test("the program of the ticket calls fails in a session, gh is the one of the computer", async () => {
    writeFileSync(join(ws.docs, ".agentic-factory/config.json"), boardConfig());
    installFakeTickets(join(ws.scratch, "bin"), join(ws.scratch, "tickets.json"));
    const config = readFileSync(join(ws.docs, ".agentic-factory/config.json"), "utf8");
    writeFileSync(join(ws.docs, ".agentic-factory/config.json"), config.replace('["tickets","me"]', '["gh","api","user"]'));
    const found = join(ws.scratch, "seen", "programs");
    await run({ questions: [{ run: ["sh", "-c", `{ tickets me; echo $?; command -v gh; } > '${found}' 2>&1`] }, answer("failed", "no")] });
    assert.equal(readFileSync(found, "utf8"), `tickets is not available in a session without a person\n1\n${join(ws.scratch, "bin", "gh")}\n`);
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
    assert.match(calls()[0].prompt, /questions tasks\/\S+\/05-research-questions-again\.md, code in \S+, unattended run$/);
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
    finished("design");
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

describe("agentic-factory run: the code and interruptions", posix, () => {
  test("two runs at the same time, with a new commit on origin between them: each reads one commit in all its documents, whatever the clones look like", async () => {
    const second = `${SLUG}-b`;
    mkdirSync(join(ws.docs, "tasks", second));
    assert.equal(ws.task("status", second, "--init", "--workflow", "rpi").status, 0);
    writeFileSync(join(clone(), "mine.txt"), "x\n");
    git(clone("service-b"), ["switch", "-q", "-c", "mine"], ws.env);
    // What an older run has left half done is replaced.
    mkdirSync(snapshot(), { recursive: true });
    writeFileSync(join(snapshot(), "old.txt"), "old\n");
    const [began, over] = [join(ws.scratch, "began"), join(ws.scratch, "over")];
    const played = (slug) => Object.fromEntries(Object.keys(NAMES).map((step) => [step, [
      { line: init }, reads(slug), { write: [join(ws.docs, "tasks", slug, NAMES[step]), `# ${step}\n`] },
      { run: [process.execPath, join(ws.docs, ".agentic-factory/bin/task.ts"), "status", slug, "--state", step] }, answer("passed"),
    ]]));
    const first = played(SLUG);
    first.questions.push({ write: [began, ""] }, { run: ["sh", "-c", `for i in $(seq 600); do [ -e '${over}' ] && exit 0; sleep 0.05; done; exit 1`] });
    writeFileSync(join(ws.scratch, "steps.json"), JSON.stringify({ [SLUG]: first, [second]: played(second) }));
    const running = start(SLUG);
    while (!existsSync(began)) await new Promise((next) => { setTimeout(next, 20); });
    const newer = pushElsewhere("newer.txt");
    const values = [await start(second)];
    writeFileSync(over, "");
    values.push(await running);
    assert.deepEqual(values.map(({ outcome, reason }) => [outcome, reason]), [["handed_over", undefined], ["handed_over", undefined]]);
    assert.deepEqual([seen(SLUG), seen(second)], [Array(3).fill(codeBase), Array(3).fill(newer)]);
    assert.deepEqual([statusOf(clone()), headOf(clone())], ["?? mine.txt", codeBase]);
    assert.equal(git(clone("service-b"), ["branch", "--show-current"], ws.env), "mine");
    assert.deepEqual(snapshots(), []);
  });

  test("a repository that cannot be fetched keeps the session from starting and is named; after a failed session the snapshot is gone", async () => {
    const remote = join(ws.scratch, "remotes", "product-a.git");
    renameSync(remote, `${remote}-away`);
    try {
      await refused(/^cannot fetch main of product-a: /);
    } finally {
      renameSync(`${remote}-away`, remote);
    }
    assert.deepEqual(snapshots(), []);
    assert.equal((await run({ questions: [reads(), answer("failed", "no")] })).reason, "no");
    assert.deepEqual([seen(), snapshots()], [[codeBase], []]);
  });

  test("interrupted after the state was set: the same session goes on, then the next step follows", async () => {
    finished("questions");
    const cut = await run({ research: [reads(), ...writes("research").slice(0, 2), ...quotaFar.slice(1).map((line) => ({ line })), { exit: 1 }] });
    assert.equal(cut.outcome, "quota");
    assert.equal(state(), "research");
    pushElsewhere("newer.txt");
    // It is no worktree of a task, and none that is left over.
    const reports = [["task.ts", ws.docs, "check", SLUG], ["worktree.ts", clone(), "--list-stale"]].map(([script, cwd, ...args]) =>
      spawnSync(process.execPath, [join(ws.docs, ".agentic-factory/bin", script), ...args], { cwd, encoding: "utf8", env: ws.env }));
    assert.match(reports[0].stdout, /product-a +worktree present/);
    assert.match(reports[1].stdout, /worktree/);
    for (const { stdout, stderr } of reports) assert.doesNotMatch(stdout + stderr, /\.read/);
    const value = await run({ research: [reads(), answer("passed")], design: [reads(), ...writes("design")] });
    assert.equal(value.outcome, "handed_over", value.reason);
    assert.deepEqual(seen(), Array(3).fill(codeBase), "a continued session goes on with the code it has read, and so does its run");
    assert.deepEqual(snapshots(), []);
    assert.deepEqual(calls().map(({ step, resumed }) => [step, resumed]), [["research", false], ["research", true], ["design", false]]);
  });

  test("stopped by a person: the same session goes on with the code it has read", async () => {
    finished("questions");
    const stop = new AbortController();
    const began = join(ws.scratch, "seen", "began");
    const running = run({ research: [reads(), { write: [began, ""] }, { sleep: 60_000 }] }, {}, stop.signal);
    while (!existsSync(began)) await new Promise((next) => { setTimeout(next, 20); });
    stop.abort("a person");
    assert.equal((await running).outcome, "stopped");
    pushElsewhere("newer.txt");
    const value = await run({ research: [reads(), ...writes("research")], design: writes("design") });
    assert.equal(value.outcome, "handed_over", value.reason);
    assert.deepEqual([seen(), calls().map(({ resumed }) => resumed)], [[codeBase, codeBase], [false, true, false]]);
  });

  test("interrupted, and the code it has read is gone: a new session begins with the code of today", async () => {
    finished("questions");
    const cut = await run({ research: [...quotaFar.map((line) => ({ line })), { exit: 1 }] });
    assert.equal(cut.outcome, "quota");
    rmSync(snapshot(), { recursive: true });
    const newer = pushElsewhere("newer.txt");
    await run({ research: [reads(), answer("failed", "no")] });
    assert.deepEqual([seen(), calls().map(({ resumed }) => resumed)], [[newer], [false, false]]);
  });

  test("interrupted, and Claude no longer has the session: a new one writes the document again", async () => {
    const NEW = "05-design-discussion-export.md";
    finished("research");
    const cut = await run({ design: [...writes("design").slice(0, 2), ...quotaFar.slice(1).map((line) => ({ line })), { exit: 1 }] });
    assert.deepEqual([cut.outcome, state()], ["quota", "design"]);
    writeFileSync(join(ws.scratch, "lost"), "");
    const value = await run({ design: writes("design", NEW) });
    assert.deepEqual(calls().map(({ resumed }) => resumed), [false, true, false]);
    assert.deepEqual([value.outcome, value.documents], ["handed_over", [NAMES.research, NEW]], value.reason);
  });

  test("failed after the state was set: without its file the document is written again, with it the next step follows, whoever wrote it", async () => {
    finished("questions");
    const failed = await run({ research: [setState("research"), answer("passed")] });
    assert.deepEqual([failed.outcome, state()], ["blocked", "research"]);
    const late = await run({ research: [answer("failed", "no time")] });
    assert.deepEqual([late.reason, steps()], ["no time", ["research", "research"]]);
    // A person finishes it, for example in the same Claude session.
    writeFileSync(join(folder(), NAMES.research), "# Research\n");
    const value = await run({ design: writes("design") });
    assert.deepEqual([value.outcome, steps()], ["handed_over", ["research", "research", "design"]], value.reason);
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
