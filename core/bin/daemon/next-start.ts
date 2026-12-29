// Which ticket begins next, and whether it may: decisions without Git and the ticket tool.

import { nameOf } from "../tracker/tracker.ts";
import type { Ticket } from "../tracker/tracker.ts";
import { same } from "../workspace/ticket-targets.ts";

/** The order in which tickets begin: started before released, then the oldest. started: a run was interrupted. */
export function inOrder<T extends { ticket: Ticket }>(waiting: T[]): T[] {
  return [...waiting].sort((a, b) => Number(b.ticket.at === "started") - Number(a.ticket.at === "started") ||
    Date.parse(a.ticket.createdAt) - Date.parse(b.ticket.createdAt));
}

/** Whether the ticket is assigned to this account, perhaps beside others. */
export const isMine = ({ assignees }: Ticket, me: string) => assignees.some((login) => same(login, me));

/**
 * What keeps the factory of `me` from taking a ticket that is released or started, or null.
 * begunHere: whether its run began on this computer; on another one it can still be at work.
 */
export function refusal(ticket: Ticket, me: string, begunHere: boolean): string | null {
  const { at, assignees } = ticket;
  if (!isMine(ticket, me)) {
    return assignees.length ? `is assigned to ${assignees.join(", ")}, not to ${me}`
      : `is ${at === "started" ? "at work" : "released"}, but assigned to nobody; assign it to ${me}`;
  }
  return at === "started" && !begunHere ? "stands as started, but no run of this computer works on it" : null;
}

/** What a ticket with these open predecessors waits for, or null without one. */
export const waitsFor = (open: Ticket[]) => (open.length ? `waits for ${open.map((ticket) => `${nameOf(ticket)} (${ticket.title})`).join(" and ")} to be closed` : null);
