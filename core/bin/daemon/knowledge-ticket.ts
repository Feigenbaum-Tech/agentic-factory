// How the care of the knowledge has ended, at a ticket: at most one is open. The first care that needs a
// person opens it, the next ones comment there, and one that leaves nothing open closes it. The
// result itself is on origin already. What the ticket tool does not take stays in a file, for the
// next round of the service or its next start.

import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { TrackerError, nameOf } from "../tracker/tracker.ts";
import type { FactoryEvent, Tracker } from "../tracker/tracker.ts";
import { writeJson } from "./home.ts";
import type { Maintenance } from "./reservation.ts";

/** opened: the ticket is there, but the list has not shown it yet. */
type Waiting = { event: Extract<FactoryEvent, { event: "maintained" }>; opened: boolean };

const TITLE = "Knowledge: what the care of the pages leaves to a person";
/** In the folder with the logs of the workspace. */
const waitingPath = (runs: string) => join(runs, "knowledge-ticket.json");

function readWaiting(runs: string): Waiting | null {
  try {
    return JSON.parse(readFileSync(waitingPath(runs), "utf8")) as Waiting;
  } catch {
    return null;
  }
}

const eventOf = ({ result, finished, host, summary, open }: Maintenance): Waiting["event"] =>
  ({ event: "maintained", slug: null, result: result ?? "failed", finished: finished ?? "", host, summary: summary ?? "", open });

/** Returns what has happened, or null when no ticket is needed. opened() is called once the new ticket is there. */
async function write(tracker: Tracker, { event, opened }: Waiting, onOpened: () => void): Promise<string | null> {
  const needsPerson = event.result === "failed" || event.open.length > 0;
  let ticket = await tracker.knowledgeTicket();
  if (!ticket) {
    // Never a second one: the label can be missing at the first, which no list would find then.
    if (opened) throw new TrackerError("the new ticket about the knowledge is not in the list of open tickets; look whether it has the label for it");
    if (!needsPerson) return null;
    await tracker.create(TITLE, event);
    onOpened();
    ticket = await tracker.knowledgeTicket();
    if (!ticket) throw new TrackerError("the new ticket about the knowledge is not in the list of open tickets yet", { passing: true });
    return `${nameOf(ticket)} is opened`;
  }
  if (opened) return `${nameOf(ticket)} is opened`;
  // The comment can be there although its call has failed.
  if (await tracker.lastCare(ticket) !== event.finished) await tracker.report(ticket, event);
  return `${nameOf(ticket)} is ${!needsPerson && await tracker.close(ticket) ? "closed" : "commented"}`;
}

/**
 * Say at the ticket how this care has ended; null: how the last one has that still waits. runs: the
 * folder with the logs. Returns what has happened, or null when there was nothing to do. A
 * TrackerError that is passing leaves it waiting; after any other one it is given up.
 */
export async function showCare(runs: string, tracker: Tracker, care: Maintenance | null): Promise<string | null> {
  const waiting = care ? { event: eventOf(care), opened: false } : readWaiting(runs);
  if (!waiting) return null;
  let keep = false;
  try {
    return tracker.keepsKnowledge ? await write(tracker, waiting, () => { waiting.opened = true; }) : null;
  } catch (error) {
    keep = error instanceof TrackerError && error.passing;
    throw error;
  } finally {
    if (keep) writeJson(waitingPath(runs), waiting);
    else rmSync(waitingPath(runs), { force: true });
  }
}
