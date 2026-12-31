// What the daemon knows about tickets. Label names and the ticket tool stay behind this interface.

import { ScriptError } from "../shared/errors.ts";
import type { PullInfo } from "../task/pull-requests.ts";
import type { TaskState } from "../task/status.ts";
import type { Kind, RunEvent, Shown } from "../workspace/ticket-targets.ts";

/** slug: null when the ticket has no task folder. */
export type FactoryEvent = { slug: string | null } & (
  /**
   * run: names this one run on every computer; plan: what is implemented, step: the first step of
   * a run that writes documents, such as research; commit: of the plan or the task folder, null
   * when it has changes that are not committed yet.
   */
  | ({ event: "started"; run: string; commit: string | null } & ({ plan: string } | { step: string }))
  /** After a document that another one of the same run follows. url: null when it is not on GitHub. */
  | { event: "step"; state: TaskState; document: { name: string; url: string | null }; summary: string; next: TaskState }
  /** documents, next and summary: after a run that has written documents; summary: of the last one. */
  | { event: "handed_over"; pulls: PullInfo[]; open_phases: number[]; documents?: { name: string; url: string | null }[]; next?: string; summary?: string }
  | { event: "blocked"; reason: string; session?: string; pulls?: PullInfo[] }
  | { event: "quota"; resets_at: string | null }
  /** pulls: the merged ones, merged_at: the last of them; nothing of the task is open any more. */
  | { event: "closed"; pulls: PullInfo[]; merged_at: string }
  /** The care of the knowledge has ended; finished: names it, as in knowledge-maintenance.json; open: for a person. */
  | { event: "maintained"; result: string; finished: string; host: string; summary: string; open: string[] }
  /** From a person who tries the config; probe: a text that has to come back unchanged. */
  | { event: "trial"; probe: string });

/** One point of a check. fix: a command or a step; with ok it can wait, but not for long. passing: as in TrackerError. */
export type Finding = { ok: boolean; what: string; fix?: string; passing?: true };

/**
 * A ticket of any tool. ref: how calls name it, "41" or "KEY-41"; url: what makes it unique;
 * at: where it stands for the factory; releasedFor: the kinds of work it is released for, also
 * while it is blocked, and both when the config has one target for them. The ticket about the
 * knowledge stands nowhere and is never released, whatever a person or the ticket tool sets there.
 */
export type Ticket = {
  ref: string; url: string; title: string; assignees: string[]; createdAt: string; open: boolean;
  at: "released" | "started" | "blocked" | null; releasedFor: Kind[];
};

/** How people name a ticket. */
export const nameOf = ({ ref }: Pick<Ticket, "ref">) => (/^\d+$/.test(ref) ? `#${ref}` : ref);

/**
 * Every function but check rejects with a TrackerError. It is final only when the tool has still
 * answered as the account of the config afterwards: without a login a ticket can look deleted.
 */
export interface Tracker {
  /** Rejects when the tool does not answer as the account of the config. With an expired login a list can be empty instead. */
  ready(): Promise<void>;
  /** Every open ticket, the oldest first. */
  list(): Promise<Ticket[]>;
  get(ref: string): Promise<Ticket>;
  /** The open tickets that have to be closed before this one. */
  blockers(ticket: Ticket): Promise<Ticket[]>;
  /** The run that was started last on any computer of the account, null without one. */
  lastStart(ticket: Ticket): Promise<string | null>;
  /** The merge after which the factory has finished the ticket last, null when it has not; "" for a comment that names none. */
  lastClosed(ticket: Ticket): Promise<string | null>;
  /** Whether the config has a target for this event. Without one setRun leaves the ticket as it is. */
  knows(event: RunEvent): boolean;
  /** What a person sees at a ticket that a run has blocked: the names of its status and its label. */
  blockedText: string;
  /** kind: of the run; it counts only where the config has a target for each. */
  setRun(ticket: Ticket, event: RunEvent, kind: Kind): Promise<void>;
  /** Only the label: while a run has the ticket, runs decides on the status. */
  setStep(ticket: Ticket, state: TaskState): Promise<void>;
  /** Remove every label of a step. */
  clearSteps(ticket: Ticket): Promise<void>;
  /** The status of the ticket, and those of its labels that the config knows, of runs and of steps. */
  shown(ticket: Ticket): Promise<Shown>;
  /** The probe of the last trial, null without one. */
  lastProbe(ticket: Ticket): Promise<string | null>;
  /** Assign it to the account of the factory. */
  assign(ticket: Ticket): Promise<void>;
  /** Whether the config has what a ticket about the knowledge needs. */
  keepsKnowledge: boolean;
  /** The open ticket about the knowledge, the oldest one if there are more, or null. */
  knowledgeTicket(): Promise<Ticket | null>;
  /** Open the ticket about the knowledge with this title. It gets only the label for that. */
  create(title: string, event: FactoryEvent): Promise<void>;
  /** The care that was reported last at this ticket, by its `finished`; null without one. */
  lastCare(ticket: Ticket): Promise<string | null>;
  /** Set only the status of merged tickets; false when the config names none. */
  close(ticket: Ticket): Promise<boolean>;
  /** Write a comment: a text for people and a line with the same data. */
  report(ticket: Ticket, event: FactoryEvent): Promise<void>;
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
