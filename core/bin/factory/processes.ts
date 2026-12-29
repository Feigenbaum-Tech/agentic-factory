// Ends every process of a session. Claude runs each command in a process group of its own,
// so a signal to Claude's group does not reach them: SIGTERM lets Claude clean up itself,
// and the rest is found by the session key in its environment (Linux, /proc). Processes
// with a cleared environment and Docker containers are not found.

import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";

import { SESSION_VARIABLE } from "../shared/session-variable.ts";
import { WORKSPACE_VARIABLE } from "./command.ts";
import type { Clock } from "./time-limit.ts";

const CLAUDE_GRACE_MS = 10_000;
const REST_GRACE_MS = 2_000;
const POLL_MS = 50;
const ROUNDS = 5;
/** The longest time endClaude() and endRest() take together. */
export const PROCESSES_END_MS = CLAUDE_GRACE_MS + ROUNDS * (REST_GRACE_MS + POLL_MS);

export const GROUP = process.platform !== "win32";
const hasProc = existsSync("/proc/self/stat");

const sleep = (clock: Clock, ms: number) => new Promise<void>((done) => { clock.after(ms, done); });

const gone = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null || child.pid === undefined;

function signalPid(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(pid, signal);
  } catch {
    // already gone
  }
}

/** When the process began, in ticks since this start of the computer; null when there is none with this pid. */
export function startOf(pid: number): string | null {
  try {
    if (!hasProc) {
      process.kill(pid, 0);
      return "unknown"; // for example on macOS: only the pid counts
    }
    // The name of the program can hold spaces and brackets; field 22 of all is the 20th behind it.
    const ticks = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19];
    return `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()} ${ticks}`;
  } catch {
    return null;
  }
}

/** The NUL-separated entries of /proc/<pid>/<file>. */
const procEntries = (pid: string, file: "environ" | "cmdline") => readFileSync(`/proc/${pid}/${file}`, "utf8").split("\0");

/** Pids of the processes that match; one that cannot be read does not. */
function matchingPids(matches: (pid: string) => boolean): number[] {
  let pids: string[];
  try {
    pids = readdirSync("/proc").filter((name) => /^\d+$/.test(name));
  } catch {
    return []; // no /proc, for example on macOS
  }
  return pids.filter((pid) => {
    try {
      return matches(pid);
    } catch {
      return false; // ended meanwhile, or another user's process
    }
  }).map(Number);
}

/** Pids whose environment holds the entry, for example "FACTORY_SESSION=<key>". */
export function findProcesses(entry: string): number[] {
  return matchingPids((pid) => procEntries(pid, "environ").includes(entry));
}

/**
 * Pids of running sessions whose --name starts with the prefix. The arguments tell Claude
 * from what it starts: its children inherit the environment only. With a workspace those that
 * name another one do not count; one that names none does.
 */
export function findSessions(namePrefix: string, workspace?: string): number[] {
  return matchingPids((pid) => {
    if (!procEntries(pid, "cmdline").some((arg, index, args) => arg === "--name" && !!args[index + 1]?.startsWith(namePrefix))) return false;
    const env = procEntries(pid, "environ");
    const named = env.find((entry) => entry.startsWith(`${WORKSPACE_VARIABLE}=`));
    return env.some((entry) => entry.startsWith(`${SESSION_VARIABLE}=`)) && (!workspace || !named || named === `${WORKSPACE_VARIABLE}=${workspace}`);
  });
}

/**
 * End a session this process has not started: Claude first, so that it can clean up, then the rest.
 * The entry with its random key belongs to this session alone; a pid that was given to another
 * process does not carry it. Returns the pids that survived.
 */
export async function endOrphan(entry: string, namePrefix: string, clock: Clock): Promise<number[]> {
  const claude = () => {
    const own = findProcesses(entry);
    return findSessions(namePrefix).filter((pid) => own.includes(pid));
  };
  let left = claude();
  for (const pid of left) signalPid(pid, "SIGTERM");
  const until = clock.now() + CLAUDE_GRACE_MS;
  while (left.length && clock.now() < until) {
    await sleep(clock, POLL_MS);
    left = claude();
  }
  return endRest(entry, clock);
}

/** End Claude and the rest at once, without waiting: for the exit event of the caller. */
export function killAll(child: ChildProcess | undefined, entry: string) {
  if (child && !gone(child)) signalPid(GROUP ? -child.pid! : child.pid!, "SIGKILL");
  for (let round = 0; round < ROUNDS; round += 1) {
    const rest = findProcesses(entry);
    if (!rest.length) return;
    for (const pid of rest) signalPid(pid, "SIGKILL");
  }
}

/** SIGTERM to Claude's process group, SIGKILL if it does not end. */
export async function endClaude(child: ChildProcess, clock: Clock, grace = CLAUDE_GRACE_MS) {
  if (gone(child)) return;
  const target = GROUP ? -child.pid! : child.pid!;
  signalPid(target, "SIGTERM");
  const until = clock.now() + grace;
  while (!gone(child) && clock.now() < until) await sleep(clock, POLL_MS);
  if (!gone(child)) signalPid(target, "SIGKILL");
}

/** End what still carries the entry; returns the pids that survived every round. */
export async function endRest(entry: string, clock: Clock, grace = REST_GRACE_MS): Promise<number[]> {
  for (let round = 0; round < ROUNDS; round += 1) {
    let rest = findProcesses(entry);
    if (!rest.length) return [];
    for (const pid of rest) signalPid(pid, "SIGTERM");
    const until = clock.now() + grace;
    while (rest.length && clock.now() < until) {
      await sleep(clock, POLL_MS);
      rest = findProcesses(entry);
    }
    for (const pid of rest) signalPid(pid, "SIGKILL");
    await sleep(clock, POLL_MS);
  }
  return findProcesses(entry);
}
