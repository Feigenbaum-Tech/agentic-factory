import { join } from "node:path";

import { ticketOf } from "../factory/pull-text.ts";
import { doneTasks, openTasks } from "../task/session-task.ts";
import type { Ticket } from "../tracker/tracker.ts";

/** Those of these tasks whose first reference is this ticket. GitHub does not distinguish upper and lower case in owner and name. */
const ofTicket = (folder: string, { id }: Ticket, slugs: string[]) =>
  slugs.filter((slug) => ticketOf(join(folder, "tasks", slug))?.id.toLowerCase() === id.toLowerCase());

/** The open task whose first reference is this ticket, or what a person has to do first. */
export function findTask(folder: string, ticket: Ticket): { slug: string } | { problem: string } {
  const { id, number } = ticket;
  const slugs = ofTicket(folder, ticket, openTasks(folder));
  if (slugs.length === 1) return { slug: slugs[0] };
  if (!slugs.length) return { problem: `no open task in tasks/ has ${id} as its first reference; run /create-task ${number} first` };
  return {
    problem: `${slugs.length} open tasks have ${id} as their first reference: ${slugs.join(", ")}; ` +
      "close all but one with: bun .agentic-toolkit/bin/task.ts status <slug> --state cancelled",
  };
}

/** The task that tells whether this ticket can be closed: the open one, and without one the task a person has set to done. */
export function findTaskToClose(folder: string, ticket: Ticket) {
  const done = ofTicket(folder, ticket, openTasks(folder)).length ? [] : ofTicket(folder, ticket, doneTasks(folder));
  return done.length === 1 ? { slug: done[0] } : findTask(folder, ticket);
}
