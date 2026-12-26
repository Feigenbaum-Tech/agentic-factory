// What `review` tells a person at the end, and the exit code.

import type { Finding } from "./review-answer.ts";
import type { ReviewResult } from "./review.ts";
import { outcomeLines, sessionLines } from "./run-text.ts";

/** 0 for passed, 1 for the four other outcomes; 2 is a review that did not start. */
export const reviewExit = (result: ReviewResult) => (result.outcome === "passed" ? 0 : 1);

const place = ({ file, line }: Finding) => (line === null ? file : `${file}:${line}`);

export function reviewText(slug: string, result: ReviewResult) {
  const lines = [`task review: ${slug}: ${result.outcome}`, ...outcomeLines(result)];
  if ("answer" in result) {
    const { defects, notes } = result.answer;
    lines.push(`  defects: ${defects.length || "none"}`, ...defects.map((item) => `    ${item.status} ${place(item)} ${item.problem}`));
    lines.push(`  notes: ${notes.length || "none"}`, ...notes.map((item) => `    ${place(item)} ${item.problem}`));
  }
  return `${[...lines, ...sessionLines(result)].join("\n")}\n`;
}
