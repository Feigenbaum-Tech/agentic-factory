// The log of a factory run, beside the logs of its sessions: every action with its reason,
// the start and the end of every session, the result of the checks. Two decisions are taken from
// it: whether the last session of the task was interrupted, so that the next run continues it,
// and which commits have passed a review, so that none is reviewed twice.

import { appendFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { isObject } from "../shared/files.ts";
import { isDocument } from "../task/plan-phases.ts";
import type { SessionEntry } from "../task/session-map.ts";
import { parseEvent } from "./events.ts";
import { startOf } from "./processes.ts";

/** The log of a session, beside the logs of the runs; a continued session appends to it. */
export const sessionLog = (folder: string, slug: string, session: string) => join(folder, `${slug}-${session}.jsonl`);

type Entry = Record<string, unknown> & { event: "action" | "session_start" | "session_end" | "checks" | "reviewed" | "run_end" };
/** The process that started a session; the start time tells it from a later one with the same pid. */
type Owner = { pid: number; started: string };
export type LoggedSession = {
  session: string; step: string;
  /** Only of a session without an end; the logs of older versions do not name it. */
  owner?: Owner;
};

/** Steps whose sessions change what an interrupted one has left. */
const AFTER_DOCUMENT = /^(questions|research|prd|design|tech-design|outline|plan|implement)\b/;
const AFTER_CODE = /^(implement|repair|review)\b/;

/** Logs lie outside every repository: they hold the output of arbitrary commands. */
export function runsFolder(env: Record<string, string | undefined>) {
  const state = env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state");
  return join(state, "agentic-toolkit", "runs");
}

/**
 * Append to <slug>-<time>.jsonl; the time is UTC, so that the names sort. The file comes with the
 * first entry. When the clock was set back, a log of the task already has a later name: then this
 * run goes on in that one, so that the last entry always is in the log that sorts last.
 * The start of a session gets its owner here, so that no caller can forget it.
 */
export function runLog(folder: string, slug: string, now = new Date()) {
  const own = join(folder, `${slug}-${now.toISOString().slice(0, 19).replace(/[-:]/g, "")}.jsonl`);
  const [latest] = logsOf(folder, slug);
  const path = latest && latest > own ? latest : own;
  return (entry: Entry) => {
    const owner = entry.event === "session_start" && { owner: { pid: process.pid, started: startOf(process.pid) } };
    mkdirSync(folder, { recursive: true });
    appendFileSync(path, `${JSON.stringify({ at: new Date().toISOString(), ...entry, ...owner })}\n`, { mode: 0o600 });
  };
}

/** The start and the end of one session in the log. more: what the start says besides step and session. */
export function sessionEntries(log: (entry: Entry) => void, step: string, more: Record<string, unknown> = {}) {
  let session: string | undefined;
  return {
    /** Only once it really starts, so that a run without a session leaves nothing. */
    started(id: string) {
      session = id;
      log({ event: "session_start", step, session, ...more });
    },
    ended({ outcome, reason, cause }: { outcome: string; reason?: string; cause?: string }) {
      log({ event: "session_end", session, outcome, reason, cause });
    },
  };
}

/** A line cut off by a power failure is no entry. */
const entriesOf = (path: string) => readFileSync(path, "utf8").split("\n").map(parseEvent);

/** The run logs of exactly this task, newest first. */
function logsOf(folder: string, slug: string) {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return []; // no run yet
  }
  // order-export-… also starts with order-, but no time follows there.
  return names.filter((name) => name.startsWith(`${slug}-`) && /^\d{8}T\d{6}\.jsonl$/.test(name.slice(slug.length + 1)))
    .sort().reverse().map((name) => join(folder, name));
}

const ownerOf = (value: unknown): Owner | null =>
  (isObject(value) && typeof value.pid === "number" && typeof value.started === "string" ? { pid: value.pid, started: value.started } : null);

/**
 * The last session of the task if it was interrupted, else null: it has no end, a signal
 * ended it or the quota was used up. A failure or a time limit is no interruption. A session
 * that could not be continued because Claude did not even start still waits for that. When a
 * later session outside these runs has worked on the same things, as `links` (sessions.jsonl)
 * show, commits and open changes may be from that one: the interrupted session is not continued.
 * A session that was only linked, with the step the task was at, has worked on nothing.
 */
export function interruptedSession(folder: string, slug: string, links: SessionEntry[] = []): LoggedSession | null {
  for (const path of logsOf(folder, slug)) {
    const entries = entriesOf(path);
    const index = entries.findLastIndex((entry) => entry?.event === "session_start");
    // A run can end without a session; then the one before counts.
    if (index === -1) continue;
    const { session, step, resumed } = entries[index]!;
    if (typeof session !== "string" || typeof step !== "string") return null;
    const end = entries.slice(index + 1).find((entry) => entry?.event === "session_end" && entry.session === session);
    const interrupted = !end || end.outcome === "quota" || end.cause === "signal" || (end.cause === "not_started" && resumed === true);
    const own = links.findLastIndex((link) => link.session === session);
    const later = own !== -1 && links.slice(own + 1).some((link) => link.slug === slug && link.from !== "state" && (isDocument(step) ? AFTER_DOCUMENT : AFTER_CODE).test(link.step ?? ""));
    // After an empty quota the factory lives on, but not its session.
    const owner = end ? null : ownerOf(entries[index]!.owner);
    return interrupted && !later ? { session, step, ...(owner && { owner }) } : null;
  }
  return null;
}

/** By repository the commit that passed the last review of the task on this computer, also one started by hand; none if that one failed. */
export function passedCommits(folder: string, slug: string): Record<string, string> {
  for (const path of logsOf(folder, slug)) {
    const commits = entriesOf(path).findLast((entry) => entry?.event === "reviewed")?.commits;
    if (isObject(commits)) return Object.fromEntries(Object.entries(commits).filter((item): item is [string, string] => typeof item[1] === "string"));
  }
  return {};
}
