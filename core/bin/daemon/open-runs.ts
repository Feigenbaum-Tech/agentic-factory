// The runs this computer has begun and whose end is not at the ticket yet. The next start reads
// them: with the last start at the ticket they prove that a started ticket belongs to this
// computer, and they hold the results that could not be written in time.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Env } from "../factory/command.ts";
import type { FactoryEvent, Ticket } from "../tracker/tracker.ts";
import type { Kind, RunEvent } from "../workspace/ticket-targets.ts";
import { stateFolder, writeJson } from "./home.ts";

/** at: where the ticket goes; commented: the comment is written, only that is missing. */
export type End = { event: FactoryEvent; at: RunEvent; commented: boolean };
/**
 * folder: of the workspace; place: where the ticket is, as Workspace.place when the run began; kind:
 * what it does, so that every change takes the same target; run: its name in the comment `started`; before: the run that was started last
 * before it; end: null while the run works or when it was interrupted.
 */
export type OpenRun = { folder: string; place: string; ticket: Ticket; kind: Kind; run: string; before: string | null; slug: string | null; since: string; end: End | null };

const openRunsPath = (env: Env) => join(stateFolder(env), "open-runs.json");

/** Whether nobody has started the ticket since this run began; its own comment can be missing. */
export const isLatest = ({ run, before }: OpenRun, lastStart: string | null) => lastStart === run || lastStart === before;

/** The runs that were interrupted and could go on in one of these workspaces. One with an end has nothing left to do. */
export const interruptedIn = (runs: OpenRun[], folders: string[]) => runs.filter(({ folder, end }) => end === null && folders.includes(folder));

export const writeOpenRuns = (env: Env, runs: OpenRun[]) => writeJson(openRunsPath(env), runs);

/** Empty without a file, and for one that is cut off by a power failure: then a started ticket waits for a person. Entries without a place are of an older version. */
export function readOpenRuns(env: Env): OpenRun[] {
  try {
    return (JSON.parse(readFileSync(openRunsPath(env), "utf8")) as OpenRun[]).filter(({ place }) => place !== undefined);
  } catch {
    return [];
  }
}
