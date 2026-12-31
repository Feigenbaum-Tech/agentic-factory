---
name: setup
description: Inspect an existing project and prepare reviewable project-specific setup proposals without assuming a toolchain or changing rules without approval.
---

# Set Up a Project

## Inspect the Project

Read relevant repository instructions, project documentation, configuration,
source layout, and local conventions, including parent and nested instructions
that apply to the requested scope. Identify build, validation, test, and quality
commands from actual project evidence. Report missing tools as missing; do not
install dependencies or invent a framework.

Classify the project from evidence. A **greenfield** project has no usable
implementation or established project rules. A **brownfield** project has
existing implementation or approved project-specific rules. If evidence
conflicts or is insufficient, state the ambiguity and ask before classifying.
Ask only for missing goals, relevant file locations, and required tools.

## Keep Project Setup and Host Conversion Separate

Project setup means inspecting the target and proposing project-specific rules.
Host conversion means generating or updating this toolkit's managed skills and
agent files. Do not treat either operation as permission for the other.

The toolkit package stays outside the target repository. To maintain generated
files, run the `agentic-factory` CLI. Where that command is not installed, clone a
release tag of `Feigenbaum-Tech/agentic-factory` (private, needs read access) outside
the target and write `bun <clone>/bin/agentic-factory.ts` in its place:

```text
agentic-factory setup /path/to/project
```

The CLI records the host and the worktree location (`repo`, `home`, `custom`
with its base, or `workspace` with its root) in Git-ignored
`.agentic-factory/local.json`, records managed
files in `.agentic-factory/managed.json`, and offers a concrete preview before
applying generated files. Unless run with `--no-worktree`, it also asks for the
worktree location and the bootstrap steps to confirm, stores those steps in shared
`.agentic-factory/worktree.json`, and installs `.agentic-factory/bin/worktree.ts`
and the `setup-worktree` skill. It never runs bootstrap commands. An existing
`worktree.json` is kept without a question; `--worktree-copy PATH` and
`--worktree-command CMD` (each repeatable) replace only their own list, also in
non-interactive runs. `--no-worktree` installs none of the worktree files and
asks no worktree questions. Do not ask the user to edit its configuration by
hand. A worktree location does not authorize creation of a worktree. Normal task
workflows use the generated skill files and do not need access to the toolkit
package.

### Team Workspace

The `workspace` location sets up a persistent team workspace. By default the target,
an existing repository or a folder without one, is the team's Documentation Repo and
the workspace root itself. It holds own repositories in `repos/`, read-only reference
repositories of other products in `refs/`, one worktree per task in
`worktrees/<repository>/<task-slug>/`, and a generated workspace map (named by
`index_file` in `workspace.json`, `INDEX.md` without that field), all ignored by Git.

```text
agentic-factory setup /path/to/team-docs \
  --mode workspace \
  --workspace-repo product-a=https://git.example/product-a.git:own
```

In the separate layout the workspace root is a plain folder and the target lies in
its `repos/<name>/`. Propose it only when the user asks for it, or for a code
repository as the target (`--primary-role own`), which cannot be the workspace root.
A folder without a repository takes `--layout separate`, an existing repository
`--workspace-root PATH`; for an own one the root defaults to the parent of `repos/`
when it lies there. Setup never moves the target repository.

Setup lists the target, asks for further repositories by URL, or takes them from
repeatable `--workspace-repo NAME=URL[#BRANCH][:own|reference]` (branch `main` by
default; role `own` next to a Documentation Repo, else `reference`). URLs may be
remote URLs, `file://` URLs, or absolute local paths. The preview shows the folders,
the `.agentic-factory/workspace.json` diff, and every clone; after approval setup
writes the shared, committed `workspace.json` and the installed
`.agentic-factory/bin/workspace.ts`, then runs its `sync` once. Clone and fetch
use the user's own Git credentials and are the only remote access of the toolkit.

Being listed in `workspace.json` authorizes cloning. Agents never edit that file
or write into `refs/`. To add a repository later, the user reruns setup with
`--workspace-repo`, or extends the list in a reviewed, committed change; the next
`bun .agentic-factory/bin/workspace.ts sync` or task start clones it. Removing
an entry leaves its clone in place.

## Connect the Ticket System

Only in a Documentation Repo, and only when the user wants tickets to show the state of
tasks or a factory to take its tasks from them. The result is `.agentic-factory/config.json`:
the place of the tickets, what a ticket looks like at each step, and the calls with which
the factory reads and changes it. Skills read the same file.

