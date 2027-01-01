// Whether this factory and the skills installed in a Documentation Repo fit together.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { TOOLKIT_ROOT } from "../../../lib/profiles.ts";
import { TOOLKIT_VERSION } from "../../../lib/state/record.ts";
import type { Env } from "../factory/command.ts";
import { CONTRACT } from "../shared/contract.ts";
import { STATE_DIR } from "../shared/state-dir.ts";
import { compareVersions } from "../task/check-git.ts";
import { shellWord } from "../task/check-run.ts";
import type { Finding } from "../tracker/tracker.ts";
import { readManagedRecord } from "../workspace/settings.ts";
import { registeredFolders } from "./registry.ts";
import { isInstalled } from "./versions.ts";

/** The number in these scripts, read as text: nothing of them runs in this process. */
function contractOf(scripts: string): number | null {
  const path = join(scripts, "shared", "contract.ts");
  const found = existsSync(path) ? /^export const CONTRACT = (\d+);$/m.exec(readFileSync(path, "utf8")) : null;
  return found && Number(found[1]);
}

const skillsIn = (folder: string) => contractOf(join(folder, STATE_DIR, "bin"));
const factoryIn = (folder: string) => contractOf(join(folder, "core", "bin"));

/** Whether the version of the factory in this folder can work with the skills of this workspace as they are. */
export const fits = (folder: string, workspace: string): boolean => skillsIn(workspace) === factoryIn(folder);

/** What keeps the factory from changing to the version in this folder, or null. Older skills do not: that version updates them itself. */
export function skillsProblem(folder: string, workspaces: string[]): string | null {
  const needs = factoryIn(folder) ?? 0;
  const newer = workspaces.map((workspace) => ({ workspace, theirs: skillsIn(workspace) ?? 0 })).filter(({ theirs }) => theirs > needs);
  if (!newer.length) return null;
  return `it is too old for the skills in ${newer.map(({ workspace, theirs }) => `${workspace} (contract ${theirs}, needs ${needs})`).join(" and in ")}`;
}

/** The installer of this version for a workspace, without questions. */
export const updateArguments = (folder: string) =>
  [join(TOOLKIT_ROOT, "bin", "agentic-factory.ts"), "setup", folder, "--non-interactive", "--authorize", "--approve-managed", "--no-sync"];
/** The same as a command for a person. */
export const updateCommand = (folder: string) => ["bun", ...updateArguments(folder).map(shellWord)].join(" ");

/** The same with what is left to do after it. */
export const updateByHand = (folder: string) => `run: ${updateCommand(folder)}; then commit and push what it changes`;

const versionIn = (folder: string) => readManagedRecord(folder)?.toolkit_version;

/** Whether the skills are of an older version than this factory. */
export function outdated(folder: string): boolean {
  const skills = versionIn(folder);
  return typeof skills === "string" && compareVersions(skills, TOOLKIT_VERSION) === -1;
}

/** Older skills do not count as fitting, also with the same contract: an update would change them during a run. */
export function contractFinding(folder: string, env: Env): Finding {
  const skills = versionIn(folder);
  const theirs = skillsIn(folder);
  const byHand = updateByHand(folder);
  if (outdated(folder)) {
    return {
      ok: false, what: `skills ${String(skills)} are older than factory ${TOOLKIT_VERSION}`,
      fix: isInstalled(env) && registeredFolders(env).includes(folder) ? "the factory updates them itself while it runs and no task works there" : byHand,
    };
  }
  const what = `factory ${TOOLKIT_VERSION} (contract ${CONTRACT}), skills ${typeof skills === "string" ? skills : "of an unknown version"} (${theirs === null ? "no contract" : `contract ${theirs}`})`;
  if (theirs === CONTRACT) return { ok: true, what };
  return {
    ok: false, what: `${what} do not fit together`,
    fix: theirs !== null && theirs > CONTRACT ? "use a newer version of the factory, or revert the commit that has updated the skills" : byHand,
  };
}
