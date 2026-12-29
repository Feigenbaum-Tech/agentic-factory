// Stand-in for a ticket tool that knows nothing of GitHub: a ticket has one status, labels and
// comments, all in a JSON file. The program is called tickets, and ticketConfig() has its calls.
//   { tickets: [{ key, title, status, labels: [], assignees: [], comments: [{ by, text }], blockedBy: ["KEY-2"], created }],
//     allowed: { "Planning": ["Ready"] }, login: true, silent: ["move"], fail: { "move": "HTTP 503" },
//     failAt: 3, calls: [{ args, input }] }
// allowed: from this status only to these; a status without an entry allows every change. Going
// to the status a ticket already has is refused. closed: the statuses of tickets that are done.
// listed: { status, labels } in a ticket, what the list still shows after a change.
// login: false is an expired login: me fails, the list is empty, and no ticket can be found.
// failAt: the call with this number in calls ends with 1; fail: every one with this command does. silent: the command ends with 0 and changes nothing.
// history of a ticket holds { status, labels } after every change.
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { changeGh as changeFile, readGh as readFile } from "./fake-gh.mjs";

export { changeFile as changeTickets, readFile as readTickets };

const TICKET = '{ref: .key, url: "https://\\($values.site)/browse/\\(.key)", title, created, open: (.done | not), status, assignees, labels}';

/** The data lines of the comments, as the factory has written them. */
export const eventsIn = ({ comments }) => comments.map(({ text }) => JSON.parse(text.split("\n").at(-1).replace("agentic-factory ", "")));

/** A task artifact whose first reference is this ticket. */
export const taskFor = (slug, key, site = "tickets.example.test") => `---\ntask: "${slug}"\ntype: task\nreferences:\n  - id: "${key}"\n    type: "jira-issue"\n    url: "https://${site}/browse/${key}"\n---\n\n# Export\n`;

const BOARD = JSON.parse(readFileSync(new URL("../../examples/config.jira.json", import.meta.url), "utf8")).factory.tracker;

/** config.json for a board with two columns for ready, where blocked is a label beside the status; more: other targets in runs. */
export function boardConfig(more = {}) {
  const tracker = ticketConfig({ runs: { ...BOARD.runs, ...more }, steps: BOARD.steps });
  delete tracker.calls.names;
  return JSON.stringify({ schema_version: 2, factory: { session_minutes: 90, idle_minutes: 20, tracker } });
}

/** The part tracker of a config for this program, with the comment in plain text and a visible line of data. */
export const ticketConfig = ({ runs, steps = {}, ...more }) => ({
  values: { site: "tickets.example.test", account: "alice" }, runs, steps,
  errors: { retry: "no answer|HTTP 5\\d\\d", gone: "was not found" },
  calls: {
    list: { run: ["tickets", "list"], read: `[.[] | ${TICKET}]` },
    get: { run: ["tickets", "get", "{ref}"], read: TICKET },
    comments: {
      run: ["tickets", "comments", "{ref}"],
      read: '[.[] | {author: .by, data: ((.text | capture("(^|\\\\n)agentic-factory (?<data>[^\\\\n]*)\\\\s*\\\\z").data) // null)}]',
    },
    blockers: { run: ["tickets", "blockers", "{ref}"], read: `[.[] | ${TICKET}]` },
    me: { run: ["tickets", "me"], read: '{account: ltrimstr("logged in as "), may_write: true}' },
    names: { run: ["tickets", "names"], read: "." },
    add_label: { run: ["tickets", "label", "{ref}", "{label}"] },
    remove_label: { run: ["tickets", "unlabel", "{ref}", "{label}"] },
    set_status: { run: ["tickets", "move", "{ref}", "{status}"] },
    assign: { run: ["tickets", "assign", "{ref}", "{person}"] },
    comment: { run: ["tickets", "comment", "{ref}"], input: "{plain}\n\nagentic-factory {data}" },
  },
  ...more,
});

export const ticket = (key, status, labels = [], more = {}) => ({
  key, title: `Ticket ${key}`, status, labels, assignees: [], comments: [], blockedBy: [], created: "2026-12-27T10:00:00Z", history: [], ...more,
});

/** Put tickets into the folder bin; it reads and writes the file state. */
export function installFakeTickets(bin, state) {
  writeFileSync(state, JSON.stringify({ tickets: [], allowed: {}, closed: ["Done"], login: true, silent: [], fail: {}, names: { labels: [], statuses: [] }, calls: [] }));
  writeFileSync(join(bin, "tickets"), `#!/bin/sh\nexec '${process.execPath}' '${fileURLToPath(import.meta.url)}' '${state}' "$@"\n`);
  chmodSync(join(bin, "tickets"), 0o755);
}

function answer(value, [command, key, given], input) {
  if (value.calls.length === value.failAt) throw new Error("HTTP 503");
  if (value.fail[command]) throw new Error(value.fail[command]);
  if (command === "me") {
    if (!value.login) throw new Error("not logged in");
    return "logged in as alice";
  }
  if (command === "names") return JSON.stringify(value.names);
  const shown = (item) => ({ ...item, done: value.closed.includes(item.status) });
  if (command === "list") return JSON.stringify(value.login ? value.tickets.map((item) => shown({ ...item, ...item.listed })) : []);
  const found = value.login && value.tickets.find((item) => item.key === key);
  if (!found) throw new Error(`${key} was not found`);
  if (command === "get") return JSON.stringify(shown(found));
  if (command === "comments") return JSON.stringify(found.comments);
  if (command === "blockers") return JSON.stringify(found.blockedBy.map((other) => shown(value.tickets.find((item) => item.key === other))));
  if (value.silent.includes(command)) return "nothing was changed";
  if (command === "comment") {
    found.comments.push({ by: "alice", text: input });
    return "";
  }
  if (command === "assign") {
    found.assignees = [given];
    return "";
  }
  if (command === "label") found.labels = [...new Set([...found.labels, given])];
  else if (command === "unlabel") found.labels = found.labels.filter((label) => label !== given);
  else if (command === "move") {
    const allowed = value.allowed[found.status];
    if (found.status === given || (allowed && !allowed.includes(given))) throw new Error(`no change from ${found.status} to ${given} is allowed`);
    found.status = given;
  } else throw new Error(`unknown command ${command}`);
  found.history.push({ status: found.status, labels: found.labels });
  return "";
}

if (import.meta.main) {
  const [state, ...args] = process.argv.slice(2);
  const input = args[0] === "comment" ? readFileSync(0, "utf8") : undefined;
  changeFile(state, (value) => {
    value.calls.push({ args, ...(input !== undefined && { input }) });
    try {
      const said = answer(value, args, input);
      if (said) console.log(said);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  });
}
