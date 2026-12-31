// Whether the factory can work in a workspace, point by point. Reads only: nothing is fetched,
// written or created. What concerns a single ticket is not checked here.

import { existsSync } from "node:fs";
import { join, relative } from "node:path";

import { lacks } from "../../../lib/shared-entries.ts";
import { passedEnv } from "../factory/command.ts";
import type { Env } from "../factory/command.ts";
import { SETTINGS_FILE, denyListProblem, denyRules } from "../factory/deny-list.ts";
import { branchProblem } from "../factory/prepare.ts";
import { parsed } from "../factory/pull-request.ts";
import { KNOWLEDGE_DIR } from "../knowledge/pages.ts";
import { missingTools } from "../knowledge/tools.ts";
import { ScriptError, errorMessage } from "../shared/errors.ts";
import { isObject, within } from "../shared/files.ts";
import { inQueue } from "../shared/git-queue.ts";
import { runProgram } from "../shared/program.ts";
import { STATE_DIR } from "../shared/state-dir.ts";
import { readSetting } from "../shared/team-settings.ts";
import { compareVersions } from "../task/check-git.ts";
import type { Finding } from "../tracker/tracker.ts";
import { loadContext } from "../workspace/context.ts";
import { FACTORY_CONFIG_PATH, readFactoryConfig } from "../workspace/factory-config.ts";
import { bootstrapShape, readManagedRecord } from "../workspace/settings.ts";
import { knowledgeGap, programsOf } from "../workspace/tracker-config.ts";
import type { TrackerConfig } from "../workspace/tracker-config.ts";
import { contractFinding, outdated, updateByHand } from "./contract.ts";
import { commandPath, configFolder, homeOf, installFolder, stateFolder } from "./home.ts";
import type { Workspace } from "./loop.ts";
import { openDraft, openWorkspace } from "./registry.ts";
import { servicePath } from "./service.ts";
import { missingEntries, unsaved } from "./skills-update.ts";

/**
 * workspace: null when its settings cannot be used; then a finding says why. outdated: the skills
 * are older than this factory, or their update is not on origin yet.
 */
export type Checked = { findings: Finding[]; workspace: Workspace | null; outdated: boolean };

const PROGRAMS = [
  { name: "git", least: "2.38.0" }, // merge-tree --write-tree
  { name: "gh", least: "2.48.0" }, // api --slurp
  { name: "bun", least: "1.3.3" }, // as package.json
  { name: "jq", least: "1.6.0" }, // reads the answers of the ticket tool
  { name: "claude", least: "2.1.348" }, // names the reset of the quota while it waits
];
const PROGRAM_TIMEOUT_MS = 20_000;
/** Claude names the last day it expects a login to work; it can end some days earlier. */
const LOGIN_WARNING_DAYS = 7;
const DAY = 86_400_000;

async function programFinding({ name, least }: (typeof PROGRAMS)[number], env: Record<string, string>): Promise<Finding> {
  const fix = `install ${name} ${least} or newer and put it on the PATH of the factory`;
  try {
    const done = await runProgram(name, ["--version"], { env, timeout: PROGRAM_TIMEOUT_MS });
    const version = done.status === 0 ? /\d+\.\d+(\.\d+)?/.exec(done.stdout)?.[0] : undefined;
    if (!version) return { ok: false, what: `${name} --version gives no version`, fix };
    return compareVersions(/\..*\./.test(version) ? version : `${version}.0`, least) === -1 ? { ok: false, what: `${name} ${version} is too old`, fix } : { ok: true, what: `${name} ${version}` };
  } catch (error) {
    return { ok: false, what: errorMessage(error), fix };
  }
}

/** The login as a session of the factory finds it: without the variables it does not get. */
async function loginFinding(folder: string, env: Record<string, string>, now: Date): Promise<Finding[]> {
  const fix = "claude auth login";
  let said: unknown;
  try {
    said = parsed((await runProgram("claude", ["auth", "status"], { cwd: folder, env, timeout: PROGRAM_TIMEOUT_MS })).stdout);
  } catch {
    return []; // claude cannot start, which is a finding of its own
  }
  if (!isObject(said) || said.loggedIn !== true) return [{ ok: false, what: "Claude is not logged in", fix }];
  const ends = typeof said.loginExpiresAt === "string" ? Date.parse(said.loginExpiresAt) : NaN;
  if (Number.isNaN(ends)) return [{ ok: true, what: "Claude is logged in" }];
  const what = `the login of Claude ${ends > now.getTime() ? "ends" : "ended"} on ${new Date(ends).toISOString().slice(0, 10)}`;
  if (ends <= now.getTime()) return [{ ok: false, what, fix }];
  return [{ ok: true, what, ...(ends - now.getTime() <= LOGIN_WARNING_DAYS * DAY && { fix }) }];
}

/** Those that are not on the PATH. does: what needs them. */
async function missingPrograms(names: string[], does: string, env: Record<string, string>): Promise<Finding[]> {
  const found = await Promise.all(names.map(async (name): Promise<Finding[]> => {
    const { status } = await runProgram("sh", ["-c", 'command -v "$1"', "sh", name], { env, timeout: PROGRAM_TIMEOUT_MS });
    return status === 0 ? [] : [{ ok: false, what: `${name}, which ${does}, is not on the PATH of the factory`, fix: `install ${name}` }];
  }));
  return found.flat();
}

/** These programs with their versions, and which others are missing of those the ticket calls start. */
const programFindings = async (known: typeof PROGRAMS, called: string[], env: Record<string, string>) => (await Promise.all([
  Promise.all(known.map((program) => programFinding(program, env))),
  missingPrograms(called.filter((name) => PROGRAMS.every((program) => program.name !== name)), "the ticket calls of the config need", env),
])).flat();

