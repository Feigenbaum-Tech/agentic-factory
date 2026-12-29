// Once a minute: write the end of each run to its ticket and begin every run that may begin; they
// work side by side. What a run does is up to runTask; here only its result counts. Four questions
// stand before a run: Is the workspace in order, may this factory take the ticket, are its
// predecessors closed, and is the task ready? A no to the first three leaves the ticket as it is and
// stands in the state file; the fourth ends in blocked. A ticket at review is closed once everything
// of its task is merged and done; that is found out beside the rounds, which never wait for it. Older
// skills are brought to the version of this factory once no run of their workspace is left. While
// the quota is used up, which also a session at work tells, nothing begins in any workspace. A run
// whose ticket a person blocks or closes ends, and only that one. With a request for another version
// only runs that were interrupted here go on; the loop ends when none of them can.

import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { portsText } from "../factory/command.ts";
import { NoAnswerError } from "../factory/errors.ts";
import { checkTask, takeOverDocs } from "../factory/prepare.ts";
import { asProblem } from "../factory/run-end.ts";
import type { TaskResult } from "../factory/run-end.ts";
import type { TaskOptions } from "../factory/run-task.ts";
import type { SessionDeps } from "../factory/session.ts";
import { signalsArrive } from "../factory/shutdown.ts";
import type { Clock } from "../factory/time-limit.ts";
import type { readTurn } from "../factory/turn.ts";
import { ScriptError, errorMessage } from "../shared/errors.ts";
import { git } from "../shared/git.ts";
import type { Out } from "../shared/output.ts";
import { prepareTask } from "../task/start.ts";
import { TrackerError } from "../tracker/tracker.ts";
import type { Finding, Ticket, Tracker } from "../tracker/tracker.ts";
import type { WorkspaceRepository } from "../workspace/context.ts";
import type { Checked } from "./check.ts";
import { mergedCloser } from "./close-merged.ts";
import { findTask } from "./find-task.ts";
import { findHalted } from "./halted.ts";
import { admission, inOrder, isMine, waitsFor } from "./next-start.ts";
import type { Waiting } from "./next-start.ts";
import { isLatest } from "./open-runs.ts";
import type { End, OpenRun } from "./open-runs.ts";
import { freeSlot } from "./ports.ts";
import { OPEN, closedUntil, mayBegin, quotaAfter, quotaAt } from "./quota.ts";
import type { Quota } from "./quota.ts";
import { blocked, createRunList, endOf, writeEnd } from "./run-list.ts";
import type { Run } from "./run-list.ts";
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
  /** Ends the loop: no run begins any more, and those that work are waited for. */
  stop: AbortSignal;
  /** session: what its sessions tell about the quota, and the signal that ends this run alone. */
  runTask: (folder: string, slug: string, options: Omit<TaskOptions, "runs">, session: Required<Pick<SessionDeps, "onQuota" | "stop">>) => Promise<TaskResult>;
  /** The task as it stands and whose turn it is; it knows the logs of these runs. */
  turn: (folder: string, slug: string) => ReturnType<typeof readTurn>;
  check: (folder: string) => Promise<Checked>;
  /** Whether this factory may bring the skills of a workspace to its version; asked again in every round. */
  mayUpdate: () => boolean;
  /** Do it; returns what keeps it from that, or null. */
  updateSkills: (folder: string) => Promise<Finding | null>;
  /** Called after every round. */
  save: (state: FactoryState) => void;
  /** Called once, after the first round that was not cut short, when its state is saved. */
  firstRound: () => void;
  /** The version this factory is to make room for, or null. */
  requested: () => string | null;
  /** What the factory before this one has left open. */
  openRuns: OpenRun[];
  /** Called whenever the open runs can have changed. */
  keep: (runs: OpenRun[]) => void;
  /** Whether a program of this computer uses the port. */
  listens: (port: number) => Promise<boolean>;
};

/**
 * An added folder and what the last check found; null before the first one. behind: what origin has
 * could not be taken over, which the check alone does not see.
 */
type Place = { folder: string; checked: Checked | null; behind: boolean };
type Candidate = Waiting & { place: Place };

/** cut: the round has not asked for the tickets, or a signal or a request came before they were gone through; over: the loop can end for the requested version. */
type Round = "complete" | "cut" | "over";

