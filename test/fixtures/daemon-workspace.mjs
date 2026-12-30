// A workspace the factory can work in, and the command that does: the fixture of task-workspace.mjs
// with labels, deny list and an account, a task whose ticket is issue 50 of the Documentation
// Repo or KEY-50 in Jira, and a computer (PATH, HOME, state and config) with stand-ins for claude, gh and docker.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

import { installPrograms, writeFactorySettings } from "./factory-config.mjs";
import { changeGh, installFakeGh, readGh } from "./fake-gh.mjs";
import { taskFor } from "./fake-tickets.mjs";
import { SITE } from "./fake-twg.mjs";
import { init, result } from "./session-events.mjs";
import { setupTaskWorkspace } from "./task-workspace.mjs";
import { git } from "./workspace-repos.mjs";

/** The command agentic-factory of this checkout. */
export const DAEMON = fileURLToPath(new URL("../../core/bin/daemon.ts", import.meta.url));
export const FAST_CLOCK = fileURLToPath(new URL("fast-clock.mjs", import.meta.url));
const FAKE = fileURLToPath(new URL("fake-claude.mjs", import.meta.url));

export const PLAN_NAME = "05-plan-export.md";
/** The text of a task artifact whose first reference is this issue. */
export const ticket = (slug, number, owner = "Acme") => `---\ntask: "${slug}"\ntype: task\nreferences:\n  - id: "${number}"\n    type: "github-issue"\n    url: "https://github.com/${owner}/team-docs/issues/${number}"\n---\n\n# Export\n`;

/** computer: the scratch folder of the computer with its config and state; without it the workspace has its own. system: github or jira; number: of the ticket. */
export function setupFactoryWorkspace({ slug, plan, owner, computer, system = "github", number = 50 }) {
  const textFor = (name, wanted) => (system === "jira" ? taskFor(name, `KEY-${wanted}`, SITE) : ticket(name, wanted, owner));
  const ws = setupTaskWorkspace({
    slug, owner,
    user: "Test User",
    files: { [`tasks/${slug}/01-task.md`]: textFor(slug, number), [`tasks/${slug}/${PLAN_NAME}`]: plan },
  });
  assert.equal(ws.task("status", slug, "--state", "plan").status, 0);
  writeFactorySettings(ws.docs, join(computer ?? ws.scratch, "config"), join(computer ?? ws.scratch, "state"), `${owner ?? "acme"}/team-docs`, system);
  git(ws.docs, ["add", "-A"], ws.env);
  git(ws.docs, ["commit", "-q", "-m", "approved"], ws.env);
  git(ws.docs, ["push", "-q", "origin", "main"], ws.env);
  for (const [key, value] of [["user.name", "Test User"], ["user.email", "test@example.invalid"]]) git(ws.worktree("product-a"), ["config", key, value], ws.env);
  return { ...ws, textFor };
}

/** Another task with an approved plan for this ticket, on origin too. It has no worktree yet: its run creates one. */
export function addTask(ws, { slug, number, plan }) {
  mkdirSync(join(ws.docs, "tasks", slug));
  assert.equal(ws.task("status", slug, "--init", "--workflow", "rpi").status, 0);
  writeFileSync(join(ws.docs, "tasks", slug, "01-task.md"), ws.textFor(slug, number));
  writeFileSync(join(ws.docs, "tasks", slug, PLAN_NAME), plan);
  assert.equal(ws.task("status", slug, "--state", "plan").status, 0);
  git(ws.docs, ["add", "-A"], ws.env);
  git(ws.docs, ["commit", "-q", "-m", slug], ws.env);
  git(ws.docs, ["push", "-q", "origin", "main"], ws.env);
}

/** The steps of a session that writes this document, as its skill does. */
export const documentSession = (ws, slug, state, name, summary) => [
  { line: init }, { write: [join(ws.docs, "tasks", slug, name), `# ${state}\n`] },
  { run: [process.execPath, join(ws.docs, ".agentic-factory/bin/task.ts"), "status", slug, "--state", state] },
  { line: result({ structured_output: { result: "passed", reason: null, summary } }) },
];

