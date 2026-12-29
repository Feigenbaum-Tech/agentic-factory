import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ScriptError } from "./errors.ts";

export type ProgramResult = { status: number | null; stdout: string; stderr: string };

const GROUP = process.platform !== "win32";
const KILL_GRACE_MS = 5_000;
/** The timeout of runProgram() without another one. */
export const DEFAULT_TIMEOUT_MS = 120_000;

/** Some programs open /dev/stdin by its path, which fails for the socket that spawn makes of a pipe. */
function openInput(text: string): number {
  const folder = mkdtempSync(join(tmpdir(), "agentic-input-"));
  try {
    const file = join(folder, "input");
    writeFileSync(file, text, { mode: 0o600 });
    return openSync(file, "r");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Run a program to its end without blocking the process. After `timeout` ms it is ended and
 * status is null; `name` stands for it in that message. With `output`, an open file, stdout
 * goes there and the result has none of it; `input` is what it reads from stdin. Rejects with
 * ScriptError when it cannot start.
 */
export function runProgram(
  program: string, args: string[],
  { env, cwd, timeout = DEFAULT_TIMEOUT_MS, name = program, output, input }:
    { env: NodeJS.ProcessEnv; cwd?: string; timeout?: number; name?: string; output?: number; input?: string },
): Promise<ProgramResult> {
  return new Promise((done, fail) => {
    const cannotStart = (error: unknown) => fail(new ScriptError(`cannot run ${program}: ${error instanceof Error ? error.message : String(error)}`));
    let child;
    let file: number | undefined;
    try {
      // Windows may not delete an open file: there the input goes through a pipe.
      if (input !== undefined && GROUP) file = openInput(input);
      // A group of its own: Git starts helpers that would hold the pipes open after its end.
      child = spawn(program, args, { cwd, env, detached: GROUP, stdio: [input === undefined ? "ignore" : file ?? "pipe", output ?? "pipe", "pipe"] });
    } catch (error) {
      cannotStart(error); // Bun reports a missing program or folder partly by throwing
      return;
    } finally {
      if (file !== undefined) closeSync(file);
    }
    const { pid } = child;
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (text: string) => { stdout += text; });
    child.stderr?.setEncoding("utf8").on("data", (text: string) => { stderr += text; });
    // A program that ends without reading its input is judged by its exit code.
    child.stdin?.on("error", () => {}).end(input);
    const end = (signal: NodeJS.Signals) => {
      try {
        process.kill(GROUP ? -pid! : pid!, signal);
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
      cannotStart(error);
    });
    child.once("close", (status) => {
      stop();
      if (expired) done({ status: null, stdout: stdout.trim(), stderr: `${name} ended after ${timeout / 1000} seconds without a result` });
      else done({ status, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}
