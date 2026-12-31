// Which computer takes care of the knowledge, and how the last time ended: one file on the default
// branch of the Documentation Repo. Of two pushes on the same state origin accepts only one, so the
// computers need no other agreement. Everything here works in a worktree without a branch.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { ScriptError } from "../shared/errors.ts";
import { isObject } from "../shared/files.ts";
import { commitOf, fetchDefault, inQueue, messageOf, push, run } from "../shared/git-queue.ts";
import type { Clone } from "../shared/git-queue.ts";
import { STATE_DIR } from "../shared/state-dir.ts";

const RESULTS = ["clean", "changed", "questions", "failed"] as const;

/** Only the factory writes it. finished and result: null while the computer that has reserved is at work. */
export type Maintenance = {
  schema_version: 1;
  /** The account of the Documentation Repo in workspace.json, else the name Git commits with. */
  by: string;
  host: string;
  started: string;
  finished: string | null;
  result: (typeof RESULTS)[number] | null;
  /** What has changed, or why it failed. */
  summary: string | null;
  /** Questions for a person, and proposals for AGENTS.md or skills. */
  open: string[];
};
export type Who = Pick<Maintenance, "by" | "host">;

export const MAINTENANCE_PATH = `${STATE_DIR}/knowledge-maintenance.json`;
/** After this time without a result another computer takes over. */
export const RESERVED_MS = 24 * 3_600_000;
/** Another push can come first again. */
const PUSH_ATTEMPTS = 3;

/** The file in this checkout; null without one, and for one that cannot be used: the next care writes it anew. */
export function readMaintenance(root: string): Maintenance | null {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(join(root, MAINTENANCE_PATH), "utf8"));
  } catch {
    return null;
  }
  if (!isObject(value)) return null;
  const { by, host, started, finished, result, summary, open } = value;
  if (typeof by !== "string" || typeof host !== "string" || typeof started !== "string" || Number.isNaN(Date.parse(started))) return null;
  return {
    schema_version: 1, by, host, started, finished: typeof finished === "string" ? finished : null, result: RESULTS.find((item) => item === result) ?? null,
    summary: typeof summary === "string" ? summary : null, open: Array.isArray(open) ? open.filter((item) => typeof item === "string") : [],
  };
}

export function writeMaintenance(root: string, value: Maintenance) {
  const path = join(root, MAINTENANCE_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Run Git in this worktree. Throws ScriptError with what the command was for. */
export async function gitOrThrow(here: Clone, what: string, ...args: string[]) {
  const done = await run(here, ...args);
  if (done.status !== 0) throw new ScriptError(`cannot ${what}: ${messageOf(done)}`);
  return done.stdout;
}

/**
 * Commit on top of what origin has and push it, never with force. When another push came first, the
 * work begins again on the new state, whose commit it gets as `origin`. It leaves its files in the worktree and names them, or it
 * gives `end`, and nothing is pushed. Throws ScriptError when origin does not take the commit.
 */
export async function pushOnto<T>(docs: Clone, path: string, work: (origin: string) => Promise<{ end: T } | { files: string[]; message: string; then: T }>): Promise<T> {
  const here = { ...docs, path };
  let before: string | null = null;
  let problem = "";
  for (let attempt = 1; attempt <= PUSH_ATTEMPTS; attempt += 1) {
    const unfetched = await inQueue(docs.path, () => fetchDefault(here));
    if (unfetched) throw new ScriptError(unfetched.problem);
    const origin = await gitOrThrow(here, `find ${docs.branch} of origin`, "rev-parse", `refs/remotes/origin/${docs.branch}`);
    // Origin had nothing new, so the push failed for another reason.
    if (origin === before) break;
    await gitOrThrow(here, `check out ${docs.branch} of origin`, "checkout", "--quiet", "--force", "--detach", origin);
    const step = await work(origin);
    if ("end" in step) return step.end;
    await gitOrThrow(here, `commit "${step.message}"`, "add", "--all", "--", ...step.files);
    await gitOrThrow(here, `commit "${step.message}"`, "commit", "--quiet", "--message", step.message);
    const refused = await inQueue(docs.path, () => push(here, docs.branch, "HEAD"));
    if (refused === null) return step.then;
    problem = refused;
    before = origin;
  }
  throw new ScriptError(problem);
}

const isOpen = ({ finished, started }: Maintenance, now: Date) => finished === null && now.getTime() - Date.parse(started) < RESERVED_MS;

/**
 * Reserve the care of the knowledge for this computer, or say who has it. An open reservation of this computer goes
 * on with its old start, so that it ends in time whatever happens here. base: the commit the session begins with.
 */
export async function reserve(docs: Clone, path: string, { by, host }: Who, now: () => Date): Promise<{ mine: Maintenance; base: string } | { held: string }> {
  const reserved = await pushOnto<{ mine: Maintenance } | { held: string }>(docs, path, async () => {
    const found = readMaintenance(path);
    if (found && isOpen(found, now())) {
      if (found.by === by && found.host === host) return { end: { mine: found } };
      return { end: { held: `${found.by} on ${found.host} takes care of the knowledge since ${found.started}` } };
    }
    const mine: Maintenance = { schema_version: 1, by, host, started: now().toISOString(), finished: null, result: null, summary: null, open: [] };
    writeMaintenance(path, mine);
    return { files: [MAINTENANCE_PATH], message: `knowledge: ${by} on ${host} takes care of it`, then: { mine } };
  });
  if ("held" in reserved) return reserved;
  return { ...reserved, base: (await commitOf({ ...docs, path }, "HEAD"))! };
}

/** Whether origin, as the worktree has it checked out, still has this reservation. */
export function holds(path: string, { by, host, started }: Maintenance): boolean {
  const found = readMaintenance(path);
  return found !== null && found.finished === null && found.by === by && found.host === host && found.started === started;
}
