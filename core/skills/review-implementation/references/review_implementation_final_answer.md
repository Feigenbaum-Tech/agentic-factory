# Review: [passed | failed | blocked]

[One sentence: what was reviewed, with the commit of each repository, or why the review could not run]

## Defects

- fixed [short hash] · [file:line](path): [problem]
- open · [file:line](path): [problem]

## Notes

- [file:line](path): [problem]

[Write "none" below a heading without items. When blocked, leave out both sections. If there was no plan, say here that the code was not compared with one. If defects were fixed, say that the commits of the correction are local and not pushed. If the correction caused an open defect, say so. If a correction stayed red, name the command and the worktree with its uncommitted changes.]

## Next Steps

[With open defects:] Decide about the open defects. Once they are fixed and committed, review again in a new session:

```text
/review-implementation [task-slug]
```

[Without open defects:] For a local PR-description draft, create a new session with the following command:

```text
/describe-pr
```

[When blocked:] [the step that removes the cause, for example committing the changes in the named worktree]

---

You can view the review here: [NN-review.md](tasks/{task-slug}/{NN}-review.md) [leave out when blocked]
