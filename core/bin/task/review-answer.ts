// The answer of a review session (skill review-implementation): the schema Claude gets and
// the check of what comes back, because runSession does not look into the answer.

import { isObject } from "../shared/files.ts";

export type Finding = { file: string; line: number | null; problem: string; evidence: string };
export type Defect = Finding & { status: "fixed" | "open" };
export type ReviewAnswer = {
  result: "passed" | "failed" | "blocked";
  reason: string | null;
  /** Every defect found; a fixed one stays in the list. */
  defects: Defect[];
  notes: Finding[];
};

const RESULTS = ["passed", "failed", "blocked"] as const;
const STATUSES = ["fixed", "open"] as const;

const FINDING = {
  file: { type: "string" },
  line: { type: ["integer", "null"] },
  problem: { type: "string" },
  evidence: { type: "string" },
};

const listOf = (properties: Record<string, object>) => ({
  type: "array",
  items: { type: "object", additionalProperties: false, required: Object.keys(properties), properties },
});

export const REVIEW_SCHEMA: object = {
  type: "object",
  additionalProperties: false,
  required: ["result", "reason", "defects", "notes"],
  properties: {
    result: { type: "string", enum: RESULTS },
    reason: { type: ["string", "null"] },
    defects: listOf({ ...FINDING, status: { type: "string", enum: STATUSES } }),
    notes: listOf(FINDING),
  },
};

function findingOf(value: unknown): Finding | null {
  if (!isObject(value)) return null;
  const { file, line, problem, evidence } = value;
  if (typeof file !== "string" || typeof problem !== "string" || typeof evidence !== "string") return null;
  if (line !== null && (typeof line !== "number" || !Number.isInteger(line))) return null;
  return { file, line, problem, evidence };
}

function defectOf(value: unknown): Defect | null {
  const finding = findingOf(value);
  const status = STATUSES.find((item) => isObject(value) && item === value.status);
  return finding && status ? { ...finding, status } : null;
}

/** Every item read by one, or null as soon as one does not fit. */
function allOf<T>(value: unknown, read: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const items = value.map(read);
  return items.every((item) => item !== null) ? items : null;
}

/** null when the form is wrong or when passed names an open defect. */
export function reviewAnswerOf(value: unknown): ReviewAnswer | null {
  if (!isObject(value)) return null;
  const { reason } = value;
  const result = RESULTS.find((item) => item === value.result);
  const defects = allOf(value.defects, defectOf);
  const notes = allOf(value.notes, findingOf);
  if (!result || !defects || !notes || (reason !== null && typeof reason !== "string")) return null;
  if (result === "passed" && defects.some((item) => item.status === "open")) return null;
  return { result, reason, defects, notes };
}
