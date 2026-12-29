// The pull requests of a run on GitHub, through `gh`. Every call names the repository and
// carries the token of its account in its own environment only, as gitAsync does. Nothing here
// merges, and nothing guesses: what GitHub does not say is a problem, never "no pull request".

import { ScriptError } from "../shared/errors.ts";
import { isObject } from "../shared/files.ts";
import { messageOf } from "../shared/git-queue.ts";
import type { Clone } from "../shared/git-queue.ts";
import type { Out } from "../shared/output.ts";
import { runProgram } from "../shared/program.ts";
import { TaskError } from "../task/errors.ts";
import type { PullInfo } from "../task/pull-requests.ts";
import { checksOf } from "./checks.ts";
import type { Check, PullView } from "./checks.ts";
import { pushBranch } from "./git-queue.ts";

/** A clone on github.com; github is its "owner/name". */
export type CodeClone = Clone & { github: string };

/** Without a token gh runs with the login it is configured with. */
export const gh = ({ path, token }: Pick<Clone, "path" | "token">, args: string[], more: { timeout?: number; output?: number } = {}) => runProgram("gh", args, {
  cwd: path, env: { ...process.env, GH_PROMPT_DISABLED: "1", ...(token && { GH_TOKEN: token }) }, timeout: 60_000, name: `gh ${args.slice(0, 2).join(" ")}`, ...more,
});

/** head: the commit the pull request stands on, or stood on when it was merged; mergedAt: when that was, else null. */
export type FoundPull = { pull: PullInfo; head: string | null; mergedAt: string | null };

export const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** One entry of `gh pr list`, or null when it has another form. */
function pullOf(value: unknown, repository: string): (FoundPull & { number: number }) | null {
  if (!isObject(value) || typeof value.number !== "number" || typeof value.url !== "string" || typeof value.headRefOid !== "string") return null;
  const state = value.state === "OPEN" ? (value.isDraft === true ? "draft" : "open")
    : value.state === "MERGED" ? "merged" : value.state === "CLOSED" ? "closed" : null;
  const mergedAt = state === "merged" ? value.mergedAt : null;
  if (mergedAt !== null && typeof mergedAt !== "string") return null;
  return state && { number: value.number, head: value.headRefOid, mergedAt, pull: { repository, state, number: value.number, url: value.url } };
}

/**
 * The pull request of the task branch: the open one, else the newest. One from a fork with a
 * branch of the same name does not count. Throws TaskError when GitHub gives no clear answer.
 */
export async function findPull(clone: CodeClone, branch: string): Promise<FoundPull> {
  const listed = await gh(clone, ["pr", "list", "--repo", clone.github, "--head", branch, "--state", "all", "--json", "number,state,isDraft,url,isCrossRepository,headRefOid,mergedAt"]);
  if (listed.status !== 0) throw new TaskError(`cannot read the pull requests of ${clone.name}: ${messageOf(listed)}`);
  const entries = parsed(listed.stdout);
  const pulls = Array.isArray(entries)
    ? entries.filter((entry) => !(isObject(entry) && entry.isCrossRepository === true)).map((entry) => pullOf(entry, clone.name)) : [null];
  if (!pulls.every((pull) => pull !== null)) throw new TaskError(`cannot read the pull requests of ${clone.name}: unexpected answer of gh pr list`);
  pulls.sort((a, b) => b.number - a.number);
  const { pull, head, mergedAt } = pulls.find((item) => item.pull.state === "open" || item.pull.state === "draft") ?? pulls[0]
    ?? { pull: { repository: clone.name, state: "none" }, head: null, mergedAt: null };
  return { pull, head, mergedAt };
}

/** Open a draft for the pushed task branch against the default branch. */
export async function openDraft(clone: CodeClone, branch: string, title: string, body: string): Promise<PullInfo | { problem: string }> {
  const created = await gh(clone, [
    "pr", "create", "--draft", "--repo", clone.github, "--base", clone.branch, "--head", branch, "--title", title, "--body", body,
  ]);
  const found = created.status === 0 ? /^https:\/\/\S+\/pull\/(\d+)$/m.exec(created.stdout) : null;
  if (!found) return { problem: `cannot open the pull request of ${clone.name}: ${messageOf(created)}` };
  return { repository: clone.name, state: "draft", number: Number(found[1]), url: found[0] };
}

/** What GitHub says now about one pull request, in one call. */
export async function viewPull(clone: CodeClone, number: number): Promise<PullView | { problem: string }> {
  const viewed = await gh(clone, ["pr", "view", String(number), "--repo", clone.github, "--json", "headRefOid,state,isDraft,mergeable,statusCheckRollup"]);
  if (viewed.status !== 0) return { problem: messageOf(viewed) };
  const value = parsed(viewed.stdout);
  const checks = isObject(value) ? checksOf(value.statusCheckRollup) : null;
  if (!isObject(value) || !checks || typeof value.headRefOid !== "string" || typeof value.state !== "string") {
    return { problem: "unexpected answer of gh pr view" };
  }
  // UNKNOWN: GitHub is still calculating.
  return { state: value.state, head: value.headRefOid, conflict: value.mergeable === "CONFLICTING", checks };
}

