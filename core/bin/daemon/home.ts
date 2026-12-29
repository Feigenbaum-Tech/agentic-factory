// Where the factory keeps its own files on this computer, outside of every repository.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import type { Env } from "../factory/command.ts";
import { realOrSelf, within } from "../shared/files.ts";
import { SESSION_VARIABLE } from "../shared/session-variable.ts";
import { DaemonError } from "./errors.ts";

const NAME = "agentic-factory";

export const homeOf = (env: Env) => env.HOME || homedir();

export const configFolder = (env: Env) => join(env.XDG_CONFIG_HOME || join(homeOf(env), ".config"), NAME);
export const stateFolder = (env: Env) => join(env.XDG_STATE_HOME || join(homeOf(env), ".local", "state"), NAME);
/** The versions of the factory. This place and the command are the same for everybody, the deny list of a workspace names them. */
export const installFolder = (env: Env) => join(homeOf(env), ".local", "share", NAME);
export const commandPath = (env: Env) => join(homeOf(env), ".local", "bin", NAME);

/** The logs of the runs in this workspace: two of them can have a task with the same slug, and also the same name. */
export const runsOf = (env: Env, folder: string) =>
  join(stateFolder(env), "runs", `${basename(folder)}-${createHash("sha256").update(folder).digest("hex").slice(0, 8)}`);

/** Replace the file as a whole: nobody reads half of it. */
export function writeWhole(path: string, text: string, mode?: number) {
  const temporary = `${path}.${process.pid}.tmp`;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(temporary, text, { mode });
  renameSync(temporary, path);
}

export const writeJson = (path: string, value: unknown) => writeWhole(path, `${JSON.stringify(value, null, 2)}\n`);

/** The home folder of the user whatever HOME says, which Bun uses for homedir() and userInfo(); null when nobody knows it. */
function realHome(): string | null {
  const { stdout } = spawnSync("getent", ["passwd", String(process.getuid?.())], { encoding: "utf8" });
  return stdout?.trim().split(":")[5] || null;
}

/** Whether HOME is the home folder of the user, and not one that a test has set up. */
export function hasRealHome(env: Env): boolean {
  const real = realHome();
  return real === null || realOrSelf(homeOf(env)) === realOrSelf(real);
}

/**
 * A session of the factory must not install, change or start the factory it runs in. With a home
 * folder of its own it may: so a run can test the toolkit.
 */
export function refuseInSession(env: Env, command: string) {
  if (!env[SESSION_VARIABLE]) return;
  const real = realHome();
  // The XDG variables can still name the folders of the user.
  const theirs = real !== null && [configFolder(env), stateFolder(env)].some((path) => within(path, real) && !within(path, homeOf(env)));
  if (hasRealHome(env) || theirs) throw new DaemonError(`${command} is not allowed in a session of the factory (${SESSION_VARIABLE} is set); test it with a home folder of its own`);
}
