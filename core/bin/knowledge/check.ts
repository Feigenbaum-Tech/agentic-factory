// What has to be right before knowledge reaches the default branch without a look of a person.
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { ScriptError } from "../shared/errors.ts";
import { isObject } from "../shared/files.ts";
import { gitAsync } from "../shared/git.ts";
import { messageOf } from "../shared/git-queue.ts";
import { runProgram } from "../shared/program.ts";
import { deadLinks } from "./links.ts";
import { KNOWLEDGE_DIR, NO_PAGES } from "./pages.ts";
import { secretsIn } from "./secrets.ts";
import { missingTools } from "./tools.ts";

export type Problem = { rule: "paths" | "limits" | "format" | "links" | "secrets" | "tools"; file: string | null; text: string };

export const problemLine = ({ rule, file, text }: Problem) => `${rule}: ${file === null ? "" : `${file}: `}${text}`;

const LOG = "log.md";
/** Where the hosts have their skills. */
const VALIDATORS = [".claude", ".github", ".agents"].map((folder) => `${folder}/skills/okf-generate/scripts/validate.py`);

const statOf = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** What is wrong with the place or the kind of this file, or null. */
function pathProblem(root: string, file: string, known: Set<string>): string | null {
  const parts = file.split("/");
  if (parts.includes("..") || (file !== LOG && !(parts[0] === KNOWLEDGE_DIR && parts.length > 1))) return `only ${KNOWLEDGE_DIR}/ and ${LOG} can be changed`;
  for (let length = 1; length <= parts.length; length += 1) {
    if (statOf(join(root, ...parts.slice(0, length)))?.isSymbolicLink()) return "is or lies behind a symbolic link";
  }
  const stat = statOf(join(root, file));
  if (stat?.isDirectory()) return "is a folder; name its files";
  if (stat ? !stat.isFile() : !known.has(file)) return "is no file";
  return null;
}

/** The errors of validate.py in these files; it always reads the whole of knowledge/. */
async function formatProblems(root: string, files: string[]): Promise<Problem[]> {
  const pages = files.filter((file) => file.startsWith(`${KNOWLEDGE_DIR}/`) && file.endsWith(".md"));
  if (!pages.length) return [];
  const script = VALIDATORS.find((path) => existsSync(join(root, path)));
  if (!script) return [{ rule: "tools", file: null, text: "the skill okf-generate with its validate.py is not installed; run agentic-factory setup" }];
  const done = await runProgram("python3", [join(root, script), join(root, KNOWLEDGE_DIR), "--json"], { env: process.env, cwd: root });
  let report: unknown;
  try {
    report = JSON.parse(done.stdout);
  } catch {
    // A file that is no UTF-8 stops the script; its last line says why.
    return [{ rule: "format", file: null, text: `validate.py gives no result: ${done.stderr.split("\n").at(-1) || `exit ${done.status}`}` }];
  }
  const findings = isObject(report) && Array.isArray(report.findings) ? report.findings.filter(isObject) : [];
  return findings.filter(({ level }) => level === "error").map(({ path, line, code, message }): Problem => ({
    rule: "format", file: `${KNOWLEDGE_DIR}/${path}`, text: `${line ? `line ${line}: ` : ""}${code} ${message}`,
  })).filter(({ file }) => file !== null && pages.includes(file));
}

/**
 * The changed files, as paths from the root with /, against the commit base; empty is green. A rule
 * that fails can keep later ones from running: nothing is started for a file in a wrong place, and
 * a secret is reported alone, because other messages quote the text of the page.
 */
export async function checkKnowledge(root: string, { base, files, limits }: {
  base: string;
  files: string[];
  /** For a run without a person: at most so many pages, and none deleted. */
  limits?: { pages: number; deletions: false };
}): Promise<Problem[]> {
  const listed = await gitAsync(root, ["ls-tree", "-r", "-z", "--full-tree", "--name-only", base]);
  if (listed.status !== 0) throw new ScriptError(`cannot read the commit ${base}: ${messageOf(listed)}`);
  const known = new Set(listed.stdout.split("\0").filter(Boolean));
  const named = [...new Set(files)];
  const present = named.filter((file) => existsSync(join(root, file)));

  const places = named.flatMap((file): Problem[] => {
    const text = pathProblem(root, file, known);
    return text === null ? [] : [{ rule: "paths", file, text }];
  });
  if (limits) {
    const pages = named.filter((file) => file !== LOG && !NO_PAGES.includes(file.split("/").at(-1)!));
    if (pages.length > limits.pages) places.push({ rule: "limits", file: null, text: `${pages.length} pages have changed; ${limits.pages} are allowed` });
    places.push(...named.filter((file) => known.has(file) && !present.includes(file)).map((file): Problem => ({ rule: "limits", file, text: "is deleted; set it to status: deprecated instead" })));
  }
  if (places.length) return places;

  const missing = await missingTools(process.env);
  if (missing.length) return missing.map(({ name, fix }) => ({ rule: "tools", file: null, text: `${name} is missing; ${fix}` }));

  const secrets = await Promise.all(present.map(async (file) =>
    (await secretsIn(root, known.has(file) ? base : null, file)).map(({ line, rule }): Problem => ({ rule: "secrets", file, text: `line ${line}: looks like a secret (${rule})` }))));
  if (secrets.flat().length) return secrets.flat();

  const tree = new Set([...[...known].filter((path) => !named.includes(path)), ...present]);
  const links = present.filter((file) => file.endsWith(".md")).flatMap((file) => deadLinks(file, readFileSync(join(root, file), "utf8"), tree)
    .map(({ line, target }): Problem => ({ rule: "links", file, text: `line ${line}: ${target} is not in the repository; if it is new, name it as well` })));
  return [...await formatProblems(root, present), ...links];
}