/**
 * Restart the failed jobs of every GitHub Actions run among these checks. Returns the ids of
 * the attempts that no longer count, and why something could not be restarted. The checks of
 * other services have no run that could be started again.
 */
export async function rerunFailed(clone: CodeClone, failed: Check[]): Promise<{ old: string[]; problems: string[] }> {
  const old: string[] = [];
  const problems = failed.filter((check) => !check.run).map((check) => `${check.name} is no GitHub Actions job and cannot be restarted`);
  for (const run of new Set(failed.map((check) => check.run).filter((id) => id !== null))) {
    const started = await gh(clone, ["run", "rerun", run, "--failed", "--repo", clone.github]);
    if (started.status === 0) old.push(...failed.filter((check) => check.run === run).map((check) => check.id));
    else problems.push(`cannot restart run ${run}: ${messageOf(started)}`);
  }
  return { old, problems };
}

/**
 * Write what the failed steps of a GitHub Actions run printed, in its newest attempt, to an
 * open file: it can be too large for the memory. Returns the problem or null.
 */
export async function writeFailedLog(clone: CodeClone, run: string, output: number): Promise<string | null> {
  const viewed = await gh(clone, ["run", "view", run, "--log-failed", "--repo", clone.github], { output, timeout: 300_000 });
  return viewed.status === 0 ? null : messageOf(viewed);
}

/**
 * Replace the text of the pull request when its file has changed since; what the script added
 * below stays. `versions`: the committed ones, newest first. A text that is none of them was
 * changed on GitHub and stays. Returns the problem or null.
 */
export async function updateText(clone: CodeClone, number: number, versions: string[], out: Out): Promise<string | null> {
  const [newest] = versions;
  if (!newest || versions.every((version) => version === newest)) return null;
  const problem = `cannot update the text of pull request #${number} of ${clone.name}`;
  const viewed = await gh(clone, ["pr", "view", String(number), "--repo", clone.github, "--json", "body"]);
  if (viewed.status !== 0) return `${problem}: ${messageOf(viewed)}`;
  const value = parsed(viewed.stdout);
  if (!isObject(value) || typeof value.body !== "string") return `${problem}: unexpected answer of gh pr view`;
  const body = value.body.replace(/\r\n/g, "\n").trim();
  // The longest: one version can be the beginning of another.
  const shown = versions.filter((version) => version && (body === version || body.startsWith(`${version}\n\n`))).sort((a, b) => b.length - a.length)[0];
  if (shown === undefined) out(`  ${clone.name}: the text of pull request #${number} was changed on GitHub and stays as it is\n`);
  if (shown === undefined || shown === newest) return null;
  const edited = await gh(clone, ["pr", "edit", String(number), "--repo", clone.github, "--body", newest + body.slice(shown.length)]);
  if (edited.status !== 0) return `${problem}: ${messageOf(edited)}`;
  out(`  ${clone.name}: updated the text of pull request #${number}\n`);
  return null;
}

/** Make a draft ready for review, or with "draft" the other way round. Returns the problem or null. */
async function changeDraft(clone: CodeClone, branch: string, number: number, to: "open" | "draft"): Promise<string | null> {
  const changed = await gh(clone, ["pr", "ready", String(number), "--repo", clone.github, ...(to === "draft" ? ["--undo"] : [])]);
  const problem = to === "open" ? `cannot mark pull request #${number} of ${clone.name} as ready` : `cannot turn pull request #${number} of ${clone.name} into a draft again`;
  if (changed.status !== 0) return `${problem}: ${messageOf(changed)}`;
  // Otherwise the run would decide on the old state and do the same again.
  const { pull } = await findPull(clone, branch);
  return pull.number === number && pull.state !== to ? `${problem}: GitHub still shows it as ${pull.state}` : null;
}

export const markReady = (clone: CodeClone, branch: string, number: number) => changeDraft(clone, branch, number, "open");

/**
 * Push the task branch as pushBranch does. A finished pull request becomes a draft first: what
 * is pushed now has not passed the CI. A merged branch that GitHub deleted is not pushed again. Returns the problem or null.
 */
export function publishBranch(clone: CodeClone, branch: string, out: Out): Promise<string | null> {
  return pushBranch(clone, branch, async () => {
    try {
      const { pull, head } = await findPull(clone, branch);
      if (pull.state === "merged" && head) return { merged: head };
      if (pull.state !== "open") return null;
      const problem = await changeDraft(clone, branch, pull.number!, "draft");
      if (!problem) out(`  ${clone.name}: pull request #${pull.number} is a draft again, new commits follow\n`);
      return problem;
    } catch (error) {
      if (error instanceof ScriptError) return error.message;
      throw error;
    }
  });
}
