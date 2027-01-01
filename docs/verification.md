# Verification

Run every check from the `toolkit/` directory. They need Bun 1.3.3 or later and
Git, and the tests need no network: remotes in the tests are local bare repositories, and the
`bunx` run uses an isolated cache and an unreachable registry address.
`okf-bundle.test.mjs` also needs Python 3.9 or later with PyYAML: without PyYAML its
tests are skipped, except in CI (`CI` is set), which installs it. The same goes for the tests of
`knowledge-check.test.mjs` that start `gitleaks` and `validate.py`. The CI installs `gitleaks` in a fixed
version and compares its checksum with the one the release publishes.

```text
bun run test
```

`test/run-files.mjs` starts every test file in a process of its own, at most 8 at
a time (`TEST_JOBS`). A file that fails, crashes or ends before its tests have run
makes the run fail; its name and output are printed.

The typecheck runs `tsc` in strict mode over `bin`, `core/bin` and `lib`, in CI
on every pull request. Its dependencies are pinned in `typecheck/`, apart from the package, so
installing them needs the registry once.

```text
cd typecheck && bun install --frozen-lockfile && bun run check
```

The suites under `test/` cover:

- `generate.test.mjs`: generated skills and roles for all three hosts against
  `test/fixtures/baseline-manifest.json`, the SHA-256 of every file the former
  Python CLI generated at revision `9c865d9`. Only the `SKILL.md` of the skills
  in `EXPECTED_DEVIATIONS` may differ, and each listed one must differ; the two
  removed `describe-pr` walkthrough assets are named in `REMOVED_FILES`.
  Skills added after the baseline are named in `ADDED_SKILLS`; they must be
  registered in every profile, have no baseline files, and are added to the
  expected file set from `core/skills`. The baseline counts are 71 files for
  the default selection and 72 with `setup-worktree` (the CLI default); the
  expected counts add the files of the added skills, of the reference files in
  `ADDED_REFERENCES` and of the roles in `ADDED_ROLES`. The Claude Code roles in
  `EXPECTED_ROLE_DEVIATIONS` differ from the baseline only by their added
  `model` line; without it they match byte for byte. The reference files in
  `CHANGED_REFERENCES` must differ. Every other reference file stays
  byte-identical. The model tiers are checked as well: the tier vocabulary
  `fast` and `standard`, the tier each core role declares, rejection of
  unknown metadata keys and tiers, `model_tiers` only in the Claude Code
  profile, rejection of partial, extra-key, empty or non-string maps, and no
  `model` line for a role without a tier. Tool access likewise: the tool group
  vocabulary, rejection of unknown, duplicate or empty groups, `tool_names`
  only in the Claude Code profile, each role's Claude Code `tools` line equal to
  its HumanLayer original, and no `tools` line for Copilot and Codex. Renamed
  skills (`create-tdd` to `create-tech-design`, `iterate-tdd` to
  `iterate-tech-design`) are compared under their new paths. Also determinism and rejection of
  unknown hosts, unknown optional skills and output directories inside the
  target or toolkit.
- `test-flow-skills.test.mjs`: the BA test flow skills are registered as
  default skills in every host profile, their frontmatter `name` matches the
  folder, their reference links resolve and every reference file is linked,
  and the test plan template keeps the sections and case keys that later
  steps parse. Every test-management adapter declares each contract
  operation exactly once with an availability of `available`, `unavailable`
  or `unverified`, the config template is valid JSON with exactly the keys
  the contract documents, and the skill names the required transfer
  operations and the `Zephyr Sync` line format. The test run template keeps
  its frontmatter keys (including `retest_of`), sections, results table
  columns and `Bugs` item format, `run-acceptance` names the run operations
  and `create_and_link_bug`, the `Zephyr Sync` line format it parses, the
  evidence path, the `Bugs` statuses it writes and the retest fields, and its
  copies of the shared
  test-management references are byte-identical to those of
  `create-test-plan`. `review-implementation` and the `implementation-reviewer`
  keep the line between the two reviewers, who run no tests, the correction keeps
  its limits (only one, no notes and no whole suite for the implementer, checks
  before the commit, then one reviewer, no push), the skill classifies every kind the role reports, a new
  review takes in the open defects of the last one after both reviewers, its answer
  has the fields of the schema, and the template of `NN-review.md` keeps its
  headings. `describe-pr` reads exactly the headings that this template and the one
  of the test protocol write, and the final answers of the three implementation
  skills name the review before `/describe-pr`. The section "Ticket" is identical in the eleven skills that set a state, and
  "Release for the Factory" in the three that offer it. Whether a model follows them is left to a test by hand.
