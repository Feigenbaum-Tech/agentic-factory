// Which ticket begins next, and whether it may: decisions without Git and GitHub.

import type { Approval, Ticket } from "../tracker/tracker.ts";

/** How many tasks run at the same time. */
export const MOST_RUNS = 1;

/** A ticket that waits for a run; running: one was interrupted. */
export type Waiting = { state: "ready" | "running"; ticket: Ticket };

/** The order in which tickets begin: running before ready, then the oldest. */
export function inOrder<T extends Waiting>(waiting: T[]): T[] {
  return [...waiting].sort((a, b) => Number(b.state === "running") - Number(a.state === "running") ||
    Date.parse(a.ticket.createdAt) - Date.parse(b.ticket.createdAt));
}

/** GitHub does not distinguish upper and lower case in logins. */
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Whether the factory of `me` may take the ticket: wait names what keeps it from that. approval
 * is asked for only where it counts; a running ticket had it when its run began. begunHere:
 * whether that was on this computer; on another one the run can still be at work.
 */
export async function admission({ state, ticket: { assignees } }: Waiting, me: string, begunHere: boolean, approval: () => Promise<Approval>): Promise<{ assign: boolean } | { wait: string }> {
  const mine = assignees.some((login) => same(login, me));
  if (!mine && assignees.length) return { wait: `is assigned to ${assignees.join(", ")}, not to ${me}` };
  if (state === "running") {
    if (!mine) return { wait: `is running, but no longer assigned to ${me}` };
    return begunHere ? { assign: false } : { wait: "is running, but was not begun on this computer" };
  }
  const { by, mayWrite } = await approval();
  if (mine) return mayWrite ? { assign: false } : { wait: `was released by ${by}, who may not write to the repository` };
  return same(by, me) ? { assign: true } : { wait: `is assigned to nobody and was released by ${by}, not by ${me}` };
}

/** Why a ticket with these open predecessors is blocked, or null without one. */
export const blockedBy = (open: Ticket[]) => (open.length
  ? `blocked by ${open.length > 1 ? "open issues" : "an open issue"}:\n${open.map(({ id, title, url }) => `- ${id} ${title}, ${url}`).join("\n")}\nclose ${open.length > 1 ? "them" : "it"}, then release this one again`
  : null);
