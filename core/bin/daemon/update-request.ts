// update.json: the version the running factory makes room for, because a person wants it or because
// an interrupted task goes first. The factory brings what it has begun to its end and begins
// nothing else; the next start reads the file and changes to that version.

import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { Env } from "../factory/command.ts";
import { isObject } from "../shared/files.ts";
import { compareVersions } from "../task/check-git.ts";
import { nameOf } from "../tracker/tracker.ts";
import { stateFolder, writeJson } from "./home.ts";
import { runningFactory } from "./lock.ts";
import { isVersion } from "./newest.ts";
import type { OpenRun } from "./open-runs.ts";
import { readState } from "./state-file.ts";

/** Older versions know neither a trial nor `choose`, and do not read update.json. */
export const LEAST = "2.2.0";

/**
 * automatic: no person has asked. A start has found the newest version, and an interrupted task goes first.
 * begun: a factory runs with this request; without a signal it stays behind when that one is killed.
 * tried: the active version has ended for this change, so what is interrupted now cannot go on with it.
 */
export type UpdateRequest = { version: string; at: string; automatic?: true; begun?: true; tried?: true };

const requestPath = (env: Env) => join(stateFolder(env), "update.json");

export const writeRequest = (env: Env, request: UpdateRequest) => writeJson(requestPath(env), request);
export const removeRequest = (env: Env) => rmSync(requestPath(env), { force: true });

/** What was killed when it went on with a task would be again, so that counts as tried. */
function leftBehind(env: Env, request: UpdateRequest): UpdateRequest {
  if (!request.begun || runningFactory(env)) return request;
  const { begun: _begun, ...rest } = request;
  return { ...rest, tried: true };
}

/** null without a file, and for one that names no version a request can be for, for example because a power failure has cut it off. */
export function readRequest(env: Env): UpdateRequest | null {
  try {
    const value: unknown = JSON.parse(readFileSync(requestPath(env), "utf8"));
    return isObject(value) && typeof value.version === "string" && isVersion(value.version) && compareVersions(value.version, LEAST) !== -1 ? leftBehind(env, value as UpdateRequest) : null;
  } catch {
    return null;
  }
}

/** Note how far the active version is with what goes before the change; null: a signal ends it, so it has not tried yet. */
export function markRequest(env: Env, how: "begun" | "tried" | null) {
  const request = readRequest(env);
  if (!request || (!how && !request.begun)) return;
  const { begun: _begun, ...rest } = request;
  writeRequest(env, { ...rest, ...(how && { [how]: true }) });
}

/** When the change to a requested version comes. interrupted: the run that goes first. */
export function whenText(env: Env, interrupted: OpenRun | undefined): string {
  const running = runningFactory(env);
  if (running && compareVersions(running.version, LEAST) === -1) return `once ${running.version}, which still runs (PID ${running.pid}) and cannot make room by itself, was ended by hand`;
  const state = running && readState(env);
  const working = state ? [...state.runs.map(({ ticket }) => ticket), ...(state.knowledge?.some(({ since }) => since) ? ["the care of the knowledge"] : [])] : [];
  if (working.length) return `after ${working.join(", ")}`;
  if (interrupted) return `once ${nameOf(interrupted.ticket)}, which was interrupted, has ended or cannot go on`;
  return running ? "within a minute" : "at the next start";
}