/** The programs the confirmed setup of new worktrees calls, by the first word of each command. */
async function setupFindings(folder: string, env: Record<string, string>): Promise<Finding[]> {
  const names = new Set<string>();
  for (const { name, role } of loadContext(folder).repositories) {
    const steps = role === "own" ? readSetting(folder, `worktree-repos/${name}.json`) : null;
    if (steps === null) continue;
    for (const command of bootstrapShape(steps).commands as string[]) {
      const [word] = command.trim().split(/\s+/);
      if (/^[\w.-]+$/.test(word)) names.add(word);
    }
  }
  return missingPrograms([...names], "sets up new worktrees", env);
}

/** Hooks and the merge rule that an update has left out: only a hint, runs work without them. Older skills get them with their update. */
function entryFindings(folder: string): Finding[] {
  if (!readManagedRecord(folder) || outdated(folder)) return [];
  const { added, waiting } = missingEntries(folder);
  const run = updateByHand(folder);
  return [
    ...waiting.map(({ what, open }): Finding => ({ ok: true, what, fix: `${open ? "commit or undo them" : "repair it and commit that"}, then ${run}` })),
    ...[...added].map(([path, ids]): Finding => ({ ok: true, what: lacks(path, ids), fix: run })),
  ];
}

/** What knowledge.ts save and the ticket about the care need: only hints, runs work without it. */
async function knowledgeFindings(folder: string, env: Record<string, string>, tracker: TrackerConfig | null): Promise<Finding[]> {
  if (!existsSync(join(folder, KNOWLEDGE_DIR))) return [];
  const gap = tracker && knowledgeGap(tracker);
  return [
    ...(await missingTools(env)).map(({ name, fix }) => ({ ok: true, what: `${name} is missing: without it no knowledge is committed from here`, fix })),
    ...(gap ? [{ ok: true, what: `${FACTORY_CONFIG_PATH} has no ${gap}: without it no ticket says what the care of the knowledge leaves to a person`, fix: "let /setup add it" }] : []),
  ];
}

/** The path as a rule names it, in both spellings: from the root, and from the home folder. */
const spellings = (path: string, home: string) => [`Edit(/${path})`, ...(within(path, home) ? [`Edit(~/${relative(home, path)})`] : [])];

/** A run must not change the factory itself, nor the skills and rights it works with. */
function denyListFinding(folder: string, env: Env): Finding {
  const path = join(folder, SETTINGS_FILE);
  const problem = denyListProblem(path);
  if (problem) return { ok: false, what: problem };
  const home = homeOf(env);
  const rules = denyRules(path);
  const missing = [
    join(configFolder(env), "**"), join(installFolder(env), "**"), join(stateFolder(env), "**"), commandPath(env), servicePath(env),
    join(folder, ".claude", "**"), join(folder, STATE_DIR, "**"),
  ].map((item) => spellings(item, home)).filter((either) => !either.some((rule) => rules.includes(rule))).map((either) => either.at(-1)!);
  return missing.length
    ? { ok: false, what: "the deny list lets a run change the factory or its skills", fix: `add to permissions.deny in ${path}: ${JSON.stringify(missing).slice(1, -1)}` }
    : { ok: true, what: `deny list ${SETTINGS_FILE}` };
}

/** In the queue of the clone: the merge of a run that is at work looks like one that is not finished. */
async function branchFinding({ docs }: Workspace): Promise<Finding> {
  const problem = await inQueue(docs.path, async () => branchProblem(docs));
  return problem ? { ok: false, what: problem } : { ok: true, what: `${docs.name} is on ${docs.branch}` };
}

export async function checkWorkspace(folder: string, env: Env, now: Date): Promise<Checked> {
  let workspace: Workspace | null = null;
  const settings: Finding[] = [];
  try {
    workspace = openWorkspace(folder);
    settings.push({ ok: true, what: FACTORY_CONFIG_PATH }, await branchFinding(workspace));
  } catch (error) {
    if (!(error instanceof ScriptError)) throw error;
    settings.push({ ok: false, what: error.message });
  }
  // Without the folder nothing else can be asked.
  if (!existsSync(folder)) return { findings: settings, workspace, outdated: false };
  const passed = passedEnv(env);
  const [programs, login, setup, tools, tickets] = await Promise.all([
    programFindings(PROGRAMS, workspace?.programs ?? [], passed),
    loginFinding(folder, passed, now),
    workspace ? setupFindings(folder, passed).catch((error: unknown): Finding[] => [{ ok: false, what: errorMessage(error) }]) : [],
    knowledgeFindings(folder, passed, workspace && readFactoryConfig(folder)!.factory.tracker),
    workspace?.tracker.check() ?? [],
  ]);
  return {
    workspace, outdated: outdated(folder) || (workspace !== null && unsaved(workspace.docs)),
    findings: [...settings, contractFinding(folder, env), ...entryFindings(folder), denyListFinding(folder, env), ...programs, ...setup, ...tools, ...login, ...tickets],
  };
}

/** Only what a config that is not in the Documentation Repo yet decides: its form, and whether its ticket tool can be used from here. */
export async function checkDraft(file: string, folder: string, env: Env): Promise<Finding[]> {
  try {
    const { config, tracker } = openDraft(file, folder);
    const called = programsOf(config);
    const [programs, tickets] = await Promise.all([
      programFindings(PROGRAMS.filter(({ name }) => name === "jq" || called.includes(name)), called, passedEnv(env)),
      tracker.check(),
    ]);
    return [{ ok: true, what: file }, ...programs, ...tickets];
  } catch (error) {
    if (!(error instanceof ScriptError)) throw error;
    return [{ ok: false, what: error.message }];
  }
}
