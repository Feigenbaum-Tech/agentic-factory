// Once a minute: write the end of a run to its ticket, else begin the next run. What a run does
// is up to runTask; here only its result counts. Three questions stand before a run: Is the
// workspace in order, may this factory take the ticket, and is the task ready? A no to the first
// two leaves the ticket as it is and stands in the state file; the third ends in blocked. While
// the quota is used up nothing begins in any workspace. A request for another version ends the
// loop as soon as no run is open any more.

import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { checkTask, takeOverDocs } from "../factory/prepare.ts";
import type { TaskOptions, TaskResult } from "../factory/run-task.ts";
import { signalsArrive } from "../factory/shutdown.ts";
import type { Clock } from "../factory/time-limit.ts";
import { ScriptError, errorMessage } from "../shared/errors.ts";
import { git } from "../shared/git.ts";
import type { Out } from "../shared/output.ts";
import { prepareTask } from "../task/start.ts";
import { TicketGoneError } from "../tracker/tracker.ts";
import type { Tracker } from "../tracker/tracker.ts";
import type { WorkspaceRepository } from "../workspace/context.ts";
import type { Checked } from "./check.ts";
import { findTask } from "./find-task.ts";
import { MOST_RUNS, admission, blockedBy, inOrder } from "./next-start.ts";
import type { Waiting } from "./next-start.ts";
import { isLatest } from "./open-runs.ts";
import type { End, OpenRun } from "./open-runs.ts";
import { OPEN, closedUntil, quotaAt } from "./quota.ts";
import type { Quota } from "./quota.ts";
import type { FactoryState } from "./state-file.ts";

export const ROUND_MS = 60_000;

/** account: whose tickets are taken; repository: "owner/name" where they are; docs: the checkout itself. */
export type Workspace = {
  folder: string; account: string; repository: string; docs: WorkspaceRepository; tracker: Tracker; limits: Pick<TaskOptions, "sessionMinutes" | "idleMinutes">;
  /** For a ticket of an earlier repository, with the labels of today; null when workspace.json gives no account for it. */
  trackerOf: (repository: string) => Tracker | null;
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
  /** Called once, after the first round that neither a signal nor a request has cut short, when its state is saved. */
  firstRound: () => void;
  /** The version a person wants this factory to make room for, or null. */
  requested: () => string | null;
  /** What the factory before this one has left open. */
  openRuns: OpenRun[];
  /** Called whenever the open runs can have changed. */
  keep: (runs: OpenRun[]) => void;
};

/**
 * An added folder and what the last check found; null before the first one. behind: what origin has
 * could not be taken over, which the check alone does not see.
 */
type Place = { folder: string; checked: Checked | null; behind: boolean };
type Candidate = Waiting & { place: Place };

/**
 * A run holds its place until its end is written to the ticket: otherwise the same task would run
 * again. waits: only a person can make that possible, and the terminal has said so.
 */
type Run = OpenRun & { ended: Promise<void>; waits: boolean };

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

