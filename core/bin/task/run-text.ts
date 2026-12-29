// What `run` tells a person at the end, and the exit code of `run` and `review`.

import type { SessionInfo } from "../factory/session.ts";
import type { RunResult } from "./run.ts";

/** 0 for passed, 1 for the four other outcomes; 2 is a run or review that did not start. */
export const runExit = (result: Pick<RunResult, "outcome">) => (result.outcome === "passed" ? 0 : 1);

/** Time, denials, session and log, as `run` and `review` print them. */
export function sessionLines(info: SessionInfo) {
  const waited = info.waitedMinutes ? `, ${info.waitedMinutes} min waiting for quota` : "";
  return [
    `  ${info.minutes} min${waited}, ${info.turns} turns`,
    ...info.denials.map((denial) => `  denied: ${denial}`),
    `  session ${info.sessionId ?? "unknown"}`, `  log ${info.log}`,
  ];
}

/** Why it did not pass, and when the quota is back. */
export function outcomeLines(result: { outcome: string; reason?: string; resetsAt?: Date | null }) {
  const lines = result.outcome === "passed" ? [] : [`  ${result.reason}`];
  if (result.outcome === "quota") lines.push(`  resets at ${result.resetsAt?.toISOString() ?? "an unknown time"}`);
  return lines;
}

export function runText(slug: string, result: RunResult, heading = "task run") {
  const done = result.phases.length ? `phases done: ${result.phases.join(", ")}` : "no phase done";
  return `${[`${heading}: ${slug}: ${result.outcome}, ${done}`, ...outcomeLines(result), ...sessionLines(result)].join("\n")}\n`;
}
