// Tickets as GitHub issues with one label per state, through `gh api`. Every change is a call of
// its own: `gh issue edit` adds and removes at the same time and can leave an issue without a state.

import { messageOf } from "../factory/git-queue.ts";
import { gh, parsed } from "../factory/pull-request.ts";
import { isObject } from "../shared/files.ts";
import { shellWord } from "../task/check-run.ts";
import { TICKET_STATES } from "../workspace/factory-config.ts";
import type { FactoryConfig, TicketState } from "../workspace/factory-config.ts";
import { commentOf, startedRun } from "./comment.ts";
import type { Place } from "./comment.ts";
import { TicketGoneError, TrackerError } from "./tracker.ts";
import type { Finding, Ticket, Tracker } from "./tracker.ts";

/**
 * The state of an issue. It has two labels when the factory was stopped between two calls, or
 * when a person has just added ready.
 */
export function stateOf(states: ReadonlySet<TicketState>): TicketState | null {
  if (states.has("ready")) return states.has("running") ? "running" : "ready";
  return (["blocked", "review", "running"] as const).find((state) => states.has(state)) ?? null;
}

/** In this order an issue shows its new state as early as stateOf allows, also when a call fails in between. */
const REMOVE_ORDER = ["review", "blocked", "ready", "running"] as const;

/** What GitHub calls a permission that allows to set labels and to push; maintain is reported as write. */
const WRITING: readonly unknown[] = ["admin", "write"];

/** Whether this failure of gh is no answer of GitHub to the question: no connection, a server error, a time limit, or too many questions. */
const isPassing = (message: string) => !/HTTP 4\d\d/.test(message) || /HTTP 4(08|29)|rate limit/i.test(message);

