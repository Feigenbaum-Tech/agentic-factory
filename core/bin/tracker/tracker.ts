// What the daemon knows about tickets. Label names and the ticket tool stay behind this interface.

import { ScriptError } from "../shared/errors.ts";
import type { PullInfo } from "../task/pull-requests.ts";
import type { TicketState } from "../workspace/factory-config.ts";

export type { TicketState };
/** id: as ticketOf reads it from a task, "owner/name#60". */
export type Ticket = { id: string; number: number; url: string; title: string; assignees: string[]; createdAt: string };

/** slug: null when the ticket has no task folder. */
export type FactoryEvent = { slug: string | null } & (
  /** commit: null when the plan has changes that are not committed yet. */
  | { event: "started"; plan: string; commit: string | null }
  | { event: "handed_over"; pulls: PullInfo[]; open_phases: number[] }
  | { event: "blocked"; reason: string; session?: string; pulls?: PullInfo[] }
  | { event: "quota"; resets_at: string | null });

/** Every function rejects with a TrackerError when the ticket tool does not answer as expected. */
export interface Tracker {
  /** The open tickets in this state, the oldest first. */
  list(state: TicketState): Promise<Ticket[]>;
  setState(ticket: Ticket, state: TicketState): Promise<void>;
  /** Write a comment: a text for people and a hidden line with the same data. */
  report(ticket: Ticket, event: FactoryEvent): Promise<void>;
}

export class TrackerError extends ScriptError {}
