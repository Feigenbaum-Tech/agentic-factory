// `release` commits and pushes the folder of a task, so that the factory can start it from any
// computer. The ticket is not touched here: whoever asked for the release sets it, and only after
// exit code 0.

import { messageOf, openFiles, run, saveTask } from "../shared/git-queue.ts";
import type { Clone } from "../shared/git-queue.ts";
import type { Out } from "../shared/output.ts";
import { SESSION_VARIABLE } from "../shared/session-variable.ts";
import { kindOf } from "../workspace/ticket-targets.ts";
import { TaskError } from "./errors.ts";
import { tokenSource } from "./pull-requests.ts";
import { readTask } from "./start.ts";
import { nextStep, nextText } from "./workflow.ts";

/** Say what a release takes along, and change nothing: the open files of the task and every commit that origin, as last fetched, lacks. */
async function printRelease(clone: Clone, slug: string, out: Out): Promise<number> {
  const open = await openFiles(clone, [`tasks/${slug}`]);
  if ("problem" in open) throw new TaskError(open.problem);
  const commits = await run(clone, "log", "--format=%h %s", `refs/remotes/origin/${clone.branch}..refs/heads/${clone.branch}`);
  if (commits.status !== 0) throw new TaskError(`cannot see which commits of ${clone.name} are not pushed: ${messageOf(commits)}`);
  for (const [what, lines] of [["files to commit", open.files], ["commits to push as well", commits.stdout.split("\n").filter(Boolean)]] as const) {
    out(lines.length ? `${what}:\n${lines.map((line) => `  ${line}\n`).join("")}` : `${what}: none\n`);
  }
  return 0;
}

/** Exit code: 0 pushed, or shown with print; 1 not pushed. A thrown TaskError is a task that cannot be released. */
export async function runRelease(cwd: string, slug: string, { print, out }: { print: boolean; out: Out }): Promise<number> {
  if (process.env[SESSION_VARIABLE]) throw new TaskError("a session of the factory releases nothing");
  const { main, context: { self }, workflow, state } = await readTask(cwd, slug, "release");
  if (workflow === "freestyle") throw new TaskError(`tasks/${slug} has the workflow freestyle: the factory starts nothing there`);
  const next = nextStep(workflow, state);
  if (next?.by !== "factory") {
    const text = nextText(workflow, state);
    throw new TaskError(`tasks/${slug} is at ${state}, and the next step is yours${text ? `: ${text}` : ""}`);
  }
  out(`release for: ${kindOf(next.state)}\n`);
  const clone: Clone = { name: self.name, path: main, branch: self.branch };
  if (print) return printRelease(clone, slug, out);
  const token = self.account === undefined ? undefined : await tokenSource(undefined, main)(self.account);
  const problem = token === null ? `no token for the GitHub account ${self.account}; log in with: gh auth login`
    : await saveTask({ ...clone, token }, slug, `${slug}: released`);
  out(problem ? `not pushed: ${problem}\n` : `pushed: tasks/${slug}/ is on origin/${self.branch}\n`);
  return problem ? 1 : 0;
}
