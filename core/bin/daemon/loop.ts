// Once a minute: write the end of a run to its ticket, else begin the next run. What a run does
// is up to runTask; here only its result counts. Three questions stand before a run: Is the
// workspace in order, may this factory take the ticket, and is the task ready? A no to the first
// two leaves the ticket as it is and stands in the state file; the third ends in blocked. While
// the quota is used up nothing begins in any workspace.

import { join } from "node:path";

import { checkTask, takeOverDocs } from "../factory/prepare.ts";
import type { TaskOptions, TaskResult } from "../factory/run-task.ts";
import type { Clock } from "../factory/time-limit.ts";
import { ScriptError, errorMessage } from "../shared/errors.ts";
import { git } from "../shared/git.ts";
import type { Out } from "../shared/output.ts";
import { prepareTask } from "../task/start.ts";
import { TicketGoneError } from "../tracker/tracker.ts";
import type { FactoryEvent, Ticket, TicketState, Tracker } from "../tracker/tracker.ts";
import type { WorkspaceRepository } from "../workspace/context.ts";
import type { Checked } from "./check.ts";
import { findTask } from "./find-task.ts";
import { MOST_RUNS, admission, blockedBy, inOrder } from "./next-start.ts";
import type { Waiting } from "./next-start.ts";
import { OPEN, closedUntil, quotaAt } from "./quota.ts";
import type { Quota } from "./quota.ts";
import type { FactoryState } from "./state-file.ts";

export const ROUND_MS = 60_000;

/** account: whose tickets are taken; docs: the checkout itself. */
export type Workspace = {
  folder: string; account: string; docs: WorkspaceRepository; tracker: Tracker; limits: Pick<TaskOptions, "sessionMinutes" | "idleMinutes">;
  /** Whether the settings still are what all of this was read from. */
  isCurrent: () => boolean;
};
export type LoopDeps = {
  clock: Clock; out: Out;
  /** The time of day; the clock only knows how much of it passes. */
  now: () => Date;
  /** Ends the loop: no run begins any more, and the one that runs is waited for. */
  stop: AbortSignal;
  runTask: (folder: string, slug: string, options: TaskOptions) => Promise<TaskResult>;
  check: (folder: string) => Promise<Checked>;
  /** Called after every round. */
  save: (state: FactoryState) => void;
};

/** An added folder and what the last check found; null before the first one. */
type Place = { folder: string; checked: Checked | null };
type Candidate = Waiting & { place: Place };

/** commented: the comment is written, only the state is missing. */
type End = { event: FactoryEvent; state: TicketState; commented: boolean };
/** A run holds its place until its end is written to the ticket: otherwise the same task would run again. */
type Run = { workspace: Workspace; ticket: Ticket; slug: string | null; since: string; end: End | null; ended: Promise<void> };

const blocked = (slug: string | null, reason: string): End => ({ event: { event: "blocked", slug, reason }, state: "blocked", commented: false });

/** null: a signal has stopped the run, so the ticket stays at running and the next start goes on with it. */
function endOf(slug: string, result: TaskResult): End | null {
  switch (result.outcome) {
    case "handed_over":
      return { event: { event: "handed_over", slug, pulls: result.pulls, open_phases: result.openForHuman }, state: "review", commented: false };
    case "quota":
      return { event: { event: "quota", slug, resets_at: result.resetsAt?.toISOString() ?? null }, state: "ready", commented: false };
    case "blocked": {
      const { reason, sessionId, pulls } = result;
      return { event: { event: "blocked", slug, reason, ...(sessionId && { session: sessionId }), ...(pulls.length && { pulls }) }, state: "blocked", commented: false };
    }
    case "stopped":
      return null;
  }
}

/** The task of a ticket and the plan its run follows. A TaskError names the missing step. */
async function planOf(folder: string, slug: string) {
  const task = await prepareTask(folder, slug, "run");
  checkTask(task);
  const { document, planPath } = task;
  const changed = git(folder, "status", "--porcelain", "--", planPath).stdout;
  return { plan: document.name, commit: changed ? null : git(folder, "log", "-1", "--format=%H", "--", planPath).stdout || null };
}

