// What a run does next. A pure function of the facts and of the little a run remembers: no
// files, no Git, no Claude. The rows are read from top to bottom, the first that fits counts.

import { numbered } from "../task/plan-phases.ts";
import type { Waited } from "./checks.ts";
import type { Facts } from "./facts.ts";
import type { LoggedSession } from "./run-log.ts";

const REPAIRS = 3;

/** What the facts of one moment cannot show. Lives as long as the process. */
export type RunMemory = {
  /** Failed checks were restarted; that happens once for the whole task. */
  reran: boolean;
  /** Repairs of failed checks so far, for the whole task. */
  repairs: number;
  /** By repository; counts only while the task branch is at this commit. Empty after a restart. */
  waited: Record<string, Waited>;
  /** By repository the commit that passed a review; from the run logs, so also after a restart. */
  reviewed: Record<string, string>;
  /** The last session of an earlier run, if it was interrupted; null once a session has started. */
  interrupted: LoggedSession | null;
};

export type Action =
  | { do: "session"; step: "implement"; phases: number[]; reason: string }
  /** Review the whole diff of the task because these repositories have a commit without a passed review. */
  | { do: "session"; step: "review"; repositories: string[]; reason: string }
  /** Write the texts for these repositories, then open their drafts. */
  | { do: "session"; step: "pr"; repositories: string[]; reason: string }
  /** Repair the failed checks of these repositories, or continue an interrupted repair. */
  | { do: "session"; step: "repair"; repositories: string[]; reason: string }
  | { do: "wait-for-checks" | "rerun-checks" | "mark-ready"; repositories: string[]; reason: string }
  | { do: "hand-over"; reason: string }
  | { do: "block"; reason: string };

const isAre = (list: unknown[]) => (list.length > 1 ? "are" : "is");

export function nextAction({ openPhases, openIn, repositories }: Facts, { reran, repairs, waited, reviewed, interrupted }: RunMemory): Action {
  const closed = repositories.find(({ pull }) => pull.state === "closed");
  if (closed) {
    return { do: "block", reason: `pull request #${closed.pull.number} of ${closed.name} was closed without a merge; reopen it or open a new one` };
  }
  const late = repositories.find(({ unmerged }) => unmerged);
  if (late) {
    return {
      do: "block",
      reason: `pull request #${late.pull.number} of ${late.name} is merged already, but the task branch has newer commits: ${late.unmerged}; ` +
        "open a new pull request for them yourself, or take them off the branch",
    };
  }
  // Before the work and not after it: no second pull request comes from a branch that is merged.
  const over = openPhases.length ? repositories.find(({ name, pull }) => pull.state === "merged" && openIn.includes(name)) : undefined;
  if (over) {
    return { do: "block", reason: `${numbered(openPhases)} ${isAre(openPhases)} open, but pull request #${over.pull.number} of ${over.name} is merged already; plan what is left as a new task` };
  }
  if (openPhases.length) {
    return { do: "session", step: "implement", phases: openPhases, reason: `${numbered(openPhases)} ${isAre(openPhases)} open` };
  }
  if (repositories.every(({ changed, pull }) => !changed && pull.state === "none")) {
    return { do: "block", reason: "every code phase is done, but no repository was changed" };
  }
  const drafts = repositories.filter(({ pull }) => pull.state === "draft").map(({ name }) => name);
  // One draft is enough: they are marked as ready together, so all that are not merged count.
  const waiting = repositories.filter(({ pull }) => pull.state === "draft" || pull.state === "open");
  // Before anything else that needs drafts: its open files keep every other step from starting.
  if (drafts.length && interrupted?.step === "repair") {
    return { do: "session", step: "repair", repositories: waiting.map(({ name }) => name), reason: "the repair of failed checks was interrupted" };
  }
  const missing = repositories.filter(({ changed, pull }) => changed && pull.state === "none").map(({ name }) => name);
  // With every pull request ready or merged the task is finished, whoever reviewed it.
  const unreviewed = missing.length || drafts.length
    ? repositories.filter(({ name, head, reviewable, pull }) => reviewable && pull.state !== "merged" && reviewed[name] !== head).map(({ name }) => name) : [];
  if (unreviewed.length) {
    return { do: "session", step: "review", repositories: unreviewed, reason: `${unreviewed.join(", ")} ${unreviewed.length > 1 ? "have" : "has"} no passed review of the current commit` };
  }
  if (missing.length) {
    return { do: "session", step: "pr", repositories: missing, reason: `${missing.join(", ")} ${missing.length > 1 ? "have" : "has"} no pull request` };
  }
  if (!drafts.length) return { do: "hand-over", reason: "every changed repository has its pull request and none is a draft" };

  const pending = waiting
    .map(({ name, head, pull }) => ({ name, pull, result: waited[name]?.head === head ? waited[name] : null }));
  for (const { name, pull, result } of pending) {
    if (result?.checks !== "conflict") continue;
    const files = result.files.length ? ` in ${result.files.join(", ")}` : "";
    return { do: "block", reason: `pull request #${pull.number} of ${name} conflicts with its base branch${files}; merge that branch into the task branch and start the run again` };
  }
  const unknown = pending.filter(({ result }) => !result).map(({ name }) => name);
  if (unknown.length) return { do: "wait-for-checks", repositories: unknown, reason: `waiting for the checks of ${unknown.join(", ")}` };
  const red = pending.flatMap(({ name, result }) => (result?.checks === "red" ? [{ name, failed: result.failed.map((check) => check.name).join(", ") }] : []));
  if (red.length) {
    const failed = `failed checks: ${red.map((item) => `${item.name} (${item.failed})`).join(", ")}`;
    const repositories = red.map(({ name }) => name);
    if (!reran) return { do: "rerun-checks", repositories, reason: failed };
    if (repairs < REPAIRS) return { do: "session", step: "repair", repositories, reason: failed };
    return { do: "block", reason: `${failed}; ${REPAIRS} repairs did not help, ${drafts.join(", ")} ${drafts.length > 1 ? "stay drafts" : "stays a draft"}` };
  }
  return { do: "mark-ready", repositories: drafts, reason: "the checks of every pull request are green" };
}
