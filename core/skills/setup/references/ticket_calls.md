# Calls of the Ticket System

`factory.tracker.calls` in `.agentic-factory/config.json` says how the factory reads and
changes tickets. It runs these calls itself, without a model. Write them for any ticket
system that has a program for the command line.

## Form of a Call

```json
{ "run": ["program", "argument", "{ref}"], "input": { "text": "{markdown}" }, "read": "{ref: .id}" }
```

- `run`: the program, by its plain name, and its arguments, each one a text. No shell is
  involved: no quotes, pipes or variables. The program brings its own login; a token or a
  password in the config is refused. It has 60 seconds.
- `input`: what the program gets through stdin, optional. A text is sent as it is, any
  other JSON value as JSON.
- `read`: a filter for `jq` 1.6 or newer that turns the answer into the fields below. Each
  call that reads needs one, a call that writes has none. An answer that is not JSON
  reaches the filter as one text. The filter gets `values` as `$values`, and nothing in it
  is replaced.
- Exit code 0 counts as success, but after a change of label, status or assignment the
  factory reads the ticket again and believes only that.

**Placeholders** stand in `run` and in the texts of `input`. `{name}` is the value as it
is, `{name|uri}` is encoded for an address. Each key in `values` is a placeholder in every
call; it consists of small letters and `_`. The others depend on the call. One that nobody
fills in is refused.

## The Calls

Every call but `names` and `create` is required.

| Call | Placeholders | What it does |
| --- | --- | --- |
| `list` | none | reads every open ticket of the place, also beyond the first page |
| `get` | `{ref}` | reads one ticket, also a closed one |
| `comments` | `{ref}` | reads every comment of a ticket, the oldest first |
| `blockers` | `{ref}` | reads the tickets that have to be closed before this one |
| `me` | none | reads who is logged in; the factory asks before each list and after each final failure |
| `names` | none | reads which labels and statuses exist, optional; without it nobody checks them |
| `add_label` | `{ref}` `{label}` | adds one label and keeps the others |
| `remove_label` | `{ref}` `{label}` | removes one label and keeps the others |
| `set_status` | `{ref}` `{status}` | changes the status |
| `assign` | `{ref}` `{person}` | assigns the ticket to this person, which is always `account` |
| `comment` | `{ref}` `{markdown}` `{plain}` `{data}` | writes a comment |
| `create` | `{title}` `{label}` `{markdown}` `{plain}` | opens a ticket with this title and exactly this label, optional; without it there is no [ticket about the knowledge](#the-ticket-about-the-knowledge) |

## What `read` Returns

- **A ticket,** alone for `get` and in a list for `list` and `blockers`:
  `{ref, url, title, created, open, status, assignees, labels}`. All are required. `open`
  is true or false, `assignees` and `labels` are lists of texts, the rest are texts.
  - `ref` is what `{ref}` stands for in the other calls: letters, digits, `.`, `_`, `-`. It
    has to be the last part of `url`.
  - `url` is the address people copy: with it the factory finds the task of a ticket.
  - `created` sorts as text, such as `2026-12-29T10:00:00Z`.
  - `assignees` names people as `account` does.
- **Comments:** a list of `{author, data}`, each a text or null. `author` is named as
  `account` is. `data` is what `{data}` was in this comment, null for any other comment.
- **`me`:** `{account, may_write}`. `account` has to equal the one in `values`, and
  `may_write` is true or false. The call has to fail without a valid login; an empty list
  is no proof of one. Try it once without a login, with an empty config folder for
  example.
- **`names`:** `{labels, statuses}`, two lists of texts.

## Comments

`input` of `comment` contains `{data}` and exactly one of the two texts: `{markdown}` where
the system shows Markdown, `{plain}` where it would show its characters. These three stand
only in `input`, never in `run`.

`{data}` is one line of JSON, with which the factory finds its own comments. Put it last,
with a mark of your own around it: hidden when the system can hide something, otherwise as
a visible last line. Let the filter of `comments` read only the last line, so that a
quoted comment does not count.

## The Ticket About the Knowledge

The factory takes care of the pages below `knowledge/` once a week. What it leaves to a
person, a failure or an open question, stands in one ticket. That needs two optional parts:

- `knowledge`, beside `runs` and `steps`: `{"label": …}`. By this label the
  factory finds the ticket again. It must not stand in `runs` or `steps`, and the factory
  never begins a run for a ticket that has it.
- the call `create`. It needs `{title}`, `{label}` and exactly one of `{markdown}` and
  `{plain}`; the text stands only in `input`. Use no `{data}`, no status and nobody the
  ticket is assigned to.

While a ticket with the label is open, the factory comments there with the call `comment`.
When nothing is open any more, it sets the `status` of `merged`. Without one it only
comments. After `create` it reads `list` again and names a ticket that is missing there.

## Failures

`errors` holds two patterns (JavaScript, upper and lower case count as the same) for all
that a failed call has printed:

- `retry`: the failure passes, such as no network, a limit or an error of the server. The
  factory tries again and does not block the ticket. It is asked first.
- `gone`: the ticket was deleted, and nothing can be written to it any more. Take a text that means
  only this, not also a missing right.

Everything else is final: the ticket ends as blocked, with the message.

## Targets

`runs` names what a ticket looks like at each event, `steps` at each state of a task. A
target is a `status`, a `label` or both; both have to match.

| Event | When |
| --- | --- |
| `released` | a person has released the next step |
| `started` | the factory works on it |
| `blocked` | it needs a person; comes before every other event |
| `documents_done` | the documents are written, optional |
| `pr_ready` | the pull requests are ready, optional |
| `merged` | everything is merged and every phase is done, optional |

- **One or two places to release:** `released` and `started` take one target, or two, as
  `{"documents": …, "implementation": …}`. With two, a board has a column for each kind of
  work, and a ticket in the wrong one is blocked with the reason.
- No other target in `runs` or `steps` may also look like `released` or `started`, and
  `released` and `started` may not look like `blocked`. When two events share a status, a
  label has to tell them apart.
- A label belongs either to `runs` or to `steps`, and has no comma.
- During a run the factory sets only the label of a step, not its status.
- An optional event without a target leaves the ticket as it is.

`closes`, optional, is the line in a pull request that closes the ticket when it is merged.
Its placeholders are `{ref}` and the keys in `values`. Without it the line only refers to
the ticket.

## Try It

`agentic-factory check --config <file>` checks form, programs, login and names and only
reads. `agentic-factory try <ticket> --config <file>` tries the calls that write on an open
ticket, and then every change between the targets in `runs`. The first one that fails ends
it. A status that no target names is not tried, and neither is `create`: `try` opens no
ticket. Compare that call with the help of the program.