/** The workspace of a place where runs may begin, else null. */
const usable = ({ checked }: Place) => (checked?.findings.every((item) => item.ok) ? checked.workspace : null);

/** Runs until stop is aborted. */
export async function runLoop(folders: string[], { clock, now, stop, out, runTask, check, save }: LoopDeps): Promise<void> {
  const places = folders.map((folder): Place => ({ folder, checked: null }));
  let runs: Run[] = [];
  let waiting: FactoryState["waiting"] = [];
  let quota: Quota = OPEN;
  let lastError: FactoryState["last_error"] = null;
  /** What was printed about workspaces and tickets, so that it is not said again every minute. */
  let told = new Set<string>();

  const time = () => now().toISOString();
  const failed = (text: string) => { lastError = { at: time(), text }; };

  /** What GitHub does not take now waits for the next round. */
  async function trying(work: () => Promise<void>) {
    try {
      await work();
    } catch (error) {
      if (!(error instanceof ScriptError)) throw error;
      failed(error.message);
      out(`factory: ${error.message}; trying again in a minute\n`);
    }
  }

  const finish = (run: Run, end: End) => trying(async () => {
    const { workspace: { tracker }, ticket, slug } = run;
    const result = `${end.state}${end.event.event === "blocked" ? `: ${end.event.reason}` : ""}`;
    try {
      // The comment first: so every blocked ticket has a reason.
      if (!end.commented) await tracker.report(ticket, end.event);
      end.commented = true;
      await tracker.setState(ticket, end.state);
    } catch (error) {
      if (!(error instanceof TicketGoneError)) throw error;
      // Nobody can ever write this end, and a run that is kept holds up every other ticket.
      runs = runs.filter((item) => item !== run);
      const text = `${error.message}; the end of its run${slug ? ` (tasks/${slug})` : ""} is only written here: ${result}`;
      failed(text);
      out(`factory: ${text}\n`);
      return;
    }
    runs = runs.filter((item) => item !== run);
    if (end.event.event === "blocked") failed(`${ticket.id}: ${end.event.reason}`);
    out(`factory: ${ticket.id} is now ${result}\n`);
  });

  /** An unexpected error must not end the factory, only this task. */
  async function work({ folder, limits }: Workspace, slug: string): Promise<End | null> {
    try {
      const result = await runTask(folder, slug, limits);
      if (result.outcome === "quota") quota = closedUntil(result.resetsAt, now());
      return endOf(slug, result);
    } catch (error) {
      if (!(error instanceof ScriptError)) out(`factory: ${slug}: ${error instanceof Error ? error.stack : String(error)}\n`);
      // The signal can have ended a program the run was waiting for.
      if (stop.aborted) return null;
      return blocked(slug, errorMessage(error));
    }
  }

  /** Begin the run of a ticket that was admitted, or end it as blocked. */
  async function begin(workspace: Workspace, { state, ticket }: Waiting) {
    const { folder, tracker } = workspace;
    const run: Run = { workspace, ticket, slug: null, since: time(), end: null, ended: Promise.resolve() };
    const refuse = (reason: string) => {
      run.end = blocked(run.slug, reason);
      runs.push(run);
      return finish(run, run.end);
    };
    const found = findTask(folder, ticket);
    if ("slug" in found) run.slug = found.slug;
    const open = state === "ready" ? blockedBy(await tracker.blockers(ticket)) : null;
    if (open) return refuse(open);
    if ("problem" in found) return refuse(found.problem);
    const { slug } = found;
    let plan;
    try {
      plan = await planOf(folder, slug);
    } catch (error) {
      if (!(error instanceof ScriptError)) throw error;
      if (stop.aborted) return; // Ctrl+C also ends git
      return refuse(error.message);
    }
    if (stop.aborted) return;
    // When this fails, the ticket can stand at running already. So no other one begins in this
    // round, and the next round takes this one first.
    await trying(async () => {
      await tracker.setState(ticket, "running");
      await tracker.report(ticket, { event: "started", slug, ...plan });
      out(`factory: ${ticket.id} starts ${join("tasks", slug)}\n`);
      run.ended = work(workspace, slug).then((end) => { run.end = end; });
      runs.push(run);
    });
  }

  /** Take over what origin has and check again: it can bring other skills and other settings. */
  async function refresh(place: Place) {
    try {
      await takeOverDocs(place.folder);
    } catch (error) {
      if (!(error instanceof ScriptError)) throw error;
      place.checked = { workspace: null, findings: [{ ok: false, what: error.message }] };
      return null;
    }
    place.checked = await check(place.folder);
    return usable(place);
  }

  /** Ask the three questions about one ticket. Returns whether the round ends with it: it begins or is blocked. */
  async function consider({ place, state, ticket }: Candidate): Promise<boolean> {
    const before = usable(place);
    if (!before) return false; // found out with an older ticket of this workspace
    const admitted = await admission({ state, ticket }, before.account, () => before.tracker.approval(ticket));
    if ("wait" in admitted) {
      waiting.push({ ticket: ticket.id, url: ticket.url, reason: admitted.wait });
      return false;
    }
    const workspace = await refresh(place);
    if (!workspace) return false;
    if (admitted.assign) await workspace.tracker.assignToMe(ticket);
    await begin(workspace, { state, ticket });
    return true;
  }

  /** The tickets of every workspace that is in order; one that is not does not hold up the others. */
  async function candidates() {
    const found: Candidate[] = [];
    for (const place of places) {
      if (!usable(place)?.isCurrent()) place.checked = await check(place.folder);
      const workspace = usable(place);
      if (!workspace) continue;
      await trying(async () => {
        for (const state of ["running", "ready"] as const) {
          found.push(...(await workspace.tracker.list(state)).map((ticket) => ({ place, state, ticket })));
        }
      });
    }
    return inOrder(found);
  }

  async function round() {
    const ended = runs.filter((run) => run.end);
    for (const run of ended) await finish(run, run.end!);
    // Nothing new in the same round: GitHub may still list the old labels.
    if (ended.length || runs.length >= MOST_RUNS) return;
    quota = quotaAt(quota, now());
    if (quota.is === "closed") return;
    const found = await candidates();
    waiting = [];
    for (const candidate of found) {
      if (stop.aborted) return;
      let settled = false;
      await trying(async () => { settled = await consider(candidate); });
      if (settled) break;
    }
  }

  /** Tell `status` and, where something is new, the terminal. */
  function tell() {
    const problems = places.map(({ folder, checked }) => ({ folder, findings: checked?.findings.filter((item) => !item.ok || item.fix) ?? [] }));
    const pausedUntil = quota.is === "closed" ? quota.until.toISOString() : null;
    const lines = new Set([
      ...(pausedUntil ? [`the quota is used up; nothing starts before ${pausedUntil}`] : []),
      ...problems.flatMap(({ folder, findings }) => findings.map(({ ok, what, fix }) => `${folder}: ${ok ? "" : "nothing starts: "}${what}${fix ? `; ${fix}` : ""}`)),
      ...waiting.map(({ ticket, reason }) => `${ticket} is not started: it ${reason}`),
    ]);
    for (const line of lines) if (!told.has(line)) out(`factory: ${line}\n`);
    told = lines;
    save({
      updated: time(), workspaces: problems, waiting, quota_until: pausedUntil, last_error: lastError,
      runs: runs.map(({ ticket, slug, since, end }) => ({ ticket: ticket.id, url: ticket.url, slug, since, ended: end !== null })),
    });
  }

  const stopped = new Promise<void>((done) => { stop.addEventListener("abort", () => done(), { once: true }); });

  /** Until the next round; the end of a run brings it forward, and so does stop. */
  async function pause() {
    let cancel = () => {};
    const minute = new Promise<void>((done) => { cancel = clock.after(ROUND_MS, done); });
    await Promise.race([minute, stopped, ...runs.filter((run) => !run.end).map((run) => run.ended)]);
    cancel();
  }

  while (!stop.aborted) {
    await round();
    tell();
    if (!stop.aborted) await pause();
  }
  await Promise.all(runs.map((run) => run.ended));
  // A run that came to its own end before the signal: this process is the last one that knows it.
  for (const run of runs.filter((item) => item.end)) await finish(run, run.end!);
  tell();
}
