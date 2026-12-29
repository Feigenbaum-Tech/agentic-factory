// Which runs a person has stopped at their ticket: it is blocked or closed while the run works.

import type { Tracker } from "../tracker/tracker.ts";
import type { Run } from "./run-list.ts";

/**
 * Call halt for each of these runs whose ticket a person has blocked or closed. One question for
 * all of them; only a ticket that is not at running is asked for itself, because right after a
 * change GitHub can still list the old labels. Rejects when GitHub does not answer: then nobody
 * knows, and the run goes on.
 */
export async function findHalted(runs: Run[], tracker: Tracker, halt: (run: Run) => void) {
  const running = new Set((await tracker.list("running")).map(({ id }) => id));
  for (const run of runs) if (!running.has(run.ticket.id) && await tracker.isHalted(run.ticket)) halt(run);
}
