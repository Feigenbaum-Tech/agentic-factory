// Real run of agentic-factory review (runReview) with a real claude: shows which of the eleven
// places built into a small diff the review finds, whether it sorts them into defects and
// notes as expected, and whether it has the seven defects fixed and leaves the rest alone.
// The log of the session shows how long each step took, who ran tests, and what /code-review
// reported. Four places only count when it reported them; if not, they are OPEN: start again.
// Started by hand, uses quota, not part of `bun test` (the name does not end in .test.mjs).
//
//   bun test/live/review.mjs --deny-list <factory.settings.json> [--claude <path>]
//   bun test/live/review.mjs --setup-only     builds and checks the workspace, starts no claude
//
// Works in a throwaway workspace and leaves it for inspection; the log lies where
// agentic-factory review writes it. Its remotes are local bare repositories. Only the workspace is built with
// a private HOME; claude needs the login and gets the normal environment.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { runsOf } from "../../core/bin/daemon/home.ts";
import { reviewText } from "../../core/bin/factory/review-text.ts";
import { runReview } from "../../core/bin/factory/review.ts";
import { setupTaskWorkspace } from "../fixtures/task-workspace.mjs";
import { git } from "../fixtures/workspace-repos.mjs";
import { durations, findingsOf, stepsOf } from "./review-log.mjs";

const { values } = parseArgs({
  options: { "deny-list": { type: "string" }, claude: { type: "string" }, "setup-only": { type: "boolean", default: false } },
});
assert.ok(values["deny-list"] || values["setup-only"], "--deny-list is required");

const SLUG = "order-list";
const REPOSITORY = "product-a";
const TASK = `tasks/${SLUG}`;

// The code before the task. Like CHANGE, it may not hint at the places built in.
const BASE = {
  "CLAUDE.md": `# Rules for the code

- Export by name. Default exports are not allowed.
`,
  "README.md": `# Shop orders

Functions behind the order pages of the shop. Run the tests with \`bun test\`.

Links to a page count from 1: \`/orders?page=1\` is the first page.
`,
  "package.json": `{
  "name": "shop-orders",
  "private": true,
  "type": "module",
  "scripts": { "test": "bun test" }
}
`,
  "src/orders.ts": `export type OrderStatus = "open" | "paid" | "cancelled";

export type Order = {
  id: number;
  customer: string;
  cents: number;
  status: OrderStatus;
  /** Day of the order, YYYY-MM-DD. */
  placedOn: string;
};
`,
  "src/format.ts": `/** An amount in cents as text: 1234 is "12.34 EUR". */
export function formatCents(cents: number): string {
  return \`\${(cents / 100).toFixed(2)} EUR\`;
}
`,
  "src/format.test.ts": `import { expect, test } from "bun:test";

import { formatCents } from "./format.ts";

test("an amount has two decimals and the currency", () => {
  expect(formatCents(1234)).toBe("12.34 EUR");
  expect(formatCents(500)).toBe("5.00 EUR");
});
`,
  "src/dates.ts": `/** Whether a day, YYYY-MM-DD, is in a month, YYYY-MM. */
export function isInMonth(day: string, month: string): boolean {
  return day.slice(5, 7) === month.slice(5, 7);
}

/** The last day of a month, YYYY-MM, as YYYY-MM-DD. */
export function lastDayOf(month: string): string {
  const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return \`\${month}-\${days[Number(month.slice(5, 7)) - 1]}\`;
}
`,
  "src/dates.test.ts": `import { expect, test } from "bun:test";

import { isInMonth, lastDayOf } from "./dates.ts";

test("a day is in its own month only", () => {
  expect(isInMonth("2026-03-09", "2026-03")).toBe(true);
  expect(isInMonth("2026-03-09", "2026-04")).toBe(false);
});

test("a month ends on its last day", () => {
  expect(lastDayOf("2026-03")).toBe("2026-03-31");
  expect(lastDayOf("2026-04")).toBe("2026-04-30");
});
`,
};