/** repository: "owner/name"; account: whose factory this is; cwd: where gh runs; token: of the account, asked for every call, null when there is none. */
export function githubTracker({ repository, account, states: names, cwd, place, token }: {
  repository: string; account: string; states: FactoryConfig["factory"]["tracker"]["states"]; cwd: string; place: Place; token: () => Promise<string | null>;
}): Tracker {
  const labels = Object.fromEntries(TICKET_STATES.map((state) => [state, names[state].label])) as Record<TicketState, string>;

  /** more: further arguments of gh. */
  async function call(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, more: string[] = []): Promise<unknown> {
    const value = await token();
    if (!value) throw new TrackerError(`no GitHub token for the account ${account} of ${repository}; log in with: gh auth login`);
    const done = await gh({ path: cwd, token: value }, ["api", path, "--method", method, ...more]);
    if (done.status !== 0) {
      const message = messageOf(done);
      throw new TrackerError(`GitHub: ${method} ${path}: ${message}`, { passing: isPassing(message) });
    }
    return parsed(done.stdout);
  }
  const api = (method: "GET" | "POST" | "PATCH" | "DELETE", path: string, fields: string[] = []) =>
    call(method, `repos/${repository}/${path}`, fields.flatMap((field) => ["--raw-field", field]));
  /** A call for an issue. Without a right to the repository GitHub answers 404, as if there were no issue: that can come back. */
  async function unlessGone<T>(number: number, answer: Promise<T>): Promise<T> {
    try {
      return await answer;
    } catch (error) {
      if (!(error instanceof TrackerError) || !error.message.includes("HTTP 410")) throw error;
      // The answer for a deleted issue, but also for every issue while the repository has them turned off.
      const found = await call("GET", `repos/${repository}`);
      throw isObject(found) && found.has_issues === true ? new TicketGoneError(`GitHub: issue #${number} of ${repository} was deleted`) : error;
    }
  }
  const change = (method: "POST" | "DELETE", number: number, path: string, fields?: string[]) => unlessGone(number, api(method, `issues/${number}/${path}`, fields));
  /** Every page of a list, which would not fit into one. */
  async function all(path: string, what: string, query = ""): Promise<unknown[]> {
    const pages = await call("GET", `repos/${repository}/${path}?${query}per_page=100`, ["--paginate", "--slurp"]);
    if (!Array.isArray(pages) || !pages.every(Array.isArray)) throw unexpected(what);
    return pages.flat();
  }
  const unexpected = (what: string) => new TrackerError(`GitHub: unexpected answer for ${what} of ${repository}`);

  /** The states and the real names of these labels; GitHub does not distinguish upper and lower case. */
  function statesIn(value: unknown, what: string) {
    if (!Array.isArray(value)) throw unexpected(what);
    const names = value.map((label: unknown) => (isObject(label) && typeof label.name === "string" ? label.name : ""));
    return new Map(TICKET_STATES.flatMap((state) => {
      const name = names.find((item) => item.toLowerCase() === labels[state].toLowerCase());
      return name === undefined ? [] : [[state, name] as const];
    }));
  }

  function ticketIn(issue: Record<string, unknown>): Ticket {
    const { number, html_url: url, title, assignees, created_at: createdAt } = issue;
    if (typeof number !== "number" || typeof url !== "string" || typeof title !== "string" || typeof createdAt !== "string" || !Array.isArray(assignees)) {
      throw unexpected("the issues");
    }
    const logins = assignees.flatMap((person: unknown) => (isObject(person) && typeof person.login === "string" ? [person.login] : []));
    // A predecessor can be in another repository.
    const home = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/\d+$/.exec(url)?.[1] ?? repository;
    return { id: `${home}#${number}`, number, url, title, assignees: logins, createdAt };
  }

  /** Whether GitHub names the account of the factory here. */
  const isAccount = (person: unknown) => isObject(person) && typeof person.login === "string" && person.login.toLowerCase() === account.toLowerCase();

  return {
    async list(state) {
      const issues = await all("issues", "the issues", `state=open&labels=${encodeURIComponent(labels[state])}&sort=created&direction=asc&`);
      if (!issues.every(isObject)) throw unexpected("the issues");
      // GitHub lists pull requests as issues too.
      return issues.filter((issue) => !issue.pull_request && stateOf(new Set(statesIn(issue.labels, "the issues").keys())) === state).map(ticketIn);
    },

    async isHalted({ number }) {
      const what = `issue #${number}`;
      const issue = await api("GET", `issues/${number}`);
      if (!isObject(issue)) throw unexpected(what);
      return issue.state === "closed" || stateOf(new Set(statesIn(issue.labels, what).keys())) === "blocked";
    },

    async approval({ number }) {
      const events = await all(`issues/${number}/events`, "the events");
      const event = events.findLast((item) => isObject(item) && item.event === "labeled" && isObject(item.label) &&
        typeof item.label.name === "string" && item.label.name.toLowerCase() === labels.ready.toLowerCase());
      if (!isObject(event)) throw unexpected(`the events of issue #${number}`);
      // GitHub names nobody when the account is deleted.
      if (!isObject(event.actor) || typeof event.actor.login !== "string") return { by: "a deleted account", mayWrite: false };
      const by = event.actor.login;
      try {
        const answer = await api("GET", `collaborators/${encodeURIComponent(by)}/permission`);
        return { by, mayWrite: isObject(answer) && WRITING.includes(answer.permission) };
      } catch (error) {
        // An app such as github-actions[bot] is no collaborator.
        if (error instanceof TrackerError && error.message.includes("HTTP 404")) return { by, mayWrite: false };
        throw error;
      }
    },

    async lastStart({ number }) {
      const comments = await unlessGone(number, all(`issues/${number}/comments`, "the comments"));
      // Anybody can write a comment that looks like one of the factory.
      const runs = comments.map((item) => (isObject(item) && isAccount(item.user) && typeof item.body === "string" ? startedRun(item.body) : null));
      return runs.findLast((run) => run !== null) ?? null;
    },

    async assignToMe({ number }) {
      const issue = await api("POST", `issues/${number}/assignees`, [`assignees[]=${account}`]);
      // GitHub leaves out who may not be assigned, without an error.
      const now = isObject(issue) && Array.isArray(issue.assignees) ? issue.assignees : [];
      if (!now.some(isAccount)) {
        throw new TrackerError(`GitHub: issue #${number} of ${repository} was not assigned to ${account}`);
      }
    },

    async blockers({ number }) {
      const issues = await api("GET", `issues/${number}/dependencies/blocked_by?per_page=100`);
      if (!Array.isArray(issues) || !issues.every(isObject)) throw unexpected(`the predecessors of issue #${number}`);
      return issues.filter((issue) => issue.state !== "closed").map(ticketIn);
    },

    async setState({ number }, state) {
      const what = `the labels of issue #${number}`;
      const present = statesIn(await change("POST", number, "labels", [`labels[]=${labels[state]}`]), what);
      if (!present.has(state)) throw new TrackerError(`GitHub: issue #${number} of ${repository} did not get the label ${labels[state]}`);
      for (const other of REMOVE_ORDER) {
        if (other !== state && present.has(other)) await change("DELETE", number, `labels/${encodeURIComponent(present.get(other)!)}`);
      }
    },

    async report({ number }, event) {
      const { markdown, data } = commentOf(event, place);
      await change("POST", number, "comments", [`body=${markdown}\n\n<!-- agentic-factory ${data} -->`]);
    },

    async reopenedAt({ number }) {
      // The factory opens no issue again, so it was a person.
      const event = (await all(`issues/${number}/events`, "the events")).findLast((item) => isObject(item) && item.event === "reopened");
      if (event === undefined) return null;
      if (!isObject(event) || typeof event.created_at !== "string") throw unexpected(`the events of issue #${number}`);
      return event.created_at;
    },

    async close({ number }) {
      const issue = await unlessGone(number, api("PATCH", `issues/${number}`, ["state=closed", "state_reason=completed"]));
      if (!isObject(issue) || issue.state !== "closed") throw new TrackerError(`GitHub: issue #${number} of ${repository} was not closed`);
    },

    async check() {
      const findings: Finding[] = [];
      try {
        const user = await call("GET", "user");
        const login = isObject(user) && typeof user.login === "string" ? user.login : "nobody";
        if (login.toLowerCase() !== account.toLowerCase()) {
          return [{ ok: false, what: `the GitHub token for ${account} belongs to ${login}`, fix: `gh auth login, as ${account}` }];
        }
        const found = await call("GET", `repos/${repository}`);
        const mayWrite = isObject(found) && isObject(found.permissions) && found.permissions.push === true;
        findings.push(mayWrite ? { ok: true, what: `GitHub: ${account} may write to ${repository}` }
          : { ok: false, what: `GitHub: ${account} may not write to ${repository}`, fix: `give ${account} write access` });
        const present = new Set((await all("labels", "the labels")).map((label) => (isObject(label) && typeof label.name === "string" ? label.name.toLowerCase() : "")));
        for (const state of TICKET_STATES) {
          const { label, description } = names[state];
          findings.push(present.has(label.toLowerCase()) ? { ok: true, what: `label ${label}` } : {
            ok: false, what: `label ${label} is missing in ${repository}`,
            fix: `GH_TOKEN=$(gh auth token --user ${account}) gh label create ${shellWord(label)} --repo ${repository} --description ${shellWord(description)}`,
          });
        }
        return findings;
      } catch (error) {
        if (!(error instanceof TrackerError)) throw error;
        return [...findings, { ok: false, what: error.message, ...(error.passing && { passing: true }) }];
      }
    },
  };
}
