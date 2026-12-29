// The text of the pull requests: a session with /describe-pr writes one file per repository in
// the task folder and names the titles. The script adds the ticket and the plan itself, so
// that the text stays free of names from private repositories.

import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { isObject, isRegularFile } from "../shared/files.ts";
import { git } from "../shared/git.ts";
import { taskWorktrees } from "../task/start.ts";
import type { Task } from "../task/start.ts";
import { changeStatus } from "../task/status-command.ts";
import { TASK_ARTIFACT } from "../task/status.ts";
import { changed, refuseChanges, refuseSecondSession } from "./implement.ts";
import type { CodeClone } from "./pull-request.ts";
import { checkFailed, continuePrompt, runStep, stepResult } from "./task-session.ts";
import type { StepDeps, StepOptions, StepResult } from "./task-session.ts";

export type PullText = { repository: string; title: string; text: string };

/** The longest title GitHub takes. */
const TITLE_LENGTH = 256;

/** What the answer of this session holds besides result and reason. */
export const PULLS = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["repository", "title"],
    properties: { repository: { type: "string" }, title: { type: "string" } },
  },
};

export const fileOf = (repository: string) => `pr-description-${repository}.md`;

/** The title of a repository in the answer, or null. */
function titleIn(structured: unknown, repository: string) {
  const pulls: unknown[] = isObject(structured) && Array.isArray(structured.pulls) ? structured.pulls : [];
  const pull = pulls.find((item) => isObject(item) && item.repository === repository);
  const title = isObject(pull) && typeof pull.title === "string" ? pull.title.trim() : "";
  return title && title.length <= TITLE_LENGTH && !/[\r\n]/.test(title) ? title : null;
}

/** The texts of all these repositories, or what is missing. */
function readTexts(taskDirectory: string, repositories: string[], structured: unknown): PullText[] | { problem: string } {
  const texts: PullText[] = [];
  for (const repository of repositories) {
    const title = titleIn(structured, repository);
    if (!title) return { problem: `there is no usable title for ${repository}` };
    const path = join(taskDirectory, fileOf(repository));
    const text = isRegularFile(path) ? readFileSync(path, "utf8").trim() : "";
    if (!text) return { problem: `${fileOf(repository)} is missing or empty` };
    texts.push({ repository, title, text });
  }
  return texts;
}

/**
 * Set the state to pr and let one session write the texts for the named repositories. With
 * resume it continues an interrupted one. Throws TaskError when the session does not start.
 */
export async function writeTexts(
  task: Task, code: CodeClone[], repositories: string[], { resume, ...options }: StepOptions & { resume?: string },
  { newSessionId = randomUUID, ...deps }: StepDeps & { newSessionId?: () => string },
): Promise<{ result: StepResult; texts: PullText[] }> {
  const { root, main, slug, taskDirectory, binding } = task;
  refuseSecondSession(main, slug);
  const worktrees = taskWorktrees(task, binding.repositories);
  if (!resume) refuseChanges(worktrees, slug);
  changeStatus({ root, slug, taskDirectory, init: false, state: "pr", responsible: undefined, assignees: undefined }, deps);
  const paths = worktrees.map((item) => item.path);
  const heads = () => paths.map((path) => git(path, "rev-parse", "HEAD").stdout).join(" ");
  const before = heads();
  const wanted = repositories.map((name) => `${name} (base origin/${code.find((clone) => clone.name === name)!.branch})`).join(", ");
  const files = repositories.map((name) => `tasks/${slug}/${fileOf(name)}`);
  const ended = await runStep({
    main, slug, step: "pr", session: resume ?? newSessionId(), resume: resume !== undefined,
    title: `pull request text: ${slug}, ${repositories.join(", ")}`,
    prompt: resume
      ? continuePrompt([`tasks/${slug}/`, ...paths], `Then go on where it stopped, until the descriptions are written: ${files.join(", ")}. Change no code.`)
      : `/describe-pr tasks/${slug}, repositories ${wanted}, unattended run`,
    worktrees: paths,
    answer: { pulls: PULLS },
  }, options, deps);
  const result = stepResult(ended, "the pull request text");
  if (result.outcome !== "passed" || ended.outcome !== "finished") return { result, texts: [] };
  // Nobody has tested such a change.
  if (heads() !== before || changed(worktrees, slug).length) {
    return { result: checkFailed(result, "the session for the pull request text changed code"), texts: [] };
  }
  const texts = readTexts(taskDirectory, repositories, ended.structured);
  if ("problem" in texts) return { result: checkFailed(result, `the skill reported passed, but ${texts.problem}`), texts: [] };
  return { result, texts };
}

/** The first reference in the frontmatter of the task. ref: the last part of its address; id: "owner/name#50" on GitHub, else the same as ref. */
export function ticketOf(taskDirectory: string): { id: string; ref: string; url: string } | null {
  const [name] = readdirSync(taskDirectory).filter((file) => TASK_ARTIFACT.test(file)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  if (!name) return null;
  const text = readFileSync(join(taskDirectory, name), "utf8").replace(/\r\n/g, "\n");
  const frontmatter = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)?.[1] ?? "";
  const list = (frontmatter.split(/^references:[ \t]*$/m)[1] ?? "").split(/^[^\s-]/m)[0];
  const first = list.split(/^[ \t]*-[ \t]+/m)[1] ?? "";
  const url = /^[ \t]*url:[ \t]*(["']?)(.*?)\1[ \t]*$/m.exec(first)?.[2] ?? "";
  const ref = /^https?:\/\/[^/?#]+\/(?:[^?#]*\/)?([^/?#]+)\/?(?:[?#].*)?$/.exec(url)?.[1];
  if (!ref) return null;
  const home = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\//.exec(url)?.[1];
  return { id: home ? `${home}#${ref}` : ref, ref, url };
}

/**
 * closes: the line of the config that closes this ticket. It stands only where the merge of this one
 * pull request finishes the ticket, and only when it names the same one: a reference can lead
 * elsewhere. open: the phases that are not done yet.
 */
export function pullBody(text: string, { ticket, closes, pulls, open, plan }: { ticket: ReturnType<typeof ticketOf>; closes: string | null; pulls: number; open: number; plan: string | null }) {
  const lines = [
    ...(ticket ? [closes && pulls === 1 && !open && closes.toLowerCase().includes(ticket.id.toLowerCase()) ? closes : `Refs ${ticket.id}`] : []),
    ...(plan ? [`Plan: ${plan}`] : []),
  ];
  return [text, ...(lines.length ? [lines.join("\n")] : [])].join("\n\n");
}
