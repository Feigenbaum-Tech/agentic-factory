// The log of a factory run, beside the logs of its sessions: every action with its reason,
// the start and the end of every session, the result of the checks. Four decisions are taken from
// it: whether the last session of the task was interrupted, so that the next run continues it,
// whether its document is complete, whether a document still has to be handed over, and which
// commits have passed a review, so that none is reviewed twice.

import { appendFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { isObject } from "../shared/files.ts";
import { isDocument } from "../task/plan-phases.ts";
import type { SessionEntry } from "../task/session-map.ts";
import { parseEvent } from "./events.ts";

/** The log of a session, beside the logs of the runs; a continued session appends to it. */
export const sessionLog = (folder: string, slug: string, session: string) => join(folder, `${slug}-${session}.jsonl`);

type Entry = Record<string, unknown> & { event: "action" | "session_start" | "session_end" | "checks" | "reviewed" | "run_end" };
export type LoggedSession = { session: string; step: string };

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
 */
export function runLog(folder: string, slug: string, now = new Date()) {
  const own = join(folder, `${slug}-${now.toISOString().slice(0, 19).replace(/[-:]/g, "")}.jsonl`);
  const [latest] = logsOf(folder, slug);
  const path = latest && latest > own ? latest : own;
  return (entry: Entry) => {
    mkdirSync(folder, { recursive: true });
    appendFileSync(path, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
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

/**
 * The last session of the task and its end, else null. later: another session outside these runs
 * has worked on the same things since then, as `links` (sessions.jsonl) show. A session that was
 * only linked, with the step the task was at, has worked on nothing.
 */
function lastSession(folder: string, slug: string, links: SessionEntry[]) {
  for (const path of logsOf(folder, slug)) {
    const entries = entriesOf(path);
    const index = entries.findLastIndex((entry) => entry?.event === "session_start");
    // A run can end without a session; then the one before counts.
    if (index === -1) continue;
    const { session, step, resumed } = entries[index]!;
    if (typeof session !== "string" || typeof step !== "string") return null;
    const end = entries.slice(index + 1).find((entry) => entry?.event === "session_end" && entry.session === session);
    const own = links.findLastIndex((link) => link.session === session);
    const later = own !== -1 && links.slice(own + 1).some((link) => link.slug === slug && link.from !== "state" && (isDocument(step) ? AFTER_DOCUMENT : AFTER_CODE).test(link.step ?? ""));
    return { session, step, resumed, end, later };
  }
  return null;
}

/**
 * The last session of the task if it was interrupted, else null: it has no end, a signal
 * ended it or the quota was used up. A failure or a time limit is no interruption. A session
 * that could not be continued because Claude did not even start still waits for that, and so does
 * a document whose session Claude no longer has. After later work commits and open changes may be
 * from that one: the interrupted session is not continued.
 */
export function interruptedSession(folder: string, slug: string, links: SessionEntry[] = []): LoggedSession | null {
  const last = lastSession(folder, slug, links);
  if (!last || last.later) return null;
  const { session, step, resumed, end } = last;
  const interrupted = !end || end.outcome === "quota" || end.cause === "signal" || (end.cause === "not_started" && resumed === true) ||
    (end.cause === "not_found" && isDocument(step));
  return interrupted ? { session, step } : null;
}

/** The step of the last session if it was to write a document and has not passed, for whatever reason, else null. After later work the document is up to the person. */
export function incompleteDocument(folder: string, slug: string, links: SessionEntry[]): string | null {
  const last = lastSession(folder, slug, links);
  return last && !last.later && last.end?.outcome !== "passed" && isDocument(last.step) ? last.step : null;
}

/** The step of the last session if it has passed and no run has handed over its result since then, else null. */
export function waitingDocument(folder: string, slug: string): string | null {
  for (const path of logsOf(folder, slug)) {
    const entries = entriesOf(path);
    const index = entries.findLastIndex((entry) => entry?.event === "session_start");
    const later = entries.slice(index + 1);
    if (later.some((entry) => entry?.event === "run_end" && entry.outcome === "handed_over")) return null;
    // A run can end without a session; then the one before counts.
    if (index === -1) continue;
    const { session, step } = entries[index]!;
    const passed = later.some((entry) => entry?.event === "session_end" && entry.session === session && entry.outcome === "passed");
    return passed && isDocument(typeof step === "string" ? step : null) ? step as string : null;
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
