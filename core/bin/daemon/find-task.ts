import { join } from "node:path";

import { checkTask } from "../factory/prepare.ts";
import { ticketOf } from "../factory/pull-text.ts";
import { git } from "../shared/git.ts";
import { doneTasks, openTasks } from "../task/session-task.ts";
import { prepareTask } from "../task/start.ts";
import { nameOf } from "../tracker/tracker.ts";
import type { Ticket } from "../tracker/tracker.ts";

/** An address as it counts: people copy it with a query, an anchor or a slash at the end, and write owner and name as they like. */
const plain = (url: string) => url.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();

/** Those of these tasks whose first reference is this ticket. */
const ofTicket = (folder: string, { url }: Ticket, slugs: string[]) =>
  slugs.filter((slug) => plain(ticketOf(join(folder, "tasks", slug))?.url ?? "") === plain(url));

/** The open task whose first reference is this ticket, or what a person has to do first. */
export function findTask(folder: string, ticket: Ticket): { slug: string } | { problem: string } {
  const slugs = ofTicket(folder, ticket, openTasks(folder));
  if (slugs.length === 1) return { slug: slugs[0] };
  if (!slugs.length) return { problem: `no open task in tasks/ has ${nameOf(ticket)} as its first reference; run /create-task ${ticket.ref} first` };
  return {
    problem: `${slugs.length} open tasks have ${nameOf(ticket)} as their first reference: ${slugs.join(", ")}; ` +
      "close all but one with: bun .agentic-factory/bin/task.ts status <slug> --state cancelled",
  };
}

/** The task that tells whether this ticket is finished: the open one, and without one the task a person has set to done. */
export function findTaskToClose(folder: string, ticket: Ticket) {
  const done = ofTicket(folder, ticket, openTasks(folder)).length ? [] : ofTicket(folder, ticket, doneTasks(folder));
  return done.length === 1 ? { slug: done[0] } : findTask(folder, ticket);
}

/** The commit of a file or folder; null when it has changes that are not committed yet. */
export const versionOf = (folder: string, path: string) =>
  (git(folder, "status", "--porcelain", "--", path).stdout ? null : git(folder, "log", "-1", "--format=%H", "--", path).stdout || null);

/** The plan the implementation follows. A TaskError names the missing step. */
export async function planOf(folder: string, slug: string) {
  const task = await prepareTask(folder, slug, "run");
  checkTask(task);
  return { plan: task.document.name, commit: versionOf(folder, task.planPath) };
}
