// What a ticket looks like at each event of a run, and where it stands for the factory. The names
// of labels and statuses come from the config.

import { isDocument } from "../task/plan-phases.ts";
import type { TaskState } from "../task/status.ts";

export const RUN_EVENTS = ["released", "started", "blocked", "documents_done", "pr_ready", "merged"] as const;
export type RunEvent = (typeof RUN_EVENTS)[number];
export const REQUIRED_EVENTS = ["released", "started", "blocked"] as const;
/** What a run does: write documents up to the design, or implement. */
export const KINDS = ["documents", "implementation"] as const;
export type Kind = (typeof KINDS)[number];
/** state: of the step a run does next. */
export const kindOf = (state: TaskState): Kind => (isDocument(state) ? "documents" : "implementation");
export type Target = { status?: string; label?: string };
/** One target for both kinds, or one for each. */
export type ByKind = Target | Record<Kind, Target>;
export type Runs = { released: ByKind; started: ByKind; blocked: Target } & Partial<Record<"documents_done" | "pr_ready" | "merged", Target>>;
export type Shown = { status: string; labels: string[] };

/** Ticket tools do not distinguish upper and lower case here. */
export const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Whether a ticket that has got target b also looks like target a. */
export const covers = (a: Target, b: Target) =>
  (a.status === undefined || (b.status !== undefined && same(a.status, b.status))) &&
  (a.label === undefined || (b.label !== undefined && same(a.label, b.label)));

const shows = ({ status, labels }: Shown, target: Target) =>
  (target.status === undefined || same(target.status, status)) &&
  (target.label === undefined || labels.some((label) => same(label, target.label!)));

export const targetFor = (given: ByKind, kind: Kind): Target => ("documents" in given ? given[kind] : given);

/** The kinds of work this ticket is released for, also while it is blocked. */
export const releasedFor = (runs: Runs, ticket: Shown) => KINDS.filter((kind) => shows(ticket, targetFor(runs.released, kind)));

/** Where the ticket stands for the factory. Blocked comes first: in some tools it is a label beside the status for released. */
export function standsAt(runs: Runs, ticket: Shown) {
  if (shows(ticket, runs.blocked)) return "blocked";
  if (KINDS.some((kind) => shows(ticket, targetFor(runs.started, kind)))) return "started";
  return releasedFor(runs, ticket).length ? "released" : null;
}
