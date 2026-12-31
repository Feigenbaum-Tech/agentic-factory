# Rules and Templates

This repository is one bundle in the [Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format) (OKF v0.3). OKF leaves folders, types and most fields to each bundle; this file sets them. The skills `okf-generate` (write) and `okf-consume` (answer questions) read it first, and it wins over their own rules.

Setup created these files once. They belong to the team: change them freely.

## Types

| `type` | Place | Template | For |
|---|---|---|---|
| `product` | `knowledge/products/<slug>/product.md` | [product.md](product.md) | a service or product |
| `platform` | `knowledge/platform/<slug>.md` | [platform.md](platform.md) | a topic that concerns several products |
| `decision` | `knowledge/decisions/NNNN-<slug>.md` | [decision.md](decision.md) | a decision and its reasons, numbered in order |
| `runbook` | `knowledge/runbooks/<slug>.md` or the product's folder | [runbook.md](runbook.md) | a procedure, step by step |
| `note` | `knowledge/notes/<slug>.md` or the product's folder | [note.md](note.md) | a fact, trick or pitfall |
| `project` | `projects/<slug>/project.md` | [project.md](project.md) | work with a goal and an end that spans several tasks |

A new type needs a row in this table, a template and an entry in `log.md`.

`tasks/<slug>/` belongs to the task skills, which bring their own templates. Tickets on GitHub or Jira follow [ticket.md](ticket.md). A ticket is no file of this bundle and has no frontmatter.

## What Belongs Here

What an agent records without being asked is set by "What to record without being asked" in the skill `okf-generate`. A person may ask for any entry that has a source and holds no secret. Rules of your own go into this section.

## Fields

```yaml
---
type: note                    # required, a type from the table
title: "..."                  # required
description: "..."            # required, one sentence
status: stable                # required: draft | stable | deprecated
superseded_by: other-page.md  # only when deprecated and there is a successor; relative path
stale_after: 2030-01-31T00:00:00Z  # only with a fixed review date, never estimated
---
```

- `draft` is planned or in progress, `stable` is valid, `deprecated` is finished or replaced.
- The bundle does not use `sources`, `generated` and `verified`. Name a source as a link in the text. To use these fields, delete this line and say here when they are required.
- Fields of your own start with `x-`.

## Text

- The team chooses the language of its pages and may translate the templates. Field names, types and folder names stay English.
- File and folder names are lowercase with hyphens.
- Link with relative Markdown links. Write each fact in one place and link to it.
- Never write down a secret, only its name and where it is kept.

## `index.md` and `log.md`

- Every folder directly below `knowledge/`, and `projects/`, has an `index.md` without frontmatter. Add each new page there: `* [Title](path) - description`. A product or project folder needs none.
- `log.md` has one section per day, `## YYYY-MM-DD`, newest first, with one entry for each new page, change of status or new type.

## Renaming and Replacing

- A renamed page leaves no copy behind; change the links in the same commit.
- A replaced page stays where it is, with `status: deprecated` and `superseded_by`.

## Scripts

Run the scripts of the two skills once on `knowledge/` and once on `projects/`, not on the root, which also holds templates, tasks and perhaps other repositories. `validate.py` then warns with `W125` about the `index.md` of the folder; that is expected.

## New Page

1. Copy the template to its place.
2. Replace the placeholders `<...>` and delete the comments `<!-- ... -->`.
3. Add the page to the `index.md` of its folder and to `log.md`.
