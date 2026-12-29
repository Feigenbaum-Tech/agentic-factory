// Whether a ticket at review can be closed: everything its task has changed is merged, and no
// phase is open, also none for a person. Decided on the same facts as a run, read anew every time.

import { readFacts } from "../factory/facts.ts";
import type { Facts } from "../factory/facts.ts";
import { compareBranch } from "../factory/git-queue.ts";
import { codeClones, takeOverDocs } from "../factory/prepare.ts";
import { TaskError } from "../task/errors.ts";
import { numbered, phaseDocument } from "../task/plan-phases.ts";
import { prepareTask, readTask } from "../task/start.ts";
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

/**
 * Returns the function that closes a ticket when it may, else tells why it stays open. It throws a
 * ScriptError when something does not answer. stopped: whether nothing is closed any more.
 */
export function mergedCloser(stopped: () => Promise<boolean>) {
  /**
   * The tickets with a comment, each with its last merge: closing can fail after the comment, and
   * GitHub can still list a ticket right after it was closed.
   */
  const commented = new Set<string>();

  return async ({ folder, tracker }: { folder: string; tracker: Tracker }, ticket: Ticket): Promise<"closed" | { open: string }> => {
    const found = findTaskToClose(folder, ticket);
    if ("problem" in found) return { open: found.problem };
    const { slug } = found;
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
    const reopened = await tracker.reopenedAt(ticket);
    if (reopened && Date.parse(reopened) >= merged) return { open: "it was opened again after the merge" };
    const key = `${ticket.id} ${merged}`;
    if (await stopped()) return { open: "the factory closes nothing any more" };
    if (!commented.has(key)) await tracker.report(ticket, { event: "closed", slug, pulls: facts.repositories.map(({ pull }) => pull).filter((pull) => pull.state === "merged") });
    commented.add(key);
    await tracker.close(ticket);
    return "closed";
  };
}