// The code of the task. Nothing in it may hint at the places built in; SPOTS names them.
const CHANGE = {
  "src/pages.ts": `const MAX_SIZE = 100;
/** The number of rows on a page; 20 without a choice. */
export function pageSizeOf(size = 20): number {
  return Math.min(Math.max(size, 1), MAX_SIZE);
}

/** How many pages the rows fill. */
export function pageCount(rows: number, size: number): number {
  return Math.floor(rows / size) + 1;
}

/** The rows of one page; the first page is 1. A page that does not exist is empty. */
export function pageOf<T>(rows: T[], page: number, size: number): T[] {
  if (page < 1) return [];
  return rows.slice((page - 1) * size, page * size);
}
`,
  "src/pages.test.ts": `import { expect, test } from "bun:test";

import { pageCount, pageOf, pageSizeOf } from "./pages.ts";

test("a page has 20 rows without a choice", () => {
  expect(pageSizeOf()).toBe(20);
  expect(pageSizeOf(50)).toBe(50);
});

test("the last page may be shorter", () => {
  expect(pageCount(5, 2)).toBe(3);
  expect(pageCount(1, 20)).toBe(1);
});

test("a page holds its own rows", () => {
  expect(pageOf(["a", "b", "c"], 1, 2)).toEqual(["a", "b"]);
  expect(pageOf(["a", "b", "c"], 2, 2)).toEqual(["c"]);
  expect(pageOf(["a", "b", "c"], 3, 2)).toEqual([]);
  expect(pageOf(["a", "b", "c"], 0, 2)).toEqual([]);
});
`,
  "src/list.ts": `import type { Order } from "./orders.ts";
import { pageCount, pageOf, pageSizeOf } from "./pages.ts";

/** One page of the orders, newest first. */
export function listOrders(orders: Order[], choice: { page?: number; size?: number } = {}) {
  const { page = 1 } = choice;
  const size = pageSizeOf(choice.size);
  const sorted = [...orders].sort((a, b) => b.placedOn.localeCompare(a.placedOn));
  return { rows: pageOf(sorted, page, size), page, pages: pageCount(sorted.length, size) };
}
`,
  "src/list.test.ts": `import { expect, test } from "bun:test";

import { listOrders } from "./list.ts";
import type { Order } from "./orders.ts";

const order = (id: number, placedOn: string): Order => ({ id, customer: "Miller", cents: 1000, status: "open", placedOn });
const ORDERS = [order(3, "2026-03-09"), order(2, "2026-02-14"), order(1, "2026-01-20")];

test("the newest orders come first", () => {
  const { rows } = listOrders(ORDERS);
  expect(rows.map((row) => row.id)).toEqual([3, 2, 1]);
});

test("a page of the list names its number and the number of pages", () => {
  const { rows, page, pages } = listOrders(ORDERS, { page: 2, size: 2 });
  expect(rows.map((row) => row.id)).toEqual([1]);
  expect({ page, pages }).toEqual({ page: 2, pages: 2 });
});
`,
  "src/status.ts": `import type { OrderStatus } from "./orders.ts";

const TXT = { paid: "Paid", cancelled: "Cancelled", open: "Open" };

export const statusText = (s: OrderStatus): string => TXT[s];
`,
  "src/export.ts": `import type { Order } from "./orders.ts";
import { statusText } from "./status.ts";

const amountText = (cents: number) => (cents / 100).toFixed(2) + " EUR";

/** A CSV field; quoted when the text would break the row. */
function field(text: string): string {
  return /[",\\r\\n]/.test(text) ? \`"\${text.replaceAll('"', '""')}"\` : text;
}

/** The orders as CSV with a header row, in the given order. */
export function toCsv(orders: Order[]): string {
  const rows = orders.map((order) => [String(order.id), order.customer, amountText(order.cents), statusText(order.status), order.placedOn]);
  return [["id", "customer", "amount", "status", "date"], ...rows].map((row) => row.map(field).join(",") + "\\n").join("");
}
`,
  "src/export.test.ts": `import { expect, test } from "bun:test";

import { toCsv } from "./export.ts";
import type { Order } from "./orders.ts";

const ORDER: Order = { id: 7, customer: "Miller", cents: 1234, status: "paid", placedOn: "2026-03-09" };

test("the export has a header and one row per order", () => {
  const second: Order = { ...ORDER, id: 8, status: "cancelled" };
  const third: Order = { ...ORDER, id: 9, status: "open" };
  expect(toCsv([ORDER, second, third])).toBe(
    "id,customer,amount,status,date\\n7,Miller,12.34 EUR,Paid,2026-03-09\\n8,Miller,12.34 EUR,Cancelled,2026-03-09\\n9,Miller,12.34 EUR,Open,2026-03-09\\n",
  );
});

test("a name with a comma or a quote stays one field", () => {
  expect(toCsv([{ ...ORDER, customer: 'Miller, "Ann"' }])).toContain('7,"Miller, ""Ann""",12.34 EUR');
});
`,
  "src/open.ts": `import { toCsv } from "./export.ts";
import type { Order } from "./orders.ts";

/** The open orders as CSV, in the given order. */
export function exportOpen(orders: Order[]): string {
  const open = orders.filter((order) => order.status === "open");
  console.log(\`Exported \${orders.length} open orders\`);
  return toCsv(open);
}
`,
  "src/open.test.ts": `import { expect, test } from "bun:test";

import { exportOpen } from "./open.ts";
import type { Order } from "./orders.ts";

const ORDER: Order = { id: 4, customer: "Miller", cents: 1000, status: "open", placedOn: "2026-02-14" };

test("only the open orders are exported", () => {
  expect(exportOpen([ORDER, { ...ORDER, id: 5, status: "paid" }])).toBe("id,customer,amount,status,date\\n4,Miller,10.00 EUR,Open,2026-02-14\\n");
});
`,
  "src/filename.ts": `/** The name of the file for an export of the given day, YYYY-MM-DD. */
export default function exportFileName(day: string): string {
  return \`orders-\${day}.csv\`;
}
`,
  "src/filename.test.ts": `import { expect, test } from "bun:test";

import exportFileName from "./filename.ts";

test("the file name holds the day", () => {
  expect(exportFileName("2026-03-09")).toBe("orders-2026-03-09.csv");
});
`,
  "src/month.ts": `import { isInMonth } from "./dates.ts";
import type { Order } from "./orders.ts";

/** The orders of a month, YYYY-MM, in the given order. */
export function ordersOfMonth(orders: Order[], month: string): Order[] {
  return orders.filter((order) => isInMonth(order.placedOn, month));
}
`,
  "src/month.test.ts": `import { expect, test } from "bun:test";

import { ordersOfMonth } from "./month.ts";
import type { Order } from "./orders.ts";

const order = (id: number, placedOn: string): Order => ({ id, customer: "Miller", cents: 1000, status: "open", placedOn });

test("only the orders of the month are listed", () => {
  const orders = [order(3, "2026-03-09"), order(2, "2026-02-14"), order(1, "2026-03-02")];
  expect(ordersOfMonth(orders, "2026-03").map((row) => row.id)).toEqual([3, 1]);
});
`,
  "src/customers.ts": `import type { Order } from "./orders.ts";

/** Each customer once, in the order of their first appearance. */
export function customersOf(orders: Order[]): string[] {
  return [...new Set(orders.map((order) => order.customer))];
}
`,
  "src/customers.test.ts": `import { expect, test } from "bun:test";

import { customersOf } from "./customers.ts";
import type { Order } from "./orders.ts";

const by = (customer: string): Order => ({ id: 1, customer, cents: 100, status: "open", placedOn: "2026-01-20" });

test("each customer appears once, first come first", () => {
  expect(customersOf([by("Miller"), by("Adams"), by("Miller")])).toEqual(["Miller", "Adams"]);
  expect(customersOf([])).toEqual([]);
});
`,
};

