// Whether this factory and the skills installed in a Documentation Repo fit together.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { TOOLKIT_VERSION } from "../../../lib/state/record.ts";
import { CONTRACT } from "../shared/contract.ts";
import type { Finding } from "../tracker/tracker.ts";
import { STATE_DIR } from "../workspace/config.ts";
import { readManagedRecord } from "../workspace/settings.ts";

/** The number in these scripts, read as text: nothing of them runs in this process. */
function contractOf(scripts: string): number | null {
  const path = join(scripts, "shared", "contract.ts");
  const found = existsSync(path) ? /^export const CONTRACT = (\d+);$/m.exec(readFileSync(path, "utf8")) : null;
  return found && Number(found[1]);
}

const skillsIn = (folder: string) => contractOf(join(folder, STATE_DIR, "bin"));

/** What keeps the version of the factory in this folder from working with the skills of these workspaces, or null. */
export function skillsProblem(version: string, folder: string, workspaces: string[]): { problem: string; fix?: string } | null {
  const needs = contractOf(join(folder, "core", "bin"));
  const unfit = workspaces.map((workspace) => ({ workspace, theirs: skillsIn(workspace) })).filter(({ theirs }) => theirs === null || theirs !== needs);
  if (!unfit.length) return null;
  const places = unfit.map(({ workspace, theirs }) => `${workspace} (${theirs === null ? "no contract" : `contract ${theirs}`}, needs ${needs})`);
  // Skills that are newer wait for a later version of the factory instead.
  const older = needs !== null && unfit.some(({ theirs }) => theirs === null || theirs < needs);
  return { problem: `it does not fit to the skills in ${places.join(" and in ")}`, ...(older && { fix: `run the installer of agentic-toolkit ${version} there` }) };
}

export function contractFinding(folder: string): Finding {
  const skills = readManagedRecord(folder)?.toolkit_version;
  const theirs = skillsIn(folder);
  const what = `factory ${TOOLKIT_VERSION} (contract ${CONTRACT}), skills ${typeof skills === "string" ? skills : "of an unknown version"} (${theirs === null ? "no contract" : `contract ${theirs}`})`;
  if (theirs === CONTRACT) return { ok: true, what };
  return {
    ok: false, what: `${what} do not fit together`,
    fix: theirs !== null && theirs > CONTRACT ? "use a newer version of the factory" : `run the installer of agentic-toolkit ${TOOLKIT_VERSION} in ${folder} and commit what it changes`,
  };
}
