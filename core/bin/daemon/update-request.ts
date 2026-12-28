// update.json: the version the running factory makes room for, because a person wants it or because
// an interrupted task goes first. The factory brings what it has begun to its end and begins
// nothing else; the next start reads the file and changes to that version.

import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { Env } from "../factory/command.ts";
import { isObject } from "../shared/files.ts";
import { stateFolder, writeJson } from "./home.ts";
import { runningFactory } from "./lock.ts";
import { isVersion } from "./newest.ts";
import type { OpenRun } from "./open-runs.ts";
import { readState } from "./state-file.ts";

/**
 * automatic: no person has asked. A start has found the newest version, and an interrupted task goes first.
 * tried: the active version has ended for this change, so what is interrupted now cannot go on with it.
 */
export type UpdateRequest = { version: string; at: string; automatic?: true; tried?: true };

const requestPath = (env: Env) => join(stateFolder(env), "update.json");

export const writeRequest = (env: Env, request: UpdateRequest) => writeJson(requestPath(env), request);
export const removeRequest = (env: Env) => rmSync(requestPath(env), { force: true });

/** null without a file, and for one that names no version, for example because a power failure has cut it off. */
export function readRequest(env: Env): UpdateRequest | null {
  try {
    const value: unknown = JSON.parse(readFileSync(requestPath(env), "utf8"));
    return isObject(value) && typeof value.version === "string" && isVersion(value.version) ? value as UpdateRequest : null;
  } catch {
    return null;
  }
}

/** Note that the active version has nothing left to do before the change. */
export function markTried(env: Env) {
  const request = readRequest(env);
  if (request && !request.tried) writeRequest(env, { ...request, tried: true });
}

/** When the change to a requested version comes. interrupted: the run that goes first. */
export function whenText(env: Env, interrupted: OpenRun | undefined): string {
  const running = runningFactory(env);
  const run = running && readState(env)?.runs[0];
  if (run) return `after ${run.ticket}`;
  if (interrupted) return `once ${interrupted.ticket.id}, which was interrupted, has ended or cannot go on`;
  return running ? "within a minute" : "at the next start";
}
