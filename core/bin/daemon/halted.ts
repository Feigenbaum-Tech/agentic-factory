// Which runs a person has stopped at their ticket: it is blocked or closed while the run works.

import type { Ticket, Tracker } from "../tracker/tracker.ts";
import type { Run } from "./run-list.ts";

/**
 * Call halt for each of these runs whose ticket a person has blocked or closed. listed: the open
 * tickets of this round; only one that does not stand as started there is asked for itself, because
 * right after a change a list can still show the old state. When there is no answer, nobody knows,
 * and the run goes on. trying: reports an error of what it is given, so one ends only its own question.
 */
export async function findHalted(runs: Run[], listed: Ticket[], tracker: Tracker, trying: (work: () => Promise<void>) => Promise<void>, halt: (run: Run) => void) {
  const started = new Set(listed.filter(({ at }) => at === "started").map(({ url }) => url));
  for (const run of runs.filter(({ ticket }) => !started.has(ticket.url))) {
    await trying(async () => {
      const { open, at } = await tracker.get(run.ticket.ref);
      if (!open || at === "blocked") halt(run);
    });
  }
}