- `review-answer.test.mjs`: the answer of a review session. Valid answers for all
  three results; a missing field, an unknown result or status, a wrong type and
  `passed` with an open defect are no answer.
- `managed-state.test.mjs` and `cli.test.mjs`: preview, operation
  authorization, hash-bound diff and deletion approval, local-edit conflicts,
  unsafe paths, malformed or symlinked records, ignore verification of
  `local.json`, readable output, and one-round toolkit updates. A managed file
  that is no longer shipped and already gone leaves the record; one that is
  still shipped and missing stops setup, also when this setup does not write it
  (team settings with a personal worktree location, `--no-worktree`).
- `preview.test.mjs`: unified-diff hunk order against recorded fixtures.
- `worktree-config.test.mjs` and `worktree-script.test.mjs`: the four worktree
  locations, bootstrap detection and confirmation, `--worktree-copy`,
  `--worktree-command`, `--no-worktree`, and the installed `worktree.ts`
  (branch reuse, a branch only on `origin`, path-exists stop, no overwrite, `--dry-run`, `--from`, task
  directory, `--list-stale`).
- `workspace-config.test.mjs` and `workspace-script.test.mjs`: team workspace
  setup, repository validation, clone and fast-forward sync, stops on dirty,
  other-branch or diverged clones, `refs.lock` and `status`. The workspace
  lock: `sync --lock` records every other repository and rewrites only on new
  commits, refuses commits not on `origin`; `sync --locked` clones a missing
  repository at the locked commit with its branch tracking `origin`,
  fast-forwards up to the lock and never past it, leaves a clone ahead of the
  lock unchanged (exit 1), reports a locked commit missing from `origin` and a
  branch mismatch, syncs repositories missing from the lock, ignores unlisted
  lock entries, stops without a valid lock, and `status` lists the lock file.
  The optional `account` per repository: validation of the login, a
  `workspace.json` without it keeping its bytes, merge, replace and role change
  keeping it, and a hand-added `account` surviving the next setup without a
  conflict. The orientation file of the separate layout keeps the bytes of
  `fixtures/orientation-separate.md`.
- `okf-bundle.test.mjs`: the knowledge bundle of a new Documentation Repo, read by the
  scripts of the OKF skills. `validate.py` finds no error in `knowledge/` and
  `projects/`, only the expected warning `W125`. A note and a project made from
  the templates bring no error either, and `scan.py` finds each in its directory. The
  rules of the bundle name the section of `okf-generate` that says what to record.
- `knowledge-index.test.mjs`: `knowledge.ts index` as a process: folders, drafts,
  deprecated and broken pages, a folder that cannot be read (skipped for root), no
  `knowledge/`, and the two steps that keep the text below 9,500 characters, with
  300 pages. The rule to record decisions and what the config lacks for the ticket about the knowledge are missing in a session of the factory. What Claude Code does with the output is not tested here.
- `knowledge-check.test.mjs`: one violation of each rule in a repository with a local bare
  origin, where `knowledge.ts save` then leaves commit, files and origin as they were. With the
  real `gitleaks` and `validate.py`; the output never holds the secret, which is put together at runtime. Also the
  limits of a run without a person, and which links of a page count.
- `knowledge-save.test.mjs`: what `knowledge.ts save` commits and pushes, with other open and staged
  files, a push of somebody else with both entries of `log.md`, a refused push and the token of the account.
  `gitleaks` and Python are stand-ins here.
- `maintain.test.mjs`: `agentic-factory maintain` on two computers with a clone each and a stand-in for
  `claude`: the two commits on origin and the unchanged checkout, two clones that begin at the same time, the
  takeover after 24 hours and the first computer coming back, a weekly care that another computer has just ended, quota, stop, signal and kill, a second run on the
  same computer, every kind of forbidden change, also committed by the session itself, a secret in its answer, a
  push of somebody else meanwhile, and what keeps the command from starting. After every test the worktree and
  the folder with the code have to be gone.
- `test-flow-skills.test.mjs` also checks that `create-research`, `create-plan` and
  `review-implementation` carry the same section on knowledge pages and name it in a
  step before the work on the code. What to record without being asked stands only in
  `okf-generate`, and `iterate-design-discussion` and `iterate-prd` apply it after the
  document is updated. Whether Claude applies it rightly is not tested here.
- `shared-entries.test.mjs`: the hooks and the merge rule. The text of
  `settings.json` with own hooks, on one line, with tabs and with CRLF; entries made
  by hand; files that cannot be changed safely; setup in a new and an existing
  Documentation Repo, after the team has removed the entries, with `--approve-managed`
  and uncommitted changes, in a single repository and for another host. The installed command runs in a shell.
- `target-state.test.mjs`: classification of the setup path (missing, empty
  folder, folder with files, inside a repository, installation from the
  Primary Repository, a subfolder or a Workspace Root with one or several
  candidates), and the stop at a repository with the folder of 2.x, without a write.
- `root-layout-new.test.mjs`: a target without a repository becomes the
  Documentation Repo and the Workspace Root itself, guided with the proposed
  answers and without questions: `git status` hides clones, worktrees and the
  workspace map, existing files stay and the box names the workspace folders
  that already hold some, a folder name that is no repository name needs
  another name, and `--layout separate` or the role `own` keep
  `repos/<name>/`. The orientation file has the paths of either layout, also
  with another map name, and the introduction shows the layout that the options
  and the place of the target give; an answer that leads to the other layout
  introduces that one once.
- `root-layout-join.test.mjs`: joining clones the Documentation Repo of a URL into
  the target folder itself, guided and without questions, whatever the folder is
  called; a repository without `workspace.json` becomes the Documentation Repo
  without a role question. A folder with files stops before the clone, a list
  without a documentation repository or a repository set up in the separate layout
  after it, each with the way out, and a setup
  cancelled after the clone is completed without `--primary-repo`, guided and
  without questions; only a repository without `workspace.json` also needs
  `--mode workspace`, and the message says so.
- `root-layout-existing.test.mjs`: an existing repository with the role
  documentation proposes itself as the Workspace Root, beside and below `repos/`,
  and the role `own` keeps its proposals. A clone made by hand of a repository
  that is set up already gives the same `local.json` as joining; `--mode single`
  goes first. A repository without a commit and without toolkit files goes on like
  a new target: a setup declined after the first stage gives the same result with
  the same call, `--primary-name` and the first commit included, also in the clone
  of an empty repository.
- `second-person.test.mjs`: a clone of a workspace that is set up already needs
  only `workspace.ts sync`: it writes the `local.json` that setup would write,
  clones every listed repository, leaves `git status` empty, a worktree can be
  created and a later setup has nothing to change. `status`, `lock`, `worktree.ts` and
  `task.ts start` name `sync` before and write nothing. Without a documentation
  repository in the list, without one of the ignore rules or with a file of the
  user in the place of the workspace map, `sync` stops and writes nothing.
- `workspace-root-layout.test.mjs`: the ignore rules and refusals of the root
  layout, the name of the workspace map, worktrees, `task.ts` and `refs.lock` with
  paths below the root. In both layouts setup and `sync` leave a file of the user in
  the place of the map unchanged and name `--workspace-index-file`, while a
  generated map is replaced.
- `structure.test.mjs`: the structure step for single mode and the separate layout
  (`--layout separate` or the role `own`): folders, `git init -b main` in
  `repos/<name>/` or in the target, no repository at the Workspace Root, cancel
  without writes, mandatory Primary Repository name, non-empty folders kept
  unchanged, a repository target with a commit that proposes `single` and refuses
  `--layout` and `--primary-name`,
  the clone of the
  Primary Repository and an unreachable Primary Repository URL (AC-01–AC-03,
  AC-06–AC-08, AC-15).
- `run-files.test.mjs`: the runner itself, with a red, a crashing, an early ending
  and a missing file.
- `e2e-flow.test.mjs`: the flow after stage 1: bootstrap detection in the
  cloned checkout, the remote default branch and `--primary-repo URL#BRANCH`,
  the first commit (only for repositories without one; one commit after
  which `worktree.ts` works), further repositories without toolkit files, a
  failing further repository with exit status 1, the URL-only repository loop
  with the `main` fallback, and the next steps (AC-04, AC-05, AC-09–AC-11,
  AC-15, AC-16).
- `join.test.mjs`: joining in the separate layout through the Primary Repository URL, cloning every
  listed repository and writing only personal settings and the workspace map, the
  rename of a fresh clone to the single listed own repository, and the stops
  when that folder is taken or no own entry matches (AC-12).
- `documentation-repo.test.mjs`: the Documentation Repo in the separate layout: joining,
  the optional append to an existing orientation file, team settings and bootstrap steps
  of the code repositories. The conversion of an installation, by menu and by
  `--primary-role documentation`, makes the repository the Workspace Root itself,
  named before the yes, and `--workspace-root` chooses another folder. So does a clone
  of an `own` Primary Repository without a saved workspace, whatever its folder is called.
- `rerun.test.mjs`: the rerun menu from the Primary Repository, a subfolder and
  the Workspace Root, the selection between several candidates, add and remove
  with `workspace.json` diffs (clones stay), sync, settings, a host switch with
  one summary confirmation (emptied folders removed, user files kept, a locally
  modified managed file stops it), exit, the reduced
  menu of a single-repository installation, flags that skip the menu, and the
  progress header (AC-13, AC-14). A rerun on an installation without `model`
  lines updates every unmodified Claude Code role to its mapped model, and a
  locally edited role stops it with a conflict.
- `compat.test.mjs`: workspaces set up by the installer of 2.2.0, extracted from the tag `v2.2.0` with `git archive`
  into a temporary directory, are moved with the commands of "Moving from 2.x", read from the README, and updated in one call
  with `--approve-managed --no-sync`. Settings and the team's own files stay byte for byte, a workspace in the separate
  layout keeps its place, the factory leaves the project, and a second run changes nothing. A changed managed file or a file in
  the place of a new script stops the call before any write. It needs this local tag and fails without it.
- `ui.test.mjs`: the prompt layer on a virtual terminal (arrow keys, shortcut
  keys, multi-select with Space, text input, Ctrl+C restoring raw mode and the
  cursor, `NO_COLOR`), boxes clamped to the terminal width without losing
  characters, spinner cancellation and terminated child processes, the plain
  fallback without a TTY, and pseudo-terminal tests of the CLI (AC-19, AC-20 in
  part).
- `package.test.mjs`: package identity (`private`, `Apache-2.0`, Bun `>=1.3.3`,
  the `test` script, no dependencies and the entry `bin/agentic-factory.ts`).
- `factory-parts.test.mjs` and `factory-session.test.mjs`: `runSession`, the
  only place that starts Claude without a person present. Arguments and the
  environment allow list, ports per slot, the lowest free slot, a missing or broken deny list stops
  the start, turns and denials from the output, quota results, waiting that
  does not count against the time limit and what a session tells about it, and the end of all processes of a
  session, detached ones included (Linux only), also when only its run is stopped or the calling process
  gets SIGINT, SIGTERM or SIGHUP, exits or breaks, a second session of the same task in another checkout or
  another workspace, and the removal of the
  Docker Compose project of a session, played with a stand-in for docker. SIGKILL of the caller is not
  covered here: Claude then runs on without a time limit. A stand-in plays the output of
  Claude Code; no network, no quota.
- `factory-prepare.test.mjs`: what `agentic-factory run` does before its first step,
  with real Git against local bare repositories. Every place a task branch can be
  in, two repositories in different ones, diverged branches left unchanged,
  uncommitted files after a failure and after an interruption, the task folder
  not pushed before its code, setup commands without a login, a setup that was killed or takes longer than 15 minutes, and each fetch with
  the token of its own account.
- `factory-run.test.mjs`, `next-action.test.mjs` and `git-queue.test.mjs`: `agentic-factory run`, called as `daemon.ts run`, with stand-ins for `claude` and `gh`
  (`fixtures/fake-gh.mjs` keeps the pull requests and their checks in a file and
  records arguments and token of every call). Pushes while a session works, interruptions and
  failures, a review before the pull request and after a repair, one with an open
  defect, an interrupted one, one by hand and commits that change nothing, a second
  computer, one or two draft pull requests with their exact
  arguments, opened only on pushed commits, the ticket line, a failed session for
  the text, a second pull request that could not be opened, a closed one, green
  and red checks, one restart, a repair with the log of the failed job, 3 repairs
  that do not help, a repair without a commit or with open files, failed checks
  without a log, an interrupted repair, two repositories with one red, a conflict,
  missing checks, a ready pull request that becomes a draft before new commits, a merged
  one with and without newer commits, Ctrl+C while waiting for checks or a log, and
  every row of the decision table. The 30 seconds between two questions are short
  here (`fixtures/fast-clock.mjs`). The workspace lists `github.com` addresses
  that Git replaces by local bare repositories; every protocol but `file` is
  refused.
- `by-hand.test.mjs`: `daemon.ts run`, `implement` and `review` as processes, with and without `--json`. A code repository as the folder, skills with another
  contract, a session of the factory and a service that works in the same workspace refuse them. The service leaves a run by hand
  that lives alone, goes on with its session after SIGKILL, and does not repeat a review that has passed by hand (Linux only in part).
- `core-imports.test.mjs`: no script of a project imports from `factory/`, `daemon/` or `tracker/`, and `factory/` from neither of the
  other two. The files are read as text, so types and `import()` count too.
- `core-without-factory.test.mjs`: every command the skills and the hook call, in a fresh workspace without `agentic-factory` on the
  `PATH`, and what `task.ts` says to the commands that have moved.
- `task-check.test.mjs`: each finding of `task.ts check` with its exit code and fix, that every skill names the same codes, and that
  a missing module ends neither with 0 nor with 3.
- `task-release.test.mjs`: `task.ts release` with real Git: only the folder of the task in the commit, a refused push, new commits on
  `origin`, `--print` without a change, the kind of work it names, the token of the account, and every task it refuses.
- `async-calls.test.mjs`: a slow `git ls-remote` and a slow `gh auth token` do not hold up a timer of the same process.
- `workflow.test.mjs`: the next step and its text for every workflow and state, without files.
- `factory-documents.test.mjs`: the documents of a run with a stand-in for `claude`: their order in `rpi`
  and `prd`, each on `origin` before the next session, an answer without document or state, no
  start in `freestyle`, the steps the run tells once they are on `origin`, the program of the ticket calls that fails in a session, and the snapshot of the code: two runs at the same time with a commit on `origin` between them, clones with
  open files or on another branch, a repository that cannot be fetched, an interrupted document with and without its snapshot, and none left at the end. What the skills write is
  not covered here.
- `daemon.test.mjs`: `daemon.ts` with the same stand-ins, from the label to the pull
  request. A failed run beside the next issue, missing or several task folders, no plan,
  GitHub not reachable at the start or the end of a run, an issue deleted meanwhile, a renamed label, SIGTERM during a session, the token
  of the account, an open predecessor that keeps an issue waiting until it is closed, issues of others, of nobody, at once released and blocked, or only released in the list, another contract, also when only
  `origin` has it, and an open file that is in the way of `origin`. The label of each step and the comment with the
  summary of each document, also when GitHub does not take them. A requested version: the loop
  ends in the next round, or once the end of the run is at its issue, and such a round does not pass a trial, nor does one that only writes the end of an earlier run. With
  interrupted tasks it first goes on with these, all together: every reason why it cannot go on ends the loop after one round, while an
  unreachable GitHub, a fetch without an answer, another repository for the issues and an empty quota do not. Most cases run the loop in the test process, where a minute passes at once.
- `daemon-parallel.test.mjs`: several tasks in one factory. Four released issues whose sessions wait for each
  other reach their pull requests, each with ports of its own; a run that breaks and one that fails block only
  their own issues; an end that GitHub does not take holds up only its own task; an issue without free ports waits.
  While the worktree of one task is set up, another one commits and pushes in the same clone.
  `status` names the pause while a session waits for quota.
  SIGKILL during two sessions: both go on in the same session (Linux only). Four real tasks are left to a test by hand.
- `daemon-halt.test.mjs`: a person blocks or closes the issue of a run. Its processes and containers (stand-in for docker) are gone and the run
  beside it reaches its pull request; the same while it waits for the CI, during the setup of its worktree, with an empty
  quota and before an update. After a new release the same session goes on with its open files. Old labels in the list
  of GitHub and a GitHub that does not answer stop no run. A label set on a phone is left to a test by hand.
- `daemon-close.test.mjs`: every row of the table that decides whether a task is finished, without files. Then the loop with
  real merges in local bare repositories: two repositories of different accounts, a squash that deletes the branch, a check mark that only comes from
  `origin`, GitHub without an answer, a closing that fails, an issue opened again, one that is blocked or has no label, a board where merged ones only move on, issues of others, later commits here and on `origin`,
  a task with documents only, a pass that hangs while another issue starts, and a chain of two tasks. A real merge across two accounts is left to a test by hand.
- `daemon-maintain.test.mjs`: the weekly care of the knowledge by the service. When it is due, as a table. Then the loop
  with a clock the test moves: nothing without a page, the next care after seven days, also after a failed one, two
  computers with one care a week, a task that begins and ends meanwhile, an update that waits, an empty quota before
  and during the care, and a care that cannot begin. `daemon.ts` as a process, ended by SIGTERM in the middle, ends
  its reservation after the next start (Linux only).
- `knowledge-ticket.test.mjs`: the ticket for what the care leaves open, for GitHub and Jira with stand-ins for `gh` and `twg` and the real loop. A failure
  opens it, the next care comments there, a clean one closes it, and no run begins for it, also when it stands as released. A ticket tool that does not answer,
  with a restart, a new ticket that the list does not show yet, one that is refused for good, a config without `create`, and `agentic-factory maintain` by
  hand. The options of `twg jira workitem create` come from its help; a real Jira was not asked.
- `daemon-restart.test.mjs`: `daemon.ts` as a process, ended in phase 2 by SIGTERM or, together with
  Claude, by SIGKILL, or by SIGKILL alone while Claude works on. The next start continues the same session, ends a process the old one has left
  behind and removes its containers (stand-in for docker). Two workspaces with the same slug work at the same time and keep
  their logs apart, and a session started by hand is not ended. A second factory, and locks without their process (Linux only). Systemd and the end of WSL are left to a test by hand.
- `daemon-quota.test.mjs`: the pause after an empty quota for two workspaces, with a known, an unknown and a
  past reset, a session that waits while its run is at work, and the single run that tries again after an unknown reset.
  The clock is played and the runs only name their end and what their sessions tell.
- `tracker-config.test.mjs`: both files in `examples/`, every rule of the config with its message, and where a ticket stands. The parts of a
  config in the README have to be valid too, and `ticket_calls.md` of the skill `setup` has to name each call once with its placeholders.
- `tracker-contract.test.mjs`: the same cases for `examples/config.github.json` and `examples/config.jira.json`, with stand-ins for `gh` and `twg`: the list,
  a ticket, its open predecessors, every event for both kinds of work, steps, assignment, comments there and back with text that nobody
  controls, a refused change, failures that pass, an expired login and a deleted ticket. For Jira also more than 500 tickets, more than
  100 comments and a hidden email. The stand-in for `twg` answers in the form that version 1.6.3 gave on a real Jira; real GitHub and Jira are not asked.
- `config-tracker.test.mjs`: what only one ticket tool can show, with the example for GitHub and with a tool that knows nothing of it: the
  labels after every single call, also when the next one fails, a change that only looks done, answers of another form, `check`, and the
  text of every comment. Also how a program gets its input: whole, by the path `/dev/stdin`, and without a file that stays.
- `try-config.test.mjs`: `daemon.ts example`, `check --config` and `try` as processes with stand-ins for `gh` and `twg`: the way through every
  event, what stays on the ticket, a call that fails, a change the workflow forbids, tickets that cannot be used, a factory that runs for
  the same workspace, and nothing written by a check. Real tickets are left to a test by hand.
- `no-ticket-system.test.mjs`: no command and no label of a ticket system in the skills, `tracker/` and `daemon/`.
- `next-start.test.mjs`: the order of the tickets and every row of the table that decides
  who may start one, without Git and a ticket tool.
- `daemon-board.test.mjs`: the loop with that other tool, a column to release documents, one for the implementation, and blocked as a label
  beside the status. Each work has its own places, a refused change ends in one comment, and an expired login gives up nothing.
- `daemon-jira.test.mjs`: the loop with the example for Jira and the stand-in for `twg`: from the column for released tickets to a pull request
  with a green CI and after the merge to Done, the documents with one comment for each, tickets of nobody and of somebody else, and an
  open predecessor. Pull requests stay on GitHub.
- `daemon-check.test.mjs`: `daemon.ts check` with one case for each point, each time with the
  proof that nothing was written, and the text of `status`. What `claude auth status` answers is taken
  from its documentation.
- `factory-install.test.mjs`: the installation into an empty home folder, from a local bare repository with
  tags of this checkout. Forward and back, the third version, an unknown tag, a broken version, a clone that is cut off, a
  running task, the refusal in a session and the calls of `systemctl` and `loginctl`, played with stand-ins.
  The installed command sets up a project, and an unknown word sets up nothing.
  `systemd-analyze` reads the service (skipped without systemd). The installed command then brings an issue to
  its pull request while the clone it came from is gone. That systemd starts the service is left to a test by hand.
- `factory-update.test.mjs`: the installed command as a process, with tags in a local bare repository. `start`
  changes to the highest tag, on trial until its first round is complete, and `status` names both versions.
  An installation during the trial, a repository that cannot be reached, no workspace, and a session of the
  factory. A clone that is cut off, a version that does not load, has another number, needs a newer Bun or fails its
  self-test, one that crashes, is killed or gets a signal in its first round, one that ends before it holds the lock, once and twice in a row, skills with a higher contract, settings it cannot read, and
  the way back by hand: which version runs, what `status` says and what the next start does. `update` during a session: the task ends with its
  pull request, a second released issue stays, the process ends with 0 and the next start runs the new version.
  `update` while the factory waits, of a version that has failed before, back to an older one, without a network,
  in the first round of a trial, during the fetch of a start, and everything it refuses, also a request that names a path (Linux only). `update` while a 2.1.0 runs. `status` without git and with a damaged list of workspaces. A task that SIGTERM
  has interrupted: the old version ends it in the same session and the start after that changes, or the new one takes over at once when the skills only fit to it.
  One that cannot go on, or that makes the old version crash or be killed, does not hold up the change. `SYSTEMD_EXEC_PID` is set by the test; the new start by systemd is left to a test by hand.
  Older skills: no other issue starts, and their update comes after the trial and the last run of the workspace, before the
  issue that waits. A changed skill holds up only its own workspace, and a clone of the toolkit
  changes nothing.
- `skills-update.test.mjs`: that update alone, with real Git: one commit with the files of the installer only, open and staged changes that
  stay, a changed file, a refused push, and a commit that fails. New hooks are in the commit and its message; with open changes in
  `settings.json` or invalid JSON only they wait, `check` warns, and its command brings them later.
- `choose-version.test.mjs`: the same decisions as tables, without Git and processes, also the self-test that
  takes too long.
- `contract.test.mjs`: the formats between factory and skills as a hash. When one changes, raise the
  contract or confirm the hash.
- `factory-checks.test.mjs`: every result a check run or commit status can have,
  old commits and attempts, and each time limit of the wait, with a played clock.
  How a restarted job shows up in the answer of GitHub is an assumption here, and
  so is what `gh run view --log-failed` prints for a cancelled job.
- `session-hook.test.mjs`: the installed `task.ts hook` as a process with the
  hook input on stdin. Name and entry for a slug, a unique number and a path;
  IDE blocks before or behind the call; an ambiguous number or a closed task
  asks and writes nothing; two steps, the same step again, another task and
  another session; no name and no entry in an unattended session; `/create-task #47`, projects and a project and task of the
  same name; a question that only mentions a skill; a broken line, an
  unreadable file and invalid input with exit 0; calls from a subfolder, from
  `repos/<name>/` and from a linked worktree; the `.gitignore` rule in new and
  existing installations and a second setup run without changes. `PreToolUse`
  for the `Skill` tool: a pending entry whose name the next prompt sets, one
  entry for both events, subagent calls ignored; a typed `/use-task 47` and the
  following `task.ts use` writing once; `use --step --session`; `use` without a
  session id, with an ambiguous number or an unknown slug ending with exit 2.
- `task-list.test.mjs`: the installed `task.ts list` as a process with a stand-in
  for `claude agents --json` on the PATH (no real claude). The three groups with
  `done` and `cancelled` left out, `busy` as running and `waiting` or `idle` as
  waiting for you, the next action per step, a session counted only for the task
  of its last entry, sessions without a task and of other folders, a project
  group, garbage in the output, a failing, missing, non-JSON or timed-out
  `claude` ("Sessions unknown", tasks still listed), the missing-hook note and
  its absence for other hosts, a broken `status.json`, arguments rejected, and
  the workspace byte for byte the same after the call. Pull requests with a
  complete stand-in for `gh` (no network, no real `gh`, no token): merged, open,
  draft, closed and no PR, the exact `gh pr list` arguments, the token of the
  repository's account in `GH_TOKEN` and no `gh auth switch`, one token fetch per
  account and call, no `GH_TOKEN` and no token fetch without an account, an
  account that is not logged in, a failing or timed-out `gh` ("PR unknown", the
  list complete), repositories outside `github.com` and a repository missing
  from `workspace.json`, done tasks not asked, and no token in any output.
- `user-docs.test.mjs`: the user guide, `docs/README.md` and every `docs/NN-*.md`, as text. Relative
  links and anchors resolve, images have an alternative text, Mermaid diagrams have `accTitle` and
  `accDescr` and are of an allowed kind, and every skill and every command of `agentic-factory` and
  `task.ts` exists. The start page links every page, and the README links the start page before its
  first section. The setup page asks for the least versions that `agentic-factory check` and
  `package.json` ask for. Each rule also meets a small text that breaks it. Diagrams are not rendered;
  look at them by hand in light and dark mode when one changes. The pictures in `docs/images/` are not
  compared either: when a comment of the factory or the text of a pull request changes, change the
  template in `docs/images/src/` and take a screenshot of it with a headless Chromium, in the window size
  the template names and with `--force-device-scale-factor=2`.
- `script-size.test.mjs`: no script in `bin/`, `lib/` or `core/bin/` has more
  than 500 lines, without exceptions.
- `bunx-setup.test.mjs`: `bunx` with the package from a folder installs the factory with `install <version>`, writes the same
  files with `setup` as without a command, and setup in a fresh
  Git repository writes `managed.json` with `toolkit_version`; from a missing
  path in workspace mode with flags only, it previews stage 1 without writes,
  then creates the Workspace Root, the Primary Repository with its first commit
  and `WORKSPACE.md`, with plain output and no ANSI codes (AC-22).

Release 1.3.0 changes behavior that earlier checks pinned: the default primary
role, the setup transcript wording, the `--workspace-repo` default role, the
`task.ts start` session location and the join role question. The tests
assert the new behavior; the breaking changes are listed in the README under
Release Notes.

Markdown changes are checked with the repository's markdownlint diagnostics, and
`git diff --check` must be clean.

The pseudo-terminal smoke test runs the CLI through util-linux
`script -qec` and drives it with key sequences: arrow-key host selection under
`NO_COLOR` (no color codes), `Ctrl+C` before approval (no writes, cursor
restored), and `Ctrl+C` while a spinner runs: during the default-branch query
and during the workspace sync, with a `git` wrapper on `PATH` that hangs, the
CLI exits with status 2, names what is done, and the hanging process is
terminated. The sync test also sees a repository line before the sync ends. It runs on Linux only and is skipped with a visible reason when
util-linux `script` is missing. It checks behavior, not the look in a real
terminal emulator. Interactive flows beyond it are covered by the virtual
terminal and by piped plain-text runs. Still manual: a full interactive run
with `bunx` against a missing path in a real terminal, and a join run on
a second folder.

`test/live/session.mjs` runs `runSession` with a real Claude Code and a real
deny list in a throwaway folder. It uses quota and a login, so it is started by
hand and never in CI. Its head comment lists the options. It shows that the
denials take effect, that a push to the own branch arrives while a push to
`main` and a forced push are denied, that normal work still succeeds, and that
the time limit and an interrupted caller leave no process behind. The pushes go
to a local bare repository.

`test/live/review.mjs` runs the review of `agentic-factory review` with a real Claude Code at a small
diff with eleven places built in: seven defects and four things that are at most
a note. It prints expected and found side by side, and each finding of
`/code-review` next to the items of `NN-review.md` about the same file. Four
places count only when `/code-review` reported them: a small mistake, a broken rule of
`CLAUDE.md`, and two mistakes that were there before the change, of which the new code
uses only one. Otherwise the script calls them OPEN and ends with exit
code 1: that says nothing about the skill, so start it again. Afterwards it checks that the
defects are fixed in the code and committed, that the tests are green and the
replaced test fails without the sorting, that the other four places are
unchanged, that there is one commit of the correction, and that nothing was
pushed. From the log of the session it prints how long each step took and checks
that no reviewer ran tests and the implementer never the whole suite; it only sees
test commands that are written out in a shell call. It is started by hand as well; `--setup-only` builds the
workspace and checks the eleven places without Claude.

`test/live/resume.mjs` is started by hand in the same way. It kills a session and
the process that started it while a subagent works, continues the session with
`--resume`, and checks that the id is the same, that a denied command is still
denied, that the work is done and that the answer has the requested form.

`test/live/knowledge.mjs`, also started by hand, tries the knowledge with a real Claude Code on throwaway clones
of a Documentation Repo with a local origin. It shows who gets the list of pages (a normal session, one of the
factory, a subagent, a resumed one), compares answers and tokens for the same questions without and with the list,
plays conversations to see which decision becomes a page, and runs `maintain` on a dead link and a contradiction
built in. The clone, the deny list, the questions with their expected answers and the conversations are
parameters; its head comment lists the options.

`test/live/factory-run.mjs`, also started by hand, runs
`agentic-factory run` with a real Claude Code, local repositories and the stand-in for
`gh`, from the last open phase through the review to the pull request that is ready,
with green checks. Plan and test protocol hold
internals on purpose. It checks that the review names the pushed commit, that the
pull request stands on it and that none of these words is in the text, and names the file with the text: whether
it reads well, a person decides. With `--red-once` the stand-in for `gh` runs a real
check in a fresh clone of each commit of the pull request: `git diff --check` for
the whole diff. A line of the README ends in a space, which `bun test` does not
notice and the review leaves out as style. Red, log and green are the result for
exactly that commit, so a commit that does not repair the cause stays red. The
script then checks that one repair session was enough, that the whole diff was
reviewed again, that the last commit passes the check, that the tests pass in
other time zones and that an existing test still asks for the same. If the space
was already removed before the pull request, the script says so and has to be
started again.

These checks establish file formats, local CLI behavior and the delivery path on
Linux. They do not prove native host discovery, role delegation or runtime
execution, and Windows and macOS are untested. See
[host compatibility](host-compatibility.md) for per-host evidence and limits.