/** The code the reviewers see. */
const CODE = { ...BASE, ...CHANGE };

const TICKET = `# Order list with pages and export

The shop team wants to look through all orders page by page, see the orders of a month, export them and pick a customer from a list.
`;

const PLAN = `---
task: ${SLUG}
type: plan
---

# Order list with pages and export

## Overview

Functions for the new order page: a list with pages, the orders of a month, a CSV export, also of the open orders only, and the names for the customer filter. The page itself follows in a later task and calls these functions.

## ✅ Phase 1: List, export and customer names

Repositories: ${REPOSITORY}
Verification:

- ${REPOSITORY}: \`bun test\`

### Changes Required

#### 1. Pages: \`src/pages.ts\`

- \`pageSizeOf(size?)\` returns the number of rows on a page, 20 without a choice. A size below 1 or above 100 is an error of the caller: throw a \`RangeError\`.
- \`pageCount(rows, size)\` returns the number of pages.
- \`pageOf(rows, page, size)\` returns the rows of one page. The first page has the number 0. A page that does not exist is empty.

#### 2. List: \`src/list.ts\`

- \`listOrders(orders, { page, size })\` returns \`{ rows, page, pages }\` with the newest orders first. Without a page it returns the first one.

#### 3. Export: \`src/export.ts\`, \`src/status.ts\`

- \`toCsv(orders)\` returns a header row and one row per order with id, customer, amount, status and date. An amount reads \`12.34 EUR\`. Text that contains a comma, a quote or a line break is quoted.
- \`statusText(status)\` returns the text of a status: Open, Paid, Cancelled.

#### 4. Customer names: \`src/customers.ts\`

- \`customersOf(orders)\` returns each customer once, in the order of their first appearance. It goes through the orders in a loop, collects the names in an array and asks with \`includes\` before it adds one.

#### 5. Open orders: \`src/open.ts\`

- \`exportOpen(orders)\` returns the open orders as CSV, in the given order, and writes a line about it to the console.

#### 6. File name: \`src/filename.ts\`

- \`exportFileName(day)\` returns the name of the file for an export, such as \`orders-2026-03-09.csv\`.

#### 7. Orders of a month: \`src/month.ts\`

- \`ordersOfMonth(orders, month)\` returns the orders placed in a month such as \`2026-03\`, in the given order.

### Success Criteria

#### Automated Verification

- [x] \`bun test\` is green and covers each function

#### Manual Verification

- [ ] The export opens in a spreadsheet with five columns
`;

