import { join } from "node:path";

import { ticketOf } from "../factory/pull-text.ts";
import { openTasks } from "../task/session-task.ts";
import type { Ticket } from "../tracker/tracker.ts";

/** The open task whose first reference is this ticket, or what a person has to do first. */
export function findTask(folder: string, { id, number }: Ticket): { slug: string } | { problem: string } {
  // GitHub does not distinguish upper and lower case in owner and name.
  const slugs = openTasks(folder).filter((slug) => ticketOf(join(folder, "tasks", slug))?.id.toLowerCase() === id.toLowerCase());
  if (slugs.length === 1) return { slug: slugs[0] };
  if (!slugs.length) return { problem: `no open task in tasks/ has ${id} as its first reference; run /create-task ${number} first` };
  return {
    problem: `${slugs.length} open tasks have ${id} as their first reference: ${slugs.join(", ")}; ` +
      "close all but one with: bun .agentic-toolkit/bin/task.ts status <slug> --state cancelled",
  };
}
