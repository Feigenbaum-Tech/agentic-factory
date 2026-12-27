import type { Ticket } from "../tracker/tracker.ts";

/** How many tasks run at the same time. */
export const MOST_RUNS = 1;

/** A ticket that waits for a run; running: one was interrupted. */
export type Waiting = { state: "ready" | "running"; ticket: Ticket };

/** The ticket whose run begins next, or null: running before ready, then the oldest. */
export function nextStart<T extends Waiting>(waiting: T[]): T | null {
  return [...waiting].sort((a, b) => Number(b.state === "running") - Number(a.state === "running") ||
    Date.parse(a.ticket.createdAt) - Date.parse(b.ticket.createdAt))[0] ?? null;
}
