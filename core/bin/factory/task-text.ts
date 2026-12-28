// What factory.ts run tells a person at the end, and the exit code.

import { numbered } from "../task/plan-phases.ts";
import type { TaskResult } from "./run-end.ts";

/** 0 for a task that is handed over, 1 for every other end; 2 is a run that did not start. */
export const taskExit = (result: TaskResult) => (result.outcome === "handed_over" ? 0 : 1);

export function taskText(slug: string, result: TaskResult) {
  const lines = [`factory run: ${slug}: ${result.outcome.replace("_", " ")}`];
  if (result.outcome !== "handed_over") lines.push(`  ${result.reason}`);
  if (result.outcome === "quota") lines.push(`  resets at ${result.resetsAt?.toISOString() ?? "an unknown time"}`);
  if (result.outcome === "handed_over" || result.outcome === "blocked") for (const pull of result.pulls) lines.push(`  ${pull.repository}: ${pull.url ?? pull.state}`);
  if (result.outcome === "handed_over") {
    for (const name of result.documents ?? []) lines.push(`  tasks/${slug}/${name}`);
    if (result.next) lines.push(`  next: ${result.next}`);
  }
  if (result.outcome === "handed_over" && result.openForHuman.length) lines.push(`  open for you: ${numbered(result.openForHuman)}`);
  if (result.outcome === "blocked" && result.sessionId) lines.push(`  session ${result.sessionId}`);
  return `${lines.join("\n")}\n`;
}
