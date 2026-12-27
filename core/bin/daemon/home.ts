// Where the factory keeps its own files on this computer, outside of every repository.

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import type { Env } from "../factory/command.ts";

const NAME = "agentic-factory";

export const homeOf = (env: Env) => env.HOME || homedir();

export const configFolder = (env: Env) => join(env.XDG_CONFIG_HOME || join(homeOf(env), ".config"), NAME);
export const stateFolder = (env: Env) => join(env.XDG_STATE_HOME || join(homeOf(env), ".local", "state"), NAME);

/** Replace the file as a whole: nobody reads half of it. */
export function writeJson(path: string, value: unknown) {
  const temporary = `${path}.${process.pid}.tmp`;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}
