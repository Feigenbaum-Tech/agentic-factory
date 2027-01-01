// What the running factory tells `status`: it only writes this file and never reads it.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Env } from "../factory/command.ts";
import { errorMessage } from "../shared/errors.ts";
import type { Finding } from "../tracker/tracker.ts";
import { DaemonError } from "./errors.ts";
import { stateFolder, writeJson } from "./home.ts";
import type { Maintenance } from "./reservation.ts";

export type FactoryState = {
  /** Written again every minute. */
  updated: string;
  /** folder: of the workspace; an older version does not write it. ended: the result is not at the ticket yet. ports: as "42110-42119", null once it has ended. */
  runs: { folder?: string; ticket: string; url: string; slug: string | null; since: string; ports: string | null; ended: boolean }[];
  /** Per workspace what has to be done there; while a finding is not ok, nothing starts. */
  workspaces: { folder: string; findings: Finding[] }[];
  /** Released or interrupted tickets that do not start now, and why. */
  waiting: { ticket: string; url: string; reason: string }[];
  /** Until then nothing starts anywhere, because the quota is used up. */
  quota_until: string | null;
  last_error: { at: string; text: string } | null;
  /** The care of the knowledge for each workspace that has had one; since: of the one at work here, else null. An older version does not write it. */
  knowledge?: { folder: string; since: string | null; last: Maintenance | null }[];
};

/** After this many minutes without a new state the factory no longer works, also when its process is still there. */
const SILENT_MINUTES = 5;

const statePath = (env: Env) => join(stateFolder(env), "state.json");

export const writeState = (env: Env, state: FactoryState) => writeJson(statePath(env), state);

/** null: the factory has never run here. */
export function readState(env: Env): FactoryState | null {
  const path = statePath(env);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as FactoryState;
  } catch (error) {
    throw new DaemonError(`cannot read ${path}: ${errorMessage(error)}`);
  }
}

/** One line per finding, with what to do below it. */
export const findingText = ({ ok, what, fix }: Finding) =>
  `  ${ok ? (fix ? "warn" : "ok  ") : "FAIL"}  ${what}\n${fix ? `        -> ${fix}\n` : ""}`;

/** The care at work, and else how the last one has ended or who has reserved the next one. */
function knowledgeText({ folder, since, last }: NonNullable<FactoryState["knowledge"]>[number], silent: boolean): string {
  if (since) return `\n${silent ? "interrupted: care" : "takes care"} of the knowledge of ${folder}, since ${since}\n`;
  if (!last) return "";
  const { by, host, started, finished, result, summary, open } = last;
  if (!finished) return `\nknowledge of ${folder}: reserved by ${by} on ${host} since ${started}\n`;
  return `\nknowledge of ${folder}: ${result}, ${finished}, by ${by} on ${host}\n${[...(summary ? [summary] : []), ...open.map((item) => `open: ${item}`)].map((line) => `  ${line}\n`).join("")}`;
}

/** running: whether its process is there; it writes the state once more right before it ends. */
export function stateText(state: FactoryState, running: boolean, now: Date): string {
  const silent = !running || now.getTime() - Date.parse(state.updated) > SILENT_MINUTES * 60_000;
  const lines = [silent ? `not running; last seen ${state.updated}\n` : `running; last seen ${state.updated}\n`];
  if (state.quota_until && !silent) lines.push(`\nquota used up: nothing starts before ${state.quota_until}\n`);
  for (const { ticket, url, slug, since, ports, ended } of state.runs) {
    lines.push(`\n${silent ? "interrupted" : ended ? "ended, but the ticket does not say so yet" : "working on"}: ${ticket}${slug ? `, tasks/${slug}` : ""}, since ${since}${ports && !silent ? `, ports ${ports}` : ""}\n  ${url}\n`);
  }
  for (const { folder, findings } of state.workspaces) {
    lines.push(`\n${folder}: ${findings.some((item) => !item.ok) ? "nothing starts here" : "ready"}\n`, ...findings.map(findingText));
  }
  if (state.waiting.length) lines.push("\nnot started:\n", ...state.waiting.map(({ ticket, url, reason }) => `  ${ticket}: ${reason}\n    ${url}\n`));
  lines.push(...(state.knowledge ?? []).map((item) => knowledgeText(item, silent)));
  if (state.last_error) lines.push(`\nlast error, ${state.last_error.at}:\n  ${state.last_error.text.replace(/\n/g, "\n  ")}\n`);
  return lines.join("");
}
