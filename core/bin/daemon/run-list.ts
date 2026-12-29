// The runs of the loop: those at work, those whose end is not at the ticket yet, and those that
// were interrupted. Every change goes to open-runs.json, where the next start finds them.

import type { StepNews, TaskResult } from "../factory/run-end.ts";
import { githubSlug } from "../task/pull-requests.ts";
import { TicketGoneError, TrackerError, nameOf } from "../tracker/tracker.ts";
import type { FactoryEvent, Tracker } from "../tracker/tracker.ts";
import type { WorkspaceRepository } from "../workspace/context.ts";
import { interruptedIn, isLatest } from "./open-runs.ts";
import type { End, OpenRun } from "./open-runs.ts";

/**
 * A run stays in the list until its end is written to the ticket: otherwise the same task would
 * run again. slot: its ports, free again as soon as it has an end. stop: ends this run alone.
 * tried: the loop has tried to write the end once. waits: only a person can make that possible,
 * and the terminal has said so.
 */
export type Run = OpenRun & { slot: number; stop: AbortController; ended: Promise<void>; tried: boolean; waits: boolean };

export const blocked = (slug: string | null, reason: string): End => ({ event: { event: "blocked", slug, reason }, at: "blocked", commented: false });

/** Where people read a document; on the default branch, so that it stays right after a correction. */
function urlOf({ url, branch }: WorkspaceRepository, slug: string, name: string) {
  const github = githubSlug(url);
  return github && `https://github.com/${github}/blob/${branch}/tasks/${slug}/${encodeURIComponent(name)}`;
}

/** The comment on a document that another one of the same run follows. */
export const stepEvent = (docs: WorkspaceRepository, slug: string, state: StepNews["state"], { name, summary, next }: NonNullable<StepNews["document"]>): FactoryEvent =>
  ({ event: "step", slug, state, document: { name, url: urlOf(docs, slug, name) }, summary, next });

/**
 * null: a signal has stopped the run, so the ticket stays as started and the next start goes on with
 * it. halted: a person has stopped it at the ticket; a run that came to its own end before keeps that.
 */
export function endOf(docs: WorkspaceRepository, slug: string, result: TaskResult, halted: boolean): End | null {
  switch (result.outcome) {
    case "handed_over":
      return {
        event: {
          event: "handed_over", slug, pulls: result.pulls, open_phases: result.openForHuman,
          ...(result.documents && { documents: result.documents.map((name) => ({ name, url: urlOf(docs, slug, name) })) }), ...(result.next && { next: result.next }), ...(result.summary && { summary: result.summary }),
        },
        at: result.documents ? "documents_done" : "pr_ready", commented: false,
      };
    case "quota":
      return { event: { event: "quota", slug, resets_at: result.resetsAt?.toISOString() ?? null }, at: "released", commented: false };
    case "blocked": {
      const { reason, sessionId, pulls } = result;
      return { event: { event: "blocked", slug, reason, ...(sessionId && { session: sessionId }), ...(pulls.length && { pulls }) }, at: "blocked", commented: false };
    }
    case "stopped": {
      if (!halted) return null;
      const { reason, sessionId } = result;
      return { event: { event: "blocked", slug, reason, ...(sessionId && { session: sessionId }) }, at: "blocked", commented: false };
    }
  }
}

/**
 * Write the end to the ticket. Returns null, or why it can never be written. What the ticket tool
 * does not take now is a TrackerError; a place it refuses for good ends the run in blocked instead.
 */
export async function writeEnd(run: Run, end: End, tracker: Tracker, remember: () => void): Promise<string | null> {
  const { ticket } = run;
  try {
    // The end can have waited here while a person moved the ticket to another computer.
    if (!isLatest(run, await tracker.lastStart(ticket))) return `${nameOf(ticket)} was started elsewhere since then`;
    // The comment first: so every blocked ticket has a reason.
    if (!end.commented) await tracker.report(ticket, end.event);
    end.commented = true;
    remember();
    await tracker.setRun(ticket, end.at, run.kind);
    return null;
  } catch (error) {
    if (error instanceof TicketGoneError) return error.message;
    // As blocked the ticket names the reason, and it does not start again.
    if (!(error instanceof TrackerError) || error.passing || !end.commented || end.at === "blocked") throw error;
    run.end = blocked(run.slug, error.message);
    remember();
    return writeEnd(run, run.end, tracker, remember);
  }
}

/** openRuns: what the factory before this one has left open; folders: of the workspaces; keep: called with every change. */
export function createRunList(openRuns: OpenRun[], folders: string[], keep: (runs: OpenRun[]) => void) {
  const isPending = ({ folder, end }: OpenRun) => end !== null && folders.includes(folder);
  let runs = openRuns.filter(isPending).map((run): Run => ({ ...run, slot: 0, stop: new AbortController(), ended: Promise.resolve(), tried: false, waits: false }));
  /** Begun here, and no longer at work. */
  let interrupted = openRuns.filter((run) => !isPending(run));

  const remember = () => keep([...interrupted, ...runs].map(({ folder, place, ticket, kind, run, before, slug, since, end }) => ({ folder, place, ticket, kind, run, before, slug, since, end })));
  const forget = (url: string) => { interrupted = interrupted.filter(({ ticket }) => ticket.url !== url); };

  return {
    remember, forget,
    all: () => runs,
    atWork: () => runs.filter((run) => !run.end),
    interrupted: (url: string) => interrupted.find(({ ticket }) => ticket.url === url),
    /** Those whose end the loop waits for or has not looked at yet. */
    toFinish: () => runs.filter((run) => !run.end || !run.tried),
    /** The interrupted ones of these workspaces. */
    toContinue: () => interruptedIn(interrupted, folders),
    /** Before the ticket shows it: once it stands as started nobody else goes on with it. Until add() it counts as interrupted. */
    noteStart(run: Run) {
      forget(run.ticket.url);
      interrupted.push(run);
      remember();
    },
    add(run: Run) {
      forget(run.ticket.url);
      runs.push(run);
    },
    remove(run: Run) {
      runs = runs.filter((item) => item !== run);
      remember();
    },
  };
}
