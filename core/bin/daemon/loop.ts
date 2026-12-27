// Once a minute: write the end of a run to its ticket, else begin the next run. What a run does
// is up to runTask; here only its result counts.

import { join } from "node:path";

import type { TaskOptions, TaskResult } from "../factory/run-task.ts";
import { stoppedBy } from "../factory/shutdown.ts";
import type { Clock } from "../factory/time-limit.ts";
import { ScriptError, errorMessage } from "../shared/errors.ts";
import { git } from "../shared/git.ts";
import type { Out } from "../shared/output.ts";
import { prepareTask } from "../task/start.ts";
import type { FactoryEvent, Ticket, TicketState, Tracker } from "../tracker/tracker.ts";
import { findTask } from "./find-task.ts";
import { MOST_RUNS, nextStart } from "./next-start.ts";
import type { Waiting } from "./next-start.ts";

export const ROUND_MS = 60_000;

export type Workspace = { folder: string; tracker: Tracker; limits: Pick<TaskOptions, "sessionMinutes" | "idleMinutes"> };
export type LoopDeps = { clock: Clock; out: Out; runTask: (folder: string, slug: string, options: TaskOptions) => Promise<TaskResult> };

/** commented: the comment is written, only the state is missing. */
type End = { event: FactoryEvent; state: TicketState; commented: boolean };
/** A run holds its place until its end is written to the ticket: otherwise the same task would run again. */
type Run = { workspace: Workspace; ticket: Ticket; end: End | null; ended: Promise<void> };

const blocked = (slug: string | null, reason: string): End => ({ event: { event: "blocked", slug, reason }, state: "blocked", commented: false });

function endOf(slug: string, result: TaskResult): End {
  switch (result.outcome) {
    case "handed_over":
      return { event: { event: "handed_over", slug, pulls: result.pulls, open_phases: result.openForHuman }, state: "review", commented: false };
    case "quota":
      return { event: { event: "quota", slug, resets_at: result.resetsAt?.toISOString() ?? null }, state: "ready", commented: false };
    case "blocked": {
      const { reason, sessionId, pulls } = result;
      return { event: { event: "blocked", slug, reason, ...(sessionId && { session: sessionId }), ...(pulls.length && { pulls }) }, state: "blocked", commented: false };
    }
  }
}

/** The task of a ticket and the plan its run follows. A TaskError names the missing step. */
async function planOf(folder: string, slug: string) {
  const { document, planPath } = await prepareTask(folder, slug, "run");
  const changed = git(folder, "status", "--porcelain", "--", planPath).stdout;
  return { plan: document.name, commit: changed ? null : git(folder, "log", "-1", "--format=%H", "--", planPath).stdout || null };
}

/** Runs until the process ends. */
export async function runLoop(workspaces: Workspace[], { clock, out, runTask }: LoopDeps): Promise<void> {
  let runs: Run[] = [];

  /** What GitHub does not take now waits for the next round. */
  async function trying(work: () => Promise<void>) {
    try {
      await work();
    } catch (error) {
      if (!(error instanceof ScriptError)) throw error;
      out(`factory: ${error.message}; trying again in a minute\n`);
    }
  }

  const finish = (run: Run, end: End) => trying(async () => {
    const { workspace: { tracker }, ticket } = run;
    // The comment first: so every blocked ticket has a reason.
    if (!end.commented) await tracker.report(ticket, end.event);
    end.commented = true;
    await tracker.setState(ticket, end.state);
    runs = runs.filter((item) => item !== run);
    out(`factory: ${ticket.id} is now ${end.state}${end.event.event === "blocked" ? `: ${end.event.reason}` : ""}\n`);
  });

  /** An unexpected error must not end the factory, only this task. */
  async function work({ folder, limits }: Workspace, slug: string): Promise<End> {
    try {
      return endOf(slug, await runTask(folder, slug, limits));
    } catch (error) {
      if (!(error instanceof ScriptError)) out(`factory: ${slug}: ${error instanceof Error ? error.stack : String(error)}\n`);
      return blocked(slug, errorMessage(error));
    }
  }

  async function begin(workspace: Workspace, ticket: Ticket) {
    const { folder, tracker } = workspace;
    const run: Run = { workspace, ticket, end: null, ended: Promise.resolve() };
    const refuse = (slug: string | null, reason: string) => {
      run.end = blocked(slug, reason);
      runs.push(run);
      return finish(run, run.end);
    };
    const found = findTask(folder, ticket);
    if ("problem" in found) return refuse(null, found.problem);
    const { slug } = found;
    let plan;
    try {
      plan = await planOf(folder, slug);
    } catch (error) {
      if (!(error instanceof ScriptError)) throw error;
      return refuse(slug, error.message);
    }
    await tracker.setState(ticket, "running");
    await tracker.report(ticket, { event: "started", slug, ...plan });
    out(`factory: ${ticket.id} starts ${join("tasks", slug)}\n`);
    run.ended = work(workspace, slug).then((end) => { run.end = end; });
    runs.push(run);
  }

  async function waiting() {
    const found: (Waiting & { workspace: Workspace })[] = [];
    for (const workspace of workspaces) {
      // One workspace that cannot be asked does not hold up the others.
      await trying(async () => {
        for (const state of ["running", "ready"] as const) {
          found.push(...(await workspace.tracker.list(state)).map((ticket) => ({ workspace, state, ticket })));
        }
      });
    }
    return found;
  }

  async function round() {
    const ended = runs.filter((run) => run.end);
    for (const run of ended) await finish(run, run.end!);
    // Nothing new in the same round: GitHub may still list the old labels.
    if (ended.length || runs.length >= MOST_RUNS) return;
    const next = nextStart(await waiting());
    if (next) await trying(() => begin(next.workspace, next.ticket));
  }

  /** Until the next round; the end of a run brings it forward. */
  async function pause() {
    let cancel = () => {};
    const minute = new Promise<void>((done) => { cancel = clock.after(ROUND_MS, done); });
    await Promise.race([minute, ...runs.filter((run) => !run.end).map((run) => run.ended)]);
    cancel();
  }

  // A signal ends the run as blocked, but the ticket stays at running: the next start goes on with it.
  while (!stoppedBy()) {
    await round();
    await pause();
  }
}
