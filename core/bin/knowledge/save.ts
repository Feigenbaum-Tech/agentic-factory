// `check` and `save`: the named files of the knowledge, checked, and with save committed and pushed.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";

import { ScriptError } from "../shared/errors.ts";
import { toPosix } from "../shared/files.ts";
import { git } from "../shared/git.ts";
import { savePaths } from "../shared/git-queue.ts";
import type { Out } from "../shared/output.ts";
import { SESSION_VARIABLE } from "../shared/session-variable.ts";
import { tokenSource } from "../task/pull-requests.ts";
import { loadContext, mainRoot } from "../workspace/context.ts";
import { checkKnowledge } from "./check.ts";
import { NO_PAGES, frontmatterOf } from "./pages.ts";

/** More titles than these do not fit into the first line of a commit. */
const MAX_TITLES = 3;

/** This checkout, and the files as paths from its root. */
function namedFiles(cwd: string, paths: string[]) {
  const top = git(cwd, "rev-parse", "--show-toplevel");
  if (top.status !== 0) throw new ScriptError(`not inside a Git working tree: ${cwd}`);
  const root = realpathSync(top.stdout);
  return { root, files: paths.map((path) => toPosix(relative(root, resolve(cwd, path)))) };
}

/** Exit code: 0 green; 1 with every problem on a line of its own. */
async function check(root: string, files: string[], out: Out) {
  const problems = await checkKnowledge(root, { base: "HEAD", files });
  for (const { rule, file, text } of problems) out(`${rule}: ${file === null ? "" : `${file}: `}${text}\n`);
  return problems.length ? 1 : 0;
}

export async function runCheck(cwd: string, paths: string[], out: Out): Promise<number> {
  const { root, files } = namedFiles(cwd, paths);
  const status = await check(root, files, out);
  if (status === 0) out("no problem found\n");
  return status;
}

/** The title of the page; for a deleted page and one without a title the name of its file. */
function titleOf(root: string, file: string) {
  const path = join(root, file);
  const title = existsSync(path) && file.endsWith(".md") ? frontmatterOf(readFileSync(path, "utf8"))?.title : undefined;
  return (typeof title === "string" && title.replace(/\s+/g, " ").trim()) || basename(file, ".md");
}

/** From the pages, so that no text of the caller is needed; lists and the log only count alone. */
function messageFor(root: string, files: string[]) {
  const pages = files.filter((file) => !NO_PAGES.includes(basename(file)));
  const titles = [...new Set(pages.length ? pages.map((file) => titleOf(root, file)) : files)];
  const more = titles.length - MAX_TITLES;
  return `knowledge: ${titles.slice(0, MAX_TITLES).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** Exit code: 0 pushed; 1 a problem in the files, then nothing is committed, or not pushed. */
export async function runSave(cwd: string, paths: string[], out: Out): Promise<number> {
  if (process.env[SESSION_VARIABLE]) throw new ScriptError("a session of the factory saves no knowledge");
  const { root, files } = namedFiles(cwd, paths);
  const { self } = loadContext(mainRoot(cwd));
  if (self.role !== "documentation") throw new ScriptError(`${self.name} is not the Documentation Repo; run it from there`);
  if (await check(root, files, out)) {
    out("nothing is committed\n");
    return 1;
  }
  const token = self.account === undefined ? undefined : await tokenSource(undefined, root)(self.account);
  const message = messageFor(root, files);
  const problem = token === null ? `no token for the GitHub account ${self.account}; log in with: gh auth login`
    : await savePaths({ name: self.name, path: root, branch: self.branch, token }, files, message);
  out(problem ? `not pushed: ${problem}\n` : `pushed: ${message}\n`);
  return problem ? 1 : 0;
}
