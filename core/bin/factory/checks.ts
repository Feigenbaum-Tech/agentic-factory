// The checks of the pull requests: what the answer of GitHub means for one commit, and the
// wait until every pull request is green or red. The clock is passed in. Nothing here asks
// GitHub itself, and nothing decides what follows: next-action.ts does.

import { isObject } from "../shared/files.ts";
import type { Clock } from "./time-limit.ts";

export const POLL_MS = 30_000;
const MINUTE = 60_000;
/** Without a single check the pull request has no CI, or a conflict keeps it from starting. */
const FIRST_CHECK_MINUTES = 10;
const OPEN_CHECK_MINUTES = 60;

export type Check = {
  /** "workflow / job", or the name of a check or status without a workflow. */
  name: string;
  state: "green" | "red" | "open" | "skipped";
  cancelled: boolean;
  /** The result in the word of GitHub, for example FAILURE; empty while the check is open. */
  said: string;
  /** Id of the GitHub Actions run; null for the checks of others, which cannot be restarted here. */
  run: string | null;
  /** Milliseconds; an open check is newer than every other one. */
  started: number;
  /** As started; an open check has not ended. */
  ended: number;
  /** Tells this attempt of the check from a later one. */
  id: string;
};

/** The answer of GitHub about one pull request. */
export type PullView = { state: string; head: string; conflict: boolean; checks: Check[] };

/** How the wait for a pull request ended, valid for this commit only. */
export type Waited = { head: string } & (
  | { checks: "green" }
  | { checks: "red"; failed: Check[] }
  | { checks: "conflict"; files: string[] }
);

const text = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * A check run of the statusCheckRollup, or a commit status. A result that is not known to be
 * good is red: GitHub knows FAILURE, CANCELLED, TIMED_OUT, ACTION_REQUIRED, STARTUP_FAILURE
 * and STALE for a check run, FAILURE and ERROR for a status.
 */
function checkOf(entry: unknown): Check | null {
  if (!isObject(entry)) return null;
  const status = entry.__typename === "StatusContext";
  const name = status ? text(entry.context) : [entry.workflowName, entry.name].map(text).filter(Boolean).join(" / ");
  const said = text(status ? entry.state : entry.conclusion);
  const open = status ? said === "PENDING" || said === "EXPECTED" : entry.status !== "COMPLETED";
  if (!name || (!open && !said)) return null;
  const url = text(status ? entry.targetUrl : entry.detailsUrl);
  return {
    name,
    state: open ? "open" : said === "SUCCESS" ? "green" : said === "SKIPPED" || said === "NEUTRAL" ? "skipped" : "red",
    cancelled: !open && said === "CANCELLED",
    said: open ? "" : said,
    run: status ? null : /^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/(\d+)/.exec(url)?.[1] ?? null,
    started: open ? Infinity : Date.parse(text(entry.startedAt)) || 0,
    ended: open ? Infinity : Date.parse(text(entry.completedAt)) || Infinity,
    id: [url, text(entry.startedAt), text(entry.completedAt)].join(" "),
  };
}

/** The field statusCheckRollup of `gh pr view`, or null when it has another form. */
export function checksOf(rollup: unknown): Check[] | null {
  if (rollup === null) return []; // no check yet
  if (!Array.isArray(rollup)) return null;
  const checks = rollup.map(checkOf);
  return checks.every((check) => check !== null) ? checks : null;
}

/**
 * The checks that count. `old` holds the ids of the failed attempts that were restarted: such
 * a check is open until its new attempt is there. Of two attempts of one check the newer one
 * counts; it starts after the older one has ended, unlike a second job of the same name. The
 * checks of other services count each: nothing shows which belong together. The same job in two runs counts twice, unless one was cancelled in favour of the
 * other, as `concurrency` does when the push and the pull request start the same workflow.
 */
export function currentChecks(checks: Check[], old: ReadonlySet<string>): Check[] {
  const same = (a: Check, b: Check) => a !== b && a.name === b.name && a.run !== null && b.run !== null;
  const again = (newer: Check, older: Check) => same(newer, older) && newer.run === older.run && newer.started >= older.ended;
  const known = checks
    .filter((check) => !old.has(check.id) || !checks.some((other) => again(other, check) && !old.has(other.id)))
    .map((check): Check => (old.has(check.id) ? { ...check, state: "open", cancelled: false, started: Infinity, ended: Infinity } : check));
  return known.filter((check) => !known.some((other) =>
    again(other, check) || (check.cancelled && same(other, check) && other.started > check.started)));
}

type Seen = "other-commit" | "none" | "skipped" | "open" | "green" | "red";

