# Summary

<brief bulleted list summarizing the changes that were made. the list may contain as many bullets as necessary, probably at least 1 per phase of implementation, but up to 6 if necessary>

## Status

- Implementation status: [actual completed scope, checks, limitations, and pending human verification]
- Ticket: ENG-XXXX (link only if the actual ticket URL is known; otherwise omit the link)

## Next Steps

Once every phase is done and committed, have the whole change reviewed before the pull request. If the skill `review-implementation` is installed (Claude Code only), create a new session with the following command:

```text
/review-implementation [task-slug]
```

After that, for a local PR-description draft, create a new session with the following command. Creating or updating a remote PR needs separate publication permission:

```text
/describe-pr
```

---

You can view the plan here: [NN-plan-DESCRIPTION.md](tasks/{task-slug}/{NN}-plan-DESCRIPTION.md)

Checks and resume: [actual commands/results, blockers, and first unfinished authorized action recorded in the plan or outline and chat]. No separate result document is required.
