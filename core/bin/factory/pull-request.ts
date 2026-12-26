// The pull requests of a run on GitHub, through `gh`. Every call names the repository and
// carries the token of its account in its own environment only, as gitAsync does. Nothing here
// merges, and nothing guesses: what GitHub does not say is a problem, never "no pull request".

import { isObject } from "../shared/files.ts";
import { runProgram } from "../shared/program.ts";
import { TaskError } from "../task/errors.ts";
import type { PullInfo } from "../task/pull-requests.ts";
import { messageOf } from "./git-queue.ts";
import type { Clone } from "./git-queue.ts";

/** A clone on github.com; github is its "owner/name". */
export type CodeClone = Clone & { github: string };

/** Without a token gh runs with the login it is configured with. */
const gh = ({ path, token }: CodeClone, args: string[]) => runProgram("gh", args, {
  cwd: path, env: { ...process.env, GH_PROMPT_DISABLED: "1", ...(token && { GH_TOKEN: token }) }, timeout: 60_000, name: `gh ${args.slice(0, 2).join(" ")}`,
});

/** One entry of `gh pr list`, or null when it has another form. */
function pullOf(value: unknown, repository: string): PullInfo | null {
  if (!isObject(value) || typeof value.number !== "number" || typeof value.url !== "string") return null;
  const state = value.state === "OPEN" ? (value.isDraft === true ? "draft" : "open")
    : value.state === "MERGED" ? "merged" : value.state === "CLOSED" ? "closed" : null;
  return state && { repository, state, number: value.number, url: value.url };
}

/**
 * The pull request of the task branch: the open one, else the newest. One from a fork with a
 * branch of the same name does not count. Throws TaskError when GitHub gives no clear answer.
 */
export async function findPull(clone: CodeClone, branch: string): Promise<PullInfo> {
  const listed = await gh(clone, ["pr", "list", "--repo", clone.github, "--head", branch, "--state", "all", "--json", "number,state,isDraft,url,isCrossRepository"]);
  if (listed.status !== 0) throw new TaskError(`cannot read the pull requests of ${clone.name}: ${messageOf(listed)}`);
  let entries: unknown = null;
  try {
    entries = JSON.parse(listed.stdout);
  } catch {
    // reported below
  }
  const pulls = Array.isArray(entries)
    ? entries.filter((entry) => !(isObject(entry) && entry.isCrossRepository === true)).map((entry) => pullOf(entry, clone.name)) : [null];
  if (!pulls.every((pull) => pull !== null)) throw new TaskError(`cannot read the pull requests of ${clone.name}: unexpected answer of gh pr list`);
  pulls.sort((a, b) => b.number! - a.number!);
  return pulls.find((pull) => pull.state === "open" || pull.state === "draft") ?? pulls[0] ?? { repository: clone.name, state: "none" };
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
