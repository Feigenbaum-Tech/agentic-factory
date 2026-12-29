// A team workspace with one task, installed through the setup from local bare
// repositories: the Documentation Repo (committed and pushed), two own code repositories
// and a task bound to both on a branch of its name. The repositories are listed as
// https://github.com/<owner>/<name>.git, owner acme unless named; Git in the private HOME replaces that by the local
// ones and refuses every protocol but file. No network access.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { git, gitEnv, makeRemote } from "./workspace-repos.mjs";

const BIN = fileURLToPath(new URL("../../bin/agentic-toolkit.ts", import.meta.url));

/** files: content by path below the Documentation Repo, committed with the installation. */
export function setupTaskWorkspace({ slug, user, files, owner = "acme", workflow = "rpi" }) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "agentic-toolkit-start-")));
  mkdirSync(join(scratch, "home"));
  const env = { ...gitEnv(join(scratch, "home")), GIT_ALLOW_PROTOCOL: "file" };
  for (const name of ["team-docs", "product-a", "service-b"]) makeRemote(scratch, name, env);
  git(scratch, ["config", "--global", `url.${join(scratch, "remotes")}/.insteadOf`, `https://github.com/${owner}/`], env);
  const workspace = join(scratch, "team");
  const url = (name) => `https://github.com/${owner}/${name}.git`;
  const setup = spawnSync(process.execPath, [
    BIN, workspace, "--host", "claude-code", "--layout", "separate",
    "--primary-repo", url("team-docs"), "--primary-role", "documentation",
    "--workspace-repo", `product-a=${url("product-a")}:own`,
    "--workspace-repo", `service-b=${url("service-b")}:own`,
    "--non-interactive", "--authorize",
  ], { encoding: "utf8", env });
  assert.equal(setup.status, 0, setup.stderr + setup.stdout);
  const docs = join(workspace, "repos", "team-docs");
  git(docs, ["config", "user.name", user], env);
  const task = (...args) => spawnSync(process.execPath, [join(docs, ".agentic-toolkit/bin/task.ts"), ...args], { cwd: docs, encoding: "utf8", env });
  mkdirSync(join(docs, "tasks", slug), { recursive: true });
  assert.equal(task("status", slug, "--init", "--workflow", workflow).status, 0);
  for (const repository of ["product-a", "service-b"]) {
    const created = spawnSync(process.execPath, [join(docs, ".agentic-toolkit/bin/worktree.ts"), slug, "--repo", repository], {
      cwd: docs, encoding: "utf8", env,
    });
    assert.equal(created.status, 0, created.stderr + created.stdout);
  }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(docs, path, ".."), { recursive: true });
    writeFileSync(join(docs, path), text);
  }
  git(docs, ["add", "-A"], env);
  git(docs, ["commit", "-q", "-m", "install and task"], env);
  git(docs, ["push", "-q", "origin", "main"], env);
  const worktree = (repository) => join(workspace, "worktrees", repository, slug);
  return { scratch, env, workspace, docs, task, worktree };
}
