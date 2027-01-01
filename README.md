# agentic-factory

**New here?** The [user guide](docs/README.md) (in German) explains the Documentation Repo and
the factory step by step. This README is the reference.

`agentic-factory` installs portable task workflows (skills) and seven agent roles
into a Git repository for Claude Code CLI, Copilot in VS Code, or Codex CLI. It
also installs a small script that starts each task in its own Git worktree.
Setup starts from a missing or empty folder as well as from an existing
repository, and can set up a team workspace with several repositories.
The package has no dependencies and is not published to the npm registry:
you clone it from this private GitHub repository. Apart from fetching the
package, network access is limited to the Git repositories you name (see
[Repositories](#repositories)).

> **Origin:** this framework is extracted from
> [HumanLayer](https://github.com/humanlayer/humanlayer) (Copyright 2025-2026
> QueryTale, Inc. d/b/a HumanLayer, Apache License 2.0). Its task workflow
> (research, plan, implement) and agent roles were taken from there and adapted
> into a standalone, host-independent package. This project is not affiliated
> with or endorsed by HumanLayer. See [License](#license).

## Requirements

- Bun 1.3.3 or newer.
- Git. Creating worktrees needs at least one commit in the repository.
- No other dependencies: the package uses only Bun's built-in `node:` modules. The [factory](#installing-the-factory)
  also needs `gh`, `jq` and Claude Code.

Automated checks run on Linux only. Windows and macOS, and the runtime behavior
of each host (skill discovery, role delegation), are untested.

## Install from GitHub

The repository is private: you need a GitHub account with read access to
`Feigenbaum-Tech/agentic-factory` that is logged in to `gh`. Clone the tag of a release into any folder
and start the package from there:

```bash
gh auth setup-git
gh repo clone Feigenbaum-Tech/agentic-factory /path/to/agentic-factory -- --depth 1 --branch v<version>
bun /path/to/agentic-factory/bin/agentic-factory.ts setup /path/to/project
```

The examples below only write `agentic-factory`. That is the command after
[Installing the Factory](#installing-the-factory); without it, write
`bun /path/to/agentic-factory/bin/agentic-factory.ts` in its place. `bunx github:…` does not work here: Bun 1.3.3 finds no private
repository on GitHub, also not with a token. `agentic-factory` on npm is a package of somebody else.

Updates of the installed factory are fetched with the account that is active in `gh`, so that one needs the read access.

The path may be missing, an empty folder, a folder without a repository, or a
folder inside a Git repository; without a path setup asks for it. Nothing from
the package is copied into the project except the generated files below; later
task work does not need the package.

## First Setup

Without further flags, setup is interactive. It first prints what it found at
the path (missing, empty folder, folder with files, inside a repository, or an
existing installation) and then walks through these steps; steps that do not
apply are left out:

1. **Host**: `claude-code`, `copilot-vscode` or `codex-cli`.
2. **Mode**: "Team workspace (recommended)" or "Single repository
   (advanced)"; see [Setup Modes](#setup-modes). In workspace mode a box then
   explains the workspace folder: Documentation Repo, source repositories,
   reference repositories and `worktrees/`.
3. **Documentation Repo** (workspace mode without a repository): the URL of
   your team's Documentation Repo to clone into the folder, and its branch, or
   blank for a new repository; for a new one "Is this repository the
   Documentation Repo?" (Enter: yes). The name comes from the URL, else from the
   folder, and is asked only when the folder name cannot be a repository name.
   In an existing repository, the box and the role question come before the
   workspace root question, which proposes the repository itself.
4. **Structure**: a box titled "Folders and repositories to create" lists the
   new folders, new Git repositories and downloads. Nothing is created before
   you confirm `Create these folders and repositories?`.
5. **Settings**: in single mode where task working copies go (`Where should
   task working copies go?`), in workspace mode further workspace repositories
   instead; in both modes the steps that prepare new working copies, detected in
   the real checkout; see [Worktree Bootstrap](#worktree-bootstrap). For a code
   repository without a clone yet, that question comes in step 7.
6. **Toolkit files**: more than five new files are summarized by area (such as
   skills, roles, settings files and scripts) and
   `Show the details?` lists them on request. Every change of an existing file
   is shown as a diff with before/after SHA-256 hashes and needs its own
   approval; then confirm `Write these toolkit files now?`. Any other answer
   cancels without toolkit writes. Non-interactive runs print every file, as
   before, because their approvals need the hashes.
7. **Finish**: the [first commit](#first-commit) offer for a repository without
   a commit, the workspace sync, and the [next steps](#next-steps). When the sync
   has cloned new code repositories (role `own`) for a Documentation Repo, setup
   asks before the next steps for the steps that prepare their working copies.
   The steps you confirm get their own preview and approvals, ending with
   `Write these toolkit files now?` again.

Cancelling after the structure step leaves its folders and repositories in
place and names them; a rerun reuses every folder and repository that already exists
(after a clone, see [Joining a Workspace](#joining-a-workspace)). Setup never runs
bootstrap commands and never creates a worktree. Setup asks no operation
question; `generate` is available only through `--operation generate`.

## Setup Modes

| Mode | Result | Proposed when |
| --- | --- | --- |
| `workspace` (listed first, recommended) | one folder for the team: the Documentation Repo is the Workspace Root itself and holds `repos/`, `refs/` and `worktrees/` | the path has no repository or one without a commit, or lies in `<workspace>/repos/<name>/` |
| `single` (advanced) | toolkit files in one repository, no workspace structure | the path lies in any other repository |

- **Missing or empty path, `single`**: setup creates the folder and runs
  `git init -b main` in it.
- **Missing or empty path, `workspace`**: the path becomes the Documentation
  Repo and the Workspace Root in one: a clone of the URL you enter, or a new
  repository (`git init -b main`) when the URL is blank. `repos/`, `refs/` and
  `worktrees/` lie in it, ignored by Git; see
  [Documentation Repo as Workspace Root](#documentation-repo-as-workspace-root).
  A new repository takes the name of the folder; when that cannot be a
  repository name, setup asks for another one (`--primary-name`). With
  `--layout separate`, or for a Primary Repository with the role `own`, the
  repository lies in `repos/<name>/` instead; see
  [Separate Workspace Root](#separate-workspace-root).
- **Folder with files but no repository**: setup asks for the mode as well.
  `git init` runs beside the files. An existing `.gitignore`, `CLAUDE.md` or
  `AGENTS.md` is only appended to, after your approval of its diff. A file in the
  place of a toolkit file changes only with that approval too; every other file
  stays as it is. The preview also names `repos/`, `refs/` and `worktrees/`
  when they already hold files, because Git no longer shows those. A URL is not
  cloned into such a folder: setup stops before the clone.
- **Path inside a repository**: that repository is set up. A saved worktree
  location in `.agentic-factory/local.json` decides the mode without a question,
  and so does a committed `workspace.json` that lists a Documentation Repo. A
  repository without a commit and without toolkit files counts as new, so an
  interrupted setup goes on with the same call; only one with `--primary-repo`
  goes on without that option, see [Joining a Workspace](#joining-a-workspace).

Only the Primary Repository receives toolkit files and the shared
`.agentic-factory/workspace.json`. Further own and reference repositories are
only cloned.

## Repositories

For each repository you enter only the URL. Setup proposes the rest, and you
accept or change each proposal:

- **name**: derived from the URL (`https://git.example/team/product-a.git`
  gives `product-a`);
- **branch**: the remote default branch from `git ls-remote --symref`; `main`
  when that query fails;
- **role**: `own` in a [Documentation Repo](#documentation-repo) workspace,
  `reference` next to an `own` Primary Repository. The role prompt explains
  both: `own` is a source repository that the agent changes in task worktrees;
  `reference` is read-only, and the agent reads it but never changes it.

A spinner runs while the remote is queried or cloned. Remote access is limited
to `git ls-remote`, clone and fetch of URLs you entered or that a committed
`workspace.json` lists, with your own Git credentials. The toolkit never
pushes, resets or deletes.

If the Primary Repository cannot be cloned, stage 1 stops: no toolkit files
are written and the folders already created are named and kept. A further
repository that cannot be cloned is reported; setup completes and exits with
status 1, and `sync` in the [rerun menu](#rerun-menu) retries it.

## Joining a Workspace

To join a teammate's workspace, choose `workspace` mode on a new or empty folder
and enter the URL of the Documentation Repo. Setup clones it into that folder,
which may have any name. When the clone carries a committed
`.agentic-factory/workspace.json`, setup:

- keeps that repository list unchanged and asks no repository questions;
- asks only personal settings (host, bootstrap steps where none are committed);
  in a [Documentation Repo](#documentation-repo) the host and optional skills
  come from the committed `.agentic-factory/project.json`. An
  interactive setup without `--host` still asks the host before the URL, and the
  team host then replaces that answer; join with `--primary-repo` to skip the
  question;
- clones every listed repository with `workspace.ts sync` and writes
  the workspace map, named by `index_file` (`INDEX.md` without that field).

A folder that already holds files stops setup before the clone, and nothing is
changed. A list with only `own` repositories stops it after the clone, before any
toolkit file: join such a workspace in an empty folder with `--primary-role own`,
see [Separate Workspace Root](#separate-workspace-root). The same goes for a
Documentation Repo whose `.gitignore` does not ignore `repos/`, `refs/` and
`worktrees/`: your team set it up in the separate layout, so join with
`--layout separate`. When setup was
interrupted after the clone, rerun it without `--primary-repo`; the message names
the options for that.

Once the Documentation Repo is set up and pushed, the next person needs no
setup, only Bun, Git and their own logins:

```text
git clone https://git.example/team-docs.git
cd team-docs
bun .agentic-factory/bin/workspace.ts sync
```

The first `sync` makes this clone the Workspace Root: it writes the personal
`.agentic-factory/local.json`, then clones the listed repositories. When the
list names no Documentation Repo or an ignore rule is missing, it stops and writes
nothing. What needs `local.json` stops before that and names `sync`:
`workspace.ts status` and `lock`, `worktree.ts`, and `task.ts start` and `release`.

## First Commit

For a repository without a commit and without toolkit files, setup offers to
commit the toolkit files as the first commit. That is one this run has created,
one an interrupted run has left behind, or the clone of an empty repository. A box
shows the commit message (`Add agentic-factory setup for <host>`) and the committed
paths; the commit needs its own approval (`Create this first commit?`, or `--initial-commit`).
Only toolkit files that are not Git-ignored are committed; other files stay out.
In a repository that has commits, setup never commits and tells you to review and
commit the files.

## Next Steps

A completed setup prints a numbered "What to do next:" list: the repository to open (and the
workspace map), the first commit or a commit hint, a sync retry
after failed clones, the command that opens the host, starting with the
`/create-task` skill (`$create-task` in Codex CLI), and creating a task
worktree.

A Primary Repository created with `git init` has no remote yet, so
`workspace.json` records its local path. After adding a remote, record its URL
for teammates with `--workspace-repo <name>=<URL>:documentation` (`:own` for a
Primary Repository with that role); the next steps name this command.

## Rerun Menu

Running setup again on an installation shows a menu. The installation is found
from the Primary Repository, any subfolder of it, or a separate Workspace Root
(via `repos/*/.agentic-factory/workspace.json`); several candidates lead to a
selection question.

| Action | Effect |
| --- | --- |
| add repository | asks URLs as in [Repositories](#repositories); shows the `workspace.json` diff, then clones after approval |
| remove repository | multi-select; removes only the `workspace.json` entry (approved diff); the clone stays on disk |
| change role | switches a listed repository between `own` and `reference` (not the Primary Repository); see below |
| sync | runs `workspace.ts sync`: clones missing repositories, fast-forwards the others, rewrites the workspace map |
| update toolkit (default) | the update below, with diff approvals |
| change settings | host, the team's optional skills (with `project.json`) and worktree bootstrap steps |
| make this the Documentation Repo | converts the installation to a documentation workspace; shown only when the Primary Repository is not one yet; see [Converting an Installation](#converting-an-installation) |
| exit | changes nothing |

Change role checks the clone first: it must have a clean working tree and no
linked worktrees (`git worktree list`), and the target folder must not exist;
otherwise the action stops, names the reason and changes nothing. After its own
confirmation the clone moves between `refs/<name>/` and `repos/<name>/` once the
`workspace.json` diff is approved, and the workspace map is rewritten. A repository
that becomes `own` gets its worktree bootstrap proposal in the same run. The
flag equivalent is `--workspace-repo NAME=URL:own` (or `:reference`) on a listed
repository; the same checks apply, and a non-interactive run needs
`--authorize` for the move.

A host changed under change settings does not ask per file: setup shows one
summary (counts and the paths to create, update and delete) and applies it
after the single `Write these toolkit files now?` question.
That covers only files the management record owns and that are unchanged since
setup wrote them; a locally modified managed file stops the switch before any
write (as in the update), and a diff of a file the record does not own is still
asked on its own. Folders that the deletions leave empty (for example
`.claude/skills/<name>/` and `.claude/`) are removed; a folder that still holds
any file stays. Every other change keeps its per-file approval. In a
Documentation Repo the summary is followed by the exact diff of the team
settings in `.agentic-factory/project.json`, which the same question approves.

A single-repository installation offers only update, change settings and exit.
Any setup flag (for example `--host`, `--authorize`, `--non-interactive`,
`--workspace-repo`, `--remove-workspace-repo`) skips the menu and runs the
update directly, as in 1.0.0; `--workspace-repo` then adds and
`--remove-workspace-repo NAME` removes an entry. The Primary Repository cannot
be removed. An unchanged rerun prints `Nothing to change: <n> managed files
are current.`

## Terminal Interface

On a terminal (standard input and output both TTYs) setup uses a text user
interface built only on `node:readline` and ANSI escape sequences:

- a progress header such as `Step 4/7 · Structure`;
- arrow-key selection (`↑`/`↓`, Enter) and multi-select (Space toggles, `a`
  selects all or none);
- spinners during `git ls-remote`, clones and the workspace sync; the sync
  prints each repository's line as it arrives;
- colored `+`/`-` diff lines and a boxed summary before the structure is created and the first
  commit; the box fits the terminal width and wraps longer lines inside the
  frame (plain output keeps every line whole).

`Ctrl+C` before an approval cancels without writes; after an approval it
cancels and lists what is already done. This also holds while a spinner runs:
the running `git` process or sync script is terminated, the terminal is
restored and setup exits with status 2. With `NO_COLOR` set, keys work and no
color codes are written. Without a TTY (pipes, files, CI) setup falls back to
plain line prompts with the 1.0.0 wording, no progress header and no ANSI
escape sequences. Every step has a flag, so all flows also run with
`--non-interactive`.

## What Setup Writes

| Host | Skills | Roles | In-repository worktrees |
| --- | --- | --- | --- |
| Claude Code CLI | `.claude/skills/<name>/` | `.claude/agents/<name>.md` | `.claude/worktrees/` |
| Copilot in VS Code | `.github/skills/<name>/` | `.github/agents/<name>.agent.md` | `.github/worktrees/` |
| Codex CLI | `.agents/skills/<name>/` | `.codex/agents/<name>.toml` | `.codex/worktrees/` |

Setup installs 29 skills (including `setup-worktree`) and seven roles, 97
generated files per host (Claude Code also gets `use-task`,
`review-implementation` and `maintain-knowledge`: 32 skills, 102 files); with `--no-worktree` it installs
28 skills (96 files; 31 skills and 101 files for Claude Code). Claude Code role
files carry a `model` default (`sonnet`, except `implementer-agent`
and `implementation-reviewer`, see [Hosts and Limits](#hosts-and-limits));
Copilot and Codex role files carry none. In addition:

| File | Shared or personal | Content |
| --- | --- | --- |
| `.agentic-factory/managed.json` | shared, commit it | `toolkit_version`, the hash of every managed file and, in `entries`, the [entries](#hooks-and-merge-rule) setup has brought once |
| `.agentic-factory/local.json` | personal, Git-ignored | host and worktree location; no host when `project.json` exists |
| `.agentic-factory/worktree.json` | shared, commit it | confirmed bootstrap `copy` files and `commands` |
| `.agentic-factory/bin/worktree.ts` | shared, commit it | creates a task worktree |
| `.agentic-factory/bin/task.ts` | shared, commit it | reads and advances `tasks/<slug>/status.json`, binds code repositories and pushes a released task, installed by every setup |
| `.agentic-factory/bin/knowledge.ts` | shared, commit it | prints the [pages a session starts with](#pages-a-session-starts-with) and [checks and pushes changed pages](#checked-before-it-is-pushed), installed by every setup |
| `.claude/settings.json`, `.gitattributes` | team-owned, commit them | [hooks and a merge rule](#hooks-and-merge-rule), added once, only in a [Documentation Repo](#documentation-repo) with Claude Code |
| `<host-dir>/worktrees/.gitignore` | personal, ignores itself | `*`, only for the `repo` location |
| `.agentic-factory/workspace.json` | shared, commit it | repository list, only for the `workspace` location |
| `.agentic-factory/bin/workspace.ts` | shared, commit it | workspace sync, lock and status, installed by every setup; in a single repository `status` prints its path and the other commands need a workspace |
| `.agentic-factory/project.json` | shared, commit it | team settings, only in a [Documentation Repo](#documentation-repo) |
| `.agentic-factory/worktree-repos/<name>.json` | shared, commit it | confirmed bootstrap steps of a code repository, only in a [Documentation Repo](#code-worktrees) |
| `index.md`, `log.md`, `knowledge/`, `projects/`, `tasks/index.md`, `templates/` | team-owned, commit them | knowledge bundle of 18 files, created once in a [Documentation Repo](#documentation-repo); not recorded in `managed.json` |
| `CLAUDE.md` (Claude Code) or `AGENTS.md` (Copilot in VS Code, Codex CLI) | team-owned, commit it | orientation file of the setup host, created once in a [Documentation Repo](#documentation-repo), or appended to an existing one after an optional approval; not recorded in `managed.json` |

Each script in `.agentic-factory/bin/` is an entry file with a folder of modules
beside it (`task/`, `workspace/`, `worktree/`, `knowledge/`); `shared/` holds the
modules they have in common. Commit these folders with the scripts. What works without a
person is not among them: it belongs to the [factory](#installing-the-factory),
which is installed on the computer. The skills need no factory.
`.agentic-factory/knowledge-maintenance.json` is not from setup either: the factory
writes and commits it when it takes [care of the pages](#care-of-the-pages).

Setup adds `.agentic-factory/local.json` to `.gitignore` (shown as a diff for
approval) and checks with `git check-ignore` that it is ignored before writing
it. The shared record holds no personal paths, except the local path of a
Primary Repository without a remote (see [Next Steps](#next-steps)). The file
formats are unchanged since 1.0.0; installations made with 1.0.0 update
without migration.

## Worktree Locations

The location is a personal choice stored in `local.json`; each teammate can
choose differently. Workspace mode always uses `workspace`; single mode offers
the other three.

| Location | Worktree path | Flags |
| --- | --- | --- |
| `repo` (default) | `<host-dir>/worktrees/<slug>` inside the repository | `--worktree-location repo` |
| `home` | `~/.agentic-factory/workspaces/<repository>/<slug>` (`%USERPROFILE%` on Windows) | `--worktree-location home` |
| `custom` | `<base>/<repository>/<slug>`, base outside the repository | `--worktree-base PATH` |
| `workspace` | `<workspace>/worktrees/<repository>/<slug>` | `--mode workspace` or `--worktree-location workspace`, see [Team Workspace](#team-workspace) |

For `repo`, setup writes the self-ignoring `<host-dir>/worktrees/.gitignore`
and verifies the exclusion with `git check-ignore`; the root `.gitignore` is
not changed for it, and `git status` in the main checkout does not show the
worktrees.

Known side effect of the `repo` location: tools that do not honor `.gitignore`
(some linters, test runners, compiler include paths, file watchers) see the
worktrees' files as duplicates of the project. If that affects your project,
choose `home` or `custom`.

## Worktree Bootstrap

`.agentic-factory/worktree.json` lists the files to copy into a new worktree
and the commands to run there:

```json
{
  "copy": [".env", ".env.local"],
  "commands": ["npm ci"]
}
```

Setup proposes lockfile commands (`bun install`, `npm ci`, `pnpm install`,
`yarn install`, `uv sync`) and untracked top-level `.env*` files, detected in
the checkout after stage 1 (for a cloned Primary Repository, in the clone).
Answer `y` to store them, `e` to edit them, or `n` to store none. Nothing is
stored without your confirmation; a non-interactive run reports detected steps
as unconfirmed and stores empty lists. When nothing is detected, setup asks no
question, prints `no worktree bootstrap steps detected` and stores empty lists;
add steps later with the flags below or change settings, which then asks the
steps directly.

- An existing `worktree.json` is kept without a question and shown in one line.
- `--worktree-copy PATH` and `--worktree-command CMD` set the lists without a
  prompt, also non-interactively. Both are repeatable; each flag replaces only
  its own list and leaves the other unchanged.
- Changing an existing `worktree.json` is a diff you approve like any other
  managed-file change.
- `--no-worktree` skips the location and bootstrap questions and installs none
  of the worktree files or the `setup-worktree` skill; `task.ts` and
  `workspace.ts` are still installed. It cannot be combined with the worktree or workspace flags.

## Create Your First Worktree

From the main checkout of the target:

```text
bun .agentic-factory/bin/worktree.ts <slug> --dry-run
bun .agentic-factory/bin/worktree.ts <slug>
```

`<slug>` uses lowercase letters, digits and hyphens. A task with a ticket starts
with the ticket ID: the Jira key as written in Jira (`KEY-111-order-export`) or
the GitHub issue number (`32-order-export`). This is then the name of the task
folder and the branch. `/create-task` derives it from the input. The script:

- stops without changes if the worktree path already exists;
- reuses an existing local branch `<slug>` (with the team's `branch_prefix`
  from `project.json` in front, if set);
- otherwise asks `origin` for that branch and, if it is there, continues it and
  follows it, so you can go on with a task from another computer. Without
  access, or with `--no-sync`, the last fetched state counts;
- otherwise creates the branch from the current `HEAD` or from `--from <ref>`;
- creates `tasks/<slug>/` in the new worktree when missing;
- copies configured files that are missing in the worktree, never overwriting;
- runs the confirmed commands in the worktree and stops at the first failure.

`--dry-run` prints repository, location, path, branch action, copies and
commands and changes nothing. `--list-stale` prints `git worktree remove`
commands for worktrees whose branch is merged into the default branch; it
removes nothing. The script never deletes or overwrites files. In a
Documentation Repo, pass `--repo <name>` for a code repository; see
[Code Worktrees](#code-worktrees).

## Task Status

Every new task gets `tasks/<slug>/status.json`, and `01-task.md` no longer
carries a `status:` key. It records the state, the responsible person, the
current assignees, the code-repository binding, and a short history of who
changed what and when. Identities are Git user names; no email address is
stored. The skills write the file only through the installed `task.ts`:

```text
bun .agentic-factory/bin/task.ts status <slug>                 # print
bun .agentic-factory/bin/task.ts status <slug> --init          # create, state captured
bun .agentic-factory/bin/task.ts status <slug> --state design  # advance, append history
bun .agentic-factory/bin/task.ts status <slug> --workflow rpi   # choose or change the workflow, also with --init
bun .agentic-factory/bin/task.ts bind <slug> <repository>       # bind a code repository
bun .agentic-factory/bin/task.ts bind <slug> --branch <branch>  # single repository: bind the task branch
```

| Skill | State it sets |
| --- | --- |
| `create-task` | `captured` (`--init`) |
| `create-research-questions` | `questions` |
| `create-research` | `research` |
| `create-prd` | `prd` |
| `create-design-discussion` | `design` |
| `create-tech-design` | `tech-design` |
| `create-structure-outline` | `outline` |
| `create-plan` | `plan` |
| `implement-plan`, `implement-outline` | `implementing` |
| `run-acceptance` | `acceptance` |

The states run `captured`, `questions`, `research`, `prd`, `design`, `tech-design`,
`outline`, `plan`, `implementing`, `review`, `pr`, `acceptance`, `done`, plus `blocked` and
`cancelled`. Only the factory ([`agentic-factory run`](#from-plan-to-pull-request) or its service) sets `review`,
before it has the changes reviewed, and `pr`, before it writes the pull requests;
a task without it goes from `implementing` to `acceptance`. When the project has a [config of its ticket system](#config-of-the-ticket-system), each skill of a step also shows the new state on the
ticket and writes a comment at the end of its step; when that fails, it warns and goes on. A task
moves forward only: a request for an earlier state keeps the later one. `blocked`
pauses an open task and can resume to any state; `done` and `cancelled` close
it. `--responsible NAME` and `--assignees A,B` change ownership and are used
only on explicit request. A task created before `status.json` existed is read
from the `status:` key of its `01-task.md` and reported as legacy; its
`status.json` is written on the next explicit status change.

#### Workflows

The field `workflow` says which step follows and who starts it. You choose it with
`/create-task #60 rpi`; without the last word the skill asks:

| Workflow | The factory writes | You | The factory implements |
| --- | --- | --- | --- |
| `rpi` | questions, research and a draft of the design discussion | decide the questions, then `/create-plan` | the plan, or an outline without a plan |
| `prd` | questions and research | `/create-prd`, `/create-tech-design`, `/create-structure-outline` | the outline; a plan does not count |
| `freestyle` | nothing | start every step | nothing |

A task without the field counts as `freestyle`. Steps may be left out: only the state counts, and
the state never goes back. Only when a document the factory writes is missing at its own state, a run writes it first. `task.ts start`, `agentic-factory implement` and `agentic-factory review` work in every workflow. A change of the
workflow is written to the history. It is refused when finished phases would start again, because
another document counts in the new workflow. Scripts without workflows stop at a `status.json` with this field, so
update every checkout before you choose the first workflow.

Without a Documentation Repo (single repository), `worktree.ts <slug>` records
the task branch itself when `tasks/<slug>/status.json` exists in the new worktree
(`binding.branch` set, `binding.repositories` empty), and `task.ts bind <slug>
--branch <branch>` does the same by hand; a `--dry-run` names the binding. Both
also write the binding into the other checkout's copy of `status.json` when it
exists: the main checkout, or the worktree on the task branch. The main
checkout's copy is then an uncommitted change. The
[sync check](#task-sync-check) blocks an open task whose worktree on that
branch is missing or switched, from the worktree and from the main checkout.

`bind` records the task's code repositories in a
[Documentation Repo](#code-worktrees); `worktree.ts --repo` calls it for you.
All repositories of a task share one branch: the first bind sets it to
`branch_prefix` plus the slug (or `--branch <branch>`), and every later bind
must use the same branch. `--branch <branch> --rebind` changes the branch of
the whole task and is written to the history. Only `own` repositories of
`workspace.json` can be bound, and a `done` or `cancelled` task keeps its
binding.

## Session Names and Task Links

For Claude Code, the installed `task.ts hook` names a session after the skill
call that starts it and records which task the session works on. A skill call
typed at the start of a prompt, such as `/create-plan 47`, gives the session the
name `<task-slug>: <work-step>` (`47-sessions-zuordnen-tasks-auflisten: plan`)
and appends one line to `.agentic-factory/sessions.jsonl`. The file is local and
Git-ignored; setup adds its rule to `.gitignore` on every run. Blocks that VS
Code puts around the prompt (`<ide_opened_file>` and the like) are ignored.

| Skill | Step in the name |
| --- | --- |
| `create-task` | `task` |
| `create-research-questions` | `questions` |
| `create-research` | `research` |
| `create-prd` | `prd` |
| `create-design-discussion` | `design` |
| `create-tech-design` | `tech-design` |
| `create-test-plan` | `test-plan` |
| `create-structure-outline` | `outline` |
| `create-plan` | `plan` |
| `implement-plan`, `implement-outline`, `iterate-implementation` | `implement`, with the phase: `implement p2` |
| `run-acceptance` | `acceptance` |
| `review-implementation` | `review` |
| `review-artifact-comments` | `comments` |
| `describe-pr` | `pr` |

An `iterate-*` skill has the step of its `create-*` skill. Other skills change
nothing. What follows the skill names the task:

- a slug (`37-mcp-projekte`) or a path below `tasks/`;
- a number (`47`, `#47`, `KEY-111`), which means only open tasks. When several
  match, or none, Claude is told the candidates and asks, and nothing is
  recorded. Without anything after the skill, or with plain text such as
  `/iterate-plan make it shorter`, the task of the session's last entry counts;
- a project, the name of a folder below `projects/`. A project and a
  task of the same name are ambiguous;
- `/create-task #47` is named `47: task`, because the folder does not exist yet.
  The entry counts as the task once exactly one open folder matches the number.

The same step again adds no line. A different task adds a line and tells Claude
to recommend a new session; the work is not held up. The hook never stops a
prompt: any error ends without output and with exit code 0. In a session of
the factory it does nothing, because the factory has already named and linked the
session.

### Skills started by Claude, and `/use-task`

A skill that Claude starts in the middle of a sentence ("now run /create-plan 47")
is no typed call. The `PreToolUse` event of the `Skill` tool catches it: the hook
records the link as pending and the next prompt sets the name, because a
`PreToolUse` hook cannot rename a session. A skill started by a subagent
(`agent_id` in the input) is ignored. When Claude has to ask which task is meant,
the hint carries the command to run after the answer. If the session is already
at `implement p2`, a skill call without a phase keeps that phase.

`/use-task <slug|number>` links a free session. Typed, the hook names the session
at once; the skill then runs `task.ts use`, which finds the link and writes
nothing more. Only Claude Code gets this skill, because the other hosts have no
session id.

```text
bun .agentic-factory/bin/task.ts use <slug|number> [--step <step>] [--session <id>]

  --step      default: state from status.json (captured: task, implementing: implement)
  --session   default: CLAUDE_CODE_SESSION_ID
```

Several matches, an unknown name, a number such as `37` that fits several open
tasks or a missing session id end with exit code 2 and a message. After
`--resume` the environment variable may hold an old id, which is why the hint of
the hook passes `--session`. A project has no step, so its session is named by
the project alone.

In a Documentation Repo setup [adds both hooks](#hooks-and-merge-rule) to
`.claude/settings.json`. In a single repository, add them yourself:

```json
{
  "hooks": {
    "UserPromptSubmit": [
      {
        "hooks": [
          { "type": "command", "command": "bun \"$CLAUDE_PROJECT_DIR/.agentic-factory/bin/task.ts\" hook", "timeout": 5 }
        ]
      }
    ],
    "PreToolUse": [
      {
        "matcher": "Skill",
        "hooks": [
          { "type": "command", "command": "bun \"$CLAUDE_PROJECT_DIR/.agentic-factory/bin/task.ts\" hook", "timeout": 5 }
        ]
      }
    ]
  }
}
```

The hook uses `CLAUDE_PROJECT_DIR` to find the main checkout, so a `cd` into
another repository does not misplace the file. Copilot and Codex have no hook.

## Open Tasks and Sessions

`task.ts list` shows every open task, what comes next and which sessions work
on it. It reads only and writes nothing, so it is safe in any folder of the
project:

```text
bun .agentic-factory/bin/task.ts list
```

```text
Waiting for you
  37-mcp-projekte                       plan          Approve the plan, then task.ts start
  47-sessions-zuordnen-tasks-auflisten  design        Clear the questions, then /create-structure-outline
    Session "47-sessions-zuordnen-tasks-auflisten: design" (idle)

Running
  deadman-haakon                        implementing  Session "deadman-haakon: implement p2"  [PR #45 merged]

Paused
  40-beispiel                           blocked

Sessions without a task
  werkbank-3b (idle)
```

`done` and `cancelled` tasks are not listed. The group follows from the state
and the sessions linked to the task:

| Group | Condition |
| --- | --- |
| Paused | the state is `blocked` |
| Running | at least one linked session is `busy` |
| Waiting for you | every other open task, with the next action for its step |

The next action follows the [workflow](#workflows). For `freestyle`: `captured` and
`questions` `/create-research`, `prd` `/create-tech-design`, `tech-design`
`/create-structure-outline`, `research`
`/create-design-discussion`, `design` clear the questions and run
`/create-structure-outline`, `outline` `/create-plan`, `plan` approve the plan
and run `task.ts start`, `implementing` continue with `task.ts start`, `review`
fix the open defects of the review if there are any and continue with
`agentic-factory run`, `pr`
continue with `agentic-factory run` or review and merge the pull request,
`acceptance` accept it and set the state to `done`.

Sessions come from `claude agents --json`, so only Claude Code sessions that run
now appear, and only those whose folder lies in the project. A session counts
for the task of its last entry in `.agentic-factory/sessions.jsonl`
(see [Session Names and Task Links](#session-names-and-task-links)). A session
linked to a project has its own group, **Projects**. A running session with no
link, or linked to a task that is closed, is listed under **Sessions without a
task**.

- **Pull requests.** A task bound to repositories and a branch
  (`task.ts bind`) shows the pull request of that branch at the end of its line:
  `[PR #45 merged]`, `[PR #7 open]`, `[PR #8 draft]`, `[PR #9 closed]` or
  `[no PR]`. With several bound repositories each entry names its repository.
  The list asks `gh pr list` once per repository on `github.com`, for open tasks
  only. If `gh` is missing, not logged in, fails or does not answer within ten
  seconds, the entry reads `[PR unknown]` and the list stays complete. The
  repositories of a workspace may belong to different GitHub accounts: name the
  account in `workspace.json` (see [Repository account](#repository-account)).
- If `claude` is missing, fails or does not answer within ten seconds, the tasks
  are still listed, followed by "Sessions unknown".
- A task whose `status.json` cannot be read is listed with the error; the list
  does not stop.
- If the host is Claude Code and `.claude/settings.json` (or
  `settings.local.json`) holds no `task.ts hook` entry, the list says so and
  points to this README. The list itself never changes the file.

## BA Test Flow

Business analysts (BAs) plan acceptance tests inside the task. In the analysis
phase, once the task has a PRD or a design discussion, `/create-test-plan`
writes `tasks/<slug>/NN-test-plan-<description>.md`: test goals, scope, and
test cases with story, priority, preconditions and steps, each step as
`<action> -> <expected result>`. The plan is the single source of the test
flow and is committed with the other task artifacts. The BA guide is installed
with the skill at `<skills-dir>/create-test-plan/references/ba_guide.md`.

After a peer confirmed the PRD or design discussion, the same skill transfers
the cases to test management (first Zephyr, through the session's Jira MCP
tools). It shows a preview, writes only after the BA confirms it, and records
the case-to-key mapping, the gate and any gaps in the plan's `Zephyr Sync`
section. The team-shared config `.agentic-factory/test-management.json` is
proposed by exploring the connected system, confirmed once by a team member
and committed; the toolkit installer does not write it. Each system is
described by an adapter that declares which contract operations it supports.

At acceptance, `/run-acceptance` guides the BA through the synced cases step by
step in chat. Each result, comment and screenshot goes into
`tasks/<slug>/NN-test-run-<run-id>.md` and `tasks/<slug>/evidence/<run-id>/`
right away, and the run is documented as a Test Execution with step results.
A case changed after its transfer is not runnable until it is transferred
again. Operations the system cannot perform are listed under `Gaps` in the run
record and reported. A failed step leads to a bug proposal; only a proposal
the BA confirms creates a Jira bug linked to the story and the execution, and
the BA then continues or aborts the run. A retest is a new run: the skill
suggests the failed and aborted cases of the last run, links the bugs the BA
names as fixed to the new execution, and records the retested run in
`retest_of`. Earlier run records stay unchanged. `run-acceptance` carries its
own copies of the contract and adapter references; a test keeps them
identical.

## Knowledge Skills

Two skills keep a team's knowledge in the
[Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format)
(OKF v0.3), a directory of Markdown files with YAML frontmatter:

| Skill | Use |
| --- | --- |
| `okf-generate` | Knowledge in: finds duplicates, writes or updates a concept, its `index.md` and `log.md` entries, and validates the bundle |
| `okf-consume` | Knowledge out: answers a question from the bundle with its sources, their status and freshness; reads only |

Both read the bundle's own rules first, for example `templates/README.md`, and
these win over the skill. A new [Documentation Repo](#documentation-repo) is such
a bundle, with its rules in `templates/README.md`. In a repository without a
bundle, `okf-generate` proposes a root and a small tree and waits for approval.
The scripts run once on `knowledge/` and once on `projects/`.

The scripts `scan.py` and `validate.py` need Python 3.9 or later and PyYAML;
setup does not check or install either. Without them the skills read the
`index.md` files and check the rules by hand, but
[`knowledge.ts save`](#checked-before-it-is-pushed) commits nothing.

### Pages a session starts with

In a Documentation Repo with Claude Code every new session, also one of the
factory, knows from the start which pages there are. A [hook](#hooks-and-merge-rule)
runs `bun .agentic-factory/bin/knowledge.ts index`, which prints the rules and then
the pages below `knowledge/` by folder:

```text
Team knowledge. Read a page before you rely on its topic; code wins over a page.
Subagents do not see this list: name the pages they need in their task.
If a person makes a lasting decision about the domain that helps with other tasks too and
that the code does not show, record it now with okf-generate, then run `knowledge.ts save`.
A choice about only the current piece of work is not one; in doubt record nothing.
Personal preferences stay in your own memory.

knowledge/decisions/
- 0014-queue.md: Why orders go through a queue.

knowledge/products/shop/
- product.md (draft): What the shop does and who looks after it.
```

- A page needs a `type` in its frontmatter. Pages with `status: deprecated`,
  `index.md`, `log.md` and everything in `projects/` are left out. A page whose
  frontmatter cannot be read is only missing in the list; `validate.py` names it.
- The text stays below 9,500 characters, because Claude Code shows only a preview
  of a hook output above 10,000. When it gets longer, the descriptions are cut to
  80 characters. If that is not enough, the largest folders become one line
  each: `knowledge/notes/: 34 pages, see index.md`.
- A session of the factory does not get the rule to record decisions, because nobody
  decides there.
- When the config of the ticket system lacks the parts for [the ticket for what stays open](#the-ticket-for-what-stays-open),
  one more sentence says so.
- The hook runs at the start, after `/clear` and after a compaction, not when a
  session is resumed.
- Without `knowledge/` it prints nothing, and an error never holds up a session.

`/create-research`, `/create-plan` and `/review-implementation` read the pages that
fit the topic and name them as a source, also when the factory starts them. The code
wins over a page: a contradiction stands in the research, the plan or the notes of the
review, and the page stays as it is. Sub-agents do not see the list, so these skills
name the fitting pages in their task.

### Decisions are recorded without a request

When a person makes a lasting decision in a conversation, Claude records it with
`okf-generate` and pushes it with `knowledge.ts save`. `/iterate-design-discussion` and
`/iterate-prd` check every resolved question the same way, after the document is updated.
Nobody has to ask for it, and nobody confirms the entry first. All three points have to
hold, otherwise nothing is recorded:

1. It is a rule, a requirement or a reason of the domain that the code does not show.
2. It helps with other tasks too.
3. A person decided it, or it has another source.

"One line per task on the invoice, rounded half up" goes in, the order of chapters in one
document does not. The page names the date and who decided, and the ticket when the
decision is not implemented yet. When you ask for an entry yourself, it only needs a
source and must not hold a secret. The points stand in the skill `okf-generate`; a team
adds rules of its own in `templates/README.md`.

### Checked before it is pushed

The CI of a Documentation Repo runs only after a push to its default branch. So a script
checks changed pages first:

```bash
bun .agentic-factory/bin/knowledge.ts save knowledge/notes/export.md log.md
```

It commits exactly the files you name and pushes the default branch, with every commit there
that is not pushed yet. When somebody else has pushed in the meantime, it merges
`origin` first; two new entries in `log.md` both stay, thanks to the
[merge rule](#hooks-and-merge-rule). The message comes from the titles of the pages:
`knowledge: Export of orders`. It pushes as the `account` of the repository in
`workspace.json`. When something is wrong, it prints one line for each
problem, commits nothing and ends with 1:

| Rule | What has to be right |
| --- | --- |
| `paths` | Only files in `knowledge/` and `log.md`, no folders and no symbolic links |
| `secrets` | `gitleaks` finds nothing in the new lines. A `.gitleaks.toml` in the root counts. The output names line and rule, never the secret |
| `format` | `validate.py` of `okf-generate` finds no error in the named files below `knowledge/`; its warnings do not count |
| `links` | Links to files lead to something that is in Git after the commit, also in `projects/`. A new page that another one links to has to be named as well. URLs, anchors and code are not checked |
| `tools` | `gitleaks`, Python and PyYAML are installed. `agentic-factory check` shows a `warn` line when one is missing; runs go on without them |

`paths`, `tools` and `secrets` come first: when one of them fails, the later rules wait.
`knowledge.ts check <file>...` only checks. `save` does nothing in a session of the factory.

### Care of the pages

```text
agentic-factory maintain
```

Called in the checkout of the Documentation Repo, the [installed factory](#installing-the-factory) looks through the
pages below `knowledge/` once, with one Claude Code session (Opus) and the skill `/maintain-knowledge`. The session
corrects dead links, doubled dates in `log.md`, pages past their `stale_after`, contradictions, duplicates, and
statements about the code that no longer hold. Pages that no longer meet the
[three points](#decisions-are-recorded-without-a-request) become `deprecated`; none is deleted. What only a person
can decide, for example when the code contradicts a decision, stays as it is and becomes an open question.

Several people can work with the same Documentation Repo, so the computer first reserves in Git: it commits
`.agentic-factory/knowledge-maintenance.json` and pushes it to the default branch, never with force. Of two such
pushes on the same state origin takes only one. While a reservation without a result is younger than 24 hours,
`maintain` on another computer names who has it and ends. After that the other one takes over, and the first throws
its changes away when it comes back. On one computer a second `maintain` for the same workspace is refused.

The session works in `worktrees/.knowledge/`, a worktree of what origin has, and reads the code of the own
repositories in `worktrees/.read/.knowledge/`. Your checkout stays as it is and gets the commit with its next merge
of origin. A repository that is not cloned or cannot be fetched is left out, and the result names it. Both folders
are removed at the end, however it ends.

Then a script checks everything the session has changed since the reservation, also what it committed itself: the
[rules above](#checked-before-it-is-pushed), at most ten pages without counting `index.md` and `log.md`, and no
deleted page. Pages and result reach the default branch as one commit. When somebody has pushed meanwhile, the pages
go on top of that and are checked again. One violation throws away all pages, and only the result `failed` with the
reason is pushed.

| End | Meaning | Exit code |
| --- | --- | --- |
| `clean` | nothing was wrong | 0 |
| `changed` | pages are corrected | 0 |
| `questions` | there is something to decide, listed as `open`; pages can be corrected too | 0 |
| `failed` | the session or the check has failed; no page has changed | 1 |
| `held` | another computer has reserved; no session has started | 1 |
| `lost` | another computer has taken over meanwhile; nothing of this one is pushed | 1 |
| `quota`, `stopped` | the usage limit is reached, or somebody has stopped it. The reservation stays, and the same command begins again with a new session | 1 |

The first four stand in `knowledge-maintenance.json`, with who, where, when and the open questions. `maintain` does
not start (exit 2) without `gitleaks`, Python and PyYAML, without a deny list, when skills and factory
[do not fit together](#from-label-to-pull-request), without a page, and in a session of the factory. The time limits
are those of [`implement`](#unattended-run). It can run beside the tasks of the service.

**Once a week the service does this by itself**, for every [added workspace](#from-label-to-pull-request) that is in
order and has a page. In each round it looks whether the last care, also one by hand or one that has `failed`, ended at
least seven days ago. What the clone knows of origin answers that; only when a care seems due does the service ask
origin, at most once an hour. So of several computers that work for the same Documentation Repo exactly one does it
each week. A care runs beside the tasks, one workspace at a time. None begins while the quota is used up, and the
service changes to another version only after its end. When the service is ended in the middle or the quota runs out,
the reservation stays, and the same computer begins again within 24 hours with a new session. A care that cannot begin
or push is tried again after an hour. `status` shows the care at work or how the last one ended.

#### The ticket for what stays open

Everybody can see in the ticket system what a care leaves to a person. There is at most one open ticket for each
Documentation Repo, found by its own label, in the examples `factory:knowledge` and `factory-knowledge`:

| The care ends | No ticket is open | One is open |
| --- | --- | --- |
| as `failed`, or with open questions | the factory opens it, with the reason or the questions | it comments there |
| with nothing open | nothing happens | it comments and closes it, by the status of `merged` in the config. Without that status it only comments |

- **Answer the questions in a session with Claude,** which [records what you decide](#decisions-are-recorded-without-a-request).
  The next care closes the ticket.
- **The factory never starts a run for this ticket,** also when somebody releases it or it is assigned to you. Create a ticket of
  its own when a question becomes a task.
- **The result does not depend on it:** it is on the default branch already. When the ticket system does not answer, the service
  tries again in every round, also after a restart; `status` names the reason as the last error. What the ticket system refuses for
  good is named once.
- **It needs `knowledge` and the call `create`** in the [config](#config-of-the-ticket-system). Without them the care works all the
  same, and nothing is held up. `check` shows a `warn` line, and the list of pages at the start of a session names what is missing, so that Claude tells you.
  `/setup` adds both. A missing label is a `warn` line too.
- `agentic-factory maintain` by hand writes to the same ticket. Without a config there is none.

## Who Runs Which Skill

The role scenario guide shows product owners, business analysts, testers and
developers who starts which skill, in which repository, and when the task is
handed over to development. It explains the simple route through a design
discussion and the complex route through research and a PRD, with criteria
for choosing between them. The guide is `docs/role-scenarios.md` in the
toolkit source; it is not part of the installed package.

## Team Workspace

The `workspace` mode keeps a team's own repositories and other products'
repositories side by side in one persistent folder. By default that folder is the
[Documentation Repo](#documentation-repo) itself:

```text
<workspace>/
├── index.md, log.md                entry page and log of the knowledge bundle
├── knowledge/                      what the team knows, by area
├── projects/<slug>/                work that spans several tasks
├── tasks/<slug>/                   task artifacts of the Documentation Repo
├── templates/                      rules of the bundle and one template per type
├── WORKSPACE.md                    generated map of the repositories (name set by index_file)
├── repos/<repository>/             own repositories; main checkouts stay on main
├── refs/<repository>/              reference repositories; read-only, fast-forward only
└── worktrees/<repository>/<slug>/  one worktree per task
```

A new workspace from a missing folder, with a new Documentation Repo, one code
repository and one reference repository:

```text
agentic-factory setup /path/to/team-docs --mode workspace \
  --workspace-repo product-a=https://git.example/product-a.git:own \
  --workspace-repo producer-x=https://git.example/producer-x.git#main:reference
```

An existing repository can be set up the same way with the repository as path;
setup never moves it.

- On a path without a repository, the path is the Workspace Root. For an
  existing repository, `--workspace-root PATH` sets the root. Without it setup
  proposes the repository itself for the role `documentation`, and for `own` the
  parent of `repos/` when the repository lies there; otherwise it asks.
- `--workspace-repo NAME=URL[#BRANCH][:documentation|own|reference]` is
  repeatable; branch `main` is the default, and so is the role: `own` in a
  Documentation Repo workspace, `reference` next to an `own` Primary
  Repository. URLs may be
  remote, `file://` or absolute local paths. Interactive first setup asks for
  further repositories by URL (see [Repositories](#repositories)).
- The preview lists the `workspace.json` diff; after approval setup writes the
  files and runs `workspace.ts sync` once, which creates the folders, clones
  the listed repositories and writes the workspace map.
- To add or remove a repository later, use the [rerun menu](#rerun-menu), the
  flags, or a reviewed, committed change of `.agentic-factory/workspace.json`.
  Being listed there authorizes cloning. Removing an entry leaves its clone in
  place.

`bun .agentic-factory/bin/workspace.ts sync` clones missing repositories and
fast-forwards existing ones; a clone with local changes, on another branch or
diverged is left unchanged and reported. `status` shows path, branch, commit
and ahead/behind for each clone.

To give the whole team the same commits, lock the workspace and commit the
lock file:

```text
bun .agentic-factory/bin/workspace.ts sync --lock
git add .agentic-factory/workspace.lock.json && git commit -m "Lock workspace"
```

`sync --lock` first syncs as above, then writes
`.agentic-factory/workspace.lock.json` with the branch and commit of every other
listed repository (the checkout holding the lock is not listed in it). It
writes nothing when a repository could not be synced or has commits that are
not on `origin/<branch>`, because others could not fetch them; push those
first. A lock with the same commits stays unchanged.

`sync --locked` brings each repository to its locked commit instead of the
branch tip. A missing clone is cloned with its branch starting at the locked
commit (still tracking `origin/<branch>`); an existing clone is fast-forwarded
up to the locked commit, never past it. The script never moves a branch back:
a clone ahead of the lock or diverged from it is reported and left unchanged,
and the run exits with status 1. Repositories added to `workspace.json` after
the lock are synced as usual and marked as not in the lock. A later plain
`sync` fast-forwards to the branch tips again. The lock pins whole
repositories for the team; `tasks/<slug>/refs.lock` (below) pins only the
reference repositories for one task.

With the workspace location, `worktree.ts <slug>` first syncs (a failed sync
creates nothing), then creates the worktree and writes
`tasks/<slug>/refs.lock` with the commit and relative path of every reference
repository; an existing lock stays unchanged. `--no-sync` skips sync and lock.

## Documentation Repo

A team can make its Primary Repository a Documentation Repo: the one place
for the team's skills, settings, knowledge, projects and task artifacts. Code
repositories are listed next to it with the role `own` and receive no toolkit
files; they are only cloned.

Repository roles in `.agentic-factory/workspace.json`:

- `documentation`: the Documentation Repo. At most one entry, and it is always
  the Primary Repository (the checkout that carries the toolkit files).
- `own`: a team repository. Without a `documentation` entry, the Primary
  Repository is an `own` entry, as in 1.1.0.
- `reference`: another product's repository, read-only for agents.

The Documentation Repo has a fixed layout:

```text
team-docs/
├── .claude/skills/       managed by the installer (the host's skill folder)
├── .agentic-factory/     workspace.json, project.json, worktree.json, managed.json,
│                         bin/; local.json holds personal settings and is Git-ignored
├── CLAUDE.md             orientation file, created once (AGENTS.md for Copilot
│                         in VS Code and Codex CLI)
├── index.md, log.md      entry page and log of the knowledge bundle
├── knowledge/            products/, platform/, decisions/, runbooks/ and notes/
├── projects/<slug>/      project.md of a project that spans several tasks
├── tasks/<slug>/         task artifacts, created by the skills
└── templates/            README.md with the rules of the bundle, and one
                          template per type
```

By default it is also the [Workspace Root](#documentation-repo-as-workspace-root)
and holds `repos/`, `refs/` and `worktrees/`.

- The installer creates an empty knowledge bundle in the
  [Open Knowledge Format](#knowledge-skills) once, when the repository first
  becomes the Documentation Repo, as new files in the reviewed preview:
  `index.md`, `log.md`, `knowledge/`, `projects/`, `tasks/index.md` and
  `templates/`. They are not recorded in `managed.json`: the installer never
  updates or deletes them, and a team that removes one does not get it back.
- What already exists under one of these six names stays as it is. Setup then
  adds no file there, creates the others and prints, for example,
  `skipped: knowledge already exists and stays unchanged; setup adds no bundle files there`.
  When `templates` is skipped, put the rules of your bundle in
  `templates/README.md`, because the orientation file names it.
- The installer creates the setup host's orientation file in the same way,
  when the repository first becomes the Documentation Repo and has no such
  file yet: `CLAUDE.md` for Claude Code, `AGENTS.md` for Copilot in VS Code
  and Codex CLI (see [Hosts and Limits](#hosts-and-limits)). The host loads it
  in every session opened in the Documentation Repo, with or without a skill.
  It holds
  pointers only: the workspace map, `workspace.ts status`, the code
  repositories' own instructions, the places of knowledge and projects with the
  rules in `templates/README.md` and the two [knowledge skills](#knowledge-skills),
  the search boundary for code, the rule that another task's worktree is out of
  scope unless the user names it, and the `task start` command. Its paths and the name of the map are those of the
  layout you have chosen. When the file already exists, setup proposes its
  current content plus an appended orientation section as an optional diff.
  Declining it leaves the file unchanged and setup continues; a rerun does
  not propose it again (see
  [Approvals, Updates and Conflicts](#approvals-updates-and-conflicts)).
  Only the founder's setup host gets the file; a member who joins with
  another host gets none, because the repository is already the
  Documentation Repo.
- For Claude Code, setup adds [hooks and a merge rule](#hooks-and-merge-rule) to
  `.claude/settings.json` and `.gitattributes`.
- Task artifacts stay in the Documentation Repo on its listed branch. Code
  changes happen only in `worktrees/<repository>/<slug>/` of a code
  repository; the workspace map states both rules for agents.

The first team member names the URL of the team's repository, lists the code
repositories, then commits (unless setup has already made the
[first commit](#first-commit)) and pushes the result:

```text
agentic-factory setup /path/to/team-docs \
  --mode workspace --primary-repo https://git.example/team-docs.git \
  --workspace-repo product-a=https://git.example/product-a.git:own
git -C /path/to/team-docs add -A
git -C /path/to/team-docs commit -m "Add agentic-factory setup"
git -C /path/to/team-docs push
```

A second member clones the Documentation Repo and runs `sync`, or joins through
its URL alone, without `--host`; see [Joining a Workspace](#joining-a-workspace):

```text
agentic-factory setup /path/to/team-docs \
  --mode workspace --primary-repo https://git.example/team-docs.git
```

Interactive first setup asks "Is this repository the Documentation Repo?"
once for a new or an existing Primary Repository; Enter means yes, "no" gives
`own`. A repository cloned from a URL is the Documentation Repo without a
question. `--primary-role` answers the question; without it, non-interactive first
workspace setup uses `documentation`.
**Breaking change in 1.3.0:** up to 1.2.x the default was `own`; pass
`--primary-role own` to keep that behavior. The flag applies
only in workspace mode and sets the role of a Primary Repository that
`workspace.json` does not list yet; setup stops instead of changing the role
of a listed one, except for the conversion `own` to `documentation` (see
[Converting an Installation](#converting-an-installation)). Joining takes the role
from the committed `workspace.json`. With `--layout separate` an interactive run
asks for the role of a cloned repository that has none, after the clone.

### Hooks and Merge Rule

In a Documentation Repo with Claude Code as its host, setup adds these entries to
two files that belong to the team:

| ID in `managed.json` | File | Entry |
| --- | --- | --- |
| `hook:knowledge-index` | `.claude/settings.json` | `SessionStart`: [the pages a session starts with](#pages-a-session-starts-with) |
| `hook:task-prompt` | `.claude/settings.json` | `UserPromptSubmit`: [names and links the session](#session-names-and-task-links) |
| `hook:task-skill` | `.claude/settings.json` | `PreToolUse` for `Skill`: the same for [skills started by Claude](#skills-started-by-claude-and-use-task) |
| `gitattributes:log-union` | `.gitattributes` | `log.md merge=union`: two new log entries are no merge conflict |

- **Once:** `managed.json` records each ID under `entries`. An entry you remove
  or change stays that way. To get one back, delete its ID there and run setup again.
- **Only additions:** the other lines of the file keep their formatting. An
  existing file changes only after the approval of its diff, or with
  [`--approve-managed`](#non-interactive-use). That is how the
  [update by the factory](#skills-and-scripts-of-the-workspaces) brings them.
- **Your open changes come first:** `--approve-managed` leaves out a file with
  uncommitted changes, because nobody looks at the diff.
- **No duplicates:** an entry you have made by hand is found and only recorded. The
  same goes for a merge rule of your own for `log.md`.
- **A file setup cannot change safely,** such as a `settings.json` with invalid JSON,
  stays as it is. Setup says so, does the rest, and tries again the next time.
  Until then `agentic-factory check` shows a `warn` line with the command. Runs of the
  factory go on without the entries.

A session that is already open does not know new hooks; start a new one. Installers
up to 3.1.0 stop at a `managed.json` with `entries`.

### Documentation Repo as Workspace Root

By default the Documentation Repo's own Git root is the Workspace Root, so a team
keeps one folder: the Documentation Repo with `repos/`, `refs/` and `worktrees/`
inside it.

```text
<doc-repo>/                         Workspace Root and Documentation Repo
├── index.md, log.md                entry page and log of the knowledge bundle (versioned)
├── knowledge/                      knowledge (versioned)
├── projects/<slug>/                projects (versioned)
├── tasks/<slug>/                   task artifacts (versioned)
├── templates/                      rules and templates of the bundle (versioned)
├── WORKSPACE.md                    workspace map (Git-ignored; name set by index_file)
├── repos/<repository>/             own repositories (Git-ignored)
├── refs/<repository>/              reference repositories (Git-ignored)
└── worktrees/<repository>/<slug>/  one worktree per task (Git-ignored)
```

```text
agentic-factory setup /path/to/doc-repo --host claude-code \
  --mode workspace --non-interactive --authorize
```

The call is the same for a missing or empty folder, a folder with files and an
existing repository. A `.gitignore` or an orientation file that is already there
changes only with your approval, see [Non-Interactive Use](#non-interactive-use).
`workspace.json` names the repository after its origin URL, else after the folder;
for a new one `--primary-name` sets another name.

- **Condition.** The layout applies only when the Workspace Root is exactly the
  setup target and the target's role is `documentation`. For an `own`
  repository the root inside the repository stays refused, as does a root in a
  subfolder of any repository.
- **`.gitignore`.** Setup proposes ignore rules for `/repos/`, `/refs/`,
  `/worktrees/` and the workspace map, next to `local.json`, for your
  approval. `sync` checks all rules first and stops without creating anything
  when one is missing, so clones and worktrees never show up in `git status`
  of the Documentation Repo. `worktree.ts` checks the rule for its own
  worktree folder (also with `--no-sync`); the other rules are the job of
  `sync`, which it runs first by default.
- **Tracked paths.** Setup and `sync` refuse, before writing or creating
  anything, when Git tracks the workspace map file or anything below `repos/`,
  `refs/` or `worktrees/`: an ignore rule does not protect tracked files, and
  the map would overwrite your file. When Git tracks a file with the name of the
  map, choose another name with `--workspace-index-file <NAME>`.
- **Texts.** The workspace map names `tasks/<slug>/` in the root instead of a
  path under `repos/<doc>/`.
- **Limits.** Nothing is moved: switching an existing workspace to this layout
  means moving the clones yourself, then running setup with the new root; the
  orientation file keeps its paths until you change them there. An
  old workspace map is left in place and reported, but only when it is a
  toolkit-generated map (recognized by its generated header) that Git does not
  track; `sync` never deletes it.
- **`index_file`.** The field `"index_file"` in `workspace.json` names the
  workspace map. Setup writes `WORKSPACE.md` there when it creates a workspace or
  [converts an installation](#converting-an-installation) without the field; set
  another name with `--workspace-index-file NAME`. It is a plain file name of
  letters, digits, `.`, `_` and `-` that ends in `.md`, does not start with `.`
  and is not `index.md` or `README.md` (any case). In an older workspace without
  the field the map is `INDEX.md`; updating and joining keep that name and the
  bytes of `workspace.json`. `INDEX.md` cannot be set as a value: on macOS and
  Windows it is usually the same file as the `index.md` of the bundle.
- **Your own file in the place of the map** stops the first setup, before it
  writes a file, and `sync`, before anything is cloned or overwritten, in both
  layouts. Choose another name for the map with `--workspace-index-file NAME`.
  When the message of `sync` says so, also remove the line of the old name from
  `.gitignore`, or Git keeps hiding your file.

### Separate Workspace Root

The Workspace Root can also be a plain folder around all repositories, with the
Primary Repository in `<workspace>/repos/<name>/`. Use it when no repository
should lie inside another one. The knowledge bundle of a new Documentation Repo
then lies in `repos/<name>/`, the workspace map in `<workspace>/`. For a code
repository as the Primary Repository (role `own`) it is the only layout.

```text
# a new Documentation Repo; to clone one, --primary-repo URL instead of the name
agentic-factory setup /path/to/workspace \
  --mode workspace --layout separate --primary-name team-docs

# a code repository as the Primary Repository
agentic-factory setup /path/to/workspace \
  --mode workspace --primary-role own --primary-name product-a

# an existing Documentation Repo
agentic-factory setup /path/to/workspace/repos/team-docs \
  --mode workspace --workspace-root /path/to/workspace
```

- `--layout separate` applies only to a path without a repository; an existing
  one takes `--workspace-root`. A new repository needs a name.
- The layout is a personal setting in `local.json`. To join in this layout, add
  `--layout separate`, or `--primary-role own` when the list names no
  Documentation Repo. A clone in which only `sync` runs always becomes the
  Workspace Root itself.
- When joining, a fresh clone whose folder name from the URL differs from the
  documentation repository the list names, else from its single own repository, is
  renamed. Setup stops instead when that folder already exists, or when the list
  names no Primary Repository unambiguously.
- Existing workspaces in this layout stay as they are with every update.

### Repository account

A workspace may hold repositories of several GitHub accounts. Each entry of
`workspace.json` takes an optional `"account"`, the GitHub login that owns the
repository (letters, digits, `-` and `_`, at most 39 characters, not starting
with `-` or `_`):

```json
{ "name": "app", "url": "https://github.com/alice/app.git", "branch": "main", "role": "own", "account": "alice" }
```

`task.ts list` uses it for the pull request of a task: it fetches the token with
`gh auth token --user <account>` and gives it, as `GH_TOKEN`, to the one
`gh pr list` call only. If that account is not logged in, the pull request is
unknown; no other account's token is tried, the active account is never
switched, and the token is never printed or stored. Without `account`, `gh`
runs as it is configured. `workspace.ts sync` clones and fetches each repository at
`https://github.com/` with the token of its account, so one call reaches the private
repositories of several accounts; when `gh` does not know the account, Git logs in as configured.
The [factory](#from-plan-to-pull-request) gives
the token in the same way to each Git and `gh` call on that repository and does
not start without it. Add the field by hand; it is optional, a
`workspace.json` without it keeps its bytes, and `--workspace-repo`, a role
change or a repeated name keep an existing `account`. The next setup run records
the edited file like any hand edit of a managed file.

### Converting an Installation

A single-repository installation (worktree location `repo`, `home` or
`custom`) or a workspace whose Primary Repository is `own` converts to a
documentation workspace from the rerun menu ("make this the Documentation
Repo"). The action explains the change and names the Workspace Root before it asks
for your yes: the repository itself, or the root a workspace already has. Then it
asks for code repositories with the defaults of a Documentation Repo (`own`). The
repository itself is never moved; the workspace map records its path. The usual
preview and approvals follow: new team files (the knowledge bundle without the
names that [already exist](#documentation-repo), the orientation file,
`workspace.json`, `project.json`), the diffs of existing files
(`managed.json`, `.gitignore`) and the workspace folders and clones created by
the sync after the apply. Skill files stay unchanged.

The flag equivalent is `--primary-role documentation` on an existing
installation; it converts instead of stopping. Add `--workspace-root PATH` for a
[separate Workspace Root](#separate-workspace-root). The reverse
(`documentation` to `own`) is refused.

### Team Settings

The first setup of a Documentation Repo writes the team settings to
`.agentic-factory/project.json`. The file is managed like `workspace.json`:
it appears in the reviewed preview, its hash is recorded in `managed.json`,
and the team commits it.

```json
{
  "schema_version": 1,
  "hosts": ["claude-code"],
  "skills": ["setup-worktree"],
  "branch_prefix": ""
}
```

| Setting | Scope | Where | Default |
| --- | --- | --- | --- |
| Repositories, roles, branches | team | `workspace.json` | none |
| Host | team, one per team | `project.json` `hosts` (exactly one entry) | `--host` or the answer at first setup |
| Optional skills | team | `project.json` `skills` (validated against the host's optional skills) | `setup-worktree` |
| Task branch prefix | team | `project.json` `branch_prefix` | empty |
| Worktree bootstrap steps | team | `worktree.json` | none |
| Code repository bootstrap steps | team | `worktree-repos/<name>.json` | none |
| [Ticket system](#config-of-the-ticket-system), time limits of the factory service | team | `config.json`, written by `/setup` | none |
| Workspace root, worktree location | personal | `local.json` (Git-ignored) | set by setup, by joining or by the first `sync` of a clone |

- A joining member takes the host and the optional skills from
  `project.json`, so the generated skills are byte-identical to the first
  member's. A `--host` or `--include-optional` that differs from the team
  settings stops setup before any toolkit file is written. Join with
  `--primary-repo` to skip the host question: an interactive setup asks the
  host before it asks for the URL, and the team host then replaces that
  answer with a note.
- `local.json` holds no host while `project.json` exists; the installed
  `worktree.ts` reads the host from `project.json` and falls back to
  `local.json` for installations without it.
- Change the host or the optional skills through the rerun menu's change
  settings. The `project.json` diff is shown before it is written, and the
  result is a commit the team reviews like any other change.
- `branch_prefix` is kept as committed; setup does not ask for it. A task's
  branch is `branch_prefix` plus the task slug, for example `feature/` gives
  `feature/order-export`.
- A malformed or invalid `project.json` stops setup and join with the reason.

The toolkit knows every settings file in `.agentic-factory/`: `workspace.json`,
`project.json`, `worktree.json`, each `worktree-repos/<name>.json`, the
skill-owned `test-management.json`
(written by `/create-test-plan`, optional), `config.json` ([ticket system and time limits of the service](#config-of-the-ticket-system),
written by `/setup`, optional), `workspace.lock.json` (written by
`workspace.ts sync --lock`, optional) and the personal `local.json`
(checked only for being Git-ignored). A join and a rerun list each invalid
file and each missing required file under "Settings need attention" and
continue. They also warn when `managed.json` was written by a newer toolkit
than the one running; rewriting the managed files with the older version
then needs an explicit approval.
`bun .agentic-factory/bin/workspace.ts status` prints the state of every
settings file and the toolkit version that wrote the managed files.

### Code Worktrees

The Documentation Repo stays on its listed branch and never gets a task
worktree. Code changes happen in a worktree per code repository, created from
the Documentation Repo's checkout for a task that has a `status.json`:

```text
bun .agentic-factory/bin/worktree.ts order-export --repo product-a
bun .agentic-factory/bin/worktree.ts order-export --repo service-b
```

- `--repo <name>` names an `own` repository of `workspace.json`; without it,
  and for the `documentation` or a `reference` repository, the script stops
  and creates nothing.
- The worktree lies at `worktrees/<name>/<slug>/` on the task's branch:
  `branch_prefix` plus the slug for the first repository, the bound branch for
  every later one. A second repository can join a task at any time.
- The script syncs the workspace first, then records the binding in
  `tasks/<slug>/status.json` with `task.ts bind`.
- The code worktree gets no `tasks/` folder. Task artifacts and `refs.lock`
  stay in the Documentation Repo's `tasks/<slug>/`; the lock's paths are
  relative to the Documentation Repo.
- Each code repository's bootstrap steps live in
  `.agentic-factory/worktree-repos/<name>.json` of the Documentation Repo,
  with the same `copy` and `commands` lists as `worktree.json`. Files are
  copied from the code repository's main checkout. A clone exists only after
  the sync, so setup proposes the detected steps right after it, in the same
  run, for repositories cloned or switched to `own` in that run. They are
  stored through one follow-up plan with its own preview and approval, and only
  when confirmed. A later rerun proposes them for other clones; an existing
  file is kept.
- Later code repositories added through the rerun menu or `--workspace-repo`
  are `own` by default, so `worktree.ts <slug> --repo <name>` works at once;
  the next steps name that command for each new source repository.

In a Documentation Repo, `create-plan` gives every plan phase a
`Repositories:` line and a `Verification:` list with one command per code
repository.

### Task Sync Check

Every task skill starts with `bun .agentic-factory/bin/task.ts check <slug>`.
You can run it yourself at any time.

| Finding | Level | Offered fix |
| --- | --- | --- |
| Bound worktree missing | blocks (exit 2) | recreate from the local branch, else take over the pushed `origin/<branch>`; never a fresh branch |
| Bound worktree on another branch | blocks (exit 2) | `git switch <branch>` in the worktree, only with a clean tree |
| Base branch moved since the task branch left it | warns (exit 3) | none |
| Code repository's main checkout off its listed branch | warns (exit 3) | none |
| Documentation Repo behind `origin` | warns (exit 3) | none; the line names `git pull --ff-only` |
| Team files on `origin` written by a newer toolkit | warns (exit 3) | none |
| You are not an assignee | warns (exit 3) | none |
| Settings finding (missing or invalid file) | warns (exit 3) | none |

- A skill shows warnings on exit 3 and stops on every other code but 0. Exit 1
  means that the script itself is broken: Bun ends with it, for example when a
  module is missing.
- Without `task.ts` a skill says so and goes on without the task status.
- The check reads local Git state and `git ls-remote`. It does not fetch.
- `--fix` offers each available fix in a terminal. Its Git commands run only
  after `y`. A run without a terminal never fixes.
- If a bound branch is neither local nor on `origin`, it exists only on the
  machine that created the worktree. The check names the responsible person,
  who must push it.
- A recreated worktree does not run the bootstrap steps.

### Two Kinds of Sessions

A Documentation Repo task runs in two kinds of sessions:

- **Planning and acceptance sessions** run in the Documentation Repo's
  checkout. Task capture, research, design, plan, test plan and
  `/run-acceptance` write to `tasks/<slug>/` there, on any host.
  The Documentation Repo's orientation file (`CLAUDE.md` or `AGENTS.md`)
  orients these sessions even without a skill: it points to the workspace map, the
  code repositories and the search boundary.
- **Implementation sessions** also run in the Documentation Repo's checkout,
  on every host. The code worktrees are attached to the session, never opened
  as the session folder. Open them with the start command from the
  Documentation Repo's checkout; `/create-plan` offers it after the plan:

```text
bun .agentic-factory/bin/task.ts start order-export
```

1. The command runs the [Task Sync Check](#task-sync-check). A hard mismatch
   stops it before anything opens.
2. It takes the latest plan, `tasks/<slug>/NN-plan-<name>.md`, or, in a task
   without a plan, the latest structure outline
   `NN-structure-outline-<name>.md`, which `/implement-outline` implements. In
   the [workflow](#workflows) `prd` only the outline counts, also beside a plan;
   without one the command stops. It
   takes its current phase. That is the first `## Phase N:` section with an unchecked
   box, or the phase given with `--phase N`. A phase is finished when every
   box is checked or ✅ stands before the word `Phase` (`## ✅ Phase 1: Export`);
   a ✅ at the end of the title does not count.
3. Every repository on the phase's `Repositories:` line must be bound to the
   task. The start command stops with the `worktree.ts ... --repo` command
   otherwise. It also stops for `Repositories: none` and for a phase without
   the line.
4. It moves the task state to `implementing` and opens the team host from
   `project.json`.

The session opens in the Documentation Repo on every host and the bound code
worktrees are attached:

| Host | Command that opens the session |
| --- | --- |
| Claude Code | `claude '<first prompt>' --add-dir <worktree>... --name '<slug>: implement p<N>' --session-id <id>` |
| Copilot in VS Code | `code . --add <worktree>...`; the first prompt is printed for the chat |
| Codex CLI | `codex '<first prompt>' --add-dir <worktree>...` |

- The skills and the sync check load from the Documentation Repo. The code
  repository's own instructions (`AGENTS.md`, `CLAUDE.md`) do not load there;
  `/implement-plan`, `/implement-outline`, `/iterate-implementation`,
  `/ci-commit` and `/describe-pr` read them in each worktree before the first
  edit and run the plan's `Verification:` commands there.
- The same skills commit code per repository in its worktree and commit
  `tasks/<slug>/` separately in the Documentation Repo. They push nothing.
- That the agent stays inside the attached worktrees is a convention in the
  skill text. The host does not enforce it.
- The first prompt names the plan, the phase, the task folder, the worktrees,
  the branch and the plan's verification commands.
- For Claude Code, `start` names the session `<slug>: implement p<N>`, picks
  the session id itself and appends the link to the task to
  `.agentic-factory/sessions.jsonl` before the start, so it works without the
  hook. If the file cannot be written, `start` prints a warning and starts
  anyway. Copilot and Codex get neither a name nor a link.
- `--print` prints the command instead of running it and changes nothing: no
  host starts, the state stays, and nothing is written to `sessions.jsonl`. The
  printed command has `--name` but no `--session-id`. The check and the summary go to stderr,
  and the command goes to stdout.
- If you open a code worktree directly as the session folder, the toolkit
  skills are not available there, because code repositories carry no toolkit
  files. Use the start command instead.
- The start command needs a workspace whose Primary Repository is the
  Documentation Repo. In other workspaces, open the task worktree directly;
  its skills are committed in the repository itself.
- Whether each host edits files and runs commands in an attached worktree
  without a path prompt has not been runtime-tested yet; see
  `docs/host-compatibility.md`. If a host asks for confirmation per edit, that
  is recorded there.

### Unattended Run

`run`, `implement` and `review` work while nobody is there (Claude Code only). They are
commands of the [installed factory](#installing-the-factory); the project holds only the skills
they use:

| Command | What it does |
| --- | --- |
| `agentic-factory implement <slug> [--phase N]` | implements the open phases, or one of them |
| `agentic-factory review <slug>` | [reviews](#unattended-review) everything the task has changed |
| `agentic-factory run <slug>` | brings the task [to its pull request](#from-plan-to-pull-request) |

Call them anywhere in the checkout of the Documentation Repo. It does not have to be added to the
factory, and the service does not have to run. None of them starts (exit 2)

- while the service works on a task of this Documentation Repo;
- when the skills there are older than the factory or have another
  [contract](#from-label-to-pull-request); the message names the next step;
- in a session of the factory.

Start only one of them at a time, and release no other ticket of this Documentation Repo meanwhile:
runs in one process wait for each other in every clone, two processes do not.

`implement` is the smallest step:

```text
agentic-factory implement order-export [--phase N] [--json]
```

It takes the same document as `task.ts start`. Without `--phase` one session implements
every open phase: a phase whose title carries no ✅ and that is not fully checked
off. All worktrees bound to the task are attached, a phase with
`Repositories: none` is left to the skill, and a named repository that is not
bound stops the run before it starts. With `--phase N` it implements that phase
with its worktrees. The session is one Claude Code session with Opus and the
prompt `/implement-plan tasks/<slug>/<plan> all open phases, unattended run`
(`phase <N>` in place of `all open phases` with `--phase`, `/implement-outline`
for an outline). Every session gets the
rules for unattended sessions: ask nothing, commit on the task branch only,
never push or open a pull request, do not commit the task folder. The session
needs `.claude/factory.settings.json` with a deny list; without it the run
ends as `session_failed`.

The words `unattended run` in the prompt switch on the section "Unattended Run"
of both implement skills. For each phase the `implementer-agent` implements and
the `tester-agent` tests every checkbox, with at most two rounds of correction.
The session then runs the `Verification:` commands and the automated checkboxes
itself. A passed phase gets one commit per repository, a section in
`tasks/<slug>/NN-test-protocol.md` and only then ✅; manual checkboxes stay
unchecked. A phase that does not pass stays open with its changes uncommitted,
and no further phase starts. Without those words the skills wait for you as before.
In a normal conversation the words change nothing: the section also needs the rules
for unattended sessions, which only the factory gives.

`implement` also does not start when the sync check blocks, a
session of an earlier run of the task is still running, the phase named with
`--phase` already carries ✅, no phase is open or one of the worktrees has
uncommitted changes outside `tasks/<slug>/`. A running session, also one in another checkout of the same Documentation Repo, is named with its PID and the `kill`
command that ends it; this also finds the session a killed script left behind.
It is found on Linux only, through `/proc`: a `claude` process that carries the
mark of an unattended session and a session name `<slug>: …`. A session from
`task.ts start` does not count, and two runs started in the same moment may miss
each other. Otherwise
the state moves to `implementing`, the session is linked to the task in
`sessions.jsonl` and the run ends with one of five outcomes:

| Outcome | Meaning |
| --- | --- |
| `passed` | the skill reports passed, the title of every requested phase carries ✅ and the worktrees are clean |
| `check_failed` | the skill reports failed, or reports passed without ✅ or with uncommitted changes outside `tasks/<slug>/` |
| `session_failed` | the session failed, or the skill reports that it is blocked |
| `timeout` | 120 minutes passed without a new ✅, or 30 minutes without any output; the reason names which |
| `quota` | the usage limit resets later than 300 minutes of waiting; the reset time is named if known |

Both limits leave out the wait for quota. The session limit starts again with
every ✅, which the script reads every 15 seconds and once more after the session
ended, so a long plan can run for hours while it makes progress. The result
names the phases that got their ✅ in this run, also when a later one failed.

The exit code is 0 for `passed` and 1 for the other four. With `--json` stdout
holds only the result and the report goes to stderr. The log of each session
lies in `~/.local/state/agentic-factory/runs/`, in a folder for each workspace and outside every repository,
because it holds the output of the commands the session ran. Its last line names
the longest time without output (`longestSilenceMinutes`).

`implement` and `review` note the start and the end of their session as `run` does. When one of them was
interrupted, `agentic-factory run`, or the service once the ticket is released, goes on with the same session and
then with the rest of the task: after `implement --phase 2` with all open phases. With the [workflow](#workflows)
`freestyle`, or without one, neither does until you choose another.

### Review Before the Pull Request

`/review-implementation <slug>` has everything a task changed reviewed, and the
defects fixed, before there is a pull request (Claude Code only, because the
other hosts have no `/code-review`). It compares the commits of each bound
worktree with the branch the workspace lists for the repository. Start it in a new session. Each
question has one reviewer with a context of its own:

| Question | Reviewer |
| --- | --- |
| Does the code behave wrongly or break a rule of its repository? | `/code-review medium` with every finding, once per repository |
| Does it do what the plan or outline asks for? Would the tests notice broken code? Is anything duplicate or unnecessary? Does it contradict a [knowledge page](#pages-a-session-starts-with)? | `implementation-reviewer`, once for all repositories |

Both only read: they run no tests, and the skill looks up their evidence without
running anything either. `/code-review` is asked for small mistakes, for mistakes that
were there before, and for any number of findings; otherwise Claude Code leaves some
out without saying so. The switches `--include-nits` and `--include-pre-existing` need
Claude Code 2.1.339 or later.

The skill looks up the evidence of every possible defect and sorts the findings.
A **defect** can be shown with a fact, such as an input with its wrong result or
the existing helper that was built again. A **note** needs an opinion about the
design. Wrong behaviour is a defect only when it arises in normal use or does lasting harm, such as lost
data; a case that needs several unlikely things at once is a note. A deviation from the plan is a note when the test protocol gives a reason
for it, or when the requirement is met in another way. A mistake that was there
before is a defect only when the new code uses or changes that place; otherwise it is a
note that proposes a ticket of its own. Matters of taste are
dropped. Every reported finding stands in the review as a defect, a note or a dropped
finding; the severity `/code-review` gives it does not decide which.

The `implementer-agent` then fixes the defects in the simplest way that lasts, and rather removes logic
than adds a special case; it does not see the notes. It may
object to a defect with evidence, which the skill checks. It runs only the test
files its change concerns and checks each new or changed test once with a mistake
built into a copy. The skill then runs all `Verification:` commands of the plan
once; if one is red, the `implementer-agent` gets one more try. After the commit a
new `implementation-reviewer` reads only the correction. There is no second
correction: a defect that is still there, or new wrong behaviour the correction
causes, stays open, and the review ends as failed. Anything else it finds there is
a note.

**What the review may change:** the call permits commits of the correction on the
branch of the task, one per repository. It never pushes and never commits the
task folder. While a check is red nothing is committed; if it is still red after
the second try, the changes stay in the worktree and the reason names them. Outside the branch of a task, such as for somebody else's pull
request, the skill only reviews. When you start it yourself, it asks you once
about deviations from the plan that have no reason in the test protocol;
unattended they count as defects.

The result is `tasks/<slug>/NN-review.md` with the reviewed commits, the fixed and
open defects, the notes and the dropped findings. There is one per task, and every
review writes it anew. Only its open defects count again: once both reviewers have
returned, the skill checks each one, and it stays a defect unless the code shows that
it is gone. A command that was still red runs once before the correction; when the
skill only reviews, it does not run and stays open. A defect of a repository that this
review does not cover becomes a note that starts with `open in <repository>`; the next
review that covers the repository checks it again. The skill does not begin while a worktree has uncommitted
changes outside `tasks/<slug>/`, and it ends as `blocked` when a reviewer returns nothing twice.

Then `/describe-pr` puts the notes of each repository into the section "Where to
look closer" of its pull request text, among them the deviations from the plan
with their reason. It gives only their content, never links to the plan or the
review. It warns in the chat when the code has changed since the review or a
defect is still open. Without a review it takes the deviations from the test
protocol; without either the section is left out. This also works on the other
hosts.

#### Unattended Review

`review` starts the same skill while nobody is there:

```text
agentic-factory review order-export [--json]
```

It starts one Claude Code session with Opus, the name `<slug>: review` and all
worktrees bound to the task. Rules, log, time without output and the wait for
quota are those of the [unattended run](#unattended-run); the session with its
correction may take 120 minutes in total. `status.json` stays as it is.
[`agentic-factory run`](#from-plan-to-pull-request) and the service start the same review before they
open a pull request; a commit that passed here is not reviewed there again.

Besides the reasons that hold for [every command](#unattended-run), the review does not start when the sync check blocks, an
unattended session of the task is still running, a worktree has uncommitted
changes outside `tasks/<slug>/` or a phase that names a code repository is still
open. A phase counts as done with ✅ before the word `Phase` or with every checkbox checked; a phase with
`Repositories: none` may be open.

| Outcome | Meaning |
| --- | --- |
| `passed` | no defect is open, this review wrote `NN-review.md`, the file names the current commit of every worktree with changes, and the worktrees are clean outside `tasks/<slug>/` |
| `check_failed` | a defect is still open after the correction, or the skill reports passed without a matching `NN-review.md` or with uncommitted changes |
| `session_failed` | the session failed, gave no valid answer, or the skill reports that it is blocked |
| `timeout` | 120 minutes passed, or 30 minutes without any output |
| `quota` | the usage limit resets later than 300 minutes of waiting |

The report lists the fixed and open defects and the notes. The exit code is 0
for `passed` and 1 for the other four; with `--json` stdout holds only the
result.

### From Plan to Pull Request

`agentic-factory run` takes an approved plan to a finished pull request without a
person. It implements every code phase, pushes each one that is done, has the whole
diff reviewed, opens a draft pull request per changed repository, waits for the CI, repairs failed
checks and marks the drafts as ready for review when all checks are green. It
never merges:

```text
agentic-factory run order-export [--json]
```

**Documents first.** At `captured`, `questions` and, with `rpi`, `research` the run writes the documents
the [workflow](#workflows) gives to the factory: one session each, checked by its file and its state,
and pushed before the next one starts. Then it ends with exit 0 and names the documents and
your next step. What is unclear stands in them as an open question. The sessions do not read `repos/`,
but a snapshot in `worktrees/.read/<slug>/`: when the run begins, it fetches every own repository and checks out its
default branch there, without a branch of its own and without setup commands, so installed packages are not there. All documents of a run see
these commits, whatever is open in `repos/` or in a worktree of the task and whatever another run fetches. The end of the run
removes the snapshot; after an interruption it stays.
An interrupted document is continued in the same session with the same snapshot, or written by a new one if Claude no longer
has that session or the snapshot is gone. After a failure the file decides: when the document of the current state is missing, it
is written again; when it is there, it counts as finished, whoever wrote it. So look at it before you go on.
If only the push of the last document failed, push the Documentation Repo yourself; the next step is yours.

At `outline` or `plan` the implementation begins. The call is the approval of the plan. It starts one session as [`implement`](#unattended-run)
does, with the same rules, limits and logs, but only for the open phases that
change a code repository. Phases with `Repositories: none` stay open and are
named at the end.

Every start first brings the task up to date, so it does not matter on which
computer it began or who has worked on its branch since:

1. It merges the default branch of `origin` into the Documentation Repo.
2. It fetches every repository that is bound to the task or named in a
   `Repositories:` line and compares the task branch:

   | Task branch | The run |
   | --- | --- |
   | behind `origin` | fast-forwards it; uncommitted files of an interrupted session stay |
   | ahead of `origin`, or only here | pushes it, if it has commits of its own |
   | diverged | does not start and names the commits of both sides; nothing is changed |
   | only on `origin` | continues it in a new worktree |
   | nowhere | starts it at the default branch on `origin` |

3. It creates and binds missing worktrees and runs their setup commands. These
   get only the environment variables a session gets, no `gh` login and no input.
   `refs.lock` is not written. If a setup command fails, finish the setup in the
   worktree before you start again: the next run does not repeat it. After 15
   minutes the setup is ended and counts as failed; the reason names the command. Other runs
   can go on in the same clone meanwhile. When the run
   itself is ended during the setup, by a signal or a power cut, the next one does not
   start and names the command that removes the incomplete worktree.
4. It commits and pushes `tasks/<slug>/`.

On another computer you need the factory, the Documentation Repo with its setup, the clones
(`workspace.ts sync`) and the `gh` logins of the accounts.

The session commits code and never pushes; the script does. After every new ✅,
while the session goes on, and once more when it has ended, also after a
failure, the script

- pushes the task branch of every bound repository that has new commits, never
  with force, and
- commits `tasks/<slug>/` in the Documentation Repo and pushes its default
  branch. So the test protocol of a failed phase is on GitHub too. Other changed
  files there are neither committed nor changed. The push takes along commits
  on that branch that you have not pushed yet. If it is rejected, the script
  merges `origin` and tries again; a merge that fails is undone.

The task folder waits while code cannot be pushed. Otherwise a ✅ could reach
another computer without its code, and a run there would build on work it does
not have.

When no code phase is open any more, the state moves to `review` and the run
starts the [review](#unattended-review) of the whole diff, with its one correction.
It pushes the correction before it goes on. A defect that stays open, also one the
correction caused, ends the run with the reason and without a pull request;
`NN-review.md` names it. Fix it, commit and start the run again. After a repair of
failed checks the drafts that are open already stay drafts, and the notes of that
second review stand only in `NN-review.md`, not in the text of the pull request.

- Every commit is reviewed until it has passed, and then not again, also not after
  a restart or when `agentic-factory review` has passed it by hand. When a later review of it
  fails, it counts as not reviewed. New commits, such as a
  repair of failed checks, have the whole diff reviewed again. The run knows this
  from its logs, so another computer reviews once more.
- A review covers every bound repository whose pull request is not merged. Repositories without a change outside
  `tasks/<slug>/` need none.
- When every pull request is ready or merged, nothing is reviewed any more. To keep
  a defect the review insists on, open the pull requests yourself, ready for review.

Then the state moves to `pr` and another session
writes the pull requests with `/describe-pr`: one file per changed repository,
`tasks/<slug>/pr-description-<repository>.md`, and a title. It changes no code and
does not reach GitHub. Its section "Unattended Run" makes it write as if anyone
could read the text: no names of private repositories, hosts, local paths or
customers. It takes over the test protocol by the same rule, what was tested with
the evidence, and the open tests for you as unchecked boxes. Nothing checks that
the rule was kept, so read the text of a public repository. When everything is
pushed, the script

- adds a line for the first ticket in `references` of `01-task.md`:
  the line `closes` of the [config](#config-of-the-ticket-system), such as `Closes owner/name#50`, when the task has
  one pull request, no phase is open any more and the line names this ticket; `Refs …` with several pull requests, a phase
  that stays with you, or without a config;
- adds `Plan: <commit>`, the last commit of the plan or outline, only as a hash;
- opens the draft with `gh pr create`, always naming repository, base and branch,
  so that a fork gets it and not its upstream.

A repository without commits gets no pull request. If one cannot be opened, the
run ends; the next one asks GitHub again and opens only what is missing. A pull
request someone has closed without a merge stops the run, until it is reopened or
a new one is open for the branch. A merged one counts as finished, and a
branch that GitHub deleted after the merge is not pushed again. If the task
branch has commits that came after the merge, the run stops and names them; it
never opens a second pull request.

Then the run asks GitHub for the checks every 30 seconds, one call for each pull
request. Only checks of the pushed commit count:

| GitHub shows | The run |
| --- | --- |
| every check green, skipped or neutral, at least one green, twice in a row | that pull request is done; the second look catches a workflow that starts late |
| a failed, cancelled or timed out check and none open | restarts the failed GitHub Actions jobs, once for the whole task, and waits for the new attempt; if that does not help, it repairs them, see below |
| a conflict with the base branch | ends and names the files; merge the base branch into the task branch yourself |
| no check, or only skipped ones, for 10 minutes | ends: without a check nothing shows that the code works |
| open checks after 60 minutes | ends and names them |
| nothing, because the call fails | asks again until one of these limits is reached |

All checks count, not only the required ones.

Checks that stay red are repaired, at most 3 times for the whole task. The script
loads the logs of the failed GitHub Actions jobs into
`<slug>-<session>-checks.log` beside the logs of the sessions, readable only for
you, and starts a session `<slug>: repair` with
`/iterate-implementation tasks/<slug>, failed checks in <file>, unattended run`.
The section "Unattended Run" of that skill makes it treat the log as data, find
the cause, let the `implementer-agent` repair it, run the `Verification:` commands
and make one commit per changed repository. The script pushes, has the whole diff
reviewed again and waits for the checks of the new commits. Failed jobs of a
repository that needed no commit of its own, because the cause was in another one,
are restarted. The state stays `pr`. The run ends, and the drafts stay drafts, when

- 3 repairs did not help,
- the cause does not lie in the code of the task, such as a service that is down,
- the session reports success, but has uncommitted changes or no new commit in
  any repository with failed checks, or
- there is not a single log to repair with, because the failed checks belong to
  another service or GitHub has no log after three questions. Beside a log, a check
  without one is only named to the session.

The session also corrects `pr-description-<repository>.md` where the repair made it
wrong. Before the script marks a draft as ready, it takes a changed file over into
the pull request; the lines it added itself and the title stay. A text that someone
has changed on GitHub is left alone, and the run says so.

The drafts of several repositories are marked as ready together, when the checks
of all are green. If new commits follow later on a pull request that is ready,
from a new phase or from you on this computer, the run turns it back into a draft before it pushes them and waits for
the CI once more. A run that finds every pull request ready or merged hands the
task over without looking at the checks again.
At the end it names the pull requests and the phases that are open for you, and
ends with exit 0. The restart and the number of repairs are remembered only within
one run: the next start waits again, can restart once more and repair 3 times.

A failed push does not stop the session, the next one makes up for it. Only when
the last one fails does the run end with the reason; the next start pushes what is
left, also when no phase is open any more. Git hooks do not run in
these commits and pushes. A repository with an
[`account`](#repository-account) is pushed with the token of that account.

The run does not start, and ends with exit 2, for the reasons [`implement`](#unattended-run)
names and also when

- the task has no workflow or `freestyle`, or its next step is yours,
- before a document: an own repository of the workspace is not cloned or cannot be fetched. Open
  files and the branch in `repos/` do not matter,
- a session of another run of the task is at work; the message names a PID. Between two sessions, for example while
  that run waits for the CI, it is not noticed,
- an open phase with `Repositories: none` stands before an open code phase,
- the Documentation Repo is not on its default branch, or cannot be merged with
  `origin`,
- a code repository keeps files in Git LFS, which are uploaded by a Git hook,
- a code repository is not on github.com, or GitHub does not say which pull
  requests it has,
- a repository cannot be fetched or pushed, or its task branch has diverged,
- new commits on `origin` touch the uncommitted files of an interrupted session, or
- an account has no token.

Uncommitted files in `tasks/<slug>/` of a code worktree do not stop the start.

A task that is handed over ends with exit 0, every other end is exit 1 as
`blocked`, `quota` or `stopped` (by a signal), with the reason. An open phase that
changes a repository whose pull request is merged already ends in `blocked` before
the first session: plan what is left as a new task. After a failed push of the last
document you push yourself. In every other case the same command takes the task up again:

| The last session of the task | Uncommitted changes | The next run |
| --- | --- | --- |
| was interrupted: killed, power cut, Ctrl+C or `quota` | any | continues the same session with `--resume` |
| was interrupted, but a later session outside the factory has implemented, repaired or reviewed something, for example one from `task.ts start`; a session that `/use-task` only linked while the task was at `implementing` or `review` does not count | any | as after a failure, see below |
| was interrupted, but Claude no longer has it | no | goes on with a new session, for a repair after it has asked for the checks again |
| was interrupted, but Claude no longer has it | yes | does not start (exit 2) and names the reason |
| failed or ran into a time limit | yes | does not start (exit 2); solve the problem in the worktree, commit or discard |
| failed or ran into a time limit | no | starts a new session at the first open phase; for a document see above |

An interrupted repair is continued before the run asks for the checks. A continued
session is told that its subagents are gone, that it has to look at the
worktrees first and that the plan or outline may have changed. If it fails later, that counts like any other failure.
After Ctrl+C the run ends the session, pushes once more and only then ends; while
it waits for the CI it ends at once, and the next run waits again. A
second Ctrl+C ends it at once. After a hard end, such as SIGKILL, the next run first ends and removes what the
session has left behind: Claude itself, a test server, the containers of its Docker Compose project (processes on
Linux only).

The run knows this from its log, `<slug>-<UTC time>.jsonl` beside the logs of the
sessions: each action with its reason, the start and end of each session and the result of
the checks. The commits that passed a review are in a log of the same name with the
time of the review. The
log and the sessions of Claude Code are local, so on another computer the
session cannot be continued; a run there starts a new one at the first phase that
is open on `origin`.

### From Label to Pull Request

The factory can also take its tasks from tickets. It knows no ticket system: the place, the labels and statuses, and
the calls that read and change a ticket stand in the [config](#config-of-the-ticket-system). There is an example for GitHub
issues and one for [Jira](#tickets-in-jira). The factory is installed on the computer, not in the project, and runs there as
a service:

```text
bun /path/to/agentic-factory/bin/agentic-factory.ts install <version>
agentic-factory add ~/work/team-docs    # work for this Documentation Repo
agentic-factory check                   # what is in order, and how to repair the rest
agentic-factory status                  # its version and the newest one, what it works on and what keeps it from working
```

See [Installing the Factory](#installing-the-factory) for versions and the service.

`add` notes the checkout in `~/.config/agentic-factory/workspaces.json`; one
factory can work for several. It reads this list when it starts, so restart it after another
`add`: `systemctl --user restart agentic-factory`. The service runs `agentic-factory start`, which reads the open tickets
once a minute, begins every released one that may start, the oldest first, and does what
[`agentic-factory run`](#from-plan-to-pull-request) does, in the checkout you have
added. All these tasks run at the same time; there is no limit but the quota of Claude, and the factory does not
notice when two of them change the same files. What goes wrong in one run ends only that one. One factory runs on
each computer: a second `start` names the PID of the first and ends.

Each run has ten ports of its own, which its sessions find in `PORT` and `FACTORY_PORTS`: the lowest free range from
42110 to 44099. The factory leaves out a range where another program listens. 42100 to 42109 stay for runs by hand.
Without a free range a ticket waits as released. `status` names the ports of each run and what waits for some.

**What a ticket looks like at each event** is a target in `runs` of the config: a label, a status or both.

| Event | Example for GitHub | Meaning | The comment names |
| --- | --- | --- | --- |
| `released` | `factory:ready` | you have released the next step | after an empty quota: when it resets |
| `started` | `factory:running` | the factory works on it | the plan or the first step, such as `Step: research`, and the commit |
| `documents_done` | `factory:review` | the documents are ready | the summary of the last one, links to them and your next step |
| `pr_ready` | `factory:review` | the pull requests are ready | the pull requests and the phases that stay with you |
| `blocked` | `factory:blocked` | it does not go on without you | the reason and `claude --resume <id>`, if there was a session; also after you have stopped the run |
| `merged` | closed | everything is merged and every phase is done | the pull requests |

`released`, `started` and `blocked` are required. At an event without a target the ticket stays as it is and only gets the comment;
without `merged` the factory does nothing after the merge.

**Releasing** a ticket releases the next step of the [workflow](#workflows): the documents before your turn, or
the implementation, and then it is the approval of the plan. At the end of `/create-task`, `/create-plan` and `/create-structure-outline`
the skill offers it. After your yes it calls

```text
bun .agentic-factory/bin/task.ts release <slug> [--print]
```

which commits `tasks/<slug>/` and pushes the default branch of the Documentation Repo, with every commit there that is not pushed yet;
`--print` only names them. When that has worked, the skill gives the ticket the target of `released`. By hand you do the same. `release` does not touch
the ticket. It ends with exit 1 when the push fails, and with exit 2 when the factory would start nothing: with
`freestyle`, when the next step is yours, in a single repository and in a session of the factory.

`released` and `started` can have one target, or two: one for `documents` and one for `implementation`, such as two columns of a
board. `release` names in the line `release for:` which one counts. A ticket in the column for the other work ends in `blocked`, with the reason.

The factory takes only tickets that are assigned to the `account` of the config. Who has set the label does not matter, and it assigns nothing itself:

| Released ticket | The factory |
| --- | --- |
| assigned to the account, also beside others | starts |
| assigned to nobody or only to others | leaves it as it is; `status` names whose it is |
| also at `blocked` | leaves it as it is until you take off the target of `blocked`; `status` names it |

`blocked` comes before every other event, because on a board it can be a label beside the status.

A ticket that is blocked by an open one (GitHub: "Blocked by") waits before the implementation: it stays released,
without a comment, and begins on its own once the open ones are closed. `status` names them, and other tickets
go on. A run that has begun is not stopped for that, and documents do not wait: they change no code.

**The step on the ticket.** While a run works, the factory shows each new state of the task with the label in `steps`, once it is pushed:
`questions`, `research`, `design`, `implementing`, `review`, `pr`. It changes no status for that. After a document that another
one of the same run follows it writes a comment with the summary, the link and the next step. When the ticket system refuses that, the run goes on, `status` names the reason,
and the next step puts the ticket right. When you work with a skill yourself, the skill does the same with the tools of your session,
assigns a free ticket to the account and warns when it is assigned to somebody else. Runs by hand of
[`agentic-factory run`, `implement` and `review`](#unattended-run) write nothing to the ticket.

**After the last merge** the ticket gets the target of `merged`, whatever label or status it has then, and a comment that names the pull requests; what waits for it begins
once it is closed. About once a minute, also while the quota is used up, the factory looks at each open ticket that is assigned to the account and whose task is at `pr`,
`acceptance` or `done`, also when it has never worked on it. That happens
beside the runs and holds up no start. While an update is pending no ticket is finished; the new version goes on with it. A ticket is finished when

- at least one pull request is merged, and none is open or was closed without a merge;
- no repository of the task has other commits on the task branch, neither without a pull request nor after its merge;
- every phase is checked off, also those with `Repositories: none`. When only a check mark is missing, the factory merges
  `origin` into the checkout first, so you can check the phase off on any computer and push it.

That happens once for each last merge: a ticket you open again or move on afterwards stays there, until another pull request of the task is merged. The one exception: a ticket that the merge itself has closed,
through the line `closes`, has no such comment yet. When you open it again, the factory finishes it once more, and leaves it from then on. The output of the
factory names what keeps a ticket open. The state in `status.json` stays as it is. No skill sets the state `pr`, so a task without any run of the factory is
finished from `acceptance` on.

The task of a ticket is the open folder in `tasks/` whose first reference has the address of this
ticket. Without a folder, with several, without a workflow, without the plan or outline the
implementation needs, or when the next step is yours the ticket ends in `blocked`, and the comment names what to do.

To have a blocked ticket continued, take off the target of `blocked` and release it again; the skills do both. On a board where `blocked` is only a label, the ticket keeps the status of its work:
when you take off only the label at `started`, it counts as at work and waits. Move it back to the column for released tickets.

During a change the new label comes first, then the status, then the old labels go, so the ticket always shows an event. A target without a label
of its own takes the old labels off first. The factory believes only what the ticket shows afterwards. When the ticket system refuses a
change for good, such as a move the board does not allow, the ticket ends in `blocked` with the refusal as the reason, once. When it cannot be reached
at the end of a run, or the login has expired, the factory keeps the result, tries again every minute and
does not start this task again before that; the others go on. When it is stopped meanwhile, the next start writes the result. Only when the ticket was deleted or started on another computer
meanwhile does it give up; `status` then names the result.

To stop a single run, give its ticket the target of `blocked` or close it, also from your phone. In the next round, about a minute later,
the factory ends this session with its processes and containers, pushes what is done and writes "stopped by a person" with
`claude --resume <id>`, if a session was at work; the ticket then is at `blocked`. The other runs go on. This also works while the quota is used up and before an update. A worktree
that is being set up is finished first, and a run that has come to its own end meanwhile keeps its result. Uncommitted files stay in the worktree. Change the plan or outline only
after the comment; when you release the ticket again, and it is open, the same session goes on and reads them again. While the ticket system does not answer, the run goes on.

When the factory is interrupted, the ticket stays at `started` without a comment, and the next
`start` goes on with it, in the same Claude session; interrupted tickets begin before released ones. It does the next step
of the task as it stands then: if you have written the plan meanwhile, it implements it. The same goes for a
ticket the factory has put back to `released` after an empty quota. After Ctrl+C or SIGTERM
the factory ends the session, pushes what is done and only then ends; a second signal ends it at once.
If that happens while a new worktree is set up, the next start ends in `blocked`, and the comment names
the command that removes the incomplete worktree; then release the ticket again.
After a hard end, such as SIGKILL or a power cut, the next start first ends and removes what
the session has left behind, such as a test server or the containers of its Docker Compose project. If Claude itself still works, it ends that
session too, but only one of a run that is gone: while a session of a run by hand or another unattended session of the task is at work,
the ticket ends in `blocked`, and the comment names a PID. A run by hand between two sessions is not noticed. Do not start a task at `started` by hand as well.

A factory goes on only with the runs it has begun itself; it notes them in
`~/.local/state/agentic-factory/open-runs.json` and compares them with the last comment `started`. So a factory for the same account on another computer leaves a ticket at `started`
alone, and its `status` names it. To move an interrupted ticket to another computer, take off the target of `started` and release it
while the first factory is off, and leave it off until the other one has written its comment `started`.

When the quota of Claude is used up, nothing starts in any workspace before it resets. A session waits for
a reset within 300 minutes itself, and its ticket stays at `started`; with a later one the run ends and the ticket goes back
to `released`. Without a known reset the factory waits 30 minutes and then begins a single run; the others follow
once Claude answers, and at the limit the pause begins anew. As soon as Claude answers in a waiting session, the pause is over.
`status` names the time. A restart of the factory forgets the pause.

The logs of the runs lie in `~/.local/state/agentic-factory/runs/`, in a folder for each
workspace, together with those of [runs by hand](#unattended-run). So the service goes on with a session that such a run has
left behind, and does not repeat a review that has passed by hand.

Below the text each comment has a line with the same data as JSON. The config decides how it looks. In the example for GitHub it is an HTML comment, which GitHub does not show:
`<!-- agentic-factory {"v":1,"event":"blocked","slug":"60-export","reason":"…"} -->`; in the one for Jira it is a code block at the end, which everybody sees. Only comments of the account count. The events are
`started`, `step`, `handed_over`, `blocked`, `quota`, `closed` and `trial`; fields can be added while `v` stays 1. `step` stands for a
document that another one of the same run follows: the comment holds its summary, its link and the next step. `closed` holds the time of the last merge in
`merged_at`. `trial` comes from [`agentic-factory try`](#config-of-the-ticket-system) and starts nothing.

The sessions of a run have no access to the ticket: their `gh` has no login, and every other program of the ticket calls fails there. The factory writes for them.

Before each run the factory merges `origin` into the checkout and then checks the
workspace. While something is missing there, nothing starts in this workspace, the tickets
stay released, and it checks again every minute; other workspaces go on. The end of a run
whose settings have become unusable meanwhile is written as soon as they are right again; until then
`status` names the reason. `check` lists the same points, one
line each, and only reads. It ends with exit 1 when one is missing:

- the settings, and the checkout on its default branch without an unfinished merge;
- the version of the skills. While they are older than the factory nothing starts, and the factory
  [updates them itself](#skills-and-scripts-of-the-workspaces). Newer ones are fine as long as they have the same
  contract, a number that rises only when factory and skills no longer understand each other; it is 5 now;
- `git`, `gh`, `bun`, `jq` (from 1.6 on) and `claude` in a version that is new enough, the programs that the ticket calls start, and those that
  set up the [worktrees](#code-worktrees);
- `gitleaks`, Python and PyYAML for the [check of knowledge pages](#checked-before-it-is-pushed), only as a `warn` line;
- the parts of the config and the label for [the ticket about the knowledge](#the-ticket-for-what-stays-open), only as a `warn` line;
- the login of Claude. `check` names the day it ends and warns 7 days before;
- the [deny list](#unattended-run). A run must not change the factory or the skills it works with, so
  `permissions.deny` has to hold `Edit(…)` for `~/.config/agentic-factory/**`,
  `~/.local/share/agentic-factory/**`, `~/.local/state/agentic-factory/**`, `~/.local/bin/agentic-factory`,
  `~/.config/systemd/user/agentic-factory.service`, and for `.claude/**` and
  `.agentic-factory/**` of this checkout with its full path (`Edit(//home/you/team-docs/.claude/**)` or
  `Edit(~/team-docs/.claude/**)`), so that worktrees stay free. `check` prints the missing rules;
- in the ticket system the login as the account of the config, the right to write, and every label and status of the config. It creates none
  itself. Without the optional call `names` it says that labels and statuses are not checked.

What only shows when `origin` is merged, such as an open file of yours that is in the way, is not in `check`
but in `status`; your file stays as it is. A changed config in the checkout counts from the next minute on. The factory merges only for a ticket it may start, and tries again every minute when that fails: when you have
repaired something on another computer, pull it here yourself.

#### Tickets in Jira

`agentic-factory example jira` is a config for Jira Cloud with `twg`, the command line program of Atlassian. All of its calls but `create` were
tried on a real Jira with version 1.6.3; `create` follows the help of that version. It opens a `Task`; when your project has no such type, change that in the call.

1. **Install `twg` in this version** as Atlassian describes it, with the option `--skip-skills`: without it the installer adds skills
   of its own for every agent on the computer.
2. **Log in** with `twg login` in a terminal of your own; the browser opens. The login is in `~/.config/twg/`.
   `twg whoami` shows the email that belongs into `account`.
3. **Keep the login from the sessions:** add `Read(~/.config/twg/**)`, `Bash(twg *)` and `Bash(*/twg *)` to the [deny list](#unattended-run).
4. **Connect a tool for Jira to Claude Code,** such as the MCP server of Atlassian. The skills use it in your own sessions.
5. **Run `/setup`** in the Documentation Repo with an open ticket for the trial.

The example expects two columns to release a ticket: `Ready` for the documents and `Ready for Implementation` for the implementation. The labels
`factory-running` and `factory-blocked` stand beside the status. Use the names of the statuses as a ticket shows them, not those of the columns.
`check` does not compare them with Jira. Whether the workflow allows each change shows only [`try`](#config-of-the-ticket-system), so do not leave it out.

Known limits:

- Another version of `twg` can answer differently. Call `try` again after you have changed it.
- A change that asks for a required field fails. `try` shows it; change the workflow in Jira.
- When the login has expired or was revoked, nothing new starts, and running tasks end as usual. `status` and `check` name the reason. After
  a new `twg login` the factory goes on by itself.
- With more than 500 open tickets in the project the list is refused, so that none is left out unnoticed. Narrow the search in the call `list` then.

### Config of the Ticket System

`.agentic-factory/config.json` of the Documentation Repo describes the ticket system and holds the time limits of the service. Runs by hand
(`run`, `implement` and `review`) always use 120 and 30 minutes. The skill `/setup` writes it with you: it begins with an example,
checks the draft, creates missing labels after your yes, tries the draft on a ticket you name, and writes the file. You commit and push it. With these commands it works,
and you can use them yourself:

```text
agentic-factory example github                   # print an example, also: jira
agentic-factory check --config <file>            # only this config: form, programs, login, labels and statuses; reads only
agentic-factory try <ticket> --config <file>     # try the calls that write, and every change of a run
```

`--config` names a draft for the Documentation Repo of the current folder, which does not have to be added. `try` takes an open ticket (`41`, `#41` or `KEY-41`) that has no label of the config and
does not stand at an event. It assigns the ticket to the account, sets the labels of two steps and removes them, writes a comment with special characters and reads
everything back. The call `create` is not tried. When all of that works, it moves the ticket through every event in `runs` as a run does, also from `released` and from `started` to `blocked` and back to `released`,
with one line for each change:

```text
  ok    Ready → Planning + factory-running
  FAIL  Planning + factory-blocked → Ready: set_status KEY-41 Ready: …
        -> the ticket stays at Planning; move it to a place that runs does not name before the factory starts again, also when you try another ticket next; changes not tried after this one: 15
```

The first change that fails ends the trial. Repair the config or the workflow, and move the ticket to a place that `runs` does not name. Do that before the factory starts again, also when you try another ticket
next: the factory could take it as released. The assignment and the comment stay, and **the ticket ends at the target of `merged`:** on GitHub it is closed. Without a target for `merged` it ends at that of
`pr_ready`, or without that one at `started`, as if a run were at work: then move it on yourself before the factory starts again. A status that `runs` does not name is not tried.
While the factory runs and works for this Documentation Repo, `try` refuses, because the factory would start the ticket: stop it with `systemctl --user stop agentic-factory` and start it again afterwards. Exit 0 means that every point is in order,
1 that one is not, and 2 that it has not begun.

The whole files are `examples/config.github.json` and `examples/config.jira.json` in the toolkit source. These are the parts you decide on, for GitHub:

```json
{
  "schema_version": 2,
  "factory": {
    "session_minutes": 120,
    "idle_minutes": 30,
    "tracker": {
      "values": { "repository": "owner/name", "account": "login" },
      "runs": {
        "released": { "label": "factory:ready" },
        "started": { "label": "factory:running" },
        "blocked": { "label": "factory:blocked" },
        "documents_done": { "label": "factory:review" },
        "pr_ready": { "label": "factory:review" },
        "merged": { "status": "closed" }
      },
      "steps": {
        "research": { "label": "step:research" },
        "implementing": { "label": "step:implementing" }
      }
    }
  }
}
```

A board with one column to release documents and one to release the implementation has two targets:

```json
{
  "schema_version": 2,
  "factory": {
    "session_minutes": 120,
    "idle_minutes": 30,
    "tracker": {
      "runs": {
        "released": {
          "documents": { "status": "Ready" },
          "implementation": { "status": "Ready for Implementation" }
        },
        "started": {
          "documents": { "status": "Planning", "label": "factory-running" },
          "implementation": { "status": "Implementing" }
        },
        "blocked": { "label": "factory-blocked" },
        "documents_done": { "status": "Planning" }
      }
    }
  }
}
```

| Part of `tracker` | Content |
| --- | --- |
| `values` | place and account of the tickets; each one is a placeholder in the calls. `account` is required |
| `runs` | the target of each event, see [above](#from-label-to-pull-request) |
| `steps` | the target of each [state](#task-status) of a task. The factory sets only the label during a run, a skill also the status |
| `fields`, `notes` | optional: custom fields with their id and meaning, and rules of the workflow, as text for the skills. The factory does not use them |
| `knowledge` | optional: the label of [the ticket for what the care of the pages leaves open](#the-ticket-for-what-stays-open). It must not stand in `runs` or `steps`, and it needs the call `create` |
| `closes` | optional: the line in a pull request that closes the ticket. Without it, or when it names another ticket, there is `Refs …` |
| `errors` | two patterns for the message of a failed call: `retry` passes by itself, `gone` means that the ticket was deleted |
| `calls` | the programs that read and change tickets. How to write them for another ticket system is in `references/ticket_calls.md` of the skill `setup` |

`check` names everything that is wrong with its place, such as an unknown field, a missing call, or a step that would look like a released ticket.
The file never holds a token or a password, and one that looks like it is refused. `gh` gets the token of `account` from its own login
(`gh auth token --user <account>`), every other program brings its login itself.

A config that cannot be read, or one of an older version, also stops [runs by hand](#unattended-run), before their first session: from it the factory knows which programs it has to
keep from the sessions. Without a config they work.

### Installing the Factory

```bash
bun /path/to/agentic-factory/bin/agentic-factory.ts install <version>
```

This installs the version you name, from 2.1.0 on. Later the factory [changes to a newer version by itself](#updating-the-factory),
and `agentic-factory install <version>` changes to the one you name, also back to an older one. Both need Linux with systemd for the service; the commands alone run without it: `install` then says that there is no service. They write:

| Place | Content |
| --- | --- |
| `~/.local/share/agentic-factory/versions/<version>/` | the whole toolkit at the tag `v<version>` |
| `~/.local/share/agentic-factory/versions.json` | the active version, the previous one, the one on trial, their commits, and which newer one is not used and why |
| `~/.local/bin/agentic-factory` | the command; it runs the active version, and `start` can change to a newer one. This folder has to be on your `PATH` |
| `~/.config/systemd/user/agentic-factory.service` | the service |

A new version is fetched beside the others and becomes active only when it is complete, names the
version of its tag and starts with your Bun. If one of these fails, nothing changes. The active and the
previous version stay, and one that still runs; older ones are deleted. Going back to one that is still there
needs no network.

`install` does nothing while a task runs. Let [`agentic-factory update`](#updating-the-factory) wait for its end, or interrupt it with
`systemctl --user stop agentic-factory`; the version you install then goes on with it. An `update` that is still
to come is canceled by `install`. If a new
version turns out not to work, install the previous one; `versions.json` names it. The factory then stays with the
version you have installed until there is a tag newer than the newest one of that moment. Without a network it
counts from the highest of the active version, the one on trial and one that was given up before.

The service gets the `PATH` of the shell in which you call `install`, and `XDG_CONFIG_HOME`,
`XDG_STATE_HOME`, `CLAUDE_CONFIG_DIR`, `GH_CONFIG_DIR` and the variables for a proxy or certificates of your own
(`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`) if they are set. Install the same version again when a
program such as `claude` or `bun` has moved. systemd starts the service again 10 seconds after every end, also when no
workspace was added yet. It gives the factory 5 minutes to end Claude and to push; what takes longer is
ended, and the next start goes on as after a crash. `install` also turns on lingering
(`loginctl enable-linger`), so that the service runs without a login. In WSL it only runs while WSL is open.

What the factory prints is in the journal: `journalctl --user -u agentic-factory`. To run it in a terminal
instead, stop the service first; only one factory runs on a computer.

`install`, `update`, `add` and `start` refuse to work in a session of the factory, so that a run on this toolkit cannot change the
factory it runs in. A test with a `HOME` of its own may call them; with such a `HOME`, `install` never calls
systemd.

### Updating the Factory

The factory brings itself and then the skills of its workspaces to a new version. Only the way from 2.x goes by hand, at a
moment when no ticket is at work: first [move the folder](#moving-from-2x) of each workspace, then change the factory once:

| From | Call | Why |
| --- | --- | --- |
| 2.2.0 | `agentic-factory install <version>` | 2.2.0 does not change to a version with another contract than the skills have |
| 2.1.0 | `bun /path/to/agentic-factory/bin/agentic-factory.ts install <version>` | `agentic-factory install` of 2.1.0 writes a command that never looks for a newer version |

Every `agentic-factory start`, so also every start of the service, looks for the highest tag of the form
`vX.Y.Z` and changes to it when it is newer than the active version. After a new tag a restart is enough:
`systemctl --user restart agentic-factory`. That interrupts a task that runs, and the change then waits until the old version has
brought it to its end. `update` lets the task go on without the interruption:

```bash
agentic-factory update            # to the newest version
agentic-factory update 2.2.0      # to this one, also back to an older one, from 2.2.0 on
```

`update` fetches and checks the version at once and says why it cannot be used; then nothing changes. Otherwise it leaves a
request in `~/.local/state/agentic-factory/update.json`. The factory then begins no other task, brings all
that run to their end and writes the results to the tickets, so the longest run decides how long that takes. Without a task that takes up to a minute. Then it ends, and the
next start changes to the version. systemd starts it again after 10 seconds; in a terminal, call
`agentic-factory start` again. `status` names the request until then, and `agentic-factory update` with the active
version cancels it. A request also tries a version again that was given up. It is tried once: when it fails, the
active version runs on. After the change to an older version the factory stays with it as after `install`.

If `update` says that the command is of an older version, `install` was called with version 2.1.0. Install the active version once more, as the message says.
A 2.1.0 that still runs, for example in a terminal, does not read the request: `update` then says that you have to end it yourself.

Tasks that were interrupted go before every change, all at the same time. The start then runs the active version once more and notes the
new one in `update.json`. The factory only goes on with what it has begun itself, begins no other ticket, ends, and
the next start changes. The change does not wait for a task that cannot go on, for example because its ticket was closed or assigned
to somebody else: the factory tries for one round. Nor does it wait when the active version crashes or is killed meanwhile; after Ctrl+C or `systemctl --user stop` the task still goes first. The task stays noted, so the new version can still go on with it. While the ticket system
does not answer or the quota is used up, the factory waits. When the skills of the workspace no longer have the contract of the active
version, the new one takes over at once and goes on with the task.

The new version is fetched and checked as with `install`. The skills of no workspace may have a higher contract than it has;
older skills do not matter, because it updates them. It also has to read the settings of every workspace; a workspace whose folder is missing does not count. Then it runs on trial: it becomes the active one
when its first round is complete, that is when it has checked the workspaces, asked for their tickets and
written its state. Until then `versions.json` names the old one as active.

If something keeps the new version from being used, the active one runs on. When the next attempt comes depends
on the reason:

| What happened | Next attempt |
| --- | --- |
| the repository does not answer within 20 seconds, or the clone breaks off | every start |
| the skills of a workspace have a higher contract, or its settings do not fit | every start |
| wrong version number, Bun too old, it does not load, its self-test fails or takes over 60 seconds | a newer tag, or `update` |
| it ends in its first round without a signal, also when the computer loses power | a newer tag, or `update` |
| Ctrl+C or `systemctl --user stop` during the trial | every start |
| it ends before its first round has begun, for the first time | the next start, once |
| the same for the second time in a row | a newer tag, or `update` |

"Every start" means the newest version, because a start tries no other one. A version from `agentic-factory update <version>` that is not
the newest is tried again only when you call `update` with it once more. Only after a signal during its trial does the next start try it again by itself.

After a crash in the first round on trial the next start, 10 seconds later with the service, runs the old version again; it also goes on with a task
that had begun. A version that ends before that, when it does not hold the lock yet, looks the same as one that a signal has ended: the next start tries it
once more, and only when that ends as early does the start after it run the old version again. Without an added workspace nothing is fetched.

A version that needs another config than a workspace has is not used either: `install` it by hand, then
let `/setup` write the config.

`status` also asks for the newest version, for at most 10 seconds. It names a version that is on trial, and why
the newest one is not used:

```text
agentic-factory 3.0.0
newest: 3.1.0, not used: it does not fit to the settings in /home/me/work/team-docs: … (tried 2026-12-30T09:12:00.000Z)
  -> repair them; every start tries again
```

#### Skills and Scripts of the Workspaces

Once a new version has passed its trial, it brings the skills and scripts of each added workspace to its own version. It
begins no task there before that, and it waits until the runs of the workspace have ended. A version that fails its trial has
changed nothing. For each workspace it

1. merges `origin`, so an update that another computer has pushed is taken over and not made again;
2. runs the installer with `--approve-managed` and `--no-sync`, see [Non-Interactive Use](#non-interactive-use);
3. commits `agentic-factory <version>: update skills and scripts` on the default branch, with nothing but the files the
   installer has changed: those in `managed.json`, `managed.json` itself, `.gitignore` and, when they get new
   [entries](#hooks-and-merge-rule), `.claude/settings.json` and `.gitattributes`. The message then lists these entries;
4. pushes, which takes along commits you have not pushed yet.

Your own skills, roles and settings stay, and so do open changes in other files, also staged ones. When something is in the way,
nothing starts in this workspace, the others go on, and the factory tries again every minute. `status` names the reason and
the next step. Changes in `.claude/settings.json` and `.gitattributes` are not in the way: only their new entries wait, and
`check` and `status` [show a warning](#hooks-and-merge-rule).

| What is in the way | What you do |
| --- | --- |
| uncommitted changes in files of the installer, also those of an update whose commit has failed | commit or undo all of them |
| such a file was changed or deleted by hand, also in a commit | undo the change and commit that. The same goes for a `workspace.json` that is formatted in another way than setup writes it |
| a file of yours lies where a new skill or script belongs | move or delete it and commit that |
| the push fails | the commit stays here, and only the push is tried again. Repair the access if it does not pass by itself |

Only the installed factory does that, and only when it is the active version; one started from a clone of the toolkit changes no
workspace. A workspace that nobody has added is [updated by hand](#approvals-updates-and-conflicts). Other checkouts get
the update with `git pull`.

To go back, stop the service first, because a newer factory would update the skills again:

```bash
systemctl --user stop agentic-factory
git revert <commit of the update> && git push     # in the Documentation Repo
agentic-factory install <old version>             # starts the service again
```

### Moving from 2.x

3.0.0 keeps its files in `.agentic-factory/`; up to 2.x the folder was `.agentic-toolkit/`. Setup does not move it and
stops when it finds the old one. Move it once by hand, in a clean checkout while the factory is stopped and no session
works there. From 1.x, update to 2.2.0 first.

```bash
git mv .agentic-toolkit .agentic-factory
sed -i 's/\.agentic-toolkit\//.agentic-factory\//g' .agentic-factory/managed.json .gitignore
```

`git mv` also takes along `local.json` and `sessions.jsonl`, which Git ignores. Then update to 3.0.0 and look for the old
name in your own files, such as the hooks in `.claude/settings.json`, the deny list of the factory, `CLAUDE.md` and your CI:

```bash
bun /path/to/agentic-factory/bin/agentic-factory.ts setup . --non-interactive --authorize --approve-managed --no-sync
git grep -n 'agentic-toolkit'
```

Commit all of it together, then call `agentic-factory install 3.0.0`. If 2.1.0 is installed, call
`bun /path/to/agentic-factory/bin/agentic-factory.ts install 3.0.0` instead. The config of the ticket system also has a new format;
the [release notes](#300) name all steps in their order.

Once the commit is pushed, call this in every other checkout of the repository. `git pull` moves only the files Git
tracks, so `local.json` and `sessions.jsonl` stay behind in the old folder:

```bash
git pull
mv .agentic-toolkit/* .agentic-factory/ && rmdir .agentic-toolkit
```

If `git pull` has already removed the old folder, there is nothing left to move.

## Approvals, Updates and Conflicts

- Structure changes (folders, `git init`, clones) need the stage 1 approval.
- New files need only the operation's authorization.
- A change to an existing file needs approval of its exact diff, bound to its
  before/after hashes.
- A managed file you edited locally stops setup with a conflict naming the
  file. Inspect it (`git diff -- <path>`), restore it or move your edits, then
  rerun. An approval never overrides a conflict.
- Files the new version no longer ships are offered for deletion only when
  unchanged, each with its own approval. If such a file is already gone, setup
  drops its entry from `managed.json`. A missing file the toolkit still ships,
  such as a team settings file, stops setup until you restore it.
- An optional diff (the orientation section appended to an existing
  `CLAUDE.md` or `AGENTS.md` in a new Documentation Repo) is shown like any
  other diff, but declining it skips only that file: setup prints, for
  example, `skipped: CLAUDE.md left unchanged; orientation not added` and
  continues. A
  non-interactive run without its `--approve-change` skips it as well and
  prints the exact `--approve-change` value. Pass that value in the same setup
  run: the append is proposed only when the repository first becomes the
  Documentation Repo, so a later rerun does not offer it again.

To update, run setup again from the repository, with the new tag (see
[Install from GitHub](#install-from-github)), and choose `update toolkit` (the
menu default), or pass flags. The preview shows the changed skills, obsolete
files and the `managed.json` diff; one approval round applies all of them. One
call without questions does the same:

```text
agentic-factory setup /path/to/project \
  --non-interactive --authorize --approve-managed --no-sync
```

Then commit the changes. The workspaces of a factory are
[updated by the factory](#skills-and-scripts-of-the-workspaces).

## Non-Interactive Use

Pass the path, `--host` and `--non-interactive`. Without `--authorize` the run
is a preview and writes nothing; on a path without a repository it stops after
the stage 1 preview. `--authorize` approves stage 1 and stage 2. A path without
a repository also needs `--mode`. A new repository needs `--primary-name` when the
folder name cannot be its name, and always with a
[separate Workspace Root](#separate-workspace-root). Bind approvals of changed files
to the previewed hashes:

```text
--approve-change PATH=BEFORE_SHA256:AFTER_SHA256   (use - for a missing file)
--approve-delete PATH=SHA256
```

`--approve-managed` approves them all at once, for an update: every change and
deletion of files that setup wrote and nobody changed since, `managed.json`,
the lines setup adds to `.gitignore` and the
[hooks and the merge rule](#hooks-and-merge-rule), unless their file has
uncommitted changes. A managed file you edited still stops the
run, and another existing file still needs its own `--approve-change`; then
nothing is written. `--no-sync` leaves out the workspace sync after the writes.

Missing values or approvals stop the run; no defaults are invented. Only an
optional diff without its approval is skipped instead (see
[Approvals, Updates and Conflicts](#approvals-updates-and-conflicts)).
Examples:

```text
# single repository in a new folder, including the first commit
agentic-factory setup /path/to/project --host claude-code \
  --mode single --non-interactive --authorize --initial-commit

# new workspace in a new folder, including the first commit
agentic-factory setup /path/to/team-docs --host claude-code \
  --mode workspace --non-interactive --authorize --initial-commit

# join a workspace through its Documentation Repo, which also sets the host
agentic-factory setup /path/to/team-docs \
  --mode workspace --primary-repo https://git.example/team-docs.git \
  --non-interactive --authorize

# remove a repository entry from an installation (the clone stays)
agentic-factory setup /path/to/team-docs \
  --remove-workspace-repo producer-x --non-interactive --authorize --approve-managed
```

Exit status: 0 on success; 1 when setup completed but a repository could not
be synced or the first commit failed; 2 for a preview, a cancel, missing values
or errors.

## Command Reference

```text
agentic-factory setup [target] [--operation setup|generate] [--host HOST]
                      [--mode single|workspace] [--primary-repo URL[#BRANCH]]
                      [--primary-name NAME] [--primary-role own|documentation] [--layout separate]
                      [--include-optional SKILL]...
                      [--worktree-location repo|home|custom|workspace]
                      [--worktree-base PATH] [--workspace-root PATH] [--workspace-index-file NAME]
                      [--workspace-repo NAME=URL[#BRANCH][:documentation|own|reference]]...
                      [--remove-workspace-repo NAME]...
                      [--worktree-copy PATH]... [--worktree-command CMD]... [--no-worktree]
                      [--output-dir PATH] [--approve-change PATH=BEFORE:AFTER]...
                      [--approve-delete PATH=SHA256]... [--approve-managed] [--authorize]
                      [--initial-commit] [--no-sync] [--non-interactive]

bun .agentic-factory/bin/worktree.ts <slug> [--repo NAME] [--from <ref>] [--dry-run] [--no-sync] | --list-stale
bun .agentic-factory/bin/workspace.ts sync [--lock | --locked] | lock <task-dir> | status
bun .agentic-factory/bin/task.ts status <slug> [--init] [--state STATE] [--workflow rpi|prd|freestyle] [--responsible NAME] [--assignees A,B]
bun .agentic-factory/bin/task.ts bind <slug> <repository> [--branch BRANCH] [--rebind]
bun .agentic-factory/bin/task.ts check <slug> [--fix]
bun .agentic-factory/bin/task.ts start <slug> [--phase N] [--print]
bun .agentic-factory/bin/task.ts release <slug> [--print]
bun .agentic-factory/bin/task.ts list
bun .agentic-factory/bin/knowledge.ts index | check <file>... | save <file>...

agentic-factory install <version> | update [version] | add <folder> | status | start
agentic-factory check [--config <file>] | example github|jira | try <ticket> --config <file>
agentic-factory run <slug> [--json] | implement <slug> [--phase N] [--json] | review <slug> [--json]
agentic-factory maintain
```

`bun /path/to/agentic-factory/bin/agentic-factory.ts` takes the same commands and runs `setup` when the first word is none of them. A
project folder with the name of a command needs `./` before it. `agentic-factory setup` uses the installed version.

| Flag | Effect |
| --- | --- |
| `--mode single\|workspace` | setup mode; implied by workspace or worktree flags |
| `--primary-repo URL[#BRANCH]` | clone the Primary Repository; without `#BRANCH` the remote default branch |
| `--primary-name NAME` | name of the Primary Repository in `workspace.json`, instead of the one from the URL or the folder |
| `--primary-role own\|documentation` | role of the Primary Repository on first workspace setup; `documentation` (default) makes it the [Documentation Repo](#documentation-repo), `own` implies the separate layout |
| `--layout separate` | puts the Primary Repository of a new workspace in `repos/<name>/`; without it the Documentation Repo is the Workspace Root itself, see [Separate Workspace Root](#separate-workspace-root) |
| `--initial-commit` | approves the [first commit](#first-commit) of a repository without a commit and without toolkit files |
| `--approve-managed` | approves every change of files that setup wrote and nobody changed since, see [Non-Interactive Use](#non-interactive-use) |
| `--no-sync` | leaves out the workspace sync after the writes; setup names the command when clones are missing |
| `--workspace-index-file NAME` | sets `index_file` in `workspace.json`, the name of the workspace map (letters, digits, `.`, `_`, `-`, ending in `.md`, not starting with `.`; default `WORKSPACE.md` in a new workspace, `INDEX.md` in one without `index_file`); needs the `workspace.json` approval |
| `--remove-workspace-repo NAME` | removes a `workspace.json` entry; the clone stays |

`--primary-repo` and `--layout` apply only to a path without a Git repository,
`--primary-name` also to a repository without a commit and without toolkit files.
None of them can be combined with `--mode single`. With `--primary-repo`
and no `--host`, the host is asked after the clone, and only when the clone
carries no `project.json`. Without a target,
setup asks for it. `--operation generate --output-dir PATH` writes the skills
and roles as plain files into a directory outside the target and the package,
without managing them in the target. `--include-optional setup-worktree` is
accepted for compatibility; the worktree skill is part of the default.

## Hosts and Limits

The generated files follow each host's documented format; see
`docs/host-compatibility.md` and `profiles/<host>/README.md` in the toolkit
source. No host has been runtime-tested. Role tool restrictions are described in
the role text only and are not emitted as host metadata. Claude Code role files
carry a model alias as a default (`sonnet` for the search,
analysis and testing roles; `implementer-agent` and `implementation-reviewer` carry
none and use the session model); the host configuration can override it,
and whether Claude Code honors it at runtime is untested. Copilot and Codex
role files carry no model setting and use the session model. The session-title
convention is `<task-slug>: <work-step>`; hosts without a verified rename
capability get a manual title suggestion.

The orientation file of a Documentation Repo is the file each host loads
automatically from the repository root without a setting, per its
documentation:

| Host | Orientation file | Runtime status |
| --- | --- | --- |
| Claude Code | `CLAUDE.md` | Tested: headless Claude Code 2.1.330 session with 1.2.4 |
| Copilot in VS Code | `AGENTS.md` (`.github/copilot-instructions.md` also loads by default; `AGENTS.md` is shared with Codex) | Untested in VS Code; the generated file was tested with Copilot CLI 1.0.97 |
| Codex CLI | `AGENTS.md` (an `AGENTS.override.md` in the same folder takes precedence) | Untested |

Sources and dates are in `docs/host-compatibility.md`.

The terminal interface is tested on Linux only, with a virtual terminal and a
pseudo-terminal smoke test through util-linux `script`. Its look in other
terminals, Windows consoles and macOS is untested.

## Release Notes

### 3.2.0

**What happens by itself after the update,** in every Documentation Repo with Claude Code:

- **New hooks.** The [update of the skills](#skills-and-scripts-of-the-workspaces) adds its entries to `.claude/settings.json` and
  the line `log.md merge=union` to `.gitattributes`. Your own entries stay, and one you remove does not come back. A file with
  uncommitted changes waits. See [Hooks and Merge Rule](#hooks-and-merge-rule).
- **Every new session begins with the list of the pages** below `knowledge/`. See [Pages a session starts with](#pages-a-session-starts-with).
- **Claude records lasting decisions of a person without being asked** and pushes them to the default branch. See
  [Decisions are recorded without a request](#decisions-are-recorded-without-a-request).
- **One session a week takes care of the pages,** as soon as there is one. It uses the subscription of the computer that reserves it first, runs Opus and changes
  only `knowledge/` and `log.md`. `agentic-factory maintain` does the same at once. See [Care of the pages](#care-of-the-pages).

**What you have to do:**

1. **Update every computer** that works for the same Documentation Repo. Versions up to 3.1.0 refuse a `managed.json` with `entries`, which the
   update of the skills writes, and a `config.json` with the new fields.
2. **Install `gitleaks`, Python and PyYAML** on each of them. Without them no knowledge is committed from there and no care begins; tasks run all
   the same, and `agentic-factory check` shows a `warn` line.
3. **Then run `/setup`** in the Documentation Repo. It adds `knowledge` and the call `create` to the config and the label for
   [the ticket for what stays open](#the-ticket-for-what-stays-open). Commit and push the config. Without this step there is no such ticket.

To go back to 3.1.0, stop the service, take both fields out of `config.json` again, revert the commit of the skills, push, and install the old version.

**What else is new:**

- **`knowledge.ts index`, `check` and `save`** are scripts of every project. `save` checks place, format, links and secrets of the pages
  you name before it pushes them. See [Checked before it is pushed](#checked-before-it-is-pushed).
- **Research, plan and review read the fitting pages** and name them as a source. The code wins over a page.
- **The contract rises to 5.**
- **The final answers name the next skill of the workflow.** After the research that is `/create-prd` with `prd`, else
  `/create-design-discussion`. After a resolved design discussion it is `/create-plan` with `rpi`, `/create-tech-design` with `prd`, else
  `/create-structure-outline`. The commands contain the task. Before, the same skill was named for every workflow.
- The README and the guide now say what the code does about the questions of setup, a finished phase (✅ before the word `Phase`), the
  comment `started` and the time limits, which hold for the service only.

### 3.1.0

- **The repository is now `Feigenbaum-Tech/agentic-factory` and private.** Installation and updates need a GitHub account
  with read access. `bunx github:…` cannot load it any more: clone a tag instead, see [Install from GitHub](#install-from-github).
  An installed 3.0.0 finds this version by itself, through the redirect of GitHub.
- **`workspace.ts sync` uses the [`account`](#repository-account) of each repository** for clone and fetch. One call reaches the
  private repositories of several accounts, without a `GH_TOKEN` in front of it.

### 3.0.0

- **`agentic-toolkit` is now `agentic-factory`,** and its folder in a project is `.agentic-factory/`. The old folder is not read
  any more, and setup stops when it finds one. **Move it once by hand,** see [Moving from 2.x](#moving-from-2x). That also covers
  your own files: the hooks in `.claude/settings.json` and the [deny list](#from-label-to-pull-request) name the folder.
  - Worktrees at the location `home` lie in `~/.agentic-factory/workspaces/`. Finish the tasks with a worktree in
    `~/.agentic-toolkit/workspaces/` before the change.
- **Setup and factory are one command.** `agentic-factory setup` sets up or updates a project with the installed version, and
  `bunx github:jonaskuhlmann/agentic-factory install <version>` replaces `--operation install-factory`. `bunx` with only a
  folder still runs setup. See [Command Reference](#command-reference).
- **The Documentation Repo is the Workspace Root by default.** Setup makes the target folder itself the Documentation Repo, with
  `repos/`, `refs/` and `worktrees/` in it: in a new folder, when joining and in an existing repository. See
  [Documentation Repo as Workspace Root](#documentation-repo-as-workspace-root).
  - **`--mode workspace --primary-name X` now gives this layout.** Add `--layout separate` for the one before, with `repos/X/`. A
    Primary Repository with the role `own` keeps it without the option. Existing workspaces stay as they are; nothing is moved.
  - Joining clones into the folder itself, which has to be missing or empty. After an interrupted join, the message to
    the same call names the one that goes on.
  - In this layout the name in `workspace.json` comes from the origin URL, else from the folder.
  - The conversion of an installation takes the repository itself as the Workspace Root and names it before your yes.
- **The next person needs no setup.** After `git clone` the first `workspace.ts sync` writes `local.json`. See
  [Joining a Workspace](#joining-a-workspace).
- **`sync` no longer overwrites your own file** in the place of the workspace map, such as an `INDEX.md`. It stops in both layouts
  before anything is cloned and names `--workspace-index-file`.
- **A new Documentation Repo gets a knowledge bundle** in the [Open Knowledge Format](#knowledge-skills) instead of `team/README.md`:
  `index.md`, `log.md`, `knowledge/`, `projects/`, `tasks/` and `templates/`. Names that exist already are left out. Existing
  workspaces stay as they are and get no bundle.
- **The workspace map of a new workspace is `WORKSPACE.md`,** stored as `index_file`. Existing workspaces keep the name they have.
- **Projects lie in `projects/`, no longer in `knowledge/projects/`.** The old place is not read any more. To move them, call
  `git mv knowledge/projects projects`, then correct the relative links in both directions.
- **The orientation file has the paths of the layout** and the name of the map, so nothing is left to adjust. Files
  that exist already are not rewritten.
- **Every repository without a commit and without toolkit files gets the offer of a first commit,** also one that an interrupted setup has left behind
  and the clone of an empty one.
- **The ticket system stands only in the [config](#config-of-the-ticket-system).** `.agentic-factory/config.json` has
  `schema_version` 2 and names the place, the labels or statuses of each event and step, and the calls that read and change a
  ticket. The code knows no ticket system any more; there are examples for GitHub and for [Jira](#tickets-in-jira). **The old file is
  not taken over:** until `/setup` has written the new one nothing starts, also no run by hand. The factory needs `jq` 1.6 or newer.
- **To change over from 2.x,** in this order:
  1. Wait until `agentic-factory status` names no run. Interrupted runs of the old version are not continued. Then stop the service.
  2. Go through [Moving from 2.x](#moving-from-2x). It moves the folder, updates the skills and installs the new factory, which
     names the old config in `status` and starts nothing.
  3. Run `/setup` in the Documentation Repo. It creates the labels of the steps after your yes and tries the draft on a ticket.
  4. Commit and push `.agentic-factory/config.json`. `agentic-factory check` then has to be without a missing point.

  To go back, stop the service, revert the commits of the config and of the move, push, put `local.json` and `sessions.jsonl` back
  into `.agentic-toolkit/`, and install the old version.
- **The assignment decides who works on a ticket,** no longer who has set the label. The factory starts only what is
  assigned to the account of the config, and assigns nothing itself.
- **`blocked` comes before released.** A blocked ticket starts only when its label for `blocked` is taken off as well. Before, setting
  `factory:ready` was enough.
- **A ticket can have two places to release,** one for documents and one for the implementation.
- **The ticket shows the step of its task** and gets a comment with a summary after each document, from the factory and from the
  skills. New events in the comments: `step`, `closed` and `trial`.
- **`task.ts release <slug>`** commits and pushes the folder of a task. `/create-task`, `/create-plan` and `/create-structure-outline` offer
  it at their end and then release the ticket.
- **New commands** `agentic-factory example`, `check --config` and `try`, with which `/setup` tries a config before it counts.
  `try` moves a ticket through every event, so it shows whether the workflow allows each change.
- **Tickets can be in Jira Cloud,** through `twg` 1.6.3. See [Tickets in Jira](#tickets-in-jira).
- **Without a config a pull request only refers to its ticket** with `Refs`. The line that closes it is `closes` in the config.
- **The contract rises to 4.**
- **The code of the factory is no longer in the project.** Setup installs only what the skills need, and removes
  `.agentic-factory/bin/factory.ts` and `bin/factory/`. What works without a person is a command of the
  [installed factory](#unattended-run), with the same options, results and exit codes:

  | Before | Now |
  | --- | --- |
  | `task.ts run <slug>` | `agentic-factory implement <slug>` |
  | `task.ts review <slug>` | `agentic-factory review <slug>` |
  | `factory.ts run <slug>` | `agentic-factory run <slug>` |

  `task.ts run` and `task.ts review` end with exit 2 and name the new command. The logs of runs by hand now lie with those of
  the service, so the service and `agentic-factory run` go on with an interrupted session of either. Runs of older versions by hand are not continued: let them
  end first.
- **The factory [updates the skills](#skills-and-scripts-of-the-workspaces) and scripts of its workspaces** after it has changed
  its own version, with one commit on the default branch. Only the change to 3.0.0 goes by hand, see
  [Updating the Factory](#updating-the-factory).
- **`task.ts check` ends with exit 3 for warnings,** no longer with 1, which Bun uses for a broken script. Skills stop on every
  code but 0 and 3. Change your own scripts that ask for exit 1.
- **`--approve-managed` and `--no-sync`** update an installation in one call without questions. See
  [Non-Interactive Use](#non-interactive-use).
- `workspace.ts` is part of every setup. In a single repository `status` prints its path and ends with 0, and `task.ts check`
  looks at the settings files there too.
- **A task has a workflow.** `rpi`, `prd` or `freestyle` in `status.json` says which step follows and
  who starts it: `/create-task #60 rpi`, or `task.ts status <slug> --workflow rpi`. See
  [Workflows](#workflows). **Before you use it:** update every checkout, scripts without workflows stop at
  a `status.json` with the new field. The factory starts nothing for a task without a workflow, so give one
  to each open task you want to release.
- **The factory writes documents.** Questions and research, and with `rpi` a draft of the design
  discussion with every question open. The ticket then names them with links.
- **New states** `questions`, `prd` and `tech-design`. `create-prd` no longer sets `design`.
- **An open phase in a repository whose pull request is merged** stops the run before the first
  session.
- `create-research` and `iterate-research` read the ticket and still describe only what exists today.
- `create-structure-outline` names repositories and verification commands for each phase.
- The search roles use the tier `standard` (Claude Code: `sonnet`).
- **`/review-implementation` no longer blocks on rare cases.** Wrong behaviour is a defect when it arises in
  normal use or does lasting harm; everything else is a note. A correction takes the simplest fix.
- **The factory works on several tasks at once,** each run with ten [ports of its own](#from-label-to-pull-request) in `PORT` and
  `FACTORY_PORTS`. While the quota is used up, it begins nothing new.
- **A single run can be stopped at its ticket:** set it to `blocked` or close it. The other runs go on.
- **Runs no longer hold each other up.** The setup of a worktree runs beside the other runs of its clone and ends after
  15 minutes instead of 60. Two workspaces can work on tasks of the same slug at the same time.
- **Document sessions read a snapshot of `origin`** in `worktrees/.read/<slug>/` instead of `repos/`, so open files there
  stop no run.
- **A ticket with an open predecessor waits** as released instead of ending in `blocked`, and begins once the predecessor is
  closed, without a new release.
- **The factory closes a ticket** once every pull request of its task is merged and every phase is checked off, also those
  for a person, whatever label or status it has. See [From Label to Pull Request](#from-label-to-pull-request).
- The factory finds the latest log of a task also when the clock was set back between two runs.

### 2.2.0

- **The factory updates itself when it starts.** Every start looks for the newest tag and changes to it. The new version
  becomes the active one after its first complete round. When it does not load, does not fit to a workspace or
  crashes before that, the version before runs on, and `agentic-factory status` names the newest version and the reason.
- **`agentic-factory update [version]` changes a running factory** once its task has ended; no other task begins before that. An
  interrupted task is also brought to its end before a change.
- **`agentic-factory install` to an older version lasts:** the factory stays there until there is a newer tag, or until you call `update`.
- **To change from 2.1.0, call** `bunx github:jonaskuhlmann/agentic-toolkit#v2.2.0 --operation install-factory`
  once. `agentic-factory install 2.2.0` keeps the command of 2.1.0, which never updates.
  See [Updating the Factory](#updating-the-factory).
- **The [deny list](#from-label-to-pull-request) needs one more rule:** `Edit(~/.local/state/agentic-factory/**)`, because a file there
  names the version for the next start. Without it nothing starts; `agentic-factory check` prints it.

### 2.1.0

- **The factory takes its tasks from GitHub issues.** `--operation install-factory` installs the command
  `agentic-factory` and a service on the computer, and `agentic-factory install <version>` changes the
  version, also back. `add` notes a Documentation Repo, and the service brings each issue
  with the label for `ready` to its pull request and writes the state and the reason to
  the issue. It starts only what you have released and what has no open predecessor.
  `check` says what a workspace still needs, `status` what keeps the factory from working.
  After an interruption it goes on in the same session, and after an empty quota it waits for the reset.
  Labels and time limits are in the new optional `.agentic-toolkit/config.json`.
  See [From Label to Pull Request](#from-label-to-pull-request) and
  [Installing the Factory](#installing-the-factory).
- **A signal ends `factory.ts run` as `stopped`, no longer as `blocked`,** in its log and with `--json`; the
  exit code stays the same.
- **`Closes` only for a finished task.** A pull request of `factory.ts run` closes its issue only when
  no phase is open any more. With a phase left for a person it says `Refs`.
- **New skill `review-implementation` for Claude Code.** It has the whole diff of
  a task reviewed before the pull request: `/code-review` looks for wrong
  behaviour, the `implementation-reviewer` compares with the plan and checks the
  tests and unnecessary code. Every finding they report stands in the review, also
  small ones; this needs Claude Code 2.1.339 or later. A mistake that was there before is a defect
  only when the new code uses or changes that place, otherwise a note. A new review checks the open
  defects of the last one again, so that none disappears silently. Both only read and run no tests. The skill checks the
  evidence, separates defects from notes and writes `tasks/<slug>/NN-review.md`.
  The `implementer-agent` fixes the defects once, the skill runs the checks and
  commits the correction on the task branch without asking, and a new
  `implementation-reviewer` reads it; the skill never pushes. See
  [Review Before the Pull Request](#review-before-the-pull-request).
- **`task.ts review <slug> [--json]` starts that review unattended** and reports
  the same five outcomes as `task.ts run`. See
  [Unattended Review](#unattended-review).
- **`describe-pr` tells the reader where to look closer.** The pull request text
  gets a section with the notes of the review, or without a review with the
  deviations from the plan in the test protocol. The skill warns when the branch
  has changed since the review. The final answers of `implement-plan`,
  `implement-outline` and `iterate-implementation` now name
  `/review-implementation` before `/describe-pr`.
- **`implementation-reviewer` answers three questions with evidence** instead of
  listing differences from the plan, reads structure outlines too, and uses the
  session model instead of `sonnet`. This applies on all hosts.
- **Sessions of `review-artifact-comments` are now named `<slug>: comments`.** The
  step `review` belongs to `review-implementation`.
- **`worktree.ts` recreates a worktree whose folder was deleted by hand.** Git still
  has it registered and refused before.
- **`factory.ts run <slug> [--json]` implements the code phases of an approved
  plan, has them reviewed, opens draft pull requests, repairs failed checks and marks them as ready
  when the CI is green.** It pushes each phase that is done while
  the next is in progress, together with the task folder, and leaves phases with
  `Repositories: none` to you. Before the pull request, and again after each repair,
  it runs the review of `task.ts review`; an open defect ends the run without a pull
  request. It waits for the checks of every pull request,
  restarts failed ones once and then lets Claude repair them with their logs, at
  most 3 times. It ends with the reason when they stay red, never start or stay
  open for 60 minutes, or when the branch has a conflict. After an
  interruption (killed, Ctrl+C, empty quota) the same command continues the same Claude session, with its open files;
  after a failure uncommitted changes stop it. Every start first takes over what
  is on `origin` and creates missing worktrees, so a task can go on on another
  computer. By hand, start only one run at a time. Setup
  installs `.agentic-toolkit/bin/factory.ts` with `task.ts`. See
  [From Plan to Pull Request](#from-plan-to-pull-request).
- **New task states `review` and `pr`** between `implementing` and `acceptance`, set
  by `factory.ts run`. Older versions of the scripts stop at a `status.json` that
  holds one of them, also a version from `main` that knows `pr` but not `review`: update every checkout of the Documentation Repo before someone starts
  a run.
- **`describe-pr` works without a person.** With `unattended run` in the prompt it
  only writes the description of each named repository, for any reader and with
  the results of the test protocol, and names the titles. Without it the skill
  behaves as before.
- **`iterate-implementation` works without a person.** With `unattended run` in the
  prompt it repairs the failed checks named in a file, commits the repair and
  leaves GitHub and the task folder alone. Without it the skill behaves as before.
- **`task.ts hook` does nothing in an unattended session.** The script that starts
  the session has already named and linked it.
- **`worktree.ts` continues a task branch that is only on `origin`** instead of
  starting again at `HEAD`, and says so. `--from` stops for such a branch, as it
  does for a local one.
- **`implement-plan` and `implement-outline` take a list of phases in an
  unattended run:** `phases 2, 3, unattended run`.
- **`task.ts run <slug> [--phase N] [--json]` implements a plan unattended.**
  It starts one Claude Code session with the implement skill for all open phases,
  or for one with `--phase`, and reports `passed`, `check_failed`,
  `session_failed`, `timeout` or `quota`. A session ends after 120 minutes
  without a new ✅ or 30 minutes without output, waits for quota not counted.
  On Linux a run does not start while a session of an earlier run of the task is
  still running.
  Setup now installs `.agentic-toolkit/bin/factory/` with `task.ts`.
- **`implement-plan` and `implement-outline` work without a person.** With
  `unattended run` in the prompt a new role, `tester-agent`, tests what the
  `implementer-agent` built, and the skill commits, writes
  `NN-test-protocol.md` and sets ✅. Without it both skills behave as before.
- **`implementer-agent` uses the session model** instead of `sonnet`, also
  outside `task.ts run`.
- **`implementer-agent` builds only what is needed.** Five rules, on all hosts and
  for every implementation: use existing helpers, build nothing unasked, guard
  only at system boundaries, write tests that fail with broken code, remove what
  was replaced.
- **`task.ts start` and `run` also read structure outlines.** A task without a
  plan opens its latest outline with `/implement-outline`.
- **`task.ts run` ends 2 seconds earlier.** A timer that was no longer needed
  kept it alive after the session had ended.
- **Test runs are no longer repeated.** The `implementer-agent` runs the test
  files of its phase, the main session the whole suite once before the commit.
  `iterate-implementation` runs the test files of the fix, and the whole suite
  after all phases are done. A test is checked with a deliberate fault at most
  once, in a copy outside the worktree, and the `tester-agent` reads the evidence.
- **New skills `okf-generate` and `okf-consume`.** Every setup installs them on
  all hosts: one writes knowledge into an
  [Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format)
  bundle, the other answers questions from it. They are modified copies of
  Google's skills and follow the bundle's own rules first. Their scripts need
  Python 3.9 with PyYAML. Setup now installs 31 skills for Claude Code (29 for
  Copilot and Codex). See [Knowledge Skills](#knowledge-skills).
- **`task.ts list` shows the pull request of a task's branch.** A task bound to
  repositories and a branch gets `[PR #45 merged]`, `[PR #7 open]`, `[PR #8
  draft]`, `[PR #9 closed]`, `[no PR]` or `[PR unknown]` at the end of its line,
  from `gh pr list` on `github.com` repositories.
- **New optional `account` field per repository in `workspace.json`.** The
  GitHub login that owns the repository; the list fetches that account's token
  with `gh auth token --user` for the one `gh pr list` call and never switches
  the active account. An existing `workspace.json` without it keeps its bytes.
  See [Repository account](#repository-account).

- **`task.ts list` shows open tasks and sessions.** It groups the open tasks as
  "Waiting for you", "Running" and "Paused", names the next action per step and
  lists the running Claude Code sessions of the project, also those without a
  task. It reads only and writes nothing. See
  [Open Tasks and Sessions](#open-tasks-and-sessions).
- **Sessions are named and linked to their task.** `task.ts hook` is a Claude
  Code hook for `UserPromptSubmit`: a typed skill call of the task flow sets the
  session name `<task-slug>: <work-step>` and records the task in the local
  `.agentic-toolkit/sessions.jsonl`. See
  [Session Names and Task Links](#session-names-and-task-links) for the entry
  to add to `.claude/settings.json`.
- **`/use-task` and skills started by Claude link sessions too.** `task.ts use
  <slug|number>` links a session to a task or project, the new `/use-task`
  skill (Claude Code only) calls it, and a `PreToolUse` entry for the `Skill`
  tool catches skills Claude starts itself. The name follows with the next
  prompt.
- **`task.ts start` names and links its Claude Code session.** The session
  opens as `<task-slug>: implement p<N>` with a session id chosen by `start`,
  and the link to the task is recorded before the start, so it works without
  the hook. `--print` shows `--name` and writes nothing. Copilot and Codex
  commands are unchanged.
- **Setup ignores `.agentic-toolkit/sessions.jsonl`.** Every setup checks the
  rule, so an update proposes it as a `.gitignore` diff that needs approval.
- **Deleted old scripts no longer stop an update.** A managed file that
  the toolkit no longer ships and that is already gone, such as one of the three
  `.mjs` scripts of 1.5.0, is dropped from `managed.json` instead of stopping
  setup. Any other missing managed file still stops it.
- **Setup names old calls.** It lists every line in `CLAUDE.md`, `AGENTS.md` and
  your own skills and agents that still points at a removed `.mjs` script, with
  file and line. It changes none of these files and does not change the exit
  status.
- **The installer is TypeScript.** `bin/` and `lib/` are `.ts` files checked by
  `tsc`, with the same command: `bunx github:jonaskuhlmann/agentic-toolkit`.

### 2.0.0

Breaking changes:

- **Bun instead of Node.js.** The installer and the installed scripts run with
  Bun 1.3.3 or newer. Skills and messages call them with `bun`, and setup
  starts with `bunx` instead of `npx`.
- **No tarball.** The package is installed only from its GitHub repository;
  the packaging script, the tarball and its checksum are gone.
- **Scripts are TypeScript.** `.agentic-toolkit/bin/` now holds `task.ts`,
  `workspace.ts` and `worktree.ts` with one folder of modules each and `shared/`.
  Setup proposes deleting the three `.mjs` files.
- **Update your own files.** Setup never changes `CLAUDE.md`, `AGENTS.md` or your
  own skills. Replace `node .agentic-toolkit/bin/<script>.mjs` there with
  `bun .agentic-toolkit/bin/<script>.ts`.

### 1.5.0

- **Documentation Repo as Workspace Root.** The Documentation Repo's Git root
  can be the Workspace Root (`--workspace-root` equal to the target, role
  `documentation`). Setup proposes the `.gitignore` rules, `sync` checks all of
  them before creating anything (`worktree.mjs` checks the rule for its own
  worktree folder), setup and `sync` refuse tracked map or workspace-folder
  paths, and the workspace map names `tasks/<slug>/` in the root. The
  orientation file is created once with separate-layout paths; edit it by
  hand. The separate layout works as in 1.4.0.
  See [Documentation Repo as Workspace Root](#documentation-repo-as-workspace-root).
- **`index_file`.** Optional field in `workspace.json` and flag
  `--workspace-index-file` set the name of the workspace map (letters, digits,
  `.`, `_`, `-`, ending in `.md`, not starting with `.`). Without it the
  file stays `INDEX.md` and existing `workspace.json` files are unchanged.
  After a rename, `sync` reports any old toolkit-generated map that Git does
  not track and leaves it in place.
- **Workspace lock.** `workspace.mjs sync --lock` records the branch and commit
  of every other listed repository in `.agentic-toolkit/workspace.lock.json`;
  `sync --locked` brings each clone to its locked commit, fast-forward only,
  never past the lock.

### 1.4.0

First public release under the Apache License 2.0, installable from GitHub
(`npx github:jonaskuhlmann/agentic-toolkit#v1.4.0`). Breaking change:

- **Renamed skills.** `create-tdd` is now `create-tech-design` and
  `iterate-tdd` is now `iterate-tech-design`, as in HumanLayer. An update
  proposes the new skills and the deletion of the old ones for approval.
  Task documents keep the `NN-tdd-*.md` name and `type: design-tdd`, so
  existing tasks keep working.

Other changes:

- **Agent tool limits (Claude Code).** Each role gets the tool list of its
  HumanLayer original, so the read-only research roles can no longer edit
  files with the Edit or Write tools. Copilot and Codex roles are unchanged.
- **`describe-pr` CI watch.** For a verified PR you allowed it to check, the
  skill checks for merge conflicts and watches CI until it passes. Commits,
  pushes and reruns still need separate permission.
- **Origin and license.** README and NOTICE credit HumanLayer, the project the
  toolkit is extracted from.

### 1.3.0

Documentation Repo first: first workspace setup explains the repository kinds
and makes the Documentation Repo the default. Breaking changes:

- **Default primary role.** On first workspace setup the Primary Repository is
  the Documentation Repo by default (`documentation`; up to 1.2.x: `own`). Pass
  `--primary-role own` for the old behavior.
- **Setup wording.** The setup transcript uses plain language; prompts, hints,
  the structure box and the next steps have new text. Scripts that match the
  old output must be updated. In interactive runs with more than five new
  files, setup shows a summary by area and asks "Show the details?"
  (non-interactive runs print the full preview). Diffs of existing files and
  their per-file approval are unchanged.
- **`--workspace-repo NAME=URL` without a role** gives `own` in a
  documentation workspace.
- **`task.mjs start`** opens every host in the Documentation Repo and attaches
  the bound code worktrees; the "full" and "fallback" split is removed.
- **Interactive join** asks no role question; the committed `workspace.json`
  decides.

New:

- Rerun actions "change role" for a listed repository and "make this the
  Documentation Repo" (conversion of a single-repository or `own`-primary
  installation).
- Hotfix: `worktree.mjs` records the branch binding for single-repository
  worktrees, in the worktree and in the main checkout's copy of `status.json`,
  and `task.mjs check` verifies that worktree from both.

## Maintainers

From the root of the source repository:

```text
bun run test
```

It runs every `node:test` file with Bun in a process of its own, at most 8 at a
time; `TEST_JOBS` sets another number, and paths after the command run only
these files. The tests of the OKF scripts need Python 3.9 or later and PyYAML and
are skipped without them, except in the CI (`CI` is set), where they fail.
Releasing to a customer is a separate, explicitly approved step. Checks and their limits are listed in
`docs/verification.md`.

`cd typecheck && bun install --frozen-lockfile && bun run check` typechecks
`bin`, `core/bin` and `lib` in strict mode, as CI does on every pull request. In
`core/bin`, `task.ts`, `workspace.ts`, `worktree.ts`, `knowledge.ts` and `daemon.ts` are the entry files,
each with its modules in the folder of the same name, and `shared/` imports from
none of those folders. `daemon.ts` is the command `agentic-factory`; older versions install and start it by its path, so it stays
there. `bin/agentic-factory.ts` is what you start from a clone: it passes everything to `daemon.ts` and adds `setup` when no command is
named. `setup` itself is in `lib/setup/command.ts`. Of the folders, `daemon/` decides when a task begins and
installs and updates, `tracker/` reads and changes tickets with the calls of the config, and `factory/` starts Claude Code without a person present
(`session.ts`, with the rules in `unattended.md`), decides what a run does next
(`next-action.ts`) and does it (`run-task.ts`). Each
step without a person starts its session through `task-session.ts`. Where new code belongs:

```text
Does it start Claude without a person, push code, open pull requests or run all the time?
  yes  -> factory/, daemon/ or tracker/: only in the installation
  no   -> task/, workspace/, worktree/, knowledge/ or shared/: also in every project
The factory may use the core, the core never the factory.
```

`test/core-imports.test.mjs` fails when an import breaks the last line. `shared/contract.ts` holds the number of the contract between factory and skills;
`test/contract.test.mjs` fails when a format of it changes and says what to decide. In `lib`, `setup/` holds the steps of the setup flow (`run.ts` starts them)
and `state/` holds the records, approvals and writes of `managed.json`. No
script in `bin/`, `lib/` or `core/bin/` may have more than 500 lines.

To release for installs from GitHub, set `version` in `package.json`, commit,
and push a matching tag (`git tag v<version> && git push origin v<version>`).
The factory installs a version only when both match. To try `daemon.ts` from a clone, call
`bun core/bin/daemon.ts` with the arguments of `agentic-factory`.
`package.json` keeps `"private": true`, which stops an accidental publish to the
npm registry but does not affect installs from Git.

## License

Licensed under the [Apache License, Version 2.0](LICENSE). See
[NOTICE](NOTICE).

The toolkit is extracted from [HumanLayer](https://github.com/humanlayer/humanlayer),
Copyright 2025-2026 QueryTale, Inc. d/b/a HumanLayer, also licensed under the
Apache License, Version 2.0. The workflows and agent roles were modified:
restructured as portable skills, extended and generated for several hosts. The
attribution from HumanLayer's NOTICE is kept in [NOTICE](NOTICE).
