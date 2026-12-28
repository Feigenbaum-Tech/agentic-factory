// What the daemon knows about tickets. Label names and the ticket tool stay behind this interface.

import { ScriptError } from "../shared/errors.ts";
import type { PullInfo } from "../task/pull-requests.ts";
import type { TicketState } from "../workspace/factory-config.ts";

export type { TicketState };
/** id: as ticketOf reads it from a task, "owner/name#60". */
export type Ticket = { id: string; number: number; url: string; title: string; assignees: string[]; createdAt: string };

/** slug: null when the ticket has no task folder. */
export type FactoryEvent = { slug: string | null } & (
  /** run: names this one run on every computer; commit: null when the plan has changes that are not committed yet. */
  | { event: "started"; run: string; plan: string; commit: string | null }
  | { event: "handed_over"; pulls: PullInfo[]; open_phases: number[] }
  | { event: "blocked"; reason: string; session?: string; pulls?: PullInfo[] }
  | { event: "quota"; resets_at: string | null });

/** Who has set the label for ready last. */
export type Approval = { by: string; mayWrite: boolean };

/** One point of a check. fix: a command or a step; with ok it can wait, but not for long. passing: as in TrackerError. */
export type Finding = { ok: boolean; what: string; fix?: string; passing?: true };

/** Every function but check rejects with a TrackerError when the ticket tool does not answer as expected. */
export interface Tracker {
  /** The open tickets in this state, the oldest first. */
  list(state: TicketState): Promise<Ticket[]>;
  /** Who has released this ticket. */
  approval(ticket: Ticket): Promise<Approval>;
  /** The run that was started last on any computer of the account, null without one. */
  lastStart(ticket: Ticket): Promise<string | null>;
  /** Assign it to the account of the factory. */
  assignToMe(ticket: Ticket): Promise<void>;
  /** The open tickets that have to be closed before this one. */
  blockers(ticket: Ticket): Promise<Ticket[]>;
  setState(ticket: Ticket, state: TicketState): Promise<void>;
  /** Write a comment: a text for people and a hidden line with the same data. */
  report(ticket: Ticket, event: FactoryEvent): Promise<void>;
  /** Whether login, rights and the names of the states are right. Reads only. */
  check(): Promise<Finding[]>;
}

/** passing: the ticket tool did not answer or asks to wait, so the same question can get another answer later. */
export class TrackerError extends ScriptError {
  readonly passing: boolean;
  constructor(message: string, { passing = false } = {}) {
    super(message);
    this.passing = passing;
  }
}
/** The ticket was deleted: nothing can be written to it any more. */
export class TicketGoneError extends TrackerError {}
