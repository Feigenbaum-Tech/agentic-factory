// After the last merge of a task its ticket goes to where the config wants merged ones, wherever it
// stands. That is found out beside the rounds, which never wait for it.

import { orProblem } from "../factory/run-end.ts";
import { errorMessage } from "../shared/errors.ts";
import type { Out } from "../shared/output.ts";
import { nameOf } from "../tracker/tracker.ts";
import type { Ticket } from "../tracker/tracker.ts";
import { closeMerged } from "./close-merged.ts";
import type { Workspace } from "./loop.ts";
import { isMine } from "./next-start.ts";

type Deps = {
  out: Out; failed: (text: string) => void;
  /** Whether nothing is closed any more. */
  stopped: () => Promise<boolean>;
  /** Do the work unless the ticket is in hand already. */
  alone: (ticket: Ticket, work: () => Promise<void>) => Promise<void>;
  /** Whether a run of the ticket is open; asked right before the work. */
  hasRun: (ticket: Ticket) => boolean;
};

export function createCloser({ out, failed, stopped, alone, hasRun }: Deps) {
  /** What keeps tickets open, as lines for the terminal; from the last pass that came to its end. */
  let unclosed: string[] = [];
  let pass: Promise<void> | null = null;

  /** ended: the tickets whose run has just ended; the list can be older than that. */
  async function closeAll(work: { workspace: Workspace; tickets: Ticket[] }[], ended: Set<string>) {
    const open: string[] = [];
    for (const { workspace, tickets } of work) {
      if (!workspace.tracker.knows("merged")) continue;
      for (const ticket of tickets.filter((item) => isMine(item, workspace.account) && !ended.has(item.url))) {
        if (await stopped()) return;
        await alone(ticket, async () => {
          if (hasRun(ticket)) return;
          // One that cannot be asked about does not hold up the others.
          const result = await orProblem(closeMerged(workspace, ticket, stopped));
          const name = nameOf(ticket);
          if (result === "closed") out(`factory: ${name} is finished: every pull request is merged, and every phase is done\n`);
          else if (result === null || await stopped()) return;
          else if ("open" in result) open.push(`${name} stays open: ${result.open}`);
          else {
            open.push(`${name} stays open: ${result.problem}`);
            failed(`${name} is not closed: ${result.problem}`);
          }
        });
      }
    }
    unclosed = open;
  }

  return {
    unclosed: () => unclosed,
    /** The pass at work, else null. */
    pass: () => pass,
    /** Begin a pass, also while nothing may start; none while the last one is still at work. */
    begin(...given: Parameters<typeof closeAll>) {
      pass ??= closeAll(...given).catch((error: unknown) => {
        failed(errorMessage(error));
        out(`factory: closing: ${error instanceof Error ? error.stack : String(error)}\n`);
      }).finally(() => { pass = null; });
    },
  };
}