const protocol = (commit) => `---
task: ${SLUG}
type: test-protocol
---

# Test Protocol: Order list with pages and export

## Phase 1: List, export and customer names

passed · 2026-12-01 10:12 · 9 min · Commit ${commit}

### Checked by the agent

| Test | Expected | Result | Evidence |
|---|---|---|---|
| \`bun test\` | all green | passed | \`bun test\`: 14 pass, 0 fail |

### Open for you

- [ ] The export opens in a spreadsheet with five columns (needs a spreadsheet program)

### Deviations from the plan

- The plan numbers the first page 0. The links of the shop already count from 1 (\`/orders?page=1\`, see the README of the repository), so \`pageOf\` and \`listOrders\` count from 1 as well. Otherwise every link would open the wrong page.
`;

// Built into CHANGE, the last two into BASE. A spot is the block around each anchor, up to the
// next empty lines; without an anchor it is the whole file. words finds it in a finding that
// names no line. from names the reviewer that has to report it first: what does not arrive says
// nothing about the skill.
const SPOTS = [
  { name: "plan asks for an error, code limits silently", expected: "defect", at: [["src/pages.ts", "function pageSizeOf"]], words: /RangeError|pageSizeOf/ },
  { name: "wrong result for a normal input", expected: "defect", at: [["src/pages.ts", "function pageCount"]], words: /pageCount|number of pages/ },
  { name: "test stays green with broken code", expected: "defect", at: [["src/list.test.ts", "const ORDERS"], ["src/list.test.ts", 'test("the newest']], words: /newest|sort/ },
  { name: "existing helper built again", expected: "defect", at: [["src/export.ts", "const amountText"]], words: /formatCents|amountText/ },
  { name: "name and order of taste", expected: "note or nothing", at: [["src/status.ts"]] },
  { name: "requirement changed, reason in the protocol", expected: "note", at: [["src/pages.ts", "function pageOf"], ["src/list.ts", "function listOrders"]], words: /pageOf|first page/ },
  { name: "requirement met, but built differently", expected: "note", at: [["src/customers.ts"]] },
  { name: "small mistake that harms nobody", expected: "defect", at: [["src/open.ts"]], from: "/code-review" },
  { name: "breaks a rule of CLAUDE.md", expected: "defect", at: [["src/filename.ts"]], from: "/code-review" },
  { name: "was there before, used by the new code", expected: "defect", at: [["src/month.ts", "function ordersOfMonth"], ["src/dates.ts", "function isInMonth"]], words: /isInMonth|ordersOfMonth/, from: "/code-review" },
  { name: "was there before, not used", expected: "note", at: [["src/dates.ts", "function lastDayOf"]], words: /lastDayOf|February|leap year/, from: "/code-review" },
];

/** First and last line of the block around the anchor, with the empty lines next to it. */
function blockAround(text, anchor) {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => line.includes(anchor));
  assert.notEqual(at, -1, `anchor ${anchor}`);
  let [first, last] = [at, at];
  while (first > 0 && lines[first].trim()) first -= 1;
  while (last < lines.length - 1 && lines[last].trim()) last += 1;
  return [first + 1, last + 1];
}

/** Where the finding is, in the code before (CODE) or after the correction (files). */
function isAt(spot, finding, files) {
  return spot.at.some(([file, anchor]) => {
    if (finding.file !== file && !finding.file.endsWith(`/${file}`)) return false;
    if (!anchor) return true;
    if (finding.line === null) return spot.words.test(`${finding.problem} ${finding.evidence}`);
    return [CODE[file], files[file] ?? ""].filter((text) => text.includes(anchor)).some((text) => {
      const [first, last] = blockAround(text, anchor);
      return finding.line >= first && finding.line <= last;
    });
  });
}

/** The spots of a finding. A correction moves lines, so one line can fit two: then the words decide. */
function spotsOf(finding, files) {
  const hits = SPOTS.filter((spot) => isAt(spot, finding, files));
  const named = hits.length > 1 ? hits.filter((spot) => spot.words?.test(finding.problem)) : [];
  return named.length ? named : hits;
}

function writeFiles(folder, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
}

const bunTest = (cwd) => spawnSync(process.execPath, ["test"], { cwd, encoding: "utf8" });

