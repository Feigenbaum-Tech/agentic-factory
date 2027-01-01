// Takes care of the knowledge of a workspace once: reserve it in Git, let one session work on the
// pages in a worktree of its own, check what it has changed, and push that with the result as one
// commit. The checkout of the Documentation Repo stays as it is. Claude neither commits nor pushes;
// what it commits all the same is treated like any other change.

import { randomUUID } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import { TOOLKIT_ROOT } from "../../../lib/profiles.ts";
import type { Env } from "../factory/command.ts";
import { SETTINGS_FILE, denyListProblem } from "../factory/deny-list.ts";
import { cloneSource } from "../factory/prepare.ts";
import { asProblem, untilSignal } from "../factory/run-end.ts";
import { removeRest } from "../factory/session.ts";
import type { SessionDeps } from "../factory/session.ts";
import { checkOut, removeWorktree, snapshotOf } from "../factory/snapshot.ts";
import { answerOf, runStep, stepResult, workspaceOf } from "../factory/task-session.ts";
import type { StepAnswer, StepOptions } from "../factory/task-session.ts";
import { systemClock } from "../factory/time-limit.ts";
import { checkKnowledge, problemLine } from "../knowledge/check.ts";
import { KNOWLEDGE_DIR, readPages } from "../knowledge/pages.ts";
import { secretsIn } from "../knowledge/secrets.ts";
import { missingTools } from "../knowledge/tools.ts";
import { isObject } from "../shared/files.ts";
import { openFiles, run } from "../shared/git-queue.ts";
import type { Clone } from "../shared/git-queue.ts";
import type { Out } from "../shared/output.ts";
import { worktreeOf } from "../task/check-git.ts";
import { loadContext } from "../workspace/context.ts";
import { fits } from "./contract.ts";
import { DaemonError } from "./errors.ts";
import { runsOf } from "./home.ts";
import { takeKnowledgeLock } from "./lock.ts";
import { MAINTENANCE_PATH, gitOrThrow, holds, pushOnto, reserve, whoIn, writeMaintenance } from "./reservation.ts";
import type { Maintenance } from "./reservation.ts";

export type MaintainResult =
  /** On origin, with the pages. */
  | { outcome: NonNullable<Maintenance["result"]>; summary: string; open: string[] }
  /** Another computer has reserved, or the weekly care is not due any more; no session has run. */
  | { outcome: "held"; reason: string }
  /** Another computer has taken over meanwhile: everything is thrown away. */
  | { outcome: "lost"; reason: string }
  /** Nothing is on origin but the reservation: this computer can begin again until it ends. */
  | { outcome: "quota"; reason: string; resetsAt: Date | null }
  | { outcome: "stopped"; reason: string };

type Deps = {
  out: Out;
  session?: Partial<SessionDeps>;
  now?: () => Date;
  /** The name of this computer. */
  host?: string;
  /** Only when the weekly care is due on origin; else it ends as held. */
  weekly?: boolean;
};

/** No task can have this name: of the session, its log, its worktree and the folder with the code it reads. */
const NAME = ".knowledge";
export const LIMITS = { pages: 10, deletions: false } as const;
/** So many problems are named in the result. */
const NAMED = 10;

/** What the answer of the session holds besides result and reason. */
export const MAINTAIN_FIELDS = { summary: { type: "string" }, open: { type: "array", items: { type: "string" } } };
type MaintainAnswer = StepAnswer & { summary: string; open: string[] };

function maintainAnswerOf(value: unknown): MaintainAnswer | null {
  const answer = answerOf(value);
  if (!answer || !isObject(value) || typeof value.summary !== "string" || !Array.isArray(value.open)) return null;
  return value.open.every((item) => typeof item === "string") ? { ...answer, summary: value.summary.trim(), open: value.open } : null;
}

/** End what the last session has left behind when it was killed together with its factory: it could write into the new worktree. */
async function endLast(runs: string, env: Env, { out, session }: Deps) {
  let logs: string[];
  try {
    logs = readdirSync(runs).filter((name) => name.startsWith(`${NAME}-`)).map((name) => join(runs, name));
  } catch {
    return; // no session yet
  }
  const last = logs.map((path) => ({ path, at: statSync(path).mtimeMs })).sort((a, b) => b.at - a.at).at(0);
  const problem = last && await removeRest(last.path, `${NAME}: `, env, session?.clock ?? systemClock);
  if (problem) out(`warning: the last session was killed; ${problem}\n`);
}