/** The commit of a file or folder; null when it has changes that are not committed yet. */
const versionOf = (folder: string, path: string) =>
  (git(folder, "status", "--porcelain", "--", path).stdout ? null : git(folder, "log", "-1", "--format=%H", "--", path).stdout || null);

/** The plan the implementation follows. A TaskError names the missing step. */
async function planOf(folder: string, slug: string) {
  const task = await prepareTask(folder, slug, "run");
  checkTask(task);
  return { plan: task.document.name, commit: versionOf(folder, task.planPath) };
}

/** What a script cannot do blocks the ticket instead of ending the round. */
const orProblem = <T>(work: Promise<T>): Promise<T | { problem: string }> => work.catch((error: unknown) => ({ problem: asProblem(error) }));

/** The workspace of a place where runs may begin, else null. */
const usable = ({ checked }: Place) => (checked?.findings.every((item) => item.ok) ? checked.workspace : null);

/** Runs until stop is aborted, or until a request for another version can be met; returns that version, else null. */
export async function runLoop(folders: string[], { clock, now, stop, out, runTask, turn, check, mayUpdate, updateSkills, save, firstRound, requested, openRuns, keep, listens }: LoopDeps): Promise<string | null> {
  const places = folders.map((folder): Place => ({ folder, checked: null, behind: false }));
  const runs = createRunList(openRuns, folders, keep);
  let waiting: FactoryState["waiting"] = [];
  let quota: Quota = OPEN;
  /** Nothing new begins any more; the loop ends for it when what has begun here is done or cannot go on. */
  let update: string | null = null;
  /** This round has not found out what can go on: something did not answer, or has to be asked elsewhere. */
  let askAgain = false;
  let lastError: FactoryState["last_error"] = null;
  /** What keeps the tickets at review open, as lines for the terminal; from the last pass that came to its end. */
  let unclosed: string[] = [];
  /** The pass over the tickets at review that is at work, else null. */
  let closing: Promise<void> | null = null;
  /** The tickets that are just being started or closed, so that the two never meet at one. */
  const inHand = new Set<string>();
  /** Nothing is closed any more: the factory ends or makes room for another version. */
  const closesNoMore = async () => {
    // Ctrl+C also ends git, which then finds no commits.
    await signalsArrive();
    return stop.aborted || requested() !== null;
  };
  const closeMerged = mergedCloser(closesNoMore);
  /** What was printed about workspaces and tickets, so that it is not said again every minute. */
  let told = new Set<string>();

  const time = () => now().toISOString();
  const failed = (text: string) => { lastError = { at: time(), text }; };

  /** What GitHub does not take now waits for the next round, or for the next start. */
  async function trying(work: () => Promise<void>) {
    try {
      await work();
    } catch (error) {
      if (!(error instanceof ScriptError)) throw error;
      if (error instanceof TrackerError && error.passing) askAgain = true;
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

  const finish = (run: Run) => trying(async () => {
    const { folder, repository, ticket, slug } = run;
    const end = run.end!;
    run.tried = true;
    runs.remember();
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
    const problem = await writeEnd(run, end, tracker, runs.remember);
    runs.remove(run);
    if (problem) {
      const text = `${problem}; the end of its run${slug ? ` (tasks/${slug})` : ""} is only written here: ${result}`;
      failed(text);
      out(`factory: ${text}\n`);
      return;
    }
    if (end.event.event === "blocked") failed(`${ticket.id}: ${end.event.reason}`);
    out(`factory: ${ticket.id} is now ${result}\n`);
  });

  /** An unexpected error must not end the factory, only this task. */
  async function work(workspace: Workspace, slug: string, { slot, stop: { signal: halt } }: Run, begun: boolean): Promise<End | null> {
    try {
      const result = await runTask(workspace.folder, slug, { ...workspace.limits, slot, begun }, { stop: halt, onQuota: (news) => { quota = quotaAfter(news, now()); } });
      if (result.outcome === "quota") quota = closedUntil(result.resetsAt, now());
      return endOf(workspace.docs, slug, result, halt.aborted);
    } catch (error) {
      if (!(error instanceof ScriptError)) out(`factory: ${slug}: ${error instanceof Error ? error.stack : String(error)}\n`);
      // The signal can have ended a program the run was waiting for.
      await signalsArrive();
      if (stop.aborted) return null;
      return blocked(slug, errorMessage(error));
    }
  }

  /** Begin the run of a ticket that was admitted, or end it as blocked. */
  async function begin(workspace: Workspace, { state, ticket }: Waiting, slot: number) {
    const { folder, repository, tracker } = workspace;
    const run: Run = { folder, repository, ticket, run: randomUUID(), before: await tracker.lastStart(ticket), slug: null, since: time(), end: null, slot, stop: new AbortController(), ended: Promise.resolve(), tried: false, waits: false };
    const refuse = (reason: string) => {
      run.end = blocked(run.slug, reason);
      runs.add(run);
      return finish(run);
    };
    const found = findTask(folder, ticket);
    if ("problem" in found) return refuse(found.problem);
    const { slug } = found;
    run.slug = slug;
    const read = await orProblem(turn(folder, slug));
    // Ctrl+C also ends git.
    await signalsArrive();
    if (stop.aborted) return;
    if ("problem" in read) return refuse(read.problem);
    const { task, turn: whose } = read;
    // At running the run may have been interrupted after its last document: then it is only handed over.
    if (whose.do === "person" && !(state === "running" && whose.written)) return refuse(whose.reason);
    const starts = whose.do === "deliver" ? await orProblem(planOf(folder, slug))
      : { step: whose.do === "document" ? whose.state : task.state, commit: versionOf(folder, task.taskDirectory) };
    await signalsArrive();
    if (stop.aborted) return;
    if ("problem" in starts) return refuse(starts.problem);
    // When this fails, the ticket can stand at running already; the next round goes on with it.
    await trying(async () => {
      runs.noteStart(run);
      await tracker.setState(ticket, "running");
      await tracker.report(ticket, { event: "started", slug, run: run.run, ...starts });
      out(`factory: ${ticket.id} starts ${join("tasks", slug)}\n`);
      if (quota.is === "probe") quota = { is: "probe", run: run.run };
      run.ended = work(workspace, slug, run, state === "running").then((end) => { run.end = end; });
      runs.add(run);
    });
  }

  /** Take over what origin has and check again: it can bring other skills and other settings. */
  async function refresh(place: Place) {
    try {
      await takeOverDocs(place.folder);
    } catch (error) {
      if (!(error instanceof ScriptError)) throw error;
      place.checked = { workspace: place.checked?.workspace ?? null, outdated: false, findings: [{ ok: false, what: error.message, ...(error instanceof NoAnswerError && { passing: true }) }] };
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

  /** Bring older skills to the version of this factory, never while a run of the workspace is at work: its session reads them. */
  async function bringUpToDate() {
    for (const place of places) {
      if (!place.checked?.outdated || runs.all().some(({ folder }) => folder === place.folder)) continue;
      await trying(async () => {
        if (stop.aborted || !mayUpdate()) return;
        const problem = await updateSkills(place.folder);
        // In both cases again: the update has taken over what origin has.
        const checked = await check(place.folder);
        place.checked = problem ? { ...checked, findings: [...checked.findings.filter(({ what }) => what !== problem.what), problem] } : checked;
      });
    }
  }

  /** End the runs a person has stopped at the ticket, also while nothing may begin. */
  async function stopHalted() {
    for (const { folder, checked } of places) {
      const atWork = runs.atWork().filter((run) => run.folder === folder && !run.stop.signal.aborted);
      for (const repository of new Set(atWork.map((run) => run.repository))) {
        const tracker = checked?.workspace?.trackerOf(repository);
        if (tracker) await findHalted(atWork.filter((run) => run.repository === repository), tracker, trying, (run) => {
          out(`factory: ${run.ticket.id} was blocked or closed by a person; its run ends\n`);
          run.stop.abort("a person");
        });
      }
    }
  }

  /** Work on a ticket, unless it is in hand already: then a later round comes back to it. */
  async function alone({ id }: Ticket, work: () => Promise<void>) {
    if (inHand.has(id)) return;
    inHand.add(id);
    try {
      await work();
    } finally {
      inHand.delete(id);
    }
  }

  /** One pass: close the tickets at review of which nothing is open any more. ended: the runs whose end was written in this round. */
  async function closeDone(ended: Run[]) {
    const open: string[] = [];
    for (const place of places) {
      const workspace = usable(place);
      if (!workspace) continue;
      await trying(async () => {
        for (const ticket of await workspace.tracker.list("review")) {
          if (await closesNoMore()) return;
          await alone(ticket, async () => {
            // The runs of this moment: one can have begun since the list was read.
            if (!isMine(ticket, workspace.account) || [...ended, ...runs.all()].some((run) => run.ticket.id === ticket.id)) return;
            // One that cannot be asked about does not hold up the others.
            const result = await orProblem(closeMerged(workspace, ticket));
            if (result === "closed") out(`factory: ${ticket.id} is closed: every pull request is merged, and every phase is done\n`);
            else if (await closesNoMore()) return;
            else if ("open" in result) open.push(`${ticket.id} stays open: ${result.open}`);
            else {
              open.push(`${ticket.id} stays open: ${result.problem}`);
              failed(`${ticket.id} is not closed: ${result.problem}`);
            }
          });
        }
      });
    }
    unclosed = open;
  }

  /** Begin a pass beside the rounds, also while nothing may start; none while the last one is still at work. */
  function beginClosing(ended: Run[]) {
    closing ??= closeDone(ended).catch((error: unknown) => {
      failed(errorMessage(error));
      out(`factory: closing: ${error instanceof Error ? error.stack : String(error)}\n`);
    }).finally(() => { closing = null; });
  }

  /**
   * What a released ticket still waits for, or null. Only the implementation waits for predecessors:
   * documents change no code. A task that cannot be read is left to begin, which names the reason.
   */
  async function predecessors({ folder, tracker }: Workspace, { state, ticket }: Waiting) {
    const found = findTask(folder, ticket);
    if (state !== "ready" || "problem" in found) return null;
    const read = await orProblem(turn(folder, found.slug));
    return "turn" in read && read.turn.do === "deliver" ? waitsFor(await tracker.blockers(ticket)) : null;
  }

  /** Ask the four questions about one ticket; it begins, is blocked or waits. */
  async function consider({ place, state, ticket }: Candidate) {
    const before = usable(place);
    if (!before) return; // found out with an older ticket of this workspace
    const begun = state === "running" ? runs.interrupted(ticket.id) : undefined;
    const begunHere = begun !== undefined && isLatest(begun, await before.tracker.lastStart(ticket));
    const admitted = await admission({ state, ticket }, before.account, begunHere, () => before.tracker.approval(ticket));
    const wait = (reason: string) => { waiting.push({ ticket: ticket.id, url: ticket.url, reason }); };
    if ("wait" in admitted) return wait(admitted.wait);
    // Before origin is asked: a ticket can wait for days, and this happens every minute.
    const open = await predecessors(before, { state, ticket });
    if (open) return wait(open);
    const slot = await freeSlot(runs.atWork().map((run) => run.slot), listens);
    if (slot === null) return wait("finds no free ports; it begins when a run has ended or a program lets go of them");
    const workspace = await refresh(place);
    // With another repository since then, the next round asks there.
    if (workspace?.repository !== before.repository) {
      if (workspace) askAgain = true;
      return;
    }
    // Again, because the plan can have come from origin only now.
    const stillOpen = await predecessors(workspace, { state, ticket });
    // Ctrl+C also ends git.
    await signalsArrive();
    if (stop.aborted || paused()) return;
    if (stillOpen) return wait(stillOpen);
    if (admitted.assign) await workspace.tracker.assignToMe(ticket);
    await begin(workspace, { state, ticket }, slot);
  }

  /** The tickets of these workspaces, if they are in order; one that is not does not hold up the others. */
  async function candidates(among: Place[], states: readonly Waiting["state"][]) {
    const found: Candidate[] = [];
    for (const place of among) {
      // Where origin cannot be taken over nothing begins, but before an update it counts whether GitHub answers.
      const workspace = usable(place) ?? (update && place.behind ? place.checked!.workspace : null);
      if (!workspace) continue;
      await trying(async () => {
        for (const state of states) {
          found.push(...(await workspace.tracker.list(state)).map((ticket) => ({ place, state, ticket })));
        }
      });
    }
    return inOrder(found);
  }

  /** Whether nothing may begin; a session can have used up the quota since the last question. */
  function paused() {
    quota = quotaAt(quota, now());
    return !mayBegin(quota, runs.atWork().map((run) => run.run));
  }

  /** A round before an update: go on with everything that was interrupted here, and begin nothing else. */
  async function continueInterrupted(): Promise<Round> {
    if (paused()) return "complete";
    const left = runs.toContinue();
    const among = places.filter(({ folder }) => left.some((run) => run.folder === folder));
    const found = await candidates(among, ["running"]);
    waiting = [];
    for (const candidate of found) {
      if (stop.aborted) return "cut";
      if (paused()) break;
      if (!left.some((run) => run.folder === candidate.place.folder && run.ticket.id === candidate.ticket.id)) continue;
      await trying(() => alone(candidate.ticket, () => consider(candidate)));
    }
    const unknown = askAgain || among.some(({ checked }) => checked?.findings.some((item) => item.passing));
    return unknown || runs.all().length || paused() ? "complete" : "over";
  }

  async function round(): Promise<Round> {
    askAgain = false;
    const ended = runs.all().filter((run) => run.end);
    for (const run of ended) await finish(run);
    update = requested();
    if (update && !runs.all().length && !runs.toContinue().length) return "over";
    await checkAgain();
    await stopHalted();
    if (update) return runs.toContinue().length ? continueInterrupted() : "cut";
    await bringUpToDate();
    beginClosing(ended);
    if (paused()) return "complete";
    const found = await candidates(places, ["running", "ready"]);
    // A ticket that is released again is no longer ours: another computer can take it.
    for (const { state, ticket } of found) if (state === "ready") runs.forget(ticket.id);
    runs.remember();
    waiting = [];
    // One that has a run is not begun again, nor one that ended in this round: GitHub may still list the old labels.
    const settled = new Set([...ended, ...runs.all()].map(({ ticket }) => ticket.id));
    for (const candidate of found) {
      if (settled.has(candidate.ticket.id)) continue;
      settled.add(candidate.ticket.id);
      // The questions to GitHub take a while.
      update = requested();
      if (stop.aborted || update) return update && !runs.all().length && !runs.toContinue().length ? "over" : "cut";
      if (paused()) break;
      await trying(() => alone(candidate.ticket, () => consider(candidate)));
    }
    return "complete";
  }

  /** Tell `status` and, where something is new, the terminal. */
  function tell() {
    const problems = places.map(({ folder, checked }) => ({ folder, findings: checked?.findings.filter((item) => !item.ok || item.fix) ?? [] }));
    const pausedUntil = quota.is === "closed" ? quota.until.toISOString() : null;
    const lines = new Set([
      ...(pausedUntil ? [`the quota is used up; nothing starts before ${pausedUntil}`] : []),
      ...(update && (runs.all().length || runs.toContinue().length) ? [`no other task starts; the update to ${update} follows`] : []),
      ...problems.flatMap(({ folder, findings }) => findings.map(({ ok, what, fix }) => `${folder}: ${ok ? "" : "nothing starts: "}${what}${fix ? `; ${fix}` : ""}`)),
      ...waiting.map(({ ticket, reason }) => `${ticket} is not started: it ${reason}`),
      ...unclosed,
    ]);
    for (const line of lines) if (!told.has(line)) out(`factory: ${line}\n`);
    told = lines;
    save({
      updated: time(), workspaces: problems, waiting, quota_until: pausedUntil, last_error: lastError,
      runs: runs.all().map(({ folder, ticket, slug, since, slot, end }) => ({ folder, ticket: ticket.id, url: ticket.url, slug, since, ports: end ? null : portsText(slot), ended: end !== null })),
    });
  }

  const stopped = new Promise<void>((done) => { stop.addEventListener("abort", () => done(), { once: true }); });

  /** Until the next round; the end of a run brings it forward, also one that came during the last round, and so does stop. */
  async function pause() {
    let cancel = () => {};
    const minute = new Promise<void>((done) => { cancel = clock.after(ROUND_MS, done); });
    await Promise.race([minute, stopped, ...runs.toFinish().map((run) => run.ended)]);
    cancel();
  }

  let passed = false;
  while (!stop.aborted) {
    const result = await round();
    tell();
    if (stop.aborted || result === "over") break;
    if (result === "complete" && !passed) {
      passed = true;
      firstRound();
    }
    await pause();
  }
  await Promise.all([closing, ...runs.all().map((run) => run.ended)]);
  // A run that came to its own end before the signal: this process is the last one that knows it.
  for (const run of runs.all().filter((item) => item.end)) await finish(run);
  tell();
  return stop.aborted ? null : update;
}
