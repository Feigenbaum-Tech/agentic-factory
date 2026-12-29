// Whether a ticket is finished: everything its task has changed is merged, and no
// phase is open, also none for a person. Decided on the same facts as a run, read anew every time.

import { readFacts } from "../factory/facts.ts";
import type { Facts } from "../factory/facts.ts";
import { compareBranch } from "../factory/git-queue.ts";
import { codeClones, takeOverDocs } from "../factory/prepare.ts";
import { TaskError } from "../task/errors.ts";
import { numbered, phaseDocument } from "../task/plan-phases.ts";
import { prepareTask, readTask } from "../task/start.ts";
import type { TaskState } from "../task/status.ts";
import type { Ticket, Tracker } from "../tracker/tracker.ts";
import { findTaskToClose } from "./find-task.ts";

/** What keeps the pull requests from being finished; a repository without one and without commits does not count. */
function openPull({ repositories }: Facts): string | null {
  for (const { name, changed, pull, unmerged } of repositories) {
    if (pull.state === "none" && changed) return `${name} has commits without a pull request`;
    if (pull.state === "closed") return `pull request #${pull.number} of ${name} was closed without a merge`;
    if (pull.state !== "none" && pull.state !== "merged") return `pull request #${pull.number} of ${name} is not merged yet`;
    if (unmerged) return `${name} has commits that came after the merge of pull request #${pull.number}: ${unmerged}`;
  }
  return repositories.some(({ pull }) => pull.state === "merged") ? null : "no pull request is merged";
}

/** The phases that are not done, as text, or null. */
function openPhases(numbers: number[]): string | null {
  const open = [...numbers].sort((a, b) => a - b);
  return open.length ? `${numbered(open)} ${open.length > 1 ? "are" : "is"} open` : null;
}

/** null: the ticket may be closed; else what is missing. */
export const mayClose = (facts: Facts): string | null => openPull(facts) ?? openPhases([...facts.openPhases, ...facts.openForHuman]);

/** The facts of a task with what origin has now. While it only has documents, no repository is asked. */
async function factsNow(folder: string, slug: string): Promise<Facts> {
  const { taskDirectory, workflow, binding: { branch } } = await readTask(folder, slug, "close");
  if (!branch || !phaseDocument(taskDirectory, workflow)) return { openPhases: [], openIn: [], openForHuman: [], repositories: [] };
  const task = await prepareTask(folder, slug, "close");
  const code = await codeClones(task);
  const refs: Record<string, string> = {};
  for (const clone of code) {
    const compared = await compareBranch(clone, branch);
    if ("problem" in compared) throw new TaskError(compared.problem);
    // Commits from another computer count too; no branch here changes for that.
    if (compared.place === "here_behind" || compared.place === "only_on_origin") refs[clone.name] = `refs/remotes/origin/${branch}`;
  }
  return readFacts(task, code, refs);
}

/** Only from here on a task can be finished; before, an open ticket says nothing. */
const FINISHING: readonly TaskState[] = ["pr", "acceptance", "done"];

/**
 * Bring a ticket to where merged ones go, once. Returns why it stays open, or null when there is
 * nothing to say about it: its task is not that far, or the factory has finished it after the last
 * merge already, and a person may have moved it since then. Throws a ScriptError when something does
 * not answer. stopped: whether nothing is closed any more.
 */
export async function closeMerged({ folder, tracker }: { folder: string; tracker: Tracker }, ticket: Ticket, stopped: () => Promise<boolean>): Promise<"closed" | { open: string } | null> {
  const found = findTaskToClose(folder, ticket);
  if ("problem" in found) return null;
  const { slug } = found;
  if (!FINISHING.includes((await readTask(folder, slug, "close")).state)) return null;
  let facts = await factsNow(folder, slug);
  if (!openPull(facts) && mayClose(facts)) {
    // A person can have checked off the last phase on another computer.
    await takeOverDocs(folder);
    const { phases } = await prepareTask(folder, slug, "close");
    const open = openPhases(phases.filter(({ done }) => !done).map(({ number }) => number));
    // Such a ticket can rest for days: the code repositories are only asked again when it is about to be closed.
    if (open) return { open };
    facts = await factsNow(folder, slug);
  }
  const open = mayClose(facts);
  if (open) return { open };
  const merged = Math.max(...facts.repositories.map(({ mergedAt }) => (mergedAt ? Date.parse(mergedAt) : 0)));
  const last = await tracker.lastClosed(ticket);
  // Comments of older versions name no merge.
  if (last !== null && (last === "" || Date.parse(last) >= merged)) return null;
  if (await stopped()) return null;
  // The comment second: it says that this is done.
  await tracker.setRun(ticket, "merged", "implementation");
  await tracker.report(ticket, {
    event: "closed", slug, merged_at: new Date(merged).toISOString(), pulls: facts.repositories.map(({ pull }) => pull).filter((pull) => pull.state === "merged"),
  });
  return "closed";
}