/** Why these changes against the commit must not reach origin, or null. */
async function problemWith(path: string, base: string, files: string[]): Promise<string | null> {
  try {
    const problems = await checkKnowledge(path, { base, files, limits: LIMITS });
    const more = problems.length - NAMED;
    return problems.length ? [...problems.slice(0, NAMED).map(problemLine), ...(more > 0 ? [`and ${more} more`] : [])].join("; ") : null;
  } catch (error) {
    return asProblem(error);
  }
}

/**
 * Everything the session has changed since the commit it began with, as one commit on top of it;
 * pages: null when that is nothing. Commits of its own count like open files.
 */
async function changesSince(docs: Clone, path: string, base: string): Promise<{ pages: string | null } | { problem: string }> {
  // Without its .git Git would find the checkout around it, and the files of a person.
  if (!worktreeOf(path, docs.path)) return { problem: `${path} is no longer a worktree of ${docs.name}` };
  const here = { ...docs, path };
  try {
    // HEAD itself, also when the session has made a branch: that one stays where it is.
    await gitOrThrow(here, "go back to the reservation", "update-ref", "--no-deref", "HEAD", base);
    await gitOrThrow(here, "go back to the reservation", "reset", "--quiet", "--mixed", base);
    const open = await openFiles(here, []);
    if ("problem" in open) return open;
    if (!open.files.length) return { pages: null };
    const problem = await problemWith(path, base, open.files);
    if (problem) return { problem };
    await gitOrThrow(here, "commit the pages", "add", "--all", "--", ...open.files);
    await gitOrThrow(here, "commit the pages", "commit", "--quiet", "--message", "pages");
    return { pages: await gitOrThrow(here, "find the pages", "rev-parse", "HEAD") };
  } catch (error) {
    return { problem: asProblem(error) };
  }
}

type Ending = { summary: string; open: string[] };
const SECRET = "the answer of the session holds what looks like a secret; see its log on this computer";

/** Push the result, with the pages when there are some. Nothing is pushed when the reservation is gone, or for a problem with pages that did not fail before. */
function publish(
  docs: Clone, path: string, mine: Maintenance, now: () => Date, { summary, open }: Ending, pages: { commit: string | null; base: string } | "failed",
): Promise<MaintainResult | { problem: string }> {
  const here = { ...docs, path };
  return pushOnto<MaintainResult | { problem: string }>(docs, path, async (origin) => {
    if (!holds(path, mine)) return { end: { outcome: "lost", reason: `the reservation of ${mine.started} is no longer on origin; the changes are thrown away` } };
    let files: string[] = [];
    if (pages !== "failed" && pages.commit) {
      const taken = await run(here, "cherry-pick", "--no-commit", pages.commit);
      if (taken.status !== 0) return { end: { problem: "somebody else has changed the same lines meanwhile" } };
      files = (await gitOrThrow(here, "see the pages", "diff", "--cached", "--name-only", "--no-renames", "-z", origin)).split("\0").filter(Boolean);
      const problem = origin === pages.base ? null : await problemWith(path, origin, files);
      if (problem) return { end: { problem } };
    }
    const result = pages === "failed" ? "failed" : open.length ? "questions" : files.length ? "changed" : "clean";
    const write = (ending: Ending) => writeMaintenance(path, { ...mine, finished: now().toISOString(), result, ...ending });
    let ending = { summary, open };
    write(ending);
    // The text of a session goes to origin like a page.
    const secret = await secretsIn(path, null, MAINTENANCE_PATH).then((found) => found.length > 0, () => true);
    if (secret && pages !== "failed") return { end: { problem: SECRET } };
    if (secret) write(ending = { summary: SECRET, open: [] });
    return { files: [MAINTENANCE_PATH], message: result === "failed" ? "knowledge: the care has failed" : `knowledge: taken care of, ${result}`, then: { outcome: result, ...ending } };
  });
}

