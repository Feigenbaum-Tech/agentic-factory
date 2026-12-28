// The runs this computer has begun and whose end is not at the ticket yet. The next start reads
// them: they prove that a ticket at running belongs to this computer, and hold the results that
// GitHub did not take in time.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Env } from "../factory/command.ts";
import type { FactoryEvent, Ticket, TicketState } from "../tracker/tracker.ts";
import { stateFolder, writeJson } from "./home.ts";

/** commented: the comment is written, only the state is missing. */
export type End = { event: FactoryEvent; state: TicketState; commented: boolean };
/** folder: of the workspace; end: null while the run works or when it was interrupted. */
export type OpenRun = { folder: string; ticket: Ticket; slug: string | null; since: string; end: End | null };

const openRunsPath = (env: Env) => join(stateFolder(env), "open-runs.json");

export const writeOpenRuns = (env: Env, runs: OpenRun[]) => writeJson(openRunsPath(env), runs);

/** Empty without a file, and for one that is cut off by a power failure: then a ticket at running waits for a person. */
export function readOpenRuns(env: Env): OpenRun[] {
  try {
    return JSON.parse(readFileSync(openRunsPath(env), "utf8")) as OpenRun[];
  } catch {
    return [];
  }
}
