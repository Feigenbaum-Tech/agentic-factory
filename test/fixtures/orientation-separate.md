# Team Workspace Orientation

This is the team's Documentation Repo. It holds the skills, the team settings,
the team's knowledge and the task artifacts, but no product code. The code
repositories are separate clones in the same workspace. Paths below are
relative to this repository's root, which normally lies at `<workspace>/repos/<name>/`.

- Workspace map: `../../INDEX.md` lists the repositories, their roles and
  paths, and the rules for agents.
- Live state: `bun .agentic-toolkit/bin/workspace.ts status` prints the
  workspace root and every repository's path, branch and commit.
- Code repositories lie in `../<repository>/`, reference repositories in
  `../../refs/<repository>/`. Before working with one, read its own
  `CLAUDE.md`, `AGENTS.md` or README there, or in the task's worktree.
- Knowledge lies in `knowledge/`, projects in `projects/<slug>/project.md`.
  Both belong to one bundle in the Open Knowledge Format; its rules and
  templates are in `templates/README.md`. Write with the skill
  `okf-generate`, answer questions with `okf-consume`.
- Search code only in `repos/`, `refs/` and `worktrees/` under the workspace
  root, never in parent folders or other workspaces. Another task's worktree in
  `../../worktrees/` is out of scope unless the user names it.
- Planning and acceptance run here and write to `tasks/<slug>/`.
  Implementation runs in `../../worktrees/<repository>/<slug>/`, opened with
  `bun .agentic-toolkit/bin/task.ts start <slug>`.

The agentic-toolkit installer created this file once, when this repository
became the team's Documentation Repo. It never updates or deletes it; edit it
freely.
