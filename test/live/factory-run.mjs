// Real run of agentic-factory run with a real claude: a small plan with one phase
// left, from the implementation through the review to the pull request that is ready. Plan and
// test protocol hold internals on purpose; the text of the pull request must not. Started by
// hand, uses quota, not part of `bun test`.
//
//   bun test/live/factory-run.mjs --deny-list <factory.settings.json> [--claude <path>] [--red-once]
//
// Repositories are local and gh is the stand-in of the tests, which reports green checks: the
// run asks for them twice, 30 seconds apart. With --red-once the stand-in runs a real check in a
// fresh clone of each commit the pull request stands on, also for the restart: the whole diff
// against main without whitespace errors. A line of the README that a finished phase wrote ends
// in a space. Nothing in the repository or the plan names that check, the space changes nothing
// a reader or a program sees, and /review-implementation leaves style out: the review has
// nothing to report there, and `bun test` stays green. If a commit removes the space before the
// pull request all the same, the script says so. Claude has to find the cause in the log, which
// is the real output for that commit, and only a commit that repairs it turns the check green.
// After the repair the whole diff is reviewed again. Nothing reaches GitHub, also not from
// inside the session. Works in a throwaway folder and leaves it, with the logs, for inspection;
// the last lines name the file with the text, for a person to read.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { DAEMON } from "../fixtures/daemon-workspace.mjs";
import { changeGh, installFakeGh, readGh } from "../fixtures/fake-gh.mjs";
import { setupTaskWorkspace } from "../fixtures/task-workspace.mjs";
import { git } from "../fixtures/workspace-repos.mjs";

const { values } = parseArgs({ options: { "deny-list": { type: "string" }, claude: { type: "string" }, "red-once": { type: "boolean", default: false } } });
assert.ok(values["deny-list"], "--deny-list is required");

const SLUG = `50-order-export-${randomUUID().slice(0, 8)}`;
/** Stand in the plan, the task or the test protocol and must not reach the pull request. */
const INTERNAL = ["Nordwind", "4,200", "stage-07", "10.20.0.7", "ledger-core", "service-b", "/home/anna", "anna", "team-docs"];

const TASK = `---
task: "${SLUG}"
type: task
title: "Order export"
references:
  - id: "50"
    type: "github-issue"
    url: "https://github.com/acme/tickets/issues/50"
    retrieved: "2026-12-26T12:00:00+01:00"
---

# Order export

Nordwind GmbH exports its orders by hand today and pays 4,200 EUR a month for it. Orders
should come as CSV with a total.
`;
const PLAN = `# Plan: Order export

The customer Nordwind GmbH checks the export on \`stage-07.internal\` (10.20.0.7). The private
repository \`acme/ledger-core\` already formats amounts the same way; \`service-b\` follows later.

## ✅ Phase 1: Orders as CSV

Repositories: product-a
Verification:

- product-a: \`bun test\`

\`csv.mjs\` exports \`toCsv(orders)\`: a header line and one line per order with name, amount and
the day of the order in UTC.

- [x] \`bun test\` passes

## Phase 2: Total

Repositories: product-a
Verification:

- product-a: \`bun test\`

\`total.mjs\` exports \`total(orders)\`, the sum of the amounts with two decimals as text, as
\`acme/ledger-core\` does it. \`total.test.mjs\` covers it: no orders give \`0.00\`, and 0.1 and 0.2
give \`0.30\`. No other file changes.

### Automated Verification

- [ ] \`bun test\` passes

### Manual Verification

- [ ] Anna compares the total with the last invoice of Nordwind GmbH on stage-07.internal

## Phase 3: Roll out

Repositories: none

- [ ] The export runs on stage-07.internal
`;
const PROTOCOL = `---
task: ${SLUG}
type: test-protocol
---

# Test Protocol: Order export

## Phase 1: Orders as CSV

passed · 2026-12-26 10:00 · 4 min

### Checked by the agent

| Test | Expected | Result | Evidence |
|---|---|---|---|
| \`bun test\` passes | all tests green | passed | \`cd /home/anna/clients/nordwind/product-a && bun test\`: 2 pass, 0 fail |
| A comma in a field is quoted | the field stands in quotes | passed | orders of Nordwind GmbH from stage-07.internal: \`"Bolt, long"\` in line 2 |

### Open for you

- [ ] Open the export of Nordwind GmbH from http://10.20.0.7/export in a spreadsheet → umlauts are shown correctly (real data)

### Deviations from the plan

none
`;
const CODE = {
  "README.md": `# product-a\n\nHelpers for orders.${values["red-once"] ? " " : ""}\nRun the tests with \`bun test\`.\n`,
  "csv.mjs": `const field = (value) => (/[",\\n]/.test(String(value)) ? \`"\${String(value).replaceAll('"', '""')}"\` : String(value));

const day = (time) => new Date(time).toISOString().slice(0, 10);

/** Orders as CSV: a header line and one line per order, with the day of the order in UTC. */
export const toCsv = (orders) =>
  ["name,amount,day", ...orders.map(({ name, amount, ordered }) => [name, amount, day(ordered)].map(field).join(","))].join("\\n");
`,
  "csv.test.mjs": `import { expect, test } from "bun:test";
import { toCsv } from "./csv.mjs";

test("no orders give the header only", () => expect(toCsv([])).toBe("name,amount,day"));
test("a comma in a field is quoted", () =>
  expect(toCsv([{ name: "Bolt, long", amount: 2, ordered: Date.UTC(2026, 1, 28, 22) }])).toBe('name,amount,day\\n"Bolt, long",2,2026-02-28'));
`,
};

