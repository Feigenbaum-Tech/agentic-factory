// `review` has everything a task changed reviewed without a person: it starts one unattended
// Claude session with the skill review-implementation and reports one of five outcomes, as
// run.ts does. The skill reviews, has defects fixed, commits the corrections and writes
// NN-review.md; this script checks that a review may begin, and afterwards that the answer
// fits that file and the worktrees. Changes in tasks/<slug>/ of a worktree count for neither
// the skill nor this script. The state in status.json stays as it is. factory.ts calls it too,
// and learns from the run logs which commits have passed.

import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import type { SessionResult } from "../factory/session.ts";
import { runLog, runsFolder } from "../factory/run-log.ts";
import { continuePrompt, runStep, stepResult } from "../factory/task-session.ts";
import type { StepDeps, StepOptions, StepResult } from "../factory/task-session.ts";
import { git } from "../shared/git.ts";
import { TaskError } from "./errors.ts";
import type { PhaseWorktree } from "./launch.ts";
import { latestArtifact } from "./plan-phases.ts";
import { REVIEW_FIELDS, reviewAnswerOf } from "./review-answer.ts";
import type { ReviewAnswer } from "./review-answer.ts";
import { changed, checkBegin, named, refuseChanges } from "./run.ts";
import { readEntries } from "./session-map.ts";
import { choosePhase, phaseRepositories, prepareTask, taskWorktrees } from "./start.ts";

type Step = StepResult<ReviewAnswer>;
/** As every step, but check_failed keeps the answer, so that the defects stay visible. */
export type ReviewResult =
  | Exclude<Step, { outcome: "check_failed" }>
  | (Extract<Step, { outcome: "check_failed" }> & { answer: ReviewAnswer });

export type ReviewOptions = StepOptions & {
  /** What the report calls this command. */
  heading?: string;
  /** Id of an interrupted review of this task: continue it, whatever is uncommitted in the worktrees. */
  resume?: string;
  /** Only these of the bound repositories; without it all of them. */
  repositories?: string[];
};

/** A bound worktree and the branch its commits are compared with: the one its pull request goes to. */
type ReviewWorktree = PhaseWorktree & { base: string };

const REVIEW_ARTIFACT = /^(\d{2,})-review\.md$/;

/** False only when Git is sure that nothing differs: the skill leaves such a repository out. */
export const hasDiff = (path: string, base: string, head: string, slug: string) =>
  git(path, "diff", "--quiet", `${base}...${head}`, "--", ".", `:(exclude)tasks/${slug}`).status !== 0;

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

type ReviewFile = NonNullable<ReturnType<typeof latestReview>>;
/** Is this file from before the session? An old one can name the same commits. */
type IsOld = (file: ReviewFile) => boolean;

/** Why the review file does not belong to this session and the commits in the worktrees, or null. */
function staleReview(taskDirectory: string, slug: string, worktrees: ReviewWorktree[], isOld: IsOld) {
  const latest = latestReview(taskDirectory);
  if (!latest) return `there is no review (NN-review.md) in tasks/${slug}/`;
  const { name } = latest;
  if (isOld(latest)) return `tasks/${slug}/${name} is from an earlier review`;
  const reviewed = reviewedCommits(readFileSync(join(taskDirectory, name), "utf8"));
  for (const worktree of worktrees) {
    const { repository, path } = worktree;
    const head = git(path, "rev-parse", "HEAD").stdout;
    const hash = reviewed.get(repository);
    if (hash ? head.startsWith(hash) : !hasDiff(path, worktree.base, "HEAD", slug)) continue;
    return `tasks/${slug}/${name} names ${hash ? `commit ${hash}` : "no commit"} for ${repository}, which is at ${head.slice(0, 12)}`;
  }
  return null;
}

