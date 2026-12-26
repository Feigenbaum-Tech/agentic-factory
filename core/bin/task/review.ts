// `review` has everything a task changed reviewed without a person: it starts one unattended
// Claude session with the skill review-implementation and reports one of five outcomes, as
// run.ts does. The skill reviews, has defects fixed, commits the corrections and writes
// NN-review.md; this script checks that a review may begin, and afterwards that the answer
// fits that file and the worktrees. Changes in tasks/<slug>/ of a worktree count for neither
// the skill nor this script. The state in status.json stays as it is.

import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { runSession } from "../factory/session.ts";
import type { SessionInfo, SessionResult } from "../factory/session.ts";
import { git } from "../shared/git.ts";
import { TaskError } from "./errors.ts";
import type { PhaseWorktree } from "./launch.ts";
import { latestArtifact } from "./plan-phases.ts";
import { REVIEW_SCHEMA, reviewAnswerOf } from "./review-answer.ts";
import type { ReviewAnswer } from "./review-answer.ts";
import { changed, checkBegin, checkClean, infoOf, linkSession, logPath, named } from "./run.ts";
import type { RunDeps, RunOptions } from "./run.ts";
import { choosePhase, phaseRepositories, prepareTask, taskWorktrees } from "./start.ts";

export type ReviewResult = SessionInfo & (
  | { outcome: "passed"; answer: ReviewAnswer }
  /** The answer keeps the defects visible. */
  | { outcome: "check_failed"; reason: string; answer: ReviewAnswer }
  | { outcome: "session_failed" | "timeout"; reason: string }
  | { outcome: "quota"; reason: string; resetsAt: Date | null }
);

export type ReviewOptions = Omit<RunOptions, "phase">;

/** A bound worktree and the branch its commits are compared with. */
type ReviewWorktree = PhaseWorktree & { base: string };

const REVIEW_ARTIFACT = /^(\d{2,})-review\.md$/;

