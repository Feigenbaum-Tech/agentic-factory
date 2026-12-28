// One factory for each computer: lock.json names the process that runs. A process that dies
// leaves the file behind; its pid can belong to another one by then, so the start time counts too.

import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { TOOLKIT_VERSION } from "../../../lib/state/record.ts";
import type { Env } from "../factory/command.ts";
import { isObject } from "../shared/files.ts";
import { DaemonError } from "./errors.ts";
import { stateFolder } from "./home.ts";

type Holder = { pid: number; started: string; version: string };

const hasProc = existsSync("/proc/self/stat");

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

/** The process in the file if it still runs. A file that is cut off is from a power failure. */
function holderIn(path: string): Holder | null {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isObject(value) || typeof value.pid !== "number" || typeof value.started !== "string" || typeof value.version !== "string") return null;
    return startOf(value.pid) === value.started ? { pid: value.pid, started: value.started, version: value.version } : null;
  } catch {
    return null;
  }
}

const lockPath = (env: Env) => join(stateFolder(env), "lock.json");

/** The factory that runs on this computer, or null. */
export const runningFactory = (env: Env) => holderIn(lockPath(env));

/** Whether the work succeeded; false when it failed with this code. */
function unless(code: string, work: () => void) {
  try {
    work();
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== code) throw error;
    return false;
  }
}

/** Become the only factory of this computer; returns how to end that. Throws DaemonError with the pid of the one that runs. */
export function takeLock(env: Env): () => void {
  const path = lockPath(env);
  const own = `${path}.${process.pid}.tmp`;
  const old = `${path}.${process.pid}.old`;
  mkdirSync(stateFolder(env), { recursive: true });
  writeFileSync(own, `${JSON.stringify({ pid: process.pid, started: startOf(process.pid), version: TOOLKIT_VERSION })}\n`);
  try {
    // A link appears with its whole content, and only where nothing is yet.
    while (!unless("EEXIST", () => linkSync(own, path))) {
      const holder = holderIn(path);
      if (holder) throw new DaemonError(`the factory already runs on this computer (PID ${holder.pid})`);
      if (!unless("ENOENT", () => renameSync(path, old))) continue;
      // Another start can have been faster: then this is its lock, no longer the old one.
      if (holderIn(old)) unless("EEXIST", () => linkSync(old, path));
      rmSync(old, { force: true });
    }
  } finally {
    rmSync(own, { force: true });
  }
  return () => {
    if (holderIn(path)?.pid === process.pid) rmSync(path, { force: true });
  };
}
