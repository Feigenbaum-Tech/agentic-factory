// Whether this factory and the skills installed in a Documentation Repo fit together.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { CONTRACT } from "../shared/contract.ts";
import type { Finding } from "../tracker/tracker.ts";
import { STATE_DIR } from "../workspace/config.ts";
import { readManagedRecord } from "../workspace/settings.ts";

/** The version of the toolkit this factory belongs to. */
const factoryVersion = () => (JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }).version;

/** The number in the project, read as text: nothing of the project runs in this process. */
function contractOf(folder: string): number | null {
  const path = join(folder, STATE_DIR, "bin", "shared", "contract.ts");
  const found = existsSync(path) ? /^export const CONTRACT = (\d+);$/m.exec(readFileSync(path, "utf8")) : null;
  return found && Number(found[1]);
}

export function contractFinding(folder: string): Finding {
  const version = factoryVersion();
  const skills = readManagedRecord(folder)?.toolkit_version;
  const theirs = contractOf(folder);
  const what = `factory ${version} (contract ${CONTRACT}), skills ${typeof skills === "string" ? skills : "of an unknown version"} (${theirs === null ? "no contract" : `contract ${theirs}`})`;
  if (theirs === CONTRACT) return { ok: true, what };
  return {
    ok: false, what: `${what} do not fit together`,
    fix: theirs !== null && theirs > CONTRACT ? "use a newer version of the factory" : `run the installer of agentic-toolkit ${version} in ${folder} and commit what it changes`,
  };
}