/** The default branch of origin, else the branch the workspace lists: the base the skill takes. */
function baseOf(path: string, listed: string) {
  const head = git(path, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD");
  return head.status === 0 && head.stdout ? head.stdout : `origin/${listed}`;
}

/** False only when Git is sure that nothing differs: the skill leaves such a repository out. */
const hasDiff = ({ path, base }: ReviewWorktree, slug: string) =>
  git(path, "diff", "--quiet", `${base}...HEAD`, "--", ".", `:(exclude)tasks/${slug}`).status !== 0;

/** Repository and short hash from the line "reviewed <date> <time> · <repository> <hash> · …". */
function reviewedCommits(text: string) {
  const line = /^reviewed .*$/m.exec(text)?.[0] ?? "";
  return new Map(line.split(" · ").slice(1).flatMap((part) => {
    const match = /^(\S+) ([0-9a-f]{7,40})$/.exec(part.replaceAll("`", "").trim());
    return match ? [[match[1], match[2]] as const] : [];
  }));
}

/** The latest review file and when it was written, or null. */
function latestReview(taskDirectory: string) {
  const name = latestArtifact(taskDirectory, REVIEW_ARTIFACT);
  return name ? { name, written: statSync(join(taskDirectory, name)).mtimeMs } : null;
}

type ReviewFile = ReturnType<typeof latestReview>;

/**
 * Why the review file does not belong to this session and the commits in the worktrees, or null.
 * before is the latest review at the start: an old one can name the same commits.
 */
function staleReview(taskDirectory: string, slug: string, worktrees: ReviewWorktree[], before: ReviewFile) {
  const latest = latestReview(taskDirectory);
  if (!latest) return `there is no review (NN-review.md) in tasks/${slug}/`;
  const { name, written } = latest;
  if (name === before?.name && written === before.written) return `tasks/${slug}/${name} is from an earlier review`;
  const reviewed = reviewedCommits(readFileSync(join(taskDirectory, name), "utf8"));
  for (const worktree of worktrees) {
    const { repository, path } = worktree;
    const head = git(path, "rev-parse", "HEAD").stdout;
    const hash = reviewed.get(repository);
    if (hash ? head.startsWith(hash) : !hasDiff(worktree, slug)) continue;
    return `tasks/${slug}/${name} names ${hash ? `commit ${hash}` : "no commit"} for ${repository}, which is at ${head.slice(0, 12)}`;
  }
  return null;
}

/** The result of a review from the end of its session, checked against file and worktrees. */
function resultOf(
  session: SessionResult, taskDirectory: string, slug: string, worktrees: ReviewWorktree[], before: ReviewFile,
): ReviewResult {
  const info = infoOf(session);
  if (session.outcome === "quota") return { ...info, outcome: "quota", reason: session.reason, resetsAt: session.resetsAt };
  if (session.outcome !== "finished") return { ...info, outcome: session.outcome, reason: session.reason };
  const answer = reviewAnswerOf(session.structured);
  if (!answer) return { ...info, outcome: "session_failed", reason: "claude gave no answer in the requested format" };
  if (answer.result === "blocked") return { ...info, outcome: "session_failed", reason: answer.reason || "the review was blocked" };
  if (answer.result === "failed") {
    const open = answer.defects.find((item) => item.status === "open");
    return { ...info, outcome: "check_failed", reason: answer.reason || open?.problem || "the review failed", answer };
  }
  const dirty = changed(worktrees, `tasks/${slug}`);
  const wrong = dirty.length ? `there are uncommitted changes in ${named(dirty)}` : staleReview(taskDirectory, slug, worktrees, before);
  if (wrong) return { ...info, outcome: "check_failed", reason: `the skill reported passed, but ${wrong}`, answer };
  return { ...info, outcome: "passed", answer };
}

/**
 * The task and every worktree bound to it. Each phase that names a code repository must be
 * done, checked off by a run or by hand; one with `Repositories: none` may be open.
 */
async function prepareReview(cwd: string, slug: string) {
  const task = await prepareTask(cwd, slug, "review");
  const { main, context, taskDirectory, document, phases, binding } = task;
  if (!phases.length) choosePhase(task); // throws: the document has no phase
  const open = phases.find((phase) => !phase.done && phase.repositories?.length !== 0);
  if (open) {
    throw new TaskError(`phase ${open.number} "${open.title}" of tasks/${slug}/${document.name} is still open; finish it before the review`);
  }
  // A repository that is not bound would be left out of the review without a word.
  for (const phase of phases) if (phase.repositories) phaseRepositories(task, phase);
  if (!binding.repositories.length) throw new TaskError(`tasks/${slug} is bound to no code repository; there is nothing to review`);
  const worktrees = taskWorktrees(task, binding.repositories).map((item) => ({
    ...item, base: baseOf(item.path, context.repositories.find(({ name }) => name === item.repository)?.branch ?? "main"),
  }));
  checkClean(worktrees, `tasks/${slug}`);
  return { main, taskDirectory, worktrees };
}

/**
 * Review the whole diff of the task in one unattended session.
 * Throws TaskError when the review does not start.
 */
export async function runReview(cwd: string, slug: string, options: ReviewOptions = {}, deps: Partial<RunDeps> = {}): Promise<ReviewResult> {
  const {
    session: sessionDeps = {}, out = (text) => process.stdout.write(text), now = new Date(), newSessionId = randomUUID,
  } = deps;
  const { slot = 1, sessionMinutes = 120, idleMinutes = 30, quotaWaitMinutes = 300 } = options;
  await checkBegin(cwd, slug, out);
  const { main, taskDirectory, worktrees } = await prepareReview(cwd, slug);
  const session = newSessionId();
  linkSession(main, { session, slug, step: "review" }, out, now);
  const log = logPath(sessionDeps.env ?? process.env, slug, session);
  out(`task review: ${slug}, ${worktrees.map((item) => item.repository).join(", ")}\n  session ${session}\n  log ${log}\n`);
  const before = latestReview(taskDirectory);
  const ended = await runSession({
    prompt: `/review-implementation tasks/${slug}, unattended run`,
    cwd: main,
    worktrees: worktrees.map((item) => item.path),
    slot,
    limits: { sessionMinutes, idleMinutes, quotaWaitMinutes },
    log,
    model: "opus",
    name: `${slug}: review`,
    sessionId: session,
    schema: REVIEW_SCHEMA,
  }, sessionDeps);
  return resultOf(ended, taskDirectory, slug, worktrees, before);
}
