// One unattended session for a step of a task: linked in sessions.jsonl, named <slug>: <step>,
// logged beside the others, and its answer read the same way for every step. The care of the
// knowledge is one too, without a task. What the step does and whether its result is good is up to the caller.

import { join } from "node:path";

import { errorMessage } from "../shared/errors.ts";
import { isObject } from "../shared/files.ts";
import { git } from "../shared/git.ts";
import type { Out } from "../shared/output.ts";
import { githubSlug } from "../task/pull-requests.ts";
import { appendEntry, localIso } from "../task/session-map.ts";
import { readFactoryConfig } from "../workspace/factory-config.ts";
import { programsOf } from "../workspace/tracker-config.ts";
import type { SessionRequest } from "./command.ts";
import { SETTINGS_FILE } from "./deny-list.ts";
import { sessionLog } from "./run-log.ts";
import { runSession } from "./session.ts";
import type { FailureCause, SessionDeps, SessionInfo, SessionResult } from "./session.ts";

const RESULTS = ["passed", "failed", "blocked"] as const;
export type StepAnswer = { result: (typeof RESULTS)[number]; reason: string | null };

/** The end of a step: passed, or why not. */
export type StepResult<A extends StepAnswer = StepAnswer> = SessionInfo & (
  | { outcome: "passed"; answer: A }
  | { outcome: "check_failed"; reason: string }
  | { outcome: "timeout"; reason: string }
  | { outcome: "session_failed"; reason: string; cause?: FailureCause }
  | { outcome: "quota"; reason: string; resetsAt: Date | null }
);

export type StepOptions = {
  /** Decides the ports of the session; without it those for runs by hand. */
  slot?: number;
  sessionMinutes?: number;
  idleMinutes?: number;
  quotaWaitMinutes?: number;
  /** Folder of the logs. It lies outside every repository: they hold the output of arbitrary commands. */
  runs: string;
};

export type StepDeps = {
  session: Partial<SessionDeps>; out: Out; now: Date;
  /** Called with the session id right before the session starts. */
  onStart?: (session: string) => void;
};

type Step = {
  /** Main checkout of the Documentation Repo. */
  main: string;
  /** Only of a session without a task: it starts in this folder and is not linked. Without it the session starts in main. */
  cwd?: string;
  /** Without a task a name that no other session has. */
  slug: string;
  /** As in the session name, for example `implement p2`. */
  step: string;
  session: string;
  /** The session exists and is continued. */
  resume: boolean;
  /** First line of the report. */
  title: string;
  prompt: string;
  worktrees: string[];
  progress?: SessionRequest["progress"];
  /** What the answer holds besides result and reason; all of it is required. */
  answer?: Record<string, object>;
};

/** The schema of an answer with these fields besides result and reason. */
export const answerSchema = (fields: Record<string, object> = {}) => ({
  type: "object",
  additionalProperties: false,
  required: ["result", "reason", ...Object.keys(fields)],
  properties: { result: { type: "string", enum: RESULTS }, reason: { type: ["string", "null"] }, ...fields },
});

/**
 * The workspace of a checkout: where its Documentation Repo comes from, not its folder, so a
 * second checkout is the same one. undefined without an origin.
 */
export function workspaceOf(checkout: string): string | undefined {
  const url = git(checkout, "config", "--get", "remote.origin.url").stdout;
  // Another host: without a login in the address.
  return githubSlug(url)?.toLowerCase() ?? (url.replace(/^(\w+:\/\/)[^/@]*@/, "$1") || undefined);
}

/** What the calls of the ticket tool start, without gh: a session has no login of it, and Git asks it for one. */
function ticketPrograms(main: string) {
  const tracker = readFactoryConfig(main)?.factory.tracker;
  return tracker ? programsOf(tracker).filter((name) => name !== "gh") : [];
}

