// What a run does next. A pure function of the facts: no files, no Git, no Claude. The rows
// are read from top to bottom, the first that fits counts.

import { numbered } from "../task/plan-phases.ts";
import type { Facts } from "./facts.ts";

export type Action =
  | { do: "session"; step: "implement"; phases: number[]; reason: string }
  /** Write the texts for these repositories, then open their drafts. */
  | { do: "session"; step: "pr"; repositories: string[]; reason: string }
  | { do: "block"; reason: string };

export function nextAction({ openPhases, openForHuman, repositories }: Facts): Action {
  const closed = repositories.find(({ pull }) => pull.state === "closed");
  if (closed) {
    return { do: "block", reason: `pull request #${closed.pull.number} of ${closed.name} was closed without a merge; reopen it or open a new one` };
  }
  if (openPhases.length) {
    return { do: "session", step: "implement", phases: openPhases, reason: `${numbered(openPhases)} ${openPhases.length > 1 ? "are" : "is"} open` };
  }
  if (repositories.every(({ changed, pull }) => !changed && pull.state === "none")) {
    return { do: "block", reason: "every code phase is done, but no repository was changed" };
  }
  const missing = repositories.filter(({ changed, pull }) => changed && pull.state === "none").map(({ name }) => name);
  if (missing.length) {
    return { do: "session", step: "pr", repositories: missing, reason: `${missing.join(", ")} ${missing.length > 1 ? "have" : "has"} no pull request` };
  }
  const left = openForHuman.length ? `; open for you: ${numbered(openForHuman)}` : "";
  return { do: "block", reason: `every changed repository has its pull request, but this version does not wait for the CI yet${left}` };
}
