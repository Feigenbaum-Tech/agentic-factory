// Tickets as GitHub issues with one label per state, through `gh api`. Every change is a call of
// its own: `gh issue edit` adds and removes at the same time and can leave an issue without a state.

import { messageOf } from "../factory/git-queue.ts";
import { gh, parsed } from "../factory/pull-request.ts";
import { isObject } from "../shared/files.ts";
import { TICKET_STATES } from "../workspace/factory-config.ts";
import type { TicketState } from "../workspace/factory-config.ts";
import { commentOf } from "./comment.ts";
import type { Place } from "./comment.ts";
import { TrackerError } from "./tracker.ts";
import type { Ticket, Tracker } from "./tracker.ts";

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

/** repository: "owner/name"; cwd: where gh runs; token: asked for every call, null when there is none. Without token gh uses its own login. */
export function githubTracker({ repository, labels, cwd, place, token }: {
  repository: string; labels: Record<TicketState, string>; cwd: string; place: Place; token?: () => string | null;
}): Tracker {
  async function api(method: "GET" | "POST" | "DELETE", path: string, fields: string[] = []): Promise<unknown> {
    const value = token?.();
    if (value === null) throw new TrackerError(`no GitHub token for ${repository}; log in with: gh auth login`);
    const done = await gh({ path: cwd, token: value }, ["api", `repos/${repository}/${path}`, "--method", method, ...fields.flatMap((field) => ["--raw-field", field])]);
    if (done.status !== 0) throw new TrackerError(`GitHub: ${method} ${repository}/${path}: ${messageOf(done)}`);
    return parsed(done.stdout);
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
    return { id: `${repository}#${number}`, number, url, title, assignees: logins, createdAt };
  }

  return {
    async list(state) {
      // One page: with more than 100 the oldest come first, and the others follow later.
      const issues = await api("GET", `issues?state=open&labels=${encodeURIComponent(labels[state])}&sort=created&direction=asc&per_page=100`);
      if (!Array.isArray(issues) || !issues.every(isObject)) throw unexpected("the issues");
      // GitHub lists pull requests as issues too.
      return issues.filter((issue) => !issue.pull_request && stateOf(new Set(statesIn(issue.labels, "the issues").keys())) === state).map(ticketIn);
    },

    async setState({ number }, state) {
      const what = `the labels of issue #${number}`;
      const present = statesIn(await api("POST", `issues/${number}/labels`, [`labels[]=${labels[state]}`]), what);
      if (!present.has(state)) throw new TrackerError(`GitHub: issue #${number} of ${repository} did not get the label ${labels[state]}`);
      for (const other of REMOVE_ORDER) {
        if (other !== state && present.has(other)) await api("DELETE", `issues/${number}/labels/${encodeURIComponent(present.get(other)!)}`);
      }
    },

    async report({ number }, event) {
      await api("POST", `issues/${number}/comments`, [`body=${commentOf(event, place)}`]);
    },
  };
}