/**
 * Take care of the knowledge of the Documentation Repo in this folder. Throws ScriptError when it does not
 * begin, or when origin does not take the result; then the reservation stays.
 */
export async function maintain(folder: string, env: Env, deps: Deps, options: Omit<StepOptions, "runs"> = {}): Promise<MaintainResult> {
  const { out, session = {}, now = () => new Date(), host = hostname(), weekly } = deps;
  const context = loadContext(folder);
  const cloneOf = cloneSource(folder);
  const docs = await cloneOf(context.self);
  // Before the reservation: another computer may have what is missing here.
  const unusable = denyListProblem(join(folder, SETTINGS_FILE)) ?? (await missingTools(env)).map(({ name, fix }) => `${name} is missing; ${fix}`).join("; ");
  if (unusable) throw new DaemonError(unusable);

  const path = join(context.workspaceRoot, "worktrees", NAME);
  const runs = runsOf(env, folder);
  const without: string[] = [];
  const snapshot = await snapshotOf(context, NAME, cloneOf, (name, problem) => {
    without.push(name);
    out(`  without the code of ${name}: ${problem}\n`);
  });
  const release = takeKnowledgeLock(env, workspaceOf(folder) ?? folder);
  const { stopped, leave } = untilSignal(out, session.stop);
  const freshCheckout = async () => {
    const problem = await checkOut(docs, path);
    if (problem) throw new DaemonError(problem);
  };
  try {
    await endLast(runs, env, deps);
    await freshCheckout();
    if (!fits(TOOLKIT_ROOT, path)) throw new DaemonError("the skills on origin and this factory do not fit together; take over what origin has, then see: agentic-factory check");
    if (!readPages(path).length) throw new DaemonError(`${docs.name} has no page below ${KNOWLEDGE_DIR}/ on origin`);
    const reserved = await reserve(docs, path, whoIn(folder, context.self.account, host), now, weekly);
    if ("held" in reserved) return { outcome: "held", reason: reserved.held };
    const { mine, base } = reserved;
    await snapshot.take();
    const code = join(context.workspaceRoot, snapshot.folder);
    const ended = stepResult(await runStep({
      main: folder, cwd: path, slug: NAME, step: "maintain", session: randomUUID(), resume: false,
      title: `care of the knowledge: ${docs.name}`,
      prompt: `/maintain-knowledge code in ${code}${without.length ? `, without ${without.join(" and ")}` : ""}, unattended run`,
      worktrees: [code],
      answer: MAINTAIN_FIELDS,
    }, { ...options, runs }, { session: { env, ...session, stop: stopped.signal }, out, now: now() }), "the care of the knowledge", maintainAnswerOf);
    if (ended.outcome === "quota") return { outcome: "quota", reason: ended.reason, resetsAt: ended.resetsAt };
    if (ended.outcome === "session_failed" && ended.cause === "signal") return { outcome: "stopped", reason: ended.reason };

    const failed = async (summary: string) => {
      // Whatever the session has left in its worktree, also a lock of Git.
      await freshCheckout();
      return await publish(docs, path, mine, now, { summary, open: [] }, "failed") as MaintainResult;
    };
    if (ended.outcome !== "passed") return await failed(ended.reason);
    const changes = await changesSince(docs, path, base);
    if ("problem" in changes) return await failed(changes.problem);
    const { summary, open } = ended.answer;
    const said = [summary, without.length ? `Checked without the code of ${without.join(" and ")}.` : ""].filter(Boolean).join(" ");
    const result = await publish(docs, path, mine, now, { summary: said, open }, { commit: changes.pages, base });
    return "problem" in result ? await failed(result.problem) : result;
  } finally {
    await removeWorktree(docs, path);
    await snapshot.remove();
    release();
    leave();
  }
}

/** For the terminal. */
export function maintainText(result: MaintainResult): string {
  if ("reason" in result) {
    const again = result.outcome === "quota" || result.outcome === "stopped" ? "\n  the reservation stays; the same command begins again" : "";
    return `factory maintain: ${result.outcome}\n  ${result.reason}${again}\n`;
  }
  return `factory maintain: ${result.outcome}\n${[result.summary, ...result.open.map((item) => `open: ${item}`)].filter(Boolean).map((line) => `  ${line}\n`).join("")}`;
}
