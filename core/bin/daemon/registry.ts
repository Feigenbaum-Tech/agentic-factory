// The workspaces this computer works for: checkouts of a Documentation Repo that a person has added.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join, relative } from "node:path";

import type { Env } from "../factory/command.ts";
import { errorMessage } from "../shared/errors.ts";
import { isObject, within } from "../shared/files.ts";
import { readSetting } from "../shared/team-settings.ts";
import { githubSlug, tokenSource } from "../task/pull-requests.ts";
import { githubTracker } from "../tracker/github.ts";
import type { TicketState } from "../tracker/tracker.ts";
import { loadContext, mainRoot } from "../workspace/context.ts";
import { FACTORY_CONFIG_PATH, validateFactoryConfig } from "../workspace/factory-config.ts";
import { DaemonError } from "./errors.ts";
import type { Workspace } from "./loop.ts";

const registryPath = (env: Env) => join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "agentic-factory", "workspaces.json");

/** The folders of the added workspaces. */
export function registeredFolders(env: Env): string[] {
  const path = registryPath(env);
  if (!existsSync(path)) return [];
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new DaemonError(`cannot read ${path}: ${errorMessage(error)}`);
  }
  const entries: unknown[] | null = isObject(value) && value.schema_version === 1 && Array.isArray(value.workspaces) ? value.workspaces : null;
  const folders = entries?.map((entry) => (isObject(entry) && typeof entry.path === "string" ? entry.path : null));
  if (!folders?.every((folder) => folder !== null)) throw new DaemonError(`${path} must hold schema_version 1 and workspaces, a list of { "path": … }`);
  return folders;
}

/** Add the checkout of a Documentation Repo. Returns its root, and whether it was there before. */
export function addWorkspace(folder: string, env: Env): { root: string; known: boolean } {
  if (!existsSync(folder)) throw new DaemonError(`no such folder: ${folder}`);
  const root = mainRoot(folder);
  if (loadContext(root).self.role !== "documentation") throw new DaemonError(`${root} is no Documentation Repo; the factory finds its tasks only there`);
  const folders = registeredFolders(env);
  if (folders.includes(root)) return { root, known: true };
  const path = registryPath(env);
  const temporary = `${path}.${process.pid}.tmp`;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(temporary, `${JSON.stringify({ schema_version: 1, workspaces: [...folders, root].map((item) => ({ path: item })) }, null, 2)}\n`);
  renameSync(temporary, path);
  return { root, known: false };
}

/** The folder as people write it, without the name of the user. */
const shown = (folder: string) => (within(folder, homedir()) ? join("~", relative(homedir(), folder)) : folder);

/** Read the settings of an added workspace. Throws ScriptError when the factory cannot work with them. */
export function openWorkspace(folder: string): Workspace {
  if (!existsSync(folder)) throw new DaemonError(`the workspace ${folder} is no longer there`);
  const { repositories } = loadContext(folder);
  const value = readSetting(folder, "config.json");
  if (value === null) throw new DaemonError(`${folder} has no ${FACTORY_CONFIG_PATH}; it names the labels of the factory, see the README of agentic-toolkit`);
  const { session_minutes: sessionMinutes, idle_minutes: idleMinutes, tracker } = validateFactoryConfig(value).factory;
  const entry = repositories.find((item) => item.name === tracker.repository);
  const repository = entry && githubSlug(entry.url);
  if (!repository) throw new DaemonError(`${FACTORY_CONFIG_PATH} in ${folder}: ${tracker.repository} is no repository on github.com in workspace.json`);
  const { account } = entry;
  const labels = Object.fromEntries(Object.entries(tracker.states).map(([state, { label }]) => [state, label])) as Record<TicketState, string>;
  return {
    folder,
    limits: { sessionMinutes, idleMinutes },
    tracker: githubTracker({
      repository, labels, cwd: folder, place: { host: hostname(), folder: shown(folder) },
      // Asked again every time: a login can change while the factory runs.
      ...(account !== undefined && { token: () => tokenSource(undefined, folder)(account) }),
    }),
  };
}
