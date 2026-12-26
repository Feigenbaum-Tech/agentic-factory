// What a run does next. A pure function of the facts: no files, no Git, no Claude. The rows
// are read from top to bottom, the first that fits counts.

import { numbered } from "../task/plan-phases.ts";
import type { Facts } from "./facts.ts";

export type Action =
  | { do: "session"; step: "implement"; phases: number[]; reason: string }
  | { do: "block"; reason: string };

export function nextAction({ openPhases, openForHuman }: Facts): Action {
  if (openPhases.length) {
    return { do: "session", step: "implement", phases: openPhases, reason: `${numbered(openPhases)} ${openPhases.length > 1 ? "are" : "is"} open` };
  }
  const left = openForHuman.length ? `; open for you: ${numbered(openForHuman)}` : "";
  return { do: "block", reason: `every code phase is done, but this version cannot open the pull request yet${left}` };
}