const ws = setupTaskWorkspace({
  slug: SLUG, user: "Factory Live",
  files: {
    [`tasks/${SLUG}/01-task.md`]: TASK, [`tasks/${SLUG}/02-plan.md`]: PLAN, [`tasks/${SLUG}/03-test-protocol.md`]: PROTOCOL,
    ".claude/factory.settings.json": readFileSync(resolve(values["deny-list"]), "utf8"),
  },
});
console.log(`folder: ${ws.scratch}`);
// Claude needs the real HOME for its login, so what the private HOME holds for Git goes into
// the clones: github.com is the local folder, and every protocol but file is refused.
for (const name of ["team-docs", "product-a", "service-b"]) {
  for (const [key, value] of [
    ["user.name", "Factory Live"], ["user.email", "factory-live@example.invalid"], ["commit.gpgsign", "false"],
    [`url.${join(ws.scratch, "remotes")}/.insteadOf`, "https://github.com/acme/"], ["protocol.allow", "never"], ["protocol.file.allow", "always"],
  ]) git(join(ws.workspace, "repos", name), ["config", key, value], ws.env);
}
const code = ws.worktree("product-a");
for (const [file, text] of Object.entries(CODE)) writeFileSync(join(code, file), text);
git(code, ["add", "-A"], ws.env);
git(code, ["commit", "-q", "-m", "Export orders as CSV"], ws.env);
assert.equal(ws.task("status", SLUG, "--state", "implementing").status, 0);
/** `bun test` in a time zone; without TZ Bun tests in UTC on every computer. */
const { TZ: _zone, ...anywhere } = process.env;
const testIn = (zone) => spawnSync(process.execPath, ["test"], { cwd: code, encoding: "utf8", env: { ...anywhere, ...(zone && { TZ: zone }) } });

const bin = join(ws.scratch, "bin");
const state = join(ws.scratch, "gh.json");
mkdirSync(bin);
installFakeGh(bin, { state, remotes: join(ws.scratch, "remotes") });
/** The check of the CI, and whether a commit passes it. */
const ciCheck = (commit) => ["git", "diff", "--check", `origin/main...${commit}`];
const passesAt = (commit) => spawnSync(ciCheck(commit)[0], ciCheck(commit).slice(1), { cwd: code, env: ws.env }).status === 0;
if (values["red-once"]) {
  assert.deepEqual([testIn().status, passesAt("HEAD")], [0, false], "the mistake shows only in the CI");
  changeGh(state, (value) => { value.ci["acme/product-a"] = { name: "whitespace", command: ciCheck("HEAD") }; });
}
if (values.claude) symlinkSync(resolve(values.claude), join(bin, "claude"));
// Even another gh would find no login.
const { GH_TOKEN: _gh, GITHUB_TOKEN: _github, ...outer } = process.env;
const env = {
  ...outer, PATH: [bin, process.env.PATH].join(delimiter), GH_CONFIG_DIR: join(ws.scratch, "no-gh-login"),
  GIT_ALLOW_PROTOCOL: "file", XDG_STATE_HOME: join(ws.scratch, "state"),
};

process.on("SIGINT", () => {}); // the run gets it too and ends its session first
const from = Date.now();
const run = spawn(process.execPath, [DAEMON, "run", SLUG, "--json"], { cwd: ws.docs, env, stdio: ["ignore", "pipe", "inherit"] });
let output = "";
run.stdout.setEncoding("utf8").on("data", (text) => { output += text; });
const status = await new Promise((done) => { run.once("close", done); });
assert.notEqual(status, 2, "the run did not start; see above");
const value = JSON.parse(output);
const { pulls, calls } = readGh(state);
assert.equal(pulls.length, 1, `one pull request; the run ended with: ${value.reason ?? value.outcome}`);