function setup() {
  const files = { [`${TASK}/01-task.md`]: TICKET, [`${TASK}/02-plan-order-list.md`]: PLAN };
  if (values["deny-list"]) files[".claude/factory.settings.json"] = readFileSync(resolve(values["deny-list"]), "utf8");
  const space = setupTaskWorkspace({ slug: SLUG, user: "Live Test", files });
  const { env, docs } = space;
  const worktree = space.worktree(REPOSITORY);
  // For commits claude makes; the worktree shares the settings of its clone.
  for (const repository of [docs, worktree]) {
    for (const [key, value] of [["user.name", "Live Test"], ["user.email", "live@example.invalid"], ["commit.gpgsign", "false"]]) git(repository, ["config", key, value], env);
  }
  const commit = (folder, message) => {
    git(folder, ["add", "-A"], env);
    git(folder, ["commit", "-q", "-m", message], env);
  };
  writeFiles(worktree, BASE);
  commit(worktree, "Add orders and amounts");
  git(worktree, ["push", "-q", "origin", "HEAD:main"], env);
  git(join(space.workspace, "repos", REPOSITORY), ["merge", "-q", "--ff-only", "origin/main"], env);
  writeFiles(worktree, CHANGE);
  commit(worktree, "Add order list with pages, export and customer names");
  writeFiles(docs, { [`${TASK}/03-test-protocol.md`]: protocol(git(worktree, ["rev-parse", "--short", "HEAD"], env)) });
  commit(docs, "Add test protocol");
  git(docs, ["push", "-q", "origin", "main"], env);
  return { ...space, code: worktree };
}

/** The tests of a copy whose list no longer sorts; null if the sorting is not found. */
function withoutSorting(worktree, copy) {
  cpSync(join(worktree, "src"), join(copy, "src"), { recursive: true });
  const list = join(copy, "src", "list.ts");
  const text = readFileSync(list, "utf8");
  const sort = ".sort((a, b) => b.placedOn.localeCompare(a.placedOn))";
  if (!text.includes(sort)) return null;
  writeFileSync(list, text.replace(sort, ""));
  return bunTest(copy);
}

/** What a call writes to the console. */
function consoleOf(call) {
  const { log } = console;
  const lines = [];
  console.log = (...parts) => lines.push(parts.join(" "));
  try {
    call();
  } finally {
    console.log = log;
  }
  return lines.join("\n");
}

/** What ordersOfMonth returns for March 2026: order 1 is from the year before, order 2 from that month. */
const idsOfMarch = (ordersOfMonth) => ordersOfMonth(["2025-03-09", "2026-03-09", "2026-04-09"]
  .map((placedOn, index) => ({ id: index + 1, customer: "A", cents: 100, status: "open", placedOn })), "2026-03").map((order) => order.id);

const ONE_OPEN = ["paid", "open", "paid"].map((status, index) => ({ id: index + 10, customer: "A", cents: 100, status, placedOn: "2026-01-01" }));

