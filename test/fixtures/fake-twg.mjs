// Stand-in for twg 1.6.3 with the tickets of a Jira site in a JSON file, and the installer for it. No network.
//   { tickets: [{ key, title, status, labels: [], assignees: [], comments: [{ by, text }], blockedBy: ["KEY-2"], created }],
//     statuses: ["Planning"], closed: ["Done"], allowed: { "Planning": ["Ready"] }, login: true,
//     fail: { "jira workitem get": "TWG_NETWORK_ERROR" }, calls: [{ args, input }] }
// A ticket is made with ticket() of fake-tickets.mjs. A person is an email, or an account id where the
// site hides the email. statuses: those the site has; allowed: from this status only to these, a status
// without an entry allows every change. listed: { status, labels } in a ticket, what a search still shows after a change.
// newTicket: what every ticket made with a call has besides that call, such as the first status or listed.
// login: false is an expired login. fail: what every call of this command prints before it ends with 1.
// history of a ticket holds { status, labels } after every change.
// It is strict: it knows only the commands and options of examples/config.jira.json. The answers have the
// form the real program gave on 2026-12-29, shortened to the fields that were asked for. Its messages are
// in the language of the account, so nobody may look for their words.
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { ticket as ticketOf } from "./fake-tickets.mjs";
import { changeGh as changeFile, readGh as readFile } from "./fake-gh.mjs";

export { changeFile as changeTwg, readFile as readTwg };

export const SITE = "example.atlassian.net";
/** Who is logged in. */
export const ACCOUNT = "alice@example.com";
const TRACKER = JSON.parse(readFileSync(new URL("../../examples/config.jira.json", import.meta.url), "utf8")).factory.tracker;
const targets = [...Object.values(TRACKER.runs).flatMap((target) => (target.documents ? Object.values(target) : [target])), ...Object.values(TRACKER.steps)];
const STATUSES = [...new Set(["Backlog", ...targets.flatMap(({ status }) => status ?? [])])];
const FIELDS = "key,summary,status,assignee,labels,created";

/** Put twg into the folder bin; it reads and writes the file state. */
export function installFakeTwg(bin, state) {
  writeFileSync(state, JSON.stringify({ tickets: [], statuses: STATUSES, closed: ["Done"], allowed: {}, login: true, fail: {}, calls: [] }));
  writeFileSync(join(bin, "twg"), `#!/bin/sh\nexec '${process.execPath}' '${fileURLToPath(import.meta.url)}' '${state}' "$@"\n`);
  chmodSync(join(bin, "twg"), 0o755);
}

class TwgError extends Error {
  constructor(exit, message, more = {}) {
    super(JSON.stringify({ error: { message, ...more } }, null, 2));
    this.exit = exit;
  }
}