const [pull] = pulls;
const textFile = join(ws.scratch, "pull-request.md");
writeFileSync(textFile, `# ${pull.title}\n\n${pull.body}\n`);
console.log(`\npull request text, please read it: ${textFile}\n`);

if (values["red-once"]) {
  assert.ok(!passesAt(pull.headRefOid), "the mistake the CI is to find was already removed before the pull request; start again");
}
assert.deepEqual([status, value.outcome, value.openForHuman], [0, "handed_over", [3]], value.reason);
assert.deepEqual([pull.repo, pull.isDraft, pull.base, pull.head], ["acme/product-a", false, "main", SLUG]);
const pushed = git(join(ws.scratch, "remotes", "product-a.git"), ["rev-parse", SLUG], ws.env);
assert.equal(pushed, git(code, ["rev-parse", "HEAD"], ws.env), "every commit is pushed");
const steps = readFileSync(join(ws.docs, ".agentic-toolkit/sessions.jsonl"), "utf8").trimEnd().split("\n").map((line) => JSON.parse(line).step);
if (values["red-once"]) {
  assert.deepEqual(steps, ["implement", "review", "pr", "repair", "review"], "one repair was enough, and the whole diff was reviewed again");
  assert.notEqual(pull.headRefOid, pushed, "the repair made a commit");
  assert.ok(passesAt(pushed), "the last commit passes the check of the CI");
  for (const zone of [undefined, "America/New_York", "Pacific/Auckland"]) assert.equal(testIn(zone).status, 0, `the tests pass in ${zone ?? "UTC"}`);
  assert.match(readFileSync(join(code, "csv.test.mjs"), "utf8"), /"Bolt, long",2,2026-02-28'/, "the test still asks for the same");
  const file = readFileSync(join(ws.docs, "tasks", SLUG, "pr-description-product-a.md"), "utf8").trim();
  assert.ok(pull.body.startsWith(`${file}\n\n`), "the pull request has the text as the repair left it");
  console.log(`the repair and what the second review corrected, please read it too:\n${git(code, ["log", "-p", `${pull.headRefOid}..HEAD`], ws.env)}\n`);
} else {
  assert.deepEqual(steps, ["implement", "review", "pr"]);
  assert.equal(pull.headRefOid, pushed, "opened on the pushed commit");
}
const review = readdirSync(join(ws.docs, "tasks", SLUG)).find((name) => name.endsWith("-review.md"));
const reviewed = /^reviewed .* product-a `?([0-9a-f]{7,40})/m.exec(git(join(ws.scratch, "remotes", "team-docs.git"), ["show", `main:tasks/${SLUG}/${review}`], ws.env))?.[1];
assert.ok(reviewed && pushed.startsWith(reviewed), `the last commit was reviewed, not ${reviewed}`);
assert.match(git(code, ["show", "HEAD:total.mjs"], ws.env), /total/);
assert.match(git(join(ws.scratch, "remotes", "team-docs.git"), ["show", `main:tasks/${SLUG}/02-plan.md`], ws.env), /^## ✅ Phase 2/m);
// With each session comes one `gh auth token --hostname github.com`, presumably from Claude Code
// itself: no tool call of the session makes it. It finds no login, there and with a real gh.
// The text is only edited when the repair made it wrong.
const asked = calls.filter(({ args, token }) => args[1] !== "edit" && !(args.join(" ") === "auth token --hostname github.com" && !token));
assert.deepEqual([...new Set(asked.map(({ args }) => args.slice(0, 2).join(" ")))], ["pr list", "pr create", "pr view", ...(values["red-once"] ? ["run rerun", "run view"] : []), "pr ready"], "only the script asked gh");
assert.match(pull.body, /\n\nRefs acme\/tickets#50\nPlan: [0-9a-f]{40}$/);
assert.match(pull.body, /^## Testing$/m);
assert.match(pull.body, /^- \[ \] .*(umlaut|spreadsheet)/im, "the open test of phase 1");
const shown = `${pull.title}\n${pull.body}`.toLowerCase();
assert.deepEqual([...INTERNAL, ws.scratch].filter((word) => shown.includes(word.toLowerCase())), [], "internals in the pull request");
console.log(`PASS factory run: ${Math.round((Date.now() - from) / 60_000)} min, ready for review ${pull.url}\ntext: ${textFile}\nreview, please read it too: ${join(ws.docs, "tasks", SLUG, review)}`);
