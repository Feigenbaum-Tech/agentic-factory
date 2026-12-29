// After a change of its version the factory brings the skills and scripts of each workspace to the
// same version: the installer of this version writes them, and one commit takes them to origin.
// What a person has changed in these files is never overwritten; then nothing is written at all.

import { TOOLKIT_VERSION } from "../../../lib/state/record.ts";
import type { Env } from "../factory/command.ts";
import { NoAnswerError } from "../factory/errors.ts";
import { inQueue, openFiles, savePaths } from "../factory/git-queue.ts";
import type { Clone } from "../factory/git-queue.ts";
import { takeOverDocs } from "../factory/prepare.ts";
import { ScriptError } from "../shared/errors.ts";
import { isObject } from "../shared/files.ts";
import { git } from "../shared/git.ts";
import type { Out } from "../shared/output.ts";
import { runProgram } from "../shared/program.ts";
import type { ProgramResult } from "../shared/program.ts";
import { shellWord } from "../task/check-run.ts";
import type { Finding } from "../tracker/tracker.ts";
import type { WorkspaceRepository } from "../workspace/context.ts";
import { MANAGED_PATH, readManagedRecord } from "../workspace/settings.ts";
import { outdated, updateArguments, updateCommand } from "./contract.ts";
import { isInstalled, readVersions } from "./versions.ts";

const INSTALLER_TIMEOUT_MS = 60_000;
/** So many files are named in a finding. */
const NAMED = 3;

/** Only the active version of the installation changes a workspace: one on trial can still go back, and a clone is somebody's work. */
export const mayUpdate = (env: Env): boolean => isInstalled(env) && readVersions(env)?.active === TOOLKIT_VERSION;

/** Whether an update is not on origin yet: its commit is not pushed, or not even made. */
export const unsaved = ({ path, branch }: Pick<WorkspaceRepository, "path" | "branch">): boolean =>
  [["status", "--porcelain"], ["log", "--format=%h", `refs/remotes/origin/${branch}..HEAD`]].some((command) => git(path, ...command, "--", MANAGED_PATH).stdout !== "");

/** Every file the installer owns here or can change in an update. */
function managedPaths(folder: string): string[] {
  const files = readManagedRecord(folder)?.files;
  return [...(isObject(files) ? Object.keys(files) : []), MANAGED_PATH, ".gitignore"];
}

const list = (items: string[]) => `${items.slice(0, NAMED).join(", ")}${items.length > NAMED ? ` and ${items.length - NAMED} more` : ""}`;

/** What the installer says about its stop: the files that need an approval stand between the diffs, everything else is the first line of the error. */
function refusal({ status, stdout, stderr }: ProgramResult, folder: string): Pick<Finding, "what" | "fix"> {
  const foreign = [...stdout.matchAll(/^approval or resolution required: existing unowned file requires approval: (.+)$/gm)].map(([, path]) => path);
  if (foreign.length) return { what: `in the place of new files there already is ${list(foreign)}`, fix: "move or delete that and commit it" };
  const said = /^approval or resolution required: .+$/m.exec(stdout)?.[0] ?? (stderr.split("\n")[0].replace(/^agentic-toolkit: /, "").slice(0, 300) || `exit ${status}`);
  const changed = /^(?:local changes conflict with the proposed update|managed file is missing.*|modified obsolete file requires manual resolution): (.+)$/.exec(said)?.[1];
  return {
    what: said,
    fix: changed ? `see the change with: git -C ${shellWord(folder)} log -p -- ${shellWord(changed)}; undo it and commit that` : `see all of it with: ${updateCommand(folder)}`,
  };
}

/**
 * Let the installer write, if the skills are older and none of its files has open changes: those
 * would get into the commit. Returns the files to commit, none when only the push is missing.
 */
async function install(folder: string, docs: Clone, env: Env): Promise<string[] | Pick<Finding, "what" | "fix">> {
  const older = outdated(folder);
  const before = older ? managedPaths(folder) : [MANAGED_PATH];
  const open = await openFiles(docs, before);
  if ("problem" in open) return { what: open.problem };
  if (open.files.length) return { what: `uncommitted changes in ${list(open.files)}`, fix: `see them with: git -C ${shellWord(folder)} diff HEAD; commit or undo them` };
  if (!older) return [];
  const done = await runProgram(process.execPath, updateArguments(folder), { env, timeout: INSTALLER_TIMEOUT_MS, name: "the installer" });
  if (done.status !== 0) return refusal(done, folder);
  const changed = await openFiles(docs, [...new Set([...before, ...managedPaths(folder)])]);
  return "problem" in changed ? { what: changed.problem } : changed.files;
}

/** Bring skills and scripts of this workspace to this version, commit and push them. Returns what a person has to do, or null. */
export async function updateSkills(folder: string, env: Env, out: Out): Promise<Finding | null> {
  const failed = ({ what, fix }: Pick<Finding, "what" | "fix">): Finding => ({ ok: false, what: `the update of the skills to ${TOOLKIT_VERSION} waits: ${what}`, ...(fix && { fix }) });
  try {
    const { docs } = await takeOverDocs(folder);
    // Another computer can have done it, or the last attempt could not push.
    if (!outdated(folder) && !unsaved(docs)) return null;
    // As one piece: a merge of the pass that closes tickets must not come between the check and the writes.
    const written = await inQueue(docs.path, () => install(folder, docs, env));
    if (!Array.isArray(written)) return failed(written);
    const problem = await savePaths(docs, written, `agentic-toolkit ${TOOLKIT_VERSION}: update skills and scripts`);
    if (problem) return failed({ what: problem, fix: "the factory tries again every minute" });
    out(`factory: ${folder}: skills and scripts are now ${TOOLKIT_VERSION}\n`);
    return null;
  } catch (error) {
    if (!(error instanceof ScriptError)) throw error;
    return { ...failed({ what: error.message }), ...(error instanceof NoAnswerError && { passing: true }) };
  }
}
