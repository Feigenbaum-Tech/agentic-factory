// update.json: the version a person wants, which the running factory makes room for. It lets its
// task end and begins no other one; the next start reads the file and changes to that version.

import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { Env } from "../factory/command.ts";
import { isObject } from "../shared/files.ts";
import { stateFolder, writeJson } from "./home.ts";
import { runningFactory } from "./lock.ts";
import { readState } from "./state-file.ts";

export type UpdateRequest = { version: string; at: string };

const requestPath = (env: Env) => join(stateFolder(env), "update.json");

export const writeRequest = (env: Env, request: UpdateRequest) => writeJson(requestPath(env), request);
export const removeRequest = (env: Env) => rmSync(requestPath(env), { force: true });

/** null without a file, and for one that is cut off by a power failure. */
export function readRequest(env: Env): UpdateRequest | null {
  try {
    const value: unknown = JSON.parse(readFileSync(requestPath(env), "utf8"));
    return isObject(value) && typeof value.version === "string" ? value as UpdateRequest : null;
  } catch {
    return null;
  }
}

/** When the change to a requested version comes. */
export function whenText(env: Env): string {
  if (!runningFactory(env)) return "at the next start";
  const run = readState(env)?.runs[0];
  return run ? `after ${run.ticket}` : "within a minute";
}
