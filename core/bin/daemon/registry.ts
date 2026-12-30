// The workspaces this computer works for: checkouts of a Documentation Repo that a person has added.

import { existsSync, readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join, relative } from "node:path";

import type { Env } from "../factory/command.ts";
import { errorMessage } from "../shared/errors.ts";
import { isObject, within } from "../shared/files.ts";
import { STATE_DIR } from "../shared/state-dir.ts";
import { tokenSource } from "../task/pull-requests.ts";
import { configTracker } from "../tracker/config-tracker.ts";
import type { Tracker } from "../tracker/tracker.ts";
import { loadContext, mainRoot } from "../workspace/context.ts";
import { FACTORY_CONFIG_PATH, readFactoryConfig, validateFactoryConfig } from "../workspace/factory-config.ts";
import { programsOf } from "../workspace/tracker-config.ts";
import type { TrackerConfig } from "../workspace/tracker-config.ts";
import { DaemonError } from "./errors.ts";
import { configFolder, writeJson } from "./home.ts";
import type { Workspace } from "./loop.ts";

const registryPath = (env: Env) => join(configFolder(env), "workspaces.json");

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

/** The checkout of the Documentation Repo that this folder belongs to. */
export function documentationRoot(folder: string): string {
  if (!existsSync(folder)) throw new DaemonError(`no such folder: ${folder}`);
  const root = mainRoot(folder);
  if (loadContext(root).self.role !== "documentation") throw new DaemonError(`${root} is no Documentation Repo; the factory finds its tasks only there`);
  return root;
}

/** Add the checkout of a Documentation Repo. Returns its root, and whether it was there before. */
export function addWorkspace(folder: string, env: Env): { root: string; known: boolean } {
  const root = documentationRoot(folder);
  const folders = registeredFolders(env);
  if (folders.includes(root)) return { root, known: true };
  writeJson(registryPath(env), { schema_version: 1, workspaces: [...folders, root].map((item) => ({ path: item })) });
  return { root, known: false };
}

/** The folder as people write it, without the name of the user. */
const shown = (folder: string) => (within(folder, homedir()) ? join("~", relative(homedir(), folder)) : folder);

/** The text of the files openWorkspace reads; a file can be gone for a moment while Git replaces it. */
const settingsText = (folder: string) => ["config.json", "workspace.json"].map((name) => {
  try {
    return readFileSync(join(folder, STATE_DIR, name), "utf8");
  } catch {
    return "";
  }
}).join("\0");

const openTracker = (config: TrackerConfig, folder: string) => configTracker(config, {
  cwd: folder, place: { host: hostname(), folder: shown(folder) },
  // Asked again every time: a login can change while the factory runs.
  token: (account) => tokenSource(undefined, folder)(account),
});

/** The ticket tool of a config that is not in this Documentation Repo yet. Throws ScriptError when the config is not valid. */
export function openDraft(file: string, folder: string): { config: TrackerConfig; tracker: Tracker } {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new DaemonError(`cannot read ${file}: ${errorMessage(error)}`);
  }
  const { tracker: config } = validateFactoryConfig(value).factory;
  return { config, tracker: openTracker(config, folder) };
}

/** Read the settings of an added workspace. Throws ScriptError when the factory cannot work with them. */
export function openWorkspace(folder: string): Workspace {
  if (!existsSync(folder)) throw new DaemonError(`the workspace ${folder} is no longer there`);
  const text = settingsText(folder);
  const { self } = loadContext(folder);
  const config = readFactoryConfig(folder);
  if (!config) throw new DaemonError(`${folder} has no ${FACTORY_CONFIG_PATH}; it names the ticket tool of the factory, see the README of agentic-factory`);
  const { session_minutes: sessionMinutes, idle_minutes: idleMinutes, tracker } = config.factory;
  return {
    folder, account: tracker.values.account, place: JSON.stringify(tracker.values), docs: self,
    programs: programsOf(tracker),
    limits: { sessionMinutes, idleMinutes },
    isCurrent: () => settingsText(folder) === text,
    tracker: openTracker(tracker, folder),
  };
}