/** What the checks say together. Skipped ones alone prove nothing. */
function verdict(checks: Check[]): Seen {
  const has = (state: Check["state"]) => checks.some((check) => check.state === state);
  if (!checks.length) return "none";
  return has("open") ? "open" : has("red") ? "red" : has("green") ? "green" : "skipped";
}

export type WaitTarget = {
  name: string;
  number: number;
  /** The pushed commit; checks of another one do not count. */
  head: string;
  old: ReadonlySet<string>;
  read(): Promise<PullView | { problem: string }>;
  conflictFiles(): Promise<string[]>;
};

/** Why the wait for one pull request ends without a result, or null while it goes on. */
function overdue({ name, number, head }: WaitTarget, minutes: number, seen: Seen, open: string[], problem: string | null) {
  // Green once: the next answer decides, unless none comes any more.
  if (seen === "green" && !problem) return null;
  const limit = seen === "open" || seen === "green" ? OPEN_CHECK_MINUTES : FIRST_CHECK_MINUTES;
  if (minutes < limit) return null;
  const after = `after ${limit} minutes${problem ? `; the last question failed: ${problem}` : ""}`;
  const commit = head.slice(0, 7);
  if (seen === "open") return `checks of ${name} are still open (${open.join(", ")}) ${after}`;
  if (seen === "other-commit") return `pull request #${number} of ${name} does not show the pushed commit ${commit} ${after}`;
  if (seen === "skipped") return `every check of ${name} was skipped for commit ${commit}, none has run ${after}`;
  if (seen === "green") return `the checks of ${name} were green only once ${after}`;
  return `no check has started for commit ${commit} of ${name} ${after}`;
}

/** The value, or null as soon as `stop` is aborted. */
export function orStopped<T>(work: Promise<T>, stop: AbortSignal): Promise<T | null> {
  return new Promise((done, fail) => {
    const stopped = () => done(null);
    if (stop.aborted) stopped();
    stop.addEventListener("abort", stopped, { once: true });
    work.then(done, fail).finally(() => stop.removeEventListener("abort", stopped));
  });
}

/** Wait until the next question to GitHub, or until `stop`. */
export async function pause(clock: Clock, stop: AbortSignal) {
  let cancel = () => {};
  await orStopped(new Promise<void>((done) => { cancel = clock.after(POLL_MS, done); }), stop);
  cancel();
}

/**
 * Ask every 30 seconds, one call for each pull request, until all are green or red. Ends early
 * with a conflict, a pull request that is no longer open, a limit that is reached (problem) or
 * `stop`; what is known by then is in `waited`.
 */
export async function waitForChecks(
  targets: WaitTarget[], { clock, stop, tell }: { clock: Clock; stop: AbortSignal; tell: (line: string) => void },
): Promise<{ waited: Record<string, Waited>; problem: string | null }> {
  const from = clock.now();
  const waited: Record<string, Waited> = {};
  let left = targets.map((target) => ({ target, seen: "none" as Seen, open: [] as string[], problem: null as string | null }));
  while (left.length) {
    const views = await orStopped(Promise.all(left.map(({ target }) => target.read())), stop);
    if (!views) break;
    const minutes = (clock.now() - from) / MINUTE;
    let over = false;
    for (const [index, view] of views.entries()) {
      const item = left[index];
      const { target } = item;
      const { name, head } = target;
      item.problem = "problem" in view ? view.problem : null;
      if ("problem" in view) continue;
      if (view.state !== "OPEN") {
        over = true; // someone merged or closed it: the facts are read again
        continue;
      }
      const before = item.seen;
      const checks = view.head === head ? currentChecks(view.checks, target.old) : [];
      item.seen = view.head === head ? verdict(checks) : "other-commit";
      item.open = checks.filter((check) => check.state === "open").map((check) => check.name);
      if (view.head === head && view.conflict) {
        waited[name] = { head, checks: "conflict", files: await orStopped(target.conflictFiles(), stop) ?? [] };
        over = true;
      } else if (item.seen === "red") {
        waited[name] = { head, checks: "red", failed: checks.filter((check) => check.state === "red") };
        tell(`${name}: checks failed`);
      } else if (item.seen === "green" && before === "green") {
        waited[name] = { head, checks: "green" };
        tell(`${name}: checks are green`);
      } else if (item.seen === "open" && before !== "open") tell(`${name}: waiting for ${item.open.join(", ")}`);
    }
    if (over) break;
    left = left.filter(({ target }) => !waited[target.name]);
    const problems = left.map((item) => overdue(item.target, minutes, item.seen, item.open, item.problem)).filter((problem) => problem !== null);
    if (problems.length) return { waited, problem: problems.join("; ") };
    if (!left.length) break;
    await pause(clock, stop);
  }
  return { waited, problem: null };
}
