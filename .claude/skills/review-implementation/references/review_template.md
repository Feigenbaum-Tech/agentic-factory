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
  - "reviewed" names the last reviewed commit, so after a correction its commit.
  - Defects: every defect found. "fixed" with the short hash of the commit that
    fixed it, or "open". Wrong behaviour the correction caused is "open".
  - Notes: what a reader of the pull request should look at. A deviation from the
    plan with a reason in the test protocol names that reason. A mistake that was
    there before and that the change neither uses nor changes stands here too: say
    that it was there before, and propose a ticket of its own. A rare case names
    what has to come together.
    An open defect of the last review whose repository this review does not cover
    starts with "open in" and the name of the repository; the next review finds it
    by that. No other note starts so.
  - Dropped findings: what a reviewer reported and the code does not support,
    also after an objection of the implementer, with one sentence that says why.
    An open defect of the last review that is gone stands here too.
    Matters of taste stand here too, with "taste" as the reason.
  - A section without items says "none".
  - Without a plan, the line below "reviewed" says so: "no plan: not compared".
-->

reviewed [YYYY-MM-DD HH:MM] · [repository] [short hash]

## Defects

- fixed [short hash] · `[file:line]`: [problem] Evidence: [evidence]
- open · `[file:line]`: [problem] Evidence: [evidence]

## Notes

- `[file:line]`: [problem] Evidence: [evidence]
- open in [repository] · `[file:line]`: [problem] Evidence: [evidence]

## Dropped findings

- `[file:line]`: [problem] Dropped: [why the code does not support it, or "taste"]
