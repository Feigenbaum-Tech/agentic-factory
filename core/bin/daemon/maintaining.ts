// Once a week the knowledge of each workspace is taken care of, by one of the computers that work for it.
// Like closing.ts it goes on beside the rounds, which never wait for it, one workspace at a time. What
// this clone knows of origin decides without a question whether it is due; only then origin is asked.
// The end of a care is shown at its ticket; when that fails, every round tries it again.

import { randomUUID } from "node:crypto";

import { cloneSource } from "../factory/prepare.ts";
import { asProblem } from "../factory/run-end.ts";
import { signalsArrive } from "../factory/shutdown.ts";
import { readPages } from "../knowledge/pages.ts";
import { errorMessage } from "../shared/errors.ts";
import { fetchDefault, inQueue } from "../shared/git-queue.ts";
import type { Out } from "../shared/output.ts";
import { TrackerError } from "../tracker/tracker.ts";
import { DaemonError } from "./errors.ts";
import { showCare } from "./knowledge-ticket.ts";
import type { LoopDeps, Workspace } from "./loop.ts";
import type { MaintainResult } from "./maintain.ts";
import { isDue, knownMaintenance, whoIn } from "./reservation.ts";
import type { Maintenance } from "./reservation.ts";
import type { FactoryState } from "./state-file.ts";

/** Origin is asked at most this often about a workspace, and a care that could not begin is tried again. */
const ASK_MS = 3_600_000;

type Deps = Pick<LoopDeps, "now" | "host" | "stop" | "runsOf"> & {
  out: Out; failed: (text: string) => void;
  /** Whether something may begin now. */
  mayBegin: () => boolean;
  /** Do it once; run: the name of this care for the quota. */
  maintain: (workspace: Workspace, run: string) => Promise<MaintainResult>;
};

export function createMaintainer({ out, failed, now, host, stop, runsOf, mayBegin, maintain }: Deps) {
  const asked = new Map<string, number>();
  const known = new Map<string, Maintenance | null>();
  let atWork: { folder: string; run: string; since: string } | null = null;
  let pass: Promise<void> | null = null;

  /** Ctrl+C also ends git, which is no error of the care then. */
  const stopped = async () => {
    await signalsArrive();
    return stop.aborted;
  };

  /** Whether it is due, as far as this clone knows. */
  async function due({ folder, docs }: Workspace) {
    const found = await knownMaintenance(docs);
    known.set(folder, found);
    return isDue(found, whoIn(folder, docs.account, host), now());
  }

  /** Say at the ticket how a care has ended; null: one that the ticket tool has not taken before. */
  async function show({ folder, tracker }: Workspace, ended: Maintenance | null) {
    try {
      const done = await showCare(runsOf(folder), tracker, ended);
      if (done) out(`factory: the ticket about the knowledge of ${folder}: ${done}\n`);
    } catch (error) {
      const problem = asProblem(error);
      const again = error instanceof TrackerError && error.passing;
      failed(`the ticket about the knowledge of ${folder}: ${problem}`);
      // Not in every round.
      if (ended || !again) out(`factory: the ticket about the knowledge of ${folder}: ${problem}${again ? "; trying again in every round" : ""}\n`);
    }
  }

  /** Take care of this workspace if it is due; returns whether that has begun. */
  async function care(workspace: Workspace): Promise<boolean> {
    const { folder, docs } = workspace;
    if (now().getTime() - (asked.get(folder) ?? -Infinity) < ASK_MS || !readPages(folder).length || !await due(workspace)) return false;
    asked.set(folder, now().getTime());
    const clone = await cloneSource(folder)(docs);
    const unfetched = await inQueue(clone.path, () => fetchDefault(clone));
    if (unfetched) throw new DaemonError(unfetched.problem);
    if (!await due(workspace) || await stopped() || !mayBegin()) return false;
    atWork = { folder, run: randomUUID(), since: now().toISOString() };
    out(`factory: takes care of the knowledge of ${folder}\n`);
    let ended = false;
    try {
      const result = await maintain(workspace, atWork.run);
      const reason = "reason" in result ? result.reason : result.summary;
      out(`factory: the care of the knowledge of ${folder} has ended: ${result.outcome}${reason ? `: ${reason}` : ""}\n`);
      ended = !("reason" in result);
      if (result.outcome === "failed") failed(`the care of the knowledge of ${folder} has failed: ${reason}`);
    } finally {
      atWork = null;
      known.set(folder, await knownMaintenance(docs));
    }
    if (ended) await show(workspace, known.get(folder)!);
    return true;
  }

  async function careForAll(workspaces: Workspace[]) {
    for (const workspace of workspaces) await show(workspace, null);
    for (const workspace of workspaces) {
      if (!mayBegin()) return;
      try {
        // After hours of work the next round knows the other workspaces better.
        if (await care(workspace)) return;
      } catch (error) {
        const problem = asProblem(error);
        if (await stopped()) return;
        failed(`cannot take care of the knowledge of ${workspace.folder}: ${problem}`);
        out(`factory: cannot take care of the knowledge of ${workspace.folder}: ${problem}; trying again in an hour\n`);
      }
    }
  }

  return {
    /** The name of the care whose session works, else null. */
    atWork: () => atWork?.run ?? null,
    /** The pass at work, else null; most of them only find out that nothing is due. */
    pass: () => pass,
    /** For `status`. */
    state: (): NonNullable<FactoryState["knowledge"]> => [...known].flatMap(([folder, last]) => {
      const since = atWork?.folder === folder ? atWork.since : null;
      return since || last ? [{ folder, since, last }] : [];
    }),
    /** Look what a ticket still waits for and whether something is due; not while the last pass is still at work. */
    begin(workspaces: Workspace[]) {
      pass ??= careForAll(workspaces).catch((error: unknown) => {
        failed(errorMessage(error));
        out(`factory: care of the knowledge: ${error instanceof Error ? error.stack : String(error)}\n`);
      }).finally(() => { pass = null; });
    },
  };
}
