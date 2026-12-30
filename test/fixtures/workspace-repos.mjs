// Local bare "remote" repositories for the team workspace tests; no network access.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { serializeWorkspace } from "../../lib/workspace-config.ts";

/** Every file of the bundle a new Documentation Repo gets, written out so that an additional one shows. */
export const BUNDLE = [
  "index.md", "knowledge/decisions/index.md", "knowledge/index.md", "knowledge/notes/index.md",
  "knowledge/platform/index.md", "knowledge/products/index.md", "knowledge/runbooks/index.md",
  "log.md", "projects/index.md", "tasks/index.md",
  "templates/README.md", "templates/decision.md", "templates/note.md", "templates/platform.md",
  "templates/product.md", "templates/project.md", "templates/runbook.md", "templates/ticket.md",
];

/** The top-level names of the bundle. */
export const BUNDLE_AREAS = [...new Set(BUNDLE.map((path) => path.split("/")[0]))];

/** Environment with a private HOME and a fixed commit identity. */
export function gitEnv(home) {
  // Set when the tests run in a session of the factory: stand-ins would belong to its workspace.
  const { FACTORY_WORKSPACE: _, ...surrounding } = process.env;
  return {
    ...surrounding,
    HOME: home,
    USERPROFILE: home,
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
}

export function git(cwd, args, env) {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env });
  assert.equal(result.status, 0, `git ${args.join(" ")} in ${cwd}: ${result.stderr}`);
  return result.stdout.trim();
}

/** A repository with one empty commit; without a commit setup takes it for a new one. */
export function initWithCommit(path, env = gitEnv(path)) {
  git(join(path, ".."), ["init", "-q", "-b", "main", path], env);
  git(path, ["commit", "-q", "--allow-empty", "-m", "initial"], env);
}

/**
 * Create <scratch>/remotes/<name>.git (bare, branch main) from a seed working copy in
 * <scratch>/seeds/<name>; return both paths. The seed pushes later commits.
 */
export function makeRemote(scratch, name, env) {
  const seed = join(scratch, "seeds", name);
  const bare = join(scratch, "remotes", `${name}.git`);
  mkdirSync(join(scratch, "remotes"), { recursive: true });
  git(scratch, ["init", "-q", "-b", "main", seed], env);
  writeFileSync(join(seed, "README.md"), `${name}\n`);
  git(seed, ["add", "-A"], env);
  git(seed, ["commit", "-q", "-m", `${name} initial`], env);
  git(scratch, ["clone", "-q", "--bare", seed, bare], env);
  git(seed, ["remote", "add", "origin", bare], env);
  return { seed, bare };
}

/** Commit a file in the seed and push it to the bare remote; return the new commit. */
export function pushCommit(remote, file, text, env) {
  writeFileSync(join(remote.seed, file), text);
  git(remote.seed, ["add", "-A"], env);
  git(remote.seed, ["commit", "-q", "-m", `change ${file}`], env);
  git(remote.seed, ["push", "-q", "origin", "main"], env);
  return git(remote.seed, ["rev-parse", "HEAD"], env);
}

/**
 * Make a repository one of an older workspace: its workspace.json has no index_file, so the
 * map is INDEX.md. In an installed one the record and the ignore rule follow.
 */
export function writeOlderWorkspace(root, repositories) {
  const directory = join(root, ".agentic-factory");
  const bytes = serializeWorkspace({ repositories });
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "workspace.json"), bytes);
  if (!existsSync(join(directory, "managed.json"))) return;
  const record = JSON.parse(readFileSync(join(directory, "managed.json"), "utf8"));
  record.files[".agentic-factory/workspace.json"].output_sha256 = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(join(directory, "managed.json"), `${JSON.stringify(record, null, 2)}\n`);
  const ignore = readFileSync(join(root, ".gitignore"), "utf8");
  writeFileSync(join(root, ".gitignore"), ignore.replace("/WORKSPACE.md", "/INDEX.md"));
}