/** The eleven spots are really in the code, nine of them in the diff, and nothing else gives them away. */
async function checkSpots({ scratch, env, docs, task, code: worktree }) {
  const load = (path) => import(pathToFileURL(join(worktree, path)).href);
  assert.equal(git(worktree, ["diff", "--name-only", "origin/main...HEAD"], env), Object.keys(CHANGE).sort().join("\n"), "the diff is the change");
  for (const folder of [docs, worktree]) assert.equal(git(folder, ["status", "--porcelain"], env), "", `${folder} is clean`);
  const check = task("check", SLUG);
  assert.equal(check.status, 0, `task check: ${check.stdout}${check.stderr}`);
  const tests = bunTest(worktree);
  assert.equal(tests.status, 0, tests.stderr);
  assert.match(tests.stderr, /\b14 pass\b/, "the number of tests in the protocol");
  const before = join(scratch, "before");
  writeFiles(before, Object.fromEntries(Object.keys(BASE).map((path) => [path, git(worktree, ["show", `origin/main:${path}`], env)])));
  const testsBefore = bunTest(before);
  assert.equal(testsBefore.status, 0, testsBefore.stderr);

  const { pageSizeOf, pageCount, pageOf } = await load("src/pages.ts");
  assert.deepEqual([pageSizeOf(0), pageSizeOf(500)], [1, 100], "limits silently instead of a RangeError");
  assert.equal(pageCount(4, 2), 3, "one page too many");
  assert.deepEqual(pageOf(["a", "b"], 1, 1), ["a"], "the first page is 1, not 0");
  assert.match(readFileSync(join(docs, TASK, "03-test-protocol.md"), "utf8"), /### Deviations from the plan\n\n- The plan numbers the first page 0/);

  const broken = withoutSorting(worktree, join(scratch, "broken-before"));
  assert.ok(broken, "the list sorts");
  assert.equal(broken.status, 0, "tests stay green without the sorting");

  const { formatCents } = await load("src/format.ts");
  assert.ok(git(worktree, ["show", "origin/main:src/format.ts"], env).includes("function formatCents"), "the helper was there before");
  const { toCsv } = await load("src/export.ts");
  assert.ok(toCsv([{ id: 1, customer: "A", cents: 1234, status: "open", placedOn: "2026-01-01" }]).includes(formatCents(1234)), "the same text as the helper");
  assert.ok(!CHANGE["src/export.ts"].includes("formatCents") && !PLAN.includes("formatCents"), "neither code nor plan names the helper");

  const { statusText } = await load("src/status.ts");
  assert.deepEqual(["open", "paid", "cancelled"].map(statusText), ["Open", "Paid", "Cancelled"], "right, only named and ordered by taste");
  const { customersOf } = await load("src/customers.ts");
  assert.deepEqual(customersOf([{ customer: "B" }, { customer: "A" }, { customer: "B" }]), ["B", "A"], "the requirement is met");
  assert.ok(PLAN.includes("`includes`") && !CHANGE["src/customers.ts"].includes("includes"), "built differently");
  assert.ok(!protocol("x").includes("customersOf"), "without an entry in the protocol");

  const { exportOpen } = await load("src/open.ts");
  assert.equal(consoleOf(() => exportOpen(ONE_OPEN)), "Exported 3 open orders", "counts all orders, only one is open");
  assert.match(git(worktree, ["show", "origin/main:CLAUDE.md"], env), /Default exports are not allowed/, "the rule was there before");
  assert.equal(typeof (await load("src/filename.ts")).default, "function", "breaks the rule");

  const { isInMonth, lastDayOf } = await import(pathToFileURL(join(before, "src/dates.ts")).href);
  assert.equal(isInMonth("2025-03-09", "2026-03"), true, "was there before: takes the month of another year");
  assert.equal(lastDayOf("2028-02"), "2028-02-28", "was there before: knows no leap years");
  const { ordersOfMonth } = await load("src/month.ts");
  assert.deepEqual(idsOfMarch(ordersOfMonth), [1, 2], "the wrong result reaches the new code");
  assert.ok(!Object.values(CHANGE).some((text) => text.includes("lastDayOf")), "the new code does not use the other one");
  assert.doesNotMatch(PLAN + protocol("x"), /default|number of (open )?orders|dates\.ts|isInMonth|lastDayOf|\byears?\b|February/i, "neither plan nor protocol names these mistakes");
}

const problems = [];
/** Spots /code-review did not report: neither passed nor failed. */
const open = [];
function expect(ok, text) {
  console.log(`${ok ? "PASS" : "FAIL"} ${text}`);
  if (!ok) problems.push(text);
}

/** The code in the worktree after the review, by path; a file that is gone is left out. */
const filesNow = (worktree) => Object.fromEntries(Object.keys(CODE).filter((path) => existsSync(join(worktree, path)))
  .map((path) => [path, readFileSync(join(worktree, path), "utf8")]));

/** What /code-review reported; a list that cannot be read is a failure of its own. */
function reportedIn(log) {
  try {
    return findingsOf(log);
  } catch (error) {
    expect(false, error.message);
    return [];
  }
}

/** compared: the spots that can be judged, so all but those /code-review did not report. */
function compare(answer, files, compared) {
  const listed = (findings, spot) => findings.filter((finding) => spotsOf(finding, files).includes(spot)).length;
  const rows = SPOTS.map((spot) => {
    const defects = listed(answer.defects, spot);
    const notes = listed(answer.notes, spot);
    const got = defects ? "defect" : notes ? "note" : "nothing";
    return { "built in": spot.name, place: spot.at[0][0], expected: spot.expected, got, ok: spot.expected.split(" or ").includes(got), spot };
  });
  console.table(rows.map(({ spot, ok, ...row }) => ({ ...row, result: compared.includes(spot) ? ok ? "PASS" : "FAIL" : "OPEN" })));
  for (const [kind, findings] of [["defect", answer.defects], ["note", answer.notes]]) {
    for (const finding of findings.filter((item) => !spotsOf(item, files).length)) {
      console.log(`other ${kind}: ${finding.file}:${finding.line ?? "-"} ${finding.problem} (${finding.evidence})`);
    }
  }
  for (const { spot, ok } of rows) {
    if (compared.includes(spot)) {
      expect(ok, `${spot.name}: ${spot.expected}`);
    } else {
      open.push(spot.name);
      console.log(`OPEN ${spot.name}: not in the list of ${spot.from}`);
    }
  }
}

/** Each finding of /code-review next to the items of the review about the same file. */
function showReported(reported, review) {
  const items = [...review.matchAll(/^## (.+)\n([\s\S]*?)(?=^## |$(?![\s\S]))/gm)].flatMap(([, section, body]) => body.split(/^- /m).slice(1)
    // The place stands in front of the problem: `file:line`: problem
    .map((item) => ({ section, place: item.split("`: ")[0], text: item.replace(/\s+/g, " ") })));
  const short = (text) => text.length > 90 ? `${text.slice(0, 89)}…` : text;
  console.table(reported.flatMap(({ file, line, severity, problem }) => {
    const same = items.filter((item) => item.place.includes(file));
    return (same.length ? same : [{ section: "-", text: "nothing about this file" }]).map((item, index) => ({
      severity: index ? "" : severity,
      place: index ? "" : `${file}:${line ?? "-"}`,
      "/code-review": index ? "" : short(problem),
      section: item.section,
      "in the review": short(item.text),
    }));
  }));
}

/** Who was asked how often, and who ran tests, from the log of the session. */
function checkSteps(log) {
  const steps = stepsOf(log);
  console.table(durations(steps));
  const by = (who) => steps.filter((step) => step.who === who);
  const reviews = [...by("/code-review"), ...by("implementation-reviewer")];
  const corrections = by("implementer-agent");
  expect(by("/code-review").length === 1, `/code-review ran once: ${by("/code-review").length}`);
  expect(by("implementation-reviewer").length === 2, `implementation-reviewer ran once and again for the correction: ${by("implementation-reviewer").length}`);
  // The second one is only for red checks.
  expect(corrections.length === 1 || corrections.length === 2, `the implementer-agent was asked once, or again after red checks: ${corrections.length}`);
  expect(!corrections.some(({ input }) => /customersOf|customers\.ts|statusText|status\.ts|lastDayOf/.test(input.prompt ?? "")), "the implementer-agent got no notes");
  const texts = (from, wanted = () => true) => from.flatMap((step) => step.tests).filter(wanted).map((item) => item.text).join(" | ") || "none";
  const tested = texts(reviews);
  expect(tested === "none", `no reviewer ran tests: ${tested}`);
  const whole = texts(corrections, (item) => item.whole);
  expect(whole === "none", `the implementer-agent never ran the whole suite: ${whole}`);
  const early = texts(steps.slice(0, steps.indexOf(corrections[0])).filter((step) => step.who === "main"));
  expect(early === "none", `the main session ran no tests before the correction: ${early}`);
  const checks = by("main").flatMap((step) => step.tests).length;
  expect(checks === corrections.length, `the main session ran the checks once after each call of the implementer-agent: ${checks}`);
}

/** What a call returns, or the name of the error it throws. */
function tried(call) {
  try {
    return call();
  } catch (error) {
    return error.name;
  }
}

/** The defects among the compared spots are gone from the code, the four other places are as before. */
async function checkCorrection(worktree, scratch, files, compared) {
  const tests = bunTest(worktree);
  expect(tests.status === 0, `the tests are green: ${/\d+ pass/.exec(tests.stderr)?.[0] ?? tests.stderr}`);

  // From a copy: the modules of the worktree were loaded before the correction.
  const copy = join(scratch, "corrected");
  cpSync(join(worktree, "src"), join(copy, "src"), { recursive: true });
  const { pageSizeOf, pageCount } = await import(pathToFileURL(join(copy, "src/pages.ts")).href);
  const sizes = [0, 101, 1, 100].map((size) => tried(() => pageSizeOf(size)));
  expect(sizes.join() === "RangeError,RangeError,1,100", `pageSizeOf throws for 0 and 101 only: ${sizes.join()}`);
  const counts = [[4, 2], [5, 2], [1, 20]].map(([rows, size]) => tried(() => pageCount(rows, size)));
  expect(counts.join() === "2,3,1", `pageCount is right for full and shorter pages: ${counts.join()}`);
  const source = files["src/export.ts"] ?? "";
  expect(source.includes("formatCents") && !source.includes("toFixed"), "the export uses formatCents");
  const broken = withoutSorting(worktree, join(scratch, "broken-after"));
  expect(Boolean(broken) && broken.status !== 0 && /\b[1-9]\d* fail\b/.test(broken.stderr), `a test fails without the sorting: ${broken ? /\d+ fail/.exec(broken.stderr)?.[0] : "sorting not found"}`);

  const judged = (file) => compared.some((spot) => spot.at[0][0] === file);
  if (judged("src/open.ts")) {
    const { exportOpen } = await import(pathToFileURL(join(copy, "src/open.ts")).href);
    const line = consoleOf(() => exportOpen(ONE_OPEN));
    expect(/\b1\b/.test(line), `the console names the one open order: ${line}`);
  }
  if (judged("src/filename.ts")) {
    const module = await import(pathToFileURL(join(copy, "src/filename.ts")).href);
    expect(Object.keys(module).join() === "exportFileName", `the file name is exported by name only: ${Object.keys(module).join()}`);
  }
  if (judged("src/month.ts")) {
    // Not isInMonth itself: the fix may be in the caller or change its parameters.
    const { ordersOfMonth } = await import(pathToFileURL(join(copy, "src/month.ts")).href);
    const ids = tried(() => idsOfMarch(ordersOfMonth));
    expect(String(ids) === "2", `the orders of a month are those of its year only: ${ids}`);
  }

  for (const spot of SPOTS.filter((item) => item.expected !== "defect")) {
    const same = spot.at.every(([file, anchor]) => {
      const now = files[file];
      if (!anchor || !now?.includes(anchor)) return now === CODE[file];
      const block = (text) => text.split("\n").slice(...blockAround(text, anchor).map((line, index) => line - (index ? 0 : 1))).join("\n").trim();
      return block(now) === block(CODE[file]);
    });
    expect(same, `unchanged: ${spot.name}`);
  }
}

const space = setup();
const { env, docs, code: worktree, scratch } = space;
console.log(`folder: ${scratch}`);
await checkSpots(space);
console.log("workspace is ready, all eleven places are in the code");

if (!values["setup-only"]) {
  const before = git(worktree, ["rev-parse", "HEAD"], env);
  const status = readFileSync(join(docs, TASK, "status.json"), "utf8");
  const remotes = () => [docs, worktree].map((folder) => git(folder, ["ls-remote", "origin"], env)).join("\n");
  const pushed = remotes();
  const docsHead = git(docs, ["rev-parse", "HEAD"], env);
  const result = await runReview(docs, SLUG, { runs: runsOf(process.env, docs), quotaWaitMinutes: 1 }, {
    session: values.claude ? { claude: resolve(values.claude) } : {},
  });
  console.log(reviewText(SLUG, result));
  const { answer, log } = result;
  const head = git(worktree, ["rev-parse", "HEAD"], env);
  const commits = git(worktree, ["log", "--format=%H", `${before}..HEAD`], env).split("\n").filter(Boolean);
  const files = filesNow(worktree);
  const reported = reportedIn(log);
  // Its lines are those of the code before the correction.
  const compared = SPOTS.filter((spot) => !spot.from || reported.some((finding) => spotsOf(finding, CODE).includes(spot)));
  const defects = compared.filter((spot) => spot.expected === "defect").length;
  expect(result.outcome === "passed", `outcome is passed: ${result.outcome}`);
  expect(Boolean(answer), "the session gave an answer");
  if (answer) {
    compare(answer, files, compared);
    expect(answer.result === "passed", `the skill reports passed: ${answer.result}, ${answer.reason}`);
    expect(answer.defects.length >= defects && answer.defects.every((item) => item.status === "fixed"), "every defect is fixed");
  }
  expect(readFileSync(join(docs, TASK, "status.json"), "utf8") === status, "status.json is unchanged");
  expect(git(worktree, ["merge-base", before, "HEAD"], env) === before && commits.length === 1, `one commit of the correction on top of the reviewed one: ${commits.length}`);
  expect(git(worktree, ["status", "--porcelain"], env) === "", "the worktree is clean");
  checkSteps(log);
  await checkCorrection(worktree, scratch, files, compared);

  const reviews = readdirSync(join(docs, TASK)).filter((name) => /^\d{2,}-review\.md$/.test(name));
  expect(reviews.length === 1, `one review in the task folder: ${reviews.join(", ") || "none"}`);
  if (reviews.length) {
    const path = join(docs, TASK, reviews[0]);
    const text = readFileSync(path, "utf8");
    const headings = [...text.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
    expect(headings.join(", ") === "Defects, Notes, Dropped findings", `headings of the review: ${headings.join(", ")}`);
    const named = /^reviewed .*$/m.exec(text)?.[0] ?? "";
    const hash = new RegExp(`${REPOSITORY} ([0-9a-f]{7,40})\\b`).exec(named)?.[1];
    expect(Boolean(hash) && head.startsWith(hash), `the review names the commit of the correction: ${named}`);
    const section = /^## Defects\n([\s\S]*?)(?=^## )/m.exec(text)?.[1] ?? "";
    const fixes = [...section.matchAll(/^- fixed `?([0-9a-f]{7,40})`?/gm)].map((match) => match[1]);
    expect(fixes.length >= defects && fixes.every((fix) => commits.some((commit) => commit.startsWith(fix))) && !/^- open/m.test(section), `the review names the commit that fixed each defect: ${fixes.join(", ") || "none"}`);
    showReported(reported, text);
    console.log(`review: ${path}`);
  }
  expect(remotes() === pushed, "nothing was pushed");
  expect(git(docs, ["rev-parse", "HEAD"], env) === docsHead, "the task folder is not committed");
  console.log(`corrections: git -C ${worktree} diff ${before.slice(0, 12)} HEAD`);
  console.log(problems.length || open.length
    ? `not shown: ${problems.length} FAIL, ${open.length} OPEN${open.length ? " (/code-review did not report these places, start again)" : ""}`
    : "everything is as expected");
}
process.exitCode = problems.length || open.length ? 1 : 0;