/** Runs until stop is aborted, or until a request for another version can be met; returns that version, else null. */
export async function runLoop(folders: string[], { clock, now, stop, out, runTask, check, save, firstRound, requested, openRuns, keep }: LoopDeps): Promise<string | null> {
  const places = folders.map((folder): Place => ({ folder, checked: null, behind: false }));
  const isPending = ({ folder, end }: OpenRun) => end !== null && folders.includes(folder);
  let runs = openRuns.filter(isPending).map((run): Run => ({ ...run, ended: Promise.resolve(), waits: false }));
  /** Begun here, and no longer at work. */
  let interrupted = openRuns.filter((run) => !isPending(run));
  let waiting: FactoryState["waiting"] = [];
  let quota: Quota = OPEN;
  /** Nothing begins any more; the loop ends for it with the last open run. */
  let update: string | null = null;
  let lastError: FactoryState["last_error"] = null;
  /** What was printed about workspaces and tickets, so that it is not said again every minute. */
  let told = new Set<string>();

  const time = () => now().toISOString();
  const failed = (text: string) => { lastError = { at: time(), text }; };

  const remember = () => keep([...interrupted, ...runs].map(({ folder, repository, ticket, run, before, slug, since, end }) => ({ folder, repository, ticket, run, before, slug, since, end })));
  const forget = (id: string) => { interrupted = interrupted.filter(({ ticket }) => ticket.id !== id); };

  /** What GitHub does not take now waits for the next round, or for the next start. */
  async function trying(work: () => Promise<void>) {
    try {
      await work();
    } catch (error) {
      if (!(error instanceof ScriptError)) throw error;
      failed(error.message);
      out(`factory: ${error.message}; trying again ${stop.aborted ? "at the next start" : "in a minute"}\n`);
    }
  }

  /** The tracker for the ticket of a run, with the settings of this moment: labels can have been renamed since it began. */
  async function trackerOf({ folder, repository }: Run) {
    const place = places.find((item) => item.folder === folder)!;
    if (!place.checked?.workspace?.isCurrent()) place.checked = await check(folder);
    return place.checked.workspace?.trackerOf(repository) ?? null;
  }

  const finish = (run: Run, end: End) => trying(async () => {
    const { folder, repository, ticket, slug } = run;
    const done = () => {
      runs = runs.filter((item) => item !== run);
      remember();
    };
    remember();
    const tracker = await trackerOf(run);
    if (!tracker) {
      const text = `the end of the run of ${ticket.id} waits until the settings of ${folder} can be used and name an account for ${repository}`;
      failed(text);
      if (!run.waits) out(`factory: ${text}\n`);
      run.waits = true;
      return;
    }
    run.waits = false;
    const result = `${end.state}${end.event.event === "blocked" ? `: ${end.event.reason}` : ""}`;
    /** A run that is kept holds up every other ticket. */
    const giveUp = (why: string) => {
      done();
      const text = `${why}; the end of its run${slug ? ` (tasks/${slug})` : ""} is only written here: ${result}`;
      failed(text);
      out(`factory: ${text}\n`);
    };
    try {
      // The end can have waited here while a person moved the ticket to another computer.
      if (!isLatest(run, await tracker.lastStart(ticket))) return giveUp(`${ticket.id} was started elsewhere since then`);
      // The comment first: so every blocked ticket has a reason.
      if (!end.commented) await tracker.report(ticket, end.event);
      end.commented = true;
      remember();
      await tracker.setState(ticket, end.state);
    } catch (error) {
      if (!(error instanceof TicketGoneError)) throw error;
      return giveUp(error.message);
    }
    done();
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
      await signalsArrive();
      if (stop.aborted) return null;
      return blocked(slug, errorMessage(error));
    }
  }

  /** Begin the run of a ticket that was admitted, or end it as blocked. */
  async function begin(workspace: Workspace, { state, ticket }: Waiting) {
    const { folder, repository, tracker } = workspace;
    const run: Run = { folder, repository, ticket, run: randomUUID(), before: await tracker.lastStart(ticket), slug: null, since: time(), end: null, ended: Promise.resolve(), waits: false };
    const refuse = (reason: string) => {
      run.end = blocked(run.slug, reason);
      forget(ticket.id);
      runs.push(run);
      return finish(run, run.end);
    };
    const found = findTask(folder, ticket);
    if ("slug" in found) run.slug = found.slug;
    const open = state === "ready" ? blockedBy(await tracker.blockers(ticket)) : null;
    if (open) return refuse(open);
    if ("problem" in found) return refuse(found.problem);
    const { slug } = found;
    const plan = await planOf(folder, slug).catch((error: unknown) => {
      if (!(error instanceof ScriptError)) throw error;
      return { problem: error.message };
    });
    // Ctrl+C also ends git.
    await signalsArrive();
    if (stop.aborted) return;
    if ("problem" in plan) return refuse(plan.problem);
    // When this fails, the ticket can stand at running already. So no other one begins in this
    // round, and the next round takes this one first.
    await trying(async () => {
      // Before the label: at running nobody else goes on with it.
      forget(ticket.id);
      interrupted.push(run);
      remember();
      await tracker.setState(ticket, "running");
      await tracker.report(ticket, { event: "started", slug, run: run.run, ...plan });
      out(`factory: ${ticket.id} starts ${join("tasks", slug)}\n`);
      forget(ticket.id);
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
      place.behind = true;
      return null;
    }
    place.behind = false;
    place.checked = await check(place.folder);
    return usable(place);
  }

  /** Check what is missing or has changed: a person can have repaired it, also while nothing may start. */
  async function checkAgain() {
    for (const place of places) {
      if (usable(place)?.isCurrent()) continue;
      if (place.behind) await refresh(place);
      else place.checked = await check(place.folder);
    }
  }

  /** Ask the three questions about one ticket. Returns whether the round ends with it: it begins or is blocked. */
  async function consider({ place, state, ticket }: Candidate): Promise<boolean> {
    const before = usable(place);
    if (!before) return false; // found out with an older ticket of this workspace
    const begun = state === "running" ? interrupted.find((run) => run.ticket.id === ticket.id) : undefined;
    const begunHere = begun !== undefined && isLatest(begun, await before.tracker.lastStart(ticket));
    const admitted = await admission({ state, ticket }, before.account, begunHere, () => before.tracker.approval(ticket));
    if ("wait" in admitted) {
      waiting.push({ ticket: ticket.id, url: ticket.url, reason: admitted.wait });
      return false;
    }
    const workspace = await refresh(place);
    // With another repository since then, the next round asks there.
    if (workspace?.repository !== before.repository) return false;
    if (admitted.assign) await workspace.tracker.assignToMe(ticket);
    await begin(workspace, { state, ticket });
    return true;
  }

  /** The tickets of every workspace that is in order; one that is not does not hold up the others. */
  async function candidates() {
    const found: Candidate[] = [];
    for (const place of places) {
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
    update = requested();
    if (update && !runs.length) return;
    await checkAgain();
    // Nothing new in the same round: GitHub may still list the old labels.
    if (update || ended.length || runs.length >= MOST_RUNS) return;
    quota = quotaAt(quota, now());
    if (quota.is === "closed") return;
    const found = await candidates();
    // A ticket that is released again is no longer ours: another computer can take it.
    for (const { state, ticket } of found) if (state === "ready") forget(ticket.id);
    remember();
    waiting = [];
    for (const candidate of found) {
      // The questions to GitHub take a while.
      update = requested();
      if (stop.aborted || update) return;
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
      ...(update && runs.length ? [`no other task starts; the update to ${update} follows`] : []),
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

  let rounds = 0;
  while (!stop.aborted) {
    await round();
    tell();
    if (stop.aborted || (update && !runs.length)) break;
    if (!update) rounds += 1; // with a request nobody has asked for tickets
    if (!update && rounds === 1) firstRound();
    await pause();
  }
  await Promise.all(runs.map((run) => run.ended));
  // A run that came to its own end before the signal: this process is the last one that knows it.
  for (const run of runs.filter((item) => item.end)) await finish(run, run.end!);
  tell();
  return stop.aborted ? null : update;
}
