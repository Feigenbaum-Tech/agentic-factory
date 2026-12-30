#!/usr/bin/env bun
// agentic-factory command-line entry point (replaces the removed Python CLI).
// setup manages generated files in a target Git working tree; generate writes
// ordinary files into a separate output directory; install-factory installs this version of the
// factory on the computer.
import { ScriptError, errorMessage } from "../core/bin/shared/errors.ts";
import { JoinError } from "../lib/join.ts";
import { ProfileError } from "../lib/profiles.ts";
import { parseCliArgs } from "../lib/setup/args.ts";
import type { CliArgs } from "../lib/setup/args.ts";
import { CliError } from "../lib/setup/errors.ts";
import { run } from "../lib/setup/run.ts";
import { ManagedStateError } from "../lib/state/errors.ts";
import { TargetError } from "../lib/target-state.ts";
import { CancelledError, UiError, createUi } from "../lib/ui/index.ts";

export { CliError, parseCliArgs, run };

const USAGE = `usage: agentic-factory [target] [--operation setup|generate|install-factory] [--host HOST]
                       [--mode single|workspace] [--primary-repo URL[#BRANCH]] [--primary-name NAME]
                       [--primary-role own|documentation] [--layout separate]
                       [--include-optional SKILL]...
                       [--worktree-location repo|home|custom|workspace]
                       [--worktree-base PATH] [--workspace-root PATH]
                       [--workspace-repo NAME=URL[#BRANCH][:documentation|own|reference]]...
                       [--remove-workspace-repo NAME]...
                       [--workspace-index-file NAME.md]
                       [--worktree-copy PATH]...
                       [--worktree-command CMD]... [--no-worktree]
                       [--output-dir PATH] [--approve-change PATH=BEFORE:AFTER]...
                       [--approve-delete PATH=SHA256]... [--approve-managed] [--authorize]
                       [--initial-commit] [--no-sync] [--non-interactive]

Preview or manage portable agent skills in a Git working tree. A missing,
empty or non-repository target is first given its structure (stage 1):
--mode single runs git init in the target; --mode workspace makes the target the
Documentation Repo of a team (cloned from --primary-repo, else git init) and the
Workspace Root that holds repos/, refs/ and worktrees/. --layout separate or
--primary-role own puts the Primary Repository in repos/<name>/ of the target
instead; a new one then needs --primary-name. In an existing repository
--workspace-root sets the Workspace Root, by default a Documentation Repo itself.
A cloned Primary Repository with a committed workspace.json joins that
workspace. --primary-role documentation lists the Primary Repository as the
team's Documentation Repo on first workspace setup (default documentation); code
repositories listed next to it receive no toolkit files. Its first setup writes
the team settings (host, optional skills) to .agentic-factory/project.json; a
joining member takes them from there, and a differing --host stops. Change them
through the settings menu. --initial-commit
approves committing the toolkit files as the first commit of a repository
without a commit and without toolkit files.
An existing installation (target in the Primary Repository or a Workspace Root)
opens a menu: add, remove or sync repositories, update the toolkit, change
settings. Flags select the update without the menu; --workspace-repo adds and
--remove-workspace-repo removes a workspace.json entry (the clone stays).
--workspace-index-file names the generated workspace map (default WORKSPACE.md
in a new workspace, INDEX.md in one without index_file): letters, digits, '.', '_' or '-',
ending in .md, not starting with '.', not index.md or README.md.
--approve-managed approves every change and deletion of files that setup wrote and nobody
changed since, of managed.json and of the lines setup adds to .gitignore. A changed file
still stops the setup, and other existing files still need their own approval.
--no-sync leaves out the workspace sync after the writes. To update without questions:
agentic-factory <folder> --non-interactive --authorize --approve-managed --no-sync
--operation install-factory takes no target: it installs this version of the factory
into the home folder, with the command agentic-factory and a service of systemd.
`;

/** A thrown value with a truthy code property, such as a Node system error. */
function hasCode(error: unknown): error is { code: unknown; message?: unknown } {
  return typeof error === "object" && error !== null && "code" in error && Boolean(error.code);
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let args: CliArgs;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    process.stderr.write(`${USAGE}agentic-factory: error: ${errorMessage(error)}\n`);
    return 2;
  }
  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  const ui = createUi();
  try {
    return await run(args, { ui });
  } catch (error) {
    // A cancel names what earlier approvals already changed: the stage 1 structure,
    // and after stage 2 also the written toolkit files (R18).
    if (error instanceof CancelledError) {
      const done = error.done?.length
        ? `; already done: ${error.done.join("; ")}`
        : error.completed?.length
          ? `; no toolkit files written; the folders and repositories created before stay (${error.completed.join("; ")}); rerun setup to continue`
          : "; no target files written";
      process.stderr.write(`agentic-factory: ${error.message}${done}\n`);
      return 2;
    }
    if (error instanceof CliError || error instanceof UiError || error instanceof ProfileError || error instanceof ManagedStateError ||
      error instanceof TargetError || error instanceof JoinError || error instanceof ScriptError) {
      process.stderr.write(`agentic-factory: ${error.message}\n`);
      return 2;
    }
    if (hasCode(error)) {
      process.stderr.write(`agentic-factory: ${error.message}\n`);
      return 2;
    }
    throw error;
  } finally {
    ui.close();
  }
}

if (import.meta.main) process.exitCode = await main();
