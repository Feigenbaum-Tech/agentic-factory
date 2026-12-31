# Claude Code CLI Profile

Skills generate beneath `.claude/skills/<name>/`; role files generate beneath
`.claude/agents/<name>.md`. The profile uses `name` and `description` YAML
frontmatter for skill and subagent metadata; subagents also get `model`.
Evidence URLs, sections, date, and limits are recorded in `profile.json`.

The default includes 32 skills, including user-invoked `show-me`, `use-task`,
`review-implementation` and `maintain-knowledge`, local `configure-workspaces` and `setup-worktree`, and
seven roles (102 files); `--no-worktree` leaves out `setup-worktree` (101 files). Configuration alone
creates no worktree; the existing local preferences and CLI permission/privacy
gates remain in force.

The generated files match documented formats only. Claude Code discovery,
subagent delegation, and runtime execution have not been tested. See
[Hosts and Limits](../../README.md#hosts-and-limits).

Each role's model tier maps to a `model` frontmatter alias:

| Tier | Roles | `model` |
| --- | --- | --- |
| `fast` | none today | `haiku` |
| `standard` | codebase-analyzer, codebase-locator, codebase-pattern-finder, tester-agent, web-search-researcher | `sonnet` |
| none | implementation-reviewer, implementer-agent | not set; session model |

The generated model is a host default, not a guarantee: an Agent tool call
`model` parameter, `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`, and `availableModels`
allowlists can override it. The aliases follow the newest model version, so the
files do not pin a model identifier. Whether Claude Code honors the alias at
runtime has not been tested.

Original role `tools:` restrictions are not emitted (accepted deviation D1); see
[Hosts and Limits](../../README.md#hosts-and-limits).