export function runStep(
  { main, cwd, slug, step, session, resume, title, prompt, worktrees, progress, answer }: Step,
  { slot = 0, sessionMinutes = 120, idleMinutes = 30, quotaWaitMinutes = 300, runs }: StepOptions,
  { session: sessionDeps, out, now, onStart }: StepDeps,
): Promise<SessionResult> {
  // Throws for a config that cannot be read, before anything has begun.
  const blockedPrograms = ticketPrograms(main);
  try {
    // A continued session has its line already.
    if (!resume && cwd === undefined) appendEntry(main, { at: localIso(now), session, kind: "task", slug, step });
  } catch (error) {
    out(`warning: cannot record the session link in .agentic-factory/sessions.jsonl: ${errorMessage(error)}\n`);
  }
  const log = sessionLog(runs, slug, session);
  out(`${title}\n  session ${session}${resume ? ", continued" : ""}\n  log ${log}\n`);
  onStart?.(session);
  return runSession({
    prompt, cwd: cwd ?? main, settings: join(main, SETTINGS_FILE), workspace: workspaceOf(main), blockedPrograms, worktrees, slot, progress, log, resume,
    limits: { sessionMinutes, idleMinutes, quotaWaitMinutes },
    model: "opus",
    name: `${slug}: ${step}`,
    sessionId: session,
    schema: answerSchema(answer),
  }, sessionDeps);
}

/** No skill call: the session already has the instructions of the skill it began with. */
export const continuePrompt = (paths: string[], goal: string) => [
  "This session was interrupted and now goes on, still as an unattended run and by the rules it began with.",
  "Subagents that were running are gone: they will not report any more, and their work may be half done.",
  "The plan or outline may have changed since then: read it again before you go on.",
  "",
  "First look at what is there: the task files with their check marks, and `git status`, `git diff` and `git log` in each worktree:",
  ...paths.map((path) => `- ${path}`),
  "",
  goal,
  "End with the answer in the requested format.",
].join("\n");

/** result and reason of an answer, or null when they do not fit. */
export function answerOf(value: unknown): StepAnswer | null {
  if (!isObject(value)) return null;
  const result = RESULTS.find((item) => item === value.result);
  if (!result || (value.reason !== null && typeof value.reason !== "string")) return null;
  return { result, reason: value.reason };
}

/**
 * What the session says about its step; `what` names the step where the answer has no reason.
 * `read` is for an answer with more fields, and gives null when it does not fit.
 */
export function stepResult(ended: SessionResult, what: string): StepResult;
export function stepResult<A extends StepAnswer>(ended: SessionResult, what: string, read: (value: unknown) => A | null): StepResult<A>;
export function stepResult(ended: SessionResult, what: string, read: (value: unknown) => StepAnswer | null = answerOf): StepResult {
  const { minutes, waitedMinutes, turns, denials, sessionId, log } = ended;
  const info = { minutes, waitedMinutes, turns, denials, sessionId, log };
  if (ended.outcome === "quota") return { ...info, outcome: "quota", reason: ended.reason, resetsAt: ended.resetsAt };
  if (ended.outcome === "timeout") return { ...info, outcome: "timeout", reason: ended.reason };
  if (ended.outcome !== "finished") {
    return { ...info, outcome: "session_failed", reason: ended.reason, ...(ended.cause && { cause: ended.cause }) };
  }
  const answer = read(ended.structured);
  if (!answer) return { ...info, outcome: "session_failed", reason: "claude gave no answer in the requested format" };
  if (answer.result === "blocked") return { ...info, outcome: "session_failed", reason: answer.reason || `blocked in ${what}` };
  if (answer.result === "failed") return { ...info, outcome: "check_failed", reason: answer.reason || `failed in ${what}` };
  return { ...info, outcome: "passed", answer };
}

/** A step that says passed, but whose result does not hold. */
export const checkFailed = ({ answer: _answer, ...info }: Extract<StepResult, { outcome: "passed" }>, reason: string): Extract<StepResult, { outcome: "check_failed" }> =>
  ({ ...info, outcome: "check_failed", reason });
