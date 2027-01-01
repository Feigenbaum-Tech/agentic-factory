// After a change of its version the factory brings the skills and scripts of each workspace to the
// same version: the installer of this version writes them, and one commit takes them to origin.
// What a person has changed in these files is never overwritten; then nothing is written at all.

import { CLAUDE_SETTINGS_PATH, GIT_ATTRIBUTES_PATH, sharedEntries } from "../../../lib/shared-entries.ts";
import type { SharedEntries } from "../../../lib/shared-entries.ts";
import { TOOLKIT_VERSION } from "../../../lib/state/record.ts";
import type { Env } from "../factory/command.ts";
import { NoAnswerError } from "../factory/errors.ts";
import { takeOverDocs } from "../factory/prepare.ts";
import { ScriptError } from "../shared/errors.ts";
import { isObject } from "../shared/files.ts";
import { inQueue, openFiles, savePaths } from "../shared/git-queue.ts";
import type { Clone } from "../shared/git-queue.ts";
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

/** Every file the installer owns here or can change in an update, also those of the last commit: an update deletes the obsolete ones. */
function managedPaths(folder: string): string[] {
  const committed = readManagedRecord(folder, () => Buffer.from(git(folder, "show", `HEAD:${MANAGED_PATH}`).stdout));
  const owned = [readManagedRecord(folder), committed].flatMap((record) => (isObject(record?.files) ? Object.keys(record.files) : []));
  return [...new Set([...owned, MANAGED_PATH, ".gitignore"])];
}

/** What the installer would add to the two files of the team, and what keeps it from that. */
export function missingEntries(folder: string): SharedEntries {
  const known = readManagedRecord(folder)?.entries;
  return sharedEntries(folder, Array.isArray(known) ? known : [], { keepOpen: true });
}

const list = (items: string[]) => `${items.slice(0, NAMED).join(", ")}${items.length > NAMED ? ` and ${items.length - NAMED} more` : ""}`;

/** Why the installer has stopped, in its own words: an error on stderr, or the last lines of the report. */
const refusal = ({ status, stdout, stderr }: ProgramResult, folder: string): Pick<Finding, "what" | "fix"> => ({
  what: stderr.split("\n")[0] || stdout.split("\n").slice(-2).join(" ") || `exit ${status}`,
  fix: `see all of it with: ${updateCommand(folder)}`,
});

/**
 * What a person has to commit or undo first, or null: changes in files of the installer, which would get into
 * the commit, or an update that is written but not committed. When only the push is missing, no other change is in its way.
 */
async function uncommitted(folder: string, docs: Clone): Promise<Pick<Finding, "what" | "fix"> | null> {
  // The two files of the team only count when the update is written: before that their changes are a person's own.
  const open = await openFiles(docs, [...managedPaths(folder), ...(outdated(folder) ? [] : [CLAUDE_SETTINGS_PATH, GIT_ATTRIBUTES_PATH])]);
  if ("problem" in open) return { what: open.problem };
  if (!open.files.length || (!outdated(folder) && !open.files.includes(MANAGED_PATH))) return null;
  // `status` and not `diff`: an update also brings new files.
  return { what: `uncommitted changes in ${list(open.files)}`, fix: `see them with: git -C ${shellWord(folder)} status; commit or undo all of them` };
}

/** Let the installer write, if the skills are older. Returns the files to commit, none when only the push is missing, and the message. */
async function install(folder: string, docs: Clone, env: Env): Promise<{ files: string[]; message: string } | Pick<Finding, "what" | "fix">> {
  const message = `agentic-factory ${TOOLKIT_VERSION}: update skills and scripts`;
  const open = await uncommitted(folder, docs);
  if (open) return open;
  if (!outdated(folder)) return { files: [], message };
  // Without open changes in them, so what they have afterwards is from the installer.
  const { added } = missingEntries(folder);
  const done = await runProgram(process.execPath, updateArguments(folder), { env, timeout: INSTALLER_TIMEOUT_MS, name: "the installer" });
  if (done.status !== 0) return refusal(done, folder);
  const changed = await openFiles(docs, [...managedPaths(folder), ...added.keys()]);
  if ("problem" in changed) return { what: changed.problem };
  const news = [...added].filter(([path]) => changed.files.includes(path)).map(([path, ids]) => `New in ${path}: ${ids.join(", ")}`);
  return { files: changed.files, message: [message, ...(news.length ? ["", ...news] : [])].join("\n") };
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
    if (!("files" in written)) return failed(written);
    const problem = await savePaths(docs, written.files, written.message);
    // Without the commit the next attempt cannot tell these files from changes of a person.
    if (problem) return failed({ what: problem, fix: (await uncommitted(folder, docs))?.fix ?? "the factory tries again every minute" });
    out(`factory: ${folder}: skills and scripts are now ${TOOLKIT_VERSION}\n`);
    return null;
  } catch (error) {
    if (!(error instanceof ScriptError)) throw error;
    return { ...failed({ what: error.message }), ...(error instanceof NoAnswerError && { passing: true }) };
  }
}