/**
 * The computer of this workspace. claude plays play(), by step or by slug and step; claudeCalls()
 * has an entry for each session: its slug and step, --session-id or --resume with the id, the
 * project for Docker Compose and its ports.
 */
export function setupComputer({ scratch, env: base }) {
  const bin = join(scratch, "bin");
  const steps = join(scratch, "steps.json");
  const calls = join(scratch, "claude-calls");
  const docker = join(scratch, "docker-calls");
  mkdirSync(bin);
  writeFileSync(join(scratch, "login.json"), JSON.stringify({ loggedIn: true, loginExpiresAt: null }));
  installPrograms(bin, {
    login: join(scratch, "login.json"),
    session: `for arg; do case "$last" in --session-id|--resume) id="$last $arg";; --name) slug="\${arg%%: *}"; step="\${arg#*: }";; esac; last=$arg; done
echo "$slug $step $id $COMPOSE_PROJECT_NAME $FACTORY_PORTS" >> '${calls}'
exec '${process.execPath}' '${FAKE}' "$(cat '${steps}')" "$@"`,
  });
  writeFileSync(join(bin, "docker"), `#!/bin/sh\necho "$*" >> '${docker}'\ncase "$*" in *--filter*) echo "id-$1";; esac\n`);
  chmodSync(join(bin, "docker"), 0o755);
  const env = { ...base, PATH: [bin, "/usr/bin", "/bin"].join(delimiter), XDG_STATE_HOME: join(scratch, "state"), XDG_CONFIG_HOME: join(scratch, "config") };
  const state = join(scratch, "gh.json");
  const linesOf = (path) => (existsSync(path) ? readFileSync(path, "utf8").trimEnd().split("\n") : []);
  const issueAt = (number, repo = "acme/team-docs") => readGh(state).issues.find((item) => item.number === number && item.repo === repo);
  const isStep = (label) => label.startsWith("step:");
  return {
    env, ghState: state, issueAt,
    /** Where the issue stands for the factory; steps: how far its task is. */
    labels: (...issue) => issueAt(...issue).labels.filter((label) => !isStep(label)),
    steps: (...issue) => issueAt(...issue).labels.filter(isStep),
    events: (...issue) => issueAt(...issue).comments.map(({ body }) => JSON.parse(/^<!-- agentic-factory (.*) -->$/m.exec(body)[1])),
    setIssues: (...issues) => changeGh(state, (value) => { value.issues = issues; }),
    installGh: () => installFakeGh(bin, { state, remotes: join(scratch, "remotes"), accounts: ["alice"] }),
    play: (played) => writeFileSync(steps, JSON.stringify(played)),
    claudeCalls: () => linesOf(calls).map((line) => {
      // The step can hold a space: implement p1.
      const [slug, ...step] = line.split(" ");
      const [how, session, project, ports] = step.splice(-4);
      return { slug, step: step.join(" "), how, session, project, ports };
    }),
    dockerCalls: () => linesOf(docker),
    daemon: (...args) => spawnSync(process.execPath, [DAEMON, ...args], { cwd: scratch, encoding: "utf8", env }),
    /** Start the factory, by default the one of this checkout, and wait until done() holds; returns the process and its output. */
    async startDaemon(done, [program, ...args] = [process.execPath, "--preload", FAST_CLOCK, DAEMON]) {
      const child = spawn(program, [...args, "start"], { cwd: scratch, env, stdio: ["ignore", "pipe", "pipe"] });
      const started = { child, output: "", ended: new Promise((end) => { child.once("close", (_, signal) => end(signal)); }) };
      for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => { started.output += text; });
      while (!done()) {
        assert.equal(child.exitCode, null, started.output);
        await new Promise((next) => { setTimeout(next, 50); });
      }
      return started;
    },
  };
}
