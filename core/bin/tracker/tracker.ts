// What the daemon knows about tickets. Label names and the ticket tool stay behind this interface.

import { ScriptError } from "../shared/errors.ts";
import type { PullInfo } from "../task/pull-requests.ts";
import type { TaskState } from "../task/status.ts";
import type { TicketState } from "../workspace/factory-config.ts";
import type { Kind, RunEvent } from "../workspace/ticket-targets.ts";

export type { TicketState };
/** id: as ticketOf reads it from a task, "owner/name#60". */
export type Ticket = { id: string; number: number; url: string; title: string; assignees: string[]; createdAt: string };

/** slug: null when the ticket has no task folder. */
export type FactoryEvent = { slug: string | null } & (
  /**
   * run: names this one run on every computer; plan: what is implemented, step: the first document
   * that is written; commit: of the plan or the task folder, null when it has changes that are not
   * committed yet.
   */
  | ({ event: "started"; run: string; commit: string | null } & ({ plan: string } | { step: string }))
  /** documents and next: after a run that has written documents; url: null when it is not on GitHub. */
  | { event: "handed_over"; pulls: PullInfo[]; open_phases: number[]; documents?: { name: string; url: string | null }[]; next?: string }
  | { event: "blocked"; reason: string; session?: string; pulls?: PullInfo[] }
  | { event: "quota"; resets_at: string | null }
  /** pulls: the merged ones; nothing of the task is open any more. */
  | { event: "closed"; pulls: PullInfo[] });

/** Who has set the label for ready last. */
export type Approval = { by: string; mayWrite: boolean };

/** One point of a check. fix: a command or a step; with ok it can wait, but not for long. passing: as in TrackerError. */
export type Finding = { ok: boolean; what: string; fix?: string; passing?: true };

/** Every function but check rejects with a TrackerError when the ticket tool does not answer as expected. */
export interface Tracker {
  /** The open tickets in this state, the oldest first. */
  list(state: TicketState): Promise<Ticket[]>;
  /** Whether a person has stopped the run of this ticket: it is closed or blocked. */
  isHalted(ticket: Ticket): Promise<boolean>;
  /** Who has released this ticket. */
  approval(ticket: Ticket): Promise<Approval>;
  /** The run that was started last on any computer of the account, null without one. */
  lastStart(ticket: Ticket): Promise<string | null>;
  /** Assign it to the account of the factory. */
  assignToMe(ticket: Ticket): Promise<void>;
  /** The open tickets that have to be closed before this one. */
  blockers(ticket: Ticket): Promise<Ticket[]>;
  setState(ticket: Ticket, state: TicketState): Promise<void>;
  /** When a person has opened it again last, null when nobody has. */
  reopenedAt(ticket: Ticket): Promise<string | null>;
  /** Close it as completed. */
  close(ticket: Ticket): Promise<void>;
  /** Write a comment: a text for people and a hidden line with the same data. */
  report(ticket: Ticket, event: FactoryEvent): Promise<void>;
  /** Whether login, rights and the names of the states are right. Reads only. */
  check(): Promise<Finding[]>;
}

/**
 * A ticket of any tool. ref: how calls name it, "41" or "KEY-41"; url: what makes it unique;
 * at: where it stands for the factory; releasedFor: the kinds of work it is released for, also
 * while it is blocked, and both when the config has one target for them.
 */
export type ToolTicket = {
  ref: string; url: string; title: string; assignees: string[]; createdAt: string; open: boolean;
  at: "released" | "started" | "blocked" | null; releasedFor: Kind[];
};

/** How people name a ticket. */
export const nameOf = ({ ref }: Pick<ToolTicket, "ref">) => (/^\d+$/.test(ref) ? `#${ref}` : ref);

/**
 * Every function but check rejects with a TrackerError. It is final only when the tool has still
 * answered as the account of the config afterwards: without a login a ticket can look deleted.
 */
export interface TicketTool {
  /** Rejects when the tool does not answer as the account of the config. With an expired login a list can be empty instead. */
  ready(): Promise<void>;
  /** Every open ticket, the oldest first. */
  list(): Promise<ToolTicket[]>;
  get(ref: string): Promise<ToolTicket>;
  /** The open tickets that have to be closed before this one. */
  blockers(ticket: ToolTicket): Promise<ToolTicket[]>;
  /** The run that was started last on any computer of the account, null without one. */
  lastStart(ticket: ToolTicket): Promise<string | null>;
  /** The merge after which the factory has finished the ticket last, null when it has not; "" for a comment that names none. */
  lastClosed(ticket: ToolTicket): Promise<string | null>;
  /** Whether the config has a target for this event. Without one setRun leaves the ticket as it is. */
  knows(event: RunEvent): boolean;
  /** kind: of the run; it counts only where the config has a target for each. */
  setRun(ticket: ToolTicket, event: RunEvent, kind: Kind): Promise<void>;
  /** Only the label: while a run has the ticket, runs decides on the status. */
  setStep(ticket: ToolTicket, state: TaskState): Promise<void>;
  /** Assign it to the account of the factory. */
  assign(ticket: ToolTicket): Promise<void>;
  /** Write a comment: a text for people and a line with the same data. */
  report(ticket: ToolTicket, event: FactoryEvent): Promise<void>;
  /** Whether login, rights and the names of labels and statuses are right. Reads only. */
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
