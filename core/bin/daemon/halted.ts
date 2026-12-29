// Which runs a person has stopped at their ticket: it is blocked or closed while the run works.

import type { Tracker } from "../tracker/tracker.ts";
import type { Run } from "./run-list.ts";

/**
 * Call halt for each of these runs whose ticket a person has blocked or closed. One question for
 * all of them; only a ticket that is not at running is asked for itself, because right after a
 * change GitHub can still list the old labels. When GitHub does not answer, nobody knows, and the
 * run goes on. trying: reports an error of what it is given; one about a ticket ends only its own question.
 */
export async function findHalted(runs: Run[], tracker: Tracker, trying: (work: () => Promise<void>) => Promise<void>, halt: (run: Run) => void) {
  await trying(async () => {
    const running = new Set((await tracker.list("running")).map(({ id }) => id));
    for (const run of runs.filter(({ ticket }) => !running.has(ticket.id))) {
      await trying(async () => { if (await tracker.isHalted(run.ticket)) halt(run); });
    }
  });
}
