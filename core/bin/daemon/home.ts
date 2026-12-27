// Where the factory keeps its own files on this computer, outside of every repository.

import { createHash } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import type { Env } from "../factory/command.ts";

const NAME = "agentic-factory";

export const homeOf = (env: Env) => env.HOME || homedir();

export const configFolder = (env: Env) => join(env.XDG_CONFIG_HOME || join(homeOf(env), ".config"), NAME);
export const stateFolder = (env: Env) => join(env.XDG_STATE_HOME || join(homeOf(env), ".local", "state"), NAME);

/** The logs of the runs in this workspace: two of them can have a task with the same slug, and also the same name. */
export const runsOf = (env: Env, folder: string) =>
  join(stateFolder(env), "runs", `${basename(folder)}-${createHash("sha256").update(folder).digest("hex").slice(0, 8)}`);

/** Replace the file as a whole: nobody reads half of it. */
export function writeJson(path: string, value: unknown) {
  const temporary = `${path}.${process.pid}.tmp`;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}
