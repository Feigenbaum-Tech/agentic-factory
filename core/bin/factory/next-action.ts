// What a run does next. A pure function of the facts and of the little a run remembers: no
// files, no Git, no Claude. The rows are read from top to bottom, the first that fits counts.

import { numbered } from "../task/plan-phases.ts";
import type { Waited } from "./checks.ts";
import type { Facts } from "./facts.ts";

/** What the facts of one moment cannot show. Lives as long as the process. */
export type RunMemory = {
  /** Failed checks were restarted; that happens once for the whole task. */
  reran: boolean;
  /** By repository; counts only while the task branch is at this commit. Empty after a restart. */
  waited: Record<string, Waited>;
};

export type Action =
  | { do: "session"; step: "implement"; phases: number[]; reason: string }
  /** Write the texts for these repositories, then open their drafts. */
  | { do: "session"; step: "pr"; repositories: string[]; reason: string }
  | { do: "wait-for-checks" | "rerun-checks" | "mark-ready"; repositories: string[]; reason: string }
  | { do: "hand-over"; reason: string }
  | { do: "block"; reason: string };

const isAre = (list: unknown[]) => (list.length > 1 ? "are" : "is");

export function nextAction({ openPhases, repositories }: Facts, { reran, waited }: RunMemory): Action {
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
  if (openPhases.length) {
    return { do: "session", step: "implement", phases: openPhases, reason: `${numbered(openPhases)} ${isAre(openPhases)} open` };
  }
  if (repositories.every(({ changed, pull }) => !changed && pull.state === "none")) {
    return { do: "block", reason: "every code phase is done, but no repository was changed" };
  }
  const missing = repositories.filter(({ changed, pull }) => changed && pull.state === "none").map(({ name }) => name);
  if (missing.length) {
    return { do: "session", step: "pr", repositories: missing, reason: `${missing.join(", ")} ${missing.length > 1 ? "have" : "has"} no pull request` };
  }
  const drafts = repositories.filter(({ pull }) => pull.state === "draft").map(({ name }) => name);
  if (!drafts.length) return { do: "hand-over", reason: "every changed repository has its pull request and none is a draft" };

  // One draft is enough: they are marked as ready together, so all that are not merged count.
  const pending = repositories.filter(({ pull }) => pull.state === "draft" || pull.state === "open")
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
    if (!reran) return { do: "rerun-checks", repositories: red.map(({ name }) => name), reason: failed };
    return { do: "block", reason: `${failed}; a restart did not help or was not possible, ${drafts.join(", ")} ${drafts.length > 1 ? "stay drafts" : "stays a draft"}` };
  }
  return { do: "mark-ready", repositories: drafts, reason: "the checks of every pull request are green" };
}