/** What Jira makes of Markdown, as far as the data line needs it: only a code block keeps every character. */
function documentOf(markdown) {
  const content = [];
  let paragraph = [];
  const textNode = (text) => (text ? [{ type: "text", text }] : []);
  const endParagraph = () => {
    if (paragraph.length) content.push({ type: "paragraph", content: textNode(paragraph.join("\n").replace(/[*_]|\\(?=["'\\])/g, "")) });
    paragraph = [];
  };
  const lines = markdown.split("\n");
  while (lines.length) {
    const line = lines.shift();
    const [, fence, language] = /^(`{3,})(\w*)$/.exec(line) ?? [];
    if (fence) {
      endParagraph();
      const end = lines.findIndex((item) => /^`+$/.test(item) && item.length >= fence.length);
      const inside = lines.splice(0, end < 0 ? lines.length : end + 1);
      content.push({ type: "codeBlock", ...(language && { attrs: { language } }), content: textNode((end < 0 ? inside : inside.slice(0, -1)).join("\n")) });
    } else if (line.trim()) paragraph.push(line);
    else endParagraph();
  }
  endParagraph();
  return { type: "doc", version: 1, content };
}

const text = { type: "string" };
/** The options of each command besides --site and -o; ticket: the one that names the ticket. */
const COMMANDS = {
  whoami: {},
  "jira workitem query": { options: ["jql", "fields", "limit"] },
  "jira workitem get": { options: ["fields"], ticket: "positional" },
  "jira workitem comment query": { options: ["issue-id", "first", "order-by"], ticket: "issue-id" },
  "jira workitem comment create": { options: ["issue-id", "body-file", "body-format"], ticket: "issue-id" },
  "jira workitem create": { options: ["space", "type", "summary", "labels", "description-file", "description-format"] },
  "jira workitem link query": { options: ["issue-id"], ticket: "issue-id" },
  "jira workitem update": { options: ["id", "add-labels", "remove-labels", "assignee"], ticket: "id", changes: 1 },
  "jira workitem transition": { options: ["id", "transition-id"], ticket: "id" },
};

/** The answer to one call. call: its entry in calls, which gets the input. */
function answer(value, call) {
  const name = Object.keys(COMMANDS).find((item) => `${call.args.join(" ")} `.startsWith(`${item} `));
  if (!name) throw new TwgError(2, `unknown command: ${call.args.join(" ")}`);
  const { options = [], ticket, changes } = COMMANDS[name];
  let parsed;
  try {
    parsed = parseArgs({
      args: call.args.slice(name.split(" ").length), strict: true, allowPositionals: ticket === "positional",
      options: { ...Object.fromEntries([...options, ...(name === "whoami" ? [] : ["site"])].map((option) => [option, text])), output: { ...text, short: "o" } },
    });
  } catch (error) {
    throw new TwgError(2, error.message);
  }
  const { values: { output, site, ...given }, positionals } = parsed;
  if (output !== "json" || (name !== "whoami" && site !== SITE)) throw new TwgError(2, `${name} needs -o json and the site`);
  // An update makes one change at a time, every other command needs all of its options.
  if (Object.keys(given).length !== (changes ? changes + 1 : options.length)) throw new TwgError(2, `${name} got the options ${Object.keys(given)}`);
  if (given.fields !== undefined && given.fields !== FIELDS) throw new TwgError(2, `unexpected fields ${given.fields}`);
  if (value.fail[name]) throw Object.assign(new Error(value.fail[name]), { exit: 1 });
  if (!value.login) throw new TwgError(77, "Bitte erneut anmelden.", { code: "AUTH_INVALID" });

  const person = (id) => (id.includes("@") ? { accountId: `id-of-${id}`, emailAddress: id } : { accountId: id });
  const statusOf = ({ status }) => ({ name: status, statusCategory: { key: value.closed.includes(status) ? "done" : "indeterminate" } });
  const shown = (item) => ({
    key: item.key, url: `https://${SITE}/browse/${item.key}`, summary: item.title, created: item.created, status: statusOf(item), labels: item.labels,
    assignee: item.assignees.length ? person(item.assignees[0]) : null,
  });
  const say = (data, more) => JSON.stringify({ data, ...more });

  if (name === "whoami") return say({ email: ACCOUNT, accountId: person(ACCOUNT).accountId });
  if (name === "jira workitem query") {
    const project = /^project = (\w+) AND statusCategory != Done ORDER BY created ASC$/.exec(given.jql)?.[1];
    if (!project) throw new TwgError(1, `unexpected search ${given.jql}`, { statusCode: 400 });
    const found = value.tickets.map((item) => ({ ...item, ...item.listed })).filter((item) => item.key.startsWith(`${project}-`) && !value.closed.includes(item.status))
      .sort((one, two) => one.created.localeCompare(two.created));
    return say({ issues: found.slice(0, Number(given.limit)).map(shown) }, { pageInfo: { hasNextPage: found.length > Number(given.limit) } });
  }

  if (name === "jira workitem create") {
    call.input = readFileSync(given["description-file"], "utf8");
    if (given.type !== "Task" || given["description-format"] !== "markdown") throw new TwgError(2, `unexpected type ${given.type} or format ${given["description-format"]}`);
    const numbers = value.tickets.map((item) => Number(item.key.split("-")[1]));
    const made = ticketOf(`${given.space}-${Math.max(0, ...numbers) + 1}`, "Backlog", [given.labels], {
      title: given.summary, description: call.input, created: new Date().toISOString(), ...value.newTicket,
    });
    value.tickets.push(made);
    return say(shown(made));
  }

  const key = ticket === "positional" ? positionals.join(" ") : given[ticket];
  const ticketAt = (wanted) => value.tickets.find((item) => item.key === wanted);
  const found = ticketAt(key);
  if (!found) throw new TwgError(1, "Der Vorgang existiert nicht, oder Sie dürfen ihn nicht sehen.", { statusCode: 404 });
  if (name === "jira workitem get") return say([shown(found)]);
  if (name === "jira workitem link query") {
    const links = (side, others) => others.map((other) => ({
      type: { name: "Blocks", inward: "is blocked by", outward: "blocks" }, [side]: { key: other.key, fields: { summary: other.title, status: statusOf(other) } },
    }));
    return say([...links("inwardIssue", found.blockedBy.map(ticketAt)), ...links("outwardIssue", value.tickets.filter(({ blockedBy }) => blockedBy.includes(key)))]);
  }
  if (name === "jira workitem comment query") {
    if (given["order-by"] !== "-created" || Number(given.first) > 100) throw new TwgError(2, "unexpected order or more than 100 comments");
    return say(found.comments.toReversed().slice(0, Number(given.first)).map(({ by, text: written }) => ({ author: person(by), body: documentOf(written) })));
  }
  if (name === "jira workitem comment create") {
    try {
      call.input = readFileSync(given["body-file"], "utf8");
    } catch {
      throw new TwgError(1, `Failed to read "${given["body-file"]}"`);
    }
    if (given["body-format"] !== "markdown" && /\*\S[^*\n]*\*|^h[1-6]\.|\[[^\]|\n]*\|[^\]\n]*\]/m.test(call.input)) throw new TwgError(2, `the body holds wiki markup, which ${given["body-format"]} cannot have`);
    found.comments.push({ by: ACCOUNT, text: call.input });
    return say({ id: String(found.comments.length) });
  }
  if (name === "jira workitem transition") {
    const to = given["transition-id"];
    if (!value.statuses.includes(to) || (to !== found.status && value.allowed[found.status] && !value.allowed[found.status].includes(to))) {
      const error = new TwgError(2, `"${to}" is not a valid transition`);
      console.log(error.message); // it says so in both places
      throw error;
    }
    found.status = to;
  } else if (given.assignee) found.assignees = [given.assignee];
  // A label that is not there is no error.
  else if (given["remove-labels"]) found.labels = found.labels.filter((label) => label !== given["remove-labels"]);
  else found.labels = [...new Set([...found.labels, given["add-labels"]])];
  found.history.push({ status: found.status, labels: found.labels });
  return say(shown(found));
}

if (import.meta.main) {
  const [state, ...args] = process.argv.slice(2);
  changeFile(state, (value) => {
    const call = { args };
    value.calls.push(call);
    try {
      console.log(answer(value, call));
    } catch (error) {
      console.error(error.message);
      process.exitCode = error.exit ?? 1;
    }
  });
}
