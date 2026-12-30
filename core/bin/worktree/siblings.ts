import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { ScriptError } from "../shared/errors.ts";
import { loadContext } from "../workspace/context.ts";
import type { WorkspaceContext } from "../workspace/context.ts";
import { WorktreeError } from "./errors.ts";

export type TaskModule = typeof import("../task.ts");

/** Workspace context (repositories, this checkout's entry), or null for other locations. */
export function workspaceContext(root: string, local: Record<string, unknown>): WorkspaceContext | null {
  if (local.worktree_location !== "workspace") return null;
  return workspaceCall(() => loadContext(root, local));
}

/** The sibling task script, which writes the task binding. */
export async function loadTaskModule(): Promise<TaskModule> {
  const url = new URL("../task.ts", import.meta.url);
  if (!existsSync(fileURLToPath(url))) {
    throw new WorktreeError("binding a code worktree requires .agentic-factory/bin/task.ts; rerun agentic-factory setup");
  }
  return import(url.href);
}

/** Run a task script function, mapping its errors to WorktreeError. */
export function taskCall<T>(module: TaskModule, action: () => T): T {
  try {
    return action();
  } catch (error) {
    if (error instanceof ScriptError) throw new WorktreeError(error.message);
    throw error;
  }
}

/** Run a workspace function, mapping its errors to WorktreeError. */
export function workspaceCall<T>(action: () => T): T {
  try {
    return action();
  } catch (error) {
    if (error instanceof ScriptError) throw new WorktreeError(error.message);
    throw error;
  }
}
