// What `review` tells a person at the end.

import type { Finding } from "./review-answer.ts";
import type { ReviewResult } from "./review.ts";
import { outcomeLines, sessionLines } from "./run-text.ts";

const place = ({ file, line }: Finding) => (line === null ? file : `${file}:${line}`);

export function reviewText(slug: string, result: ReviewResult, heading = "task review") {
  const lines = [`${heading}: ${slug}: ${result.outcome}`, ...outcomeLines(result)];
  if ("answer" in result) {
    const { defects, notes } = result.answer;
    lines.push(`  defects: ${defects.length || "none"}`, ...defects.map((item) => `    ${item.status} ${place(item)} ${item.problem}`));
    lines.push(`  notes: ${notes.length || "none"}`, ...notes.map((item) => `    ${place(item)} ${item.problem}`));
  }
  return `${[...lines, ...sessionLines(result)].join("\n")}\n`;
}
