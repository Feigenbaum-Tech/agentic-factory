// A Documentation Repo with a small bundle and the validator, pushed to a local bare repository,
// and knowledge.ts of this checkout run in it. No network access, and no login of the computer.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { SESSION_VARIABLE } from "../../core/bin/shared/session-variable.ts";
import { serializeWorkspace } from "../../lib/workspace-config.ts";
import { git, gitEnv } from "./workspace-repos.mjs";

const fromHere = (path) => fileURLToPath(new URL(path, import.meta.url));
const VALIDATOR = "skills/okf-generate/scripts/validate.py";

/** A page of the bundle. */
export const page = (title, body = "") => `---\ntype: note\ntitle: ${title}\n---\n\n${body}\n`;

export function setupKnowledgeRepo() {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "agentic-factory-knowledge-")));
  const bin = join(scratch, "bin");
  const root = join(scratch, "team-docs");
  const bare = join(scratch, "remote.git");
  for (const folder of ["home", "bin"]) mkdirSync(join(scratch, folder));
  // The tests themselves can run in a session of the factory.
  const { [SESSION_VARIABLE]: _, ...plain } = gitEnv(join(scratch, "home"));
  const env = { ...plain, PATH: [bin, plain.PATH].join(delimiter), GIT_ALLOW_PROTOCOL: "file" };

  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  /** repository: more fields for the entry of this repository, for example its account. */
  const list = (repository = {}) => write(".agentic-factory/workspace.json", serializeWorkspace({
    repositories: [{ name: "team-docs", url: "https://github.com/acme/team-docs.git", branch: "main", role: "documentation", ...repository }],
  }));
  list();
  write(".agentic-factory/local.json", JSON.stringify({ worktree_location: "workspace", worktree_base: null, workspace_root: root }));
  write(".gitignore", "/.agentic-factory/local.json\n/ignored/\n");
  write(".gitattributes", "log.md merge=union\n");
  write("README.md", "docs\n");
  write("log.md", "# Log\n\n## 2026-12-01\n\n- First entry.\n");
  write("knowledge/index.md", '---\nokf_version: "0.3"\n---\n\n# Knowledge\n');
  write("knowledge/notes/old.md", page("Old note"));
  write("projects/shop/project.md", page("Shop"));
  mkdirSync(join(root, ".claude", dirname(VALIDATOR)), { recursive: true });
  copyFileSync(fromHere(`../../core/${VALIDATOR}`), join(root, ".claude", VALIDATOR));

  git(scratch, ["init", "-q", "-b", "main", root], env);
  git(root, ["add", "-A"], env);
  git(root, ["commit", "-q", "-m", "docs"], env);
  git(scratch, ["clone", "-q", "--bare", root, bare], env);
  git(root, ["remote", "add", "origin", bare], env);
  git(root, ["fetch", "-q", "origin"], env);

  return {
    scratch, root, bare, bin, env, write, list,
    read: (path) => readFileSync(join(root, path), "utf8"),
    git: (...args) => git(root, args, env),
    onOrigin: (...args) => git(bare, args, env),
    knowledge(args, more = {}) {
      const { status, stdout, stderr } = spawnSync(process.execPath, [fromHere("../../core/bin/knowledge.ts"), ...args], { cwd: root, encoding: "utf8", env: { ...env, ...more } });
      return { status, stdout, stderr };
    },
    remove: () => rmSync(scratch, { recursive: true, force: true }),
  };
}
