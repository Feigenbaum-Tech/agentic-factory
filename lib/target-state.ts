// Classify a setup target before any question (PRD R2): missing, empty folder,
// non-empty folder without repository, inside a repository, or an existing
// installation (a repository with managed state, or a Workspace Root whose
// repos/*/ holds a Primary Repository with a shared workspace.json).
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";

import { gitRootOf, hasNoCommit, isRepositoryRoot } from "./git.ts";
import { RECORD_PATH, STATE_DIR } from "./state/paths.ts";
import { expandHome, resolveLoose } from "./profiles.ts";
import { ROLE_DIRS } from "../core/bin/workspace.ts";
import { WORKSPACE_CONFIG_PATH, defaultRoot } from "./workspace-config.ts";

/** The folder up to 2.x. Setup would put a second installation beside it. */
const OLD_RECORD = [".agentic-toolkit", "managed.json"];

export class TargetError extends Error {}

/**
 * A classified setup target.
 * root: the repository root (repo, installation with one candidate);
 * isNew: the repository has no commit and no toolkit files, as stage 1 leaves it;
 * workspaceRoot: the parent of repos/ for a repository there, or the target for a Workspace Root;
 * candidates: Primary Repository candidates of a Workspace Root installation;
 * repositories: repository roots already in <folder>/repos/ (partial stage 1).
 */
export type TargetState =
  | { kind: "missing" | "empty"; target: string }
  | { kind: "folder"; target: string; repositories: string[] }
  | { kind: "repo"; target: string; root: string; workspaceRoot: string | null; isNew: boolean }
  | { kind: "installation"; target: string; root: string; workspaceRoot: string | null; candidates?: undefined }
  | { kind: "installation"; target: string; root?: string; workspaceRoot: string; candidates: string[] };

/** Subdirectories of <folder>/repos/ that are repository roots, sorted by name. */
export function repositoriesIn(folder: string): string[] {
  const repos = join(folder, ROLE_DIRS.own);
  let names: string[];
  try {
    names = readdirSync(repos, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
  return names.sort().map((name) => join(repos, name)).filter((path) => isRepositoryRoot(path));
}

/** Primary Repository candidates below a Workspace Root: repos/<x>/ with a shared workspace.json. */
export function primaryCandidates(workspaceRoot: string): string[] {
  return repositoriesIn(workspaceRoot).filter((path) => existsSync(join(path, ...WORKSPACE_CONFIG_PATH.split("/"))));
}

/** True for a repository without a commit and without toolkit files: setup goes on as for a new target. */
export function isNewRepository(root: string): boolean {
  return !existsSync(join(root, STATE_DIR)) && hasNoCommit(root);
}

/** Stop at a repository that still has the folder of 2.x. */
export function refuseOldFolder(root: string): void {
  if (existsSync(join(root, ...OLD_RECORD))) {
    throw new TargetError(`${root} still uses .agentic-toolkit/. Move it first, see "Moving from 2.x" in the README of agentic-factory`);
  }
}

/** Classify a target path. */
export function detectTarget(path: string): TargetState {
  const resolved = resolveLoose(expandHome(path));
  let stat;
  try {
    stat = statSync(resolved);
  } catch {
    return { kind: "missing", target: resolved };
  }
  if (!stat.isDirectory()) throw new TargetError(`target exists but is not a directory: ${resolved}`);
  const target = realpathSync(resolved);
  const root = gitRootOf(target);
  if (root) {
    refuseOldFolder(root);
    const workspaceRoot = defaultRoot(root, "own");
    if (existsSync(join(root, ...RECORD_PATH.split("/")))) return { kind: "installation", target, root, workspaceRoot };
    return { kind: "repo", target, root, workspaceRoot, isNew: isNewRepository(root) };
  }
  if (!readdirSync(target).length) return { kind: "empty", target };
  const candidates = primaryCandidates(target);
  if (candidates.length) {
    return { kind: "installation", target, workspaceRoot: target, candidates, ...(candidates.length === 1 && { root: candidates[0] }) };
  }
  return { kind: "folder", target, repositories: repositoriesIn(target) };
}

/** One line describing the detected state, printed before the first question. */
export function describeTarget(state: TargetState): string {
  switch (state.kind) {
    case "missing":
      return `Target: ${state.target} (does not exist yet; it is created after your approval)`;
    case "empty":
      return `Target: ${state.target} (empty folder)`;
    case "folder":
      return `Target: ${state.target} (a folder without a Git repository; its existing files change only with your approval)`;
    case "repo":
      return `Target: ${state.target} (inside the Git repository ${state.root})`;
    default:
      return state.root
        ? `Target: ${state.target} (toolkit already installed in ${state.root})`
        : `Target: ${state.target} (a team workspace folder with ${(state.candidates ?? []).length} repositories to choose from)`;
  }
}
