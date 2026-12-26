import { spawn, spawnSync } from "node:child_process";

import { ScriptError } from "./errors.ts";

export type GitResult = { status: number | null; stdout: string; stderr: string };
export type Worktree = { path: string; branch: string | null };

export function git(cwd: string, ...args: string[]): GitResult {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (result.error) throw new ScriptError(`cannot run git: ${result.error.message}`);
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

const GROUP = process.platform !== "win32";
const KILL_GRACE_MS = 5_000;

/**
 * As git(), without blocking the process, for commits and everything that asks a server.
 * No hook runs: a session without a person could have changed one, and here it would run
 * with that person's login. The token stands only in the environment of this one call, where
 * gh hands it to Git; no other login is tried then. After `timeout` ms Git is ended and
 * status is null.
 */
export function gitAsync(cwd: string, args: string[], { token, timeout = 120_000 }: { token?: string; timeout?: number } = {}): Promise<GitResult> {
  const login = token ? ["-c", "credential.helper=", "-c", "credential.https://github.com.helper=!gh auth git-credential"] : [];
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", ...(token && { GH_TOKEN: token, GIT_ASKPASS: "" }) };
  return new Promise((done, fail) => {
    // A group of its own: Git starts helpers that would hold the pipes open after its end.
    const child = spawn("git", ["-C", cwd, "-c", "core.hooksPath=/dev/null", ...login, ...args], {
      env, detached: GROUP, stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => { stdout += text; });
    child.stderr.setEncoding("utf8").on("data", (text: string) => { stderr += text; });
    const end = (signal: NodeJS.Signals) => {
      try {
        process.kill(GROUP ? -child.pid! : child.pid!, signal);
      } catch {
        // already gone
      }
    };
    let expired = false;
    const timers = [setTimeout(() => {
      expired = true;
      end("SIGTERM"); // Git removes its lock files
      timers.push(setTimeout(() => end("SIGKILL"), KILL_GRACE_MS));
    }, timeout)];
    const stop = () => timers.forEach((timer) => clearTimeout(timer));
    child.once("error", (error) => {
      stop();
      fail(new ScriptError(`cannot run git: ${error.message}`));
    });
    child.once("close", (status) => {
      stop();
      if (expired) done({ status: null, stdout: stdout.trim(), stderr: `git ${args[0]} ended after ${timeout / 1000} seconds without a result` });
      else done({ status, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

/** Linked and main worktrees of a repository: [{ path, branch }] from `git worktree list --porcelain`. */
export function worktreeList(mainPath: string): Worktree[] {
  const result = git(mainPath, "worktree", "list", "--porcelain");
  if (result.status !== 0) return [];
  return result.stdout.split("\n\n").map((block) => {
    const lines = block.split("\n");
    return {
      path: lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length) ?? null,
      branch: lines.find((line) => line.startsWith("branch refs/heads/"))?.slice("branch refs/heads/".length) ?? null,
    };
  }).filter((entry): entry is Worktree => Boolean(entry.path));
}