/** The result of a review from the end of its session, checked against file and worktrees. */
function resultOf(
  ended: SessionResult, taskDirectory: string, slug: string, worktrees: ReviewWorktree[], isOld: IsOld,
): ReviewResult {
  const answer = ended.outcome === "finished" ? reviewAnswerOf(ended.structured) : null;
  const step = stepResult(ended, "the review", () => answer);
  if (step.outcome === "check_failed") {
    // Only an answer that fits says failed.
    const { reason, defects } = answer!;
    const open = defects.find((item) => item.status === "open");
    return { ...step, reason: reason || open?.problem || "the review failed", answer: answer! };
  }
  if (step.outcome !== "passed") return step;
  const dirty = changed(worktrees, slug);
  const wrong = dirty.length ? `there are uncommitted changes in ${named(dirty)}` : staleReview(taskDirectory, slug, worktrees, isOld);
  return wrong ? { ...step, outcome: "check_failed", reason: `the skill reported passed, but ${wrong}` } : step;
}

/**
 * The task and its worktrees to review. Each phase that names a code repository must be
 * done, checked off by a run or by hand; one with `Repositories: none` may be open.
 */
async function prepareReview(cwd: string, slug: string, { resume, repositories }: ReviewOptions) {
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
  const names = binding.repositories.filter((name) => !repositories || repositories.includes(name));
  const worktrees = taskWorktrees(task, names).map((item) => ({
    ...item, base: `origin/${context.repositories.find(({ name }) => name === item.repository)?.branch ?? "main"}`,
  }));
  if (!resume) refuseChanges(worktrees, slug);
  return { main, taskDirectory, document, worktrees };
}

/** A continued session may have written the review before it was interrupted; only its start counts. */
function oldReview(main: string, taskDirectory: string, resume: string | undefined): IsOld {
  if (resume) {
    // Without its line nothing is known to be old: then the commits have to do.
    const started = Date.parse(readEntries(main).find((entry) => entry.session === resume)?.at ?? "");
    return ({ written }) => written < started;
  }
  const before = latestReview(taskDirectory);
  return ({ name, written }) => name === before?.name && written === before.written;
}

/**
 * Review the whole diff of the task in one unattended session, or with resume continue an
 * interrupted one. The commits that passed go into the run logs; after a review that failed
 * none has passed any more. Throws TaskError when the review does not start.
 */
export async function runReview(cwd: string, slug: string, options: ReviewOptions = {}, deps: Partial<StepDeps> = {}): Promise<ReviewResult> {
  const {
    session = {}, out = (text) => process.stdout.write(text), now = new Date(), onStart,
  } = deps;
  await checkBegin(cwd, slug, out);
  const { resume } = options;
  const { main, taskDirectory, document, worktrees } = await prepareReview(cwd, slug, options);
  const isOld = oldReview(main, taskDirectory, resume);
  const paths = worktrees.map((item) => item.path);
  const wanted = worktrees.map(({ repository, base }) => `${repository} (base ${base})`).join(", ");
  const ended = await runStep({
    main, slug, step: "review", session: resume ?? randomUUID(), resume: resume !== undefined,
    title: `${options.heading ?? "task review"}: ${slug}, ${worktrees.map((item) => item.repository).join(", ")}`,
    prompt: resume
      ? continuePrompt([`tasks/${slug}/`, ...paths],
        "Uncommitted changes in the worktrees belong to the correction of this review and do not block it; build on them. " +
        "Then go on where it stopped, still with one correction at most, until the review file names the current commit of each of these repositories with changes: " +
        `${wanted}. Change no other repository.`)
      : `/review-implementation tasks/${slug}, plan tasks/${slug}/${document.name}, repositories ${wanted}, unattended run`,
    worktrees: paths,
    answer: REVIEW_FIELDS,
  }, options, { session, out, now, onStart });
  const result = resultOf(ended, taskDirectory, slug, worktrees, isOld);
  if (result.outcome === "passed" || result.outcome === "check_failed") {
    const passed = result.outcome === "passed" ? worktrees : [];
    const commits = Object.fromEntries(passed.map(({ repository, path }) => [repository, git(path, "rev-parse", "HEAD").stdout]));
    runLog(options.runs ?? runsFolder(session.env ?? process.env), slug)({ event: "reviewed", commits });
  }
  return result;
}
