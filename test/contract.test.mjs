// An installed factory works with the skills and scripts of another checkout, which can be older
// or newer. Whoever changes a format both sides read has to decide here whether they still fit.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { MAINTAIN_FIELDS } from "../core/bin/daemon/maintain.ts";
import { DOCUMENT_FIELDS } from "../core/bin/factory/document.ts";
import { PULLS } from "../core/bin/factory/pull-text.ts";
import { answerSchema } from "../core/bin/factory/task-session.ts";
import { CONTRACT } from "../core/bin/shared/contract.ts";
import { REVIEW_FIELDS } from "../core/bin/factory/review-answer.ts";

const CONFIRMED = { contract: 5, hash: "09bc3fd40b18d0cc" };

const FILES = ["task/status.ts", "task/workflow.ts", "task/plan-phases.ts", "factory/review-answer.ts"];

test("the formats between factory and skills are the ones of this contract", () => {
  const texts = FILES.map((name) => readFileSync(new URL(`../core/bin/${name}`, import.meta.url), "utf8").replace(/\r\n/g, "\n"));
  const schemas = [answerSchema(), answerSchema(REVIEW_FIELDS), answerSchema({ pulls: PULLS }), answerSchema(DOCUMENT_FIELDS), answerSchema(MAINTAIN_FIELDS)].map((schema) => JSON.stringify(schema));
  const hash = createHash("sha256").update([...texts, ...schemas].join("\0")).digest("hex").slice(0, 16);
  assert.deepEqual({ contract: CONTRACT, hash }, CONFIRMED, [
    `${FILES.join(", ")} or the schema of an answer has changed.`,
    "Would a factory of the last release and these skills, or the other way round, still understand each other?",
    `no: raise CONTRACT in core/bin/shared/contract.ts, and write both into CONFIRMED in this test`,
    `yes: only confirm the new hash there: ${hash}`,
  ].join("\n"));
});