1. **Ask and check the logins.** Ask for the ticket system, the place of the tickets, the
   account whose tickets the factory takes, the labels or statuses for each step, and
   whether tickets are released at one place or at two, one for documents and one for the
   implementation. When a `config.json` exists, take over from it what still fits; one
   with another `schema_version` is written anew. Read the names of statuses from a ticket,
   not from the columns of a board: they can differ.
   - Run `agentic-factory --help`. When the command is missing or does not list `example`,
     refer to "Installing the Factory" in the README of agentic-factory and stop here.
   - Check the logins: always `gh`, for the `account` of each repository in
     `workspace.json`, then every other program that `calls` starts. `notes` of the example
     says how to install such a program and log in. When a login is missing, name the
     command. The user runs it in their own terminal. Never ask for a password or a token,
     and never read one.
   - Check that a tool of this session can read and change tickets at this place; the
     skills need it. When there is none, say so and guide the user through setting it up.
2. **Write the draft** to a file outside every repository and show it. Begin with
   `agentic-factory example <name>`; a name it does not know lists those it has. For any
   other system write `calls` as described in
   [ticket_calls.md](references/ticket_calls.md). Replace the examples in `values`, `runs`
   and `steps`; put custom fields into `fields` and rules of the workflow into `notes`.
   Keep `knowledge` and the call `create`: with them the factory opens a ticket for what the
   weekly care of the pages below `knowledge/` leaves to a person. Its label must not stand
   in `runs` or `steps`.
3. **Check it:** `agentic-factory check --config <draft>`, in the Documentation Repo. It
   only reads. Correct the draft until only missing labels or statuses are left.
4. **Create what is missing.** Name the missing labels, and create them after a yes, with
   the tools of this session, but only when the system needs a label to exist before a
   ticket can get it. Only report a missing status: it changes the workflow of a team, so
   the user creates it. Then repeat step 3 until every point is in order.
5. **Try it on a ticket.** Ask the user for an open ticket that nobody works on; never
   create one. Say what stays: the assignment to the account and the comments, and that the
   ticket ends at the target of `merged`, in some systems closed. Without a target for
   `merged` it ends at `pr_ready`, or without that one at `started`, as if a run were at
   work: then the user has to move it on. After a yes
   - first try the tools of this session, which the skills use: set the label of one step,
     write a comment, read both back, and remove the label. Report what differs;
   - then run `agentic-factory try <ticket> --config <draft>`. It tries the calls of the
     factory and moves the ticket through every event of `runs`, which can take some minutes.
     When it refuses because the factory runs, the user stops it for the trial and starts it
     again afterwards. When a point fails, correct the draft; when the workflow forbids a
     change, the user allows it there or you choose another target. The user moves the
     ticket to a place that `runs` does not name, also when they name another one for the
     next trial: otherwise the factory could take it as released when it starts again.
6. **Write it.** Show the diff of `.agentic-factory/config.json` and write it after a yes.
   Make no commit. Tell the user to commit and push it: the factory takes over what is on
   `origin`, and nothing starts before that.

**Add only the ticket about the knowledge** when `agentic-factory check`, the list of pages
at the start of a session or the user names it, and the rest of `config.json` is in order: copy
`knowledge` and the call `create` from the example into a draft, with the user's name for the
label. Versions of the factory up to 3.1.0 refuse a config with these fields: ask first whether
every computer that works for this Documentation Repo has a newer one. Then do steps 3, 4 and
6. Step 5 is not needed, because `try` does not try this call.

## Propose Project-Rule Changes

Before proposing a project instruction change, read the current file and retain
custom rules. Present the evidence, open questions, exact proposed content or
diff, and files affected. Keep project setup guidance concise and grounded in
the target's confirmed goals, repository layout, actual checks, and actionable
quality constraints. Preserve other instruction files and present conflicts for
a decision rather than resolving them silently.

Wait for explicit approval of the concrete project-rule proposal before writing.
An existing-file change requires approval of its displayed diff. Rejected or
ambiguous proposals leave existing project files unchanged. Host conversion
approval is not project-rule approval, and project setup does not authorize
commits or publication.

## Verify and Report

Check only commands supported by the target project's evidence and the approved
scope. Verify changed files, local references, and the resulting diff. Report
checks actually run separately from unavailable or pending checks. Text review
does not prove agent behavior, host discovery, or runtime compatibility. Make no
commit, branch change, publication, or automatic worktree unless separately
requested and authorized.