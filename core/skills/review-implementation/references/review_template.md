---
task: eng-xxxx-description
type: review
repo: [current repository]
branch: [current branch name]
sha: [result of git rev-parse HEAD]
---

# Review: [Title]

<!--
  One file per task; every review writes it anew. Later steps parse it, so keep
  the headings, the "reviewed" line and the start of each item as shown, in
  English; write the content in the language of the plan. Leave out this comment.

  - "reviewed" line: date and time, then each reviewed repository with the short
    hash of the reviewed commit, separated by " · ".
  - Each item: the place as `file:line` (`file` without a line), with the name of
    the repository in front if there are several. Then the problem in one
    sentence and the evidence.
  - Defects: "open", or "fixed" with the short hash of the commit that fixed it.
  - Notes: what a reader of the pull request should look at. A deviation from the
    plan with a reason in the test protocol names that reason.
  - Dropped findings: what a reviewer reported and the code does not support,
    with one sentence that says why.
  - A section without items says "none".
  - Without a plan, the line below "reviewed" says so: "no plan: not compared".
-->

reviewed [YYYY-MM-DD HH:MM] · [repository] [short hash]

## Defects

- open · `[file:line]`: [problem] Evidence: [evidence]

## Notes

- `[file:line]`: [problem] Evidence: [evidence]

## Dropped findings

- `[file:line]`: [problem] Dropped: [why the code does not support it]
