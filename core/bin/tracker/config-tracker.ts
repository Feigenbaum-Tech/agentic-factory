// Tickets of any tool, read and changed only with the calls of config.json. Every answer is
// checked, and a change counts only when the ticket shows it.

import { parsed } from "../factory/pull-request.ts";
import { ScriptError, errorMessage } from "../shared/errors.ts";
import { isObject } from "../shared/files.ts";
import { KINDS, releasedFor, same, standsAt, targetFor } from "../workspace/ticket-targets.ts";
import type { RunEvent, Target } from "../workspace/ticket-targets.ts";
import { knowledgeGap } from "../workspace/tracker-config.ts";
import type { CallName, TrackerConfig } from "../workspace/tracker-config.ts";
import { caller } from "./calls.ts";
import { commentOf } from "./comment.ts";
import type { Place } from "./comment.ts";
import { TrackerError, nameOf } from "./tracker.ts";
import type { Finding, Tracker, Ticket } from "./tracker.ts";

/** A ticket as the filters of list, get and blockers give it. */
type Raw = Pick<Ticket, "ref" | "url" | "title" | "assignees" | "open"> & { created: string; status: string; labels: string[] };

/** In this order old labels go: released and started last, so that a change that is cut off is not lost. */
const REMOVE_ORDER = ["documents_done", "pr_ready", "merged", "blocked", "released", "started"] as const;

const isText = (value: unknown) => typeof value === "string";
const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);
const holds = (names: string[], name: string) => names.some((item) => same(item, name));
/** Every name once, the first of each. */
const distinct = (names: (string | undefined)[]) =>
  names.reduce<string[]>((all, name) => (name === undefined || holds(all, name) ? all : [...all, name]), []);

const RAW_FIELDS: Record<keyof Raw, (value: unknown) => boolean> = {
  ref: (value) => isText(value) && value !== "", url: (value) => isText(value) && value !== "", title: isText, created: isText,
  open: (value) => typeof value === "boolean", status: isText, assignees: isTexts, labels: isTexts,
};

const CREATE_IT = "create it, or let /setup do it";

const unexpected = (name: CallName, problem: string) => new TrackerError(`unexpected answer of the call ${name}: ${problem}`);

function rawIn(value: unknown, name: CallName): Raw {
  if (!isObject(value)) throw unexpected(name, "no ticket");
  const wrong = Object.entries(RAW_FIELDS).find(([key, fits]) => !fits(value[key]));
  if (wrong) throw unexpected(name, `the field ${wrong[0]} of a ticket is missing or has another type`);
  return value as Raw;
}

function rawsIn(value: unknown, name: CallName): Raw[] {
  if (!Array.isArray(value)) throw unexpected(name, "no list");
  return value.map((item) => rawIn(item, name));
}

/** cwd: where the programs run; place: for the comments; token: as for caller(). */
export function configTracker(config: TrackerConfig, { cwd, place, token }: { cwd: string; place: Place; token: (account: string) => Promise<string | null> }): Tracker {
  const { values: { account }, runs, steps, knowledge, calls } = config;
  const { ask, change } = caller(config, { cwd, token });

  const targetsOf = (event: RunEvent) => {
    const given = runs[event];
    return given ? KINDS.map((kind) => targetFor(given, kind)) : [];
  };
  const runTargets = REMOVE_ORDER.flatMap(targetsOf);
  const stepTargets = Object.values(steps);
  const labelsOf = (targets: Target[]) => distinct(targets.map(({ label }) => label));
  const [runLabels, stepLabels] = [runTargets, stepTargets].map(labelsOf);

  const aboutKnowledge = ({ labels }: Raw) => knowledge !== undefined && holds(labels, knowledge.label);
  const ticketOf = (raw: Raw): Ticket => {
    const { created: createdAt, status, labels, ref, url, title, assignees, open } = raw;
    const stands: Pick<Ticket, "at" | "releasedFor"> = aboutKnowledge(raw) ? { at: null, releasedFor: [] }
      : { at: standsAt(runs, { status, labels }), releasedFor: releasedFor(runs, { status, labels }) };
    return { ref, url, title, assignees, createdAt, open, ...stands };
  };
  /** Every open ticket, the oldest first. */
  const openTickets = async () => rawsIn(await ask("list"), "list").filter(({ open }) => open)
    .sort((one, two) => (one.created < two.created ? -1 : Number(one.created > two.created)));
  const read = async (ref: string) => rawIn(await ask("get", { ref }), "get");

  /** Whether the account may write. Every failure passes: it says nothing about a ticket. */
  async function login(): Promise<boolean> {
    try {
      const me = await ask("me");
      if (!isObject(me) || typeof me.account !== "string" || typeof me.may_write !== "boolean") throw unexpected("me", "it needs account and may_write");
      if (!same(me.account, account)) throw new TrackerError(`the ticket tool is logged in as ${me.account}, not as ${account}`);
      return me.may_write;
    } catch (error) {
      if (!(error instanceof TrackerError)) throw error;
      throw new TrackerError(error.message, { passing: true });
    }
  }

  /** Whether a ticket is gone or a change was refused is only known while the login works. */
  async function sure<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof TrackerError && !error.passing) await login();
      throw error;
    }
  }

  /** group: every label of runs or of steps. Cut off anywhere, the next attempt finishes it. */
  async function apply(ref: string, target: Target, group: string[]) {
    const { label, status } = target;
    const removeOthers = async ({ labels }: Raw) => {
      for (const old of group) {
        if (label !== undefined && same(old, label)) continue;
        for (const found of labels.filter((item) => same(item, old))) await change("remove_label", { ref, label: found });
      }
    };
    const refused = (what: string, said: string) => new TrackerError(`${nameOf({ ref })} did not get the ${what}${said && `; the tool said: ${said}`}`);

    const saidLabel = label === undefined ? "" : await change("add_label", { ref, label });
    let now = await read(ref);
    if (label !== undefined && !holds(now.labels, label)) throw refused(`label ${label}`, saidLabel);
    // Without a label of its own the old one would still decide where the ticket stands.
    if (label === undefined) await removeOthers(now);
    // A tool can refuse a change to the status the ticket already has.
    if (status !== undefined && !same(now.status, status)) {
      const said = await change("set_status", { ref, status });
      now = await read(ref);
      if (!same(now.status, status)) throw refused(`status ${status}`, said);
    }
    if (label !== undefined) await removeOthers(now);
  }

  /** The data of every comment of the factory, the oldest first. Anybody can write one that looks the same. */
  async function eventsOf(ref: string): Promise<Record<string, unknown>[]> {
    const comments = await ask("comments", { ref });
    if (!Array.isArray(comments) || !comments.every(isObject)) throw unexpected("comments", "no list of comments");
    const wrong = comments.some(({ author, data }) => [author, data].some((item) => item !== null && !isText(item)));
    if (wrong) throw unexpected("comments", "a comment needs author and data, each one a text or null");
    return comments.flatMap(({ author, data }) => {
      const event = typeof author === "string" && same(author, account) && typeof data === "string" ? parsed(data) : null;
      return isObject(event) ? [event] : [];
    });
  }

  async function nameFindings(): Promise<Finding[]> {
    if (!calls.names) return [{ ok: true, what: "labels and statuses are not checked: the config has no call names" }];
    const names = await ask("names");
    if (!isObject(names) || !isTexts(names.labels) || !isTexts(names.statuses)) throw unexpected("names", "it needs labels and statuses");
    const { labels, statuses } = names;
    const targets = [...runTargets, ...stepTargets];
    return ([["label", labelsOf(targets), labels], ["status", distinct(targets.map(({ status }) => status)), statuses]] as const)
      .flatMap(([what, wanted, present]) => wanted.map((name): Finding => (holds(present, name) ? { ok: true, what: `${what} ${name}` }
        : { ok: false, what: `${what} ${name} is missing in the ticket tool`, fix: CREATE_IT })))
      // Runs do not need it.
      .concat(!knowledge ? [] : holds(labels, knowledge.label) ? { ok: true, what: `label ${knowledge.label}` }
        : { ok: true, what: `label ${knowledge.label} is missing in the ticket tool: the ticket about the knowledge needs it`, fix: CREATE_IT });
  }

  return {
    ready: async () => { await login(); },

    list: () => sure(async () => (await openTickets()).map(ticketOf)),

    get: (ref) => sure(async () => ticketOf(await read(ref))),

    blockers: ({ ref }) => sure(async () => rawsIn(await ask("blockers", { ref }), "blockers").filter(({ open }) => open).map(ticketOf)),

    lastStart: ({ ref }) => sure(async () => {
      const run = (await eventsOf(ref)).findLast((item) => item.event === "started" && isText(item.run))?.run;
      return typeof run === "string" ? run : null;
    }),

    lastClosed: ({ ref }) => sure(async () => {
      const event = (await eventsOf(ref)).findLast((item) => item.event === "closed");
      return event ? (typeof event.merged_at === "string" ? event.merged_at : "") : null;
    }),

    knows: (event) => runs[event] !== undefined,

    blockedText: [["status", runs.blocked.status], ["label", runs.blocked.label]].flatMap(([what, name]) => (name === undefined ? [] : [`the ${what} ${name}`])).join(" and "),

    async setRun({ ref }, event, kind) {
      const given = runs[event];
      if (given) await sure(() => apply(ref, targetFor(given, kind), runLabels));
    },

    async setStep({ ref }, state) {
      const label = steps[state]?.label;
      if (label !== undefined) await sure(() => apply(ref, { label }, stepLabels));
    },

    clearSteps: ({ ref }) => sure(() => apply(ref, {}, stepLabels)),

    shown: ({ ref }) => sure(async () => {
      const { status, labels } = await read(ref);
      return { status, labels: labels.filter((label) => holds([...runLabels, ...stepLabels], label)) };
    }),

    lastProbe: ({ ref }) => sure(async () => {
      const probe = (await eventsOf(ref)).findLast((item) => item.event === "trial")?.probe;
      return typeof probe === "string" ? probe : null;
    }),

    assign: ({ ref }) => sure(async () => {
      const said = await change("assign", { ref, person: account });
      // Some tools leave out who may not be assigned, without an error.
      if (!holds((await read(ref)).assignees, account)) throw new TrackerError(`${nameOf({ ref })} was not assigned to ${account}${said && `; the tool said: ${said}`}`);
    }),

    keepsKnowledge: knowledgeGap(config) === null,

    // An expired login can look like no tickets.
    async knowledgeTicket() {
      await login();
      return sure(async () => (await openTickets()).filter(aboutKnowledge).map(ticketOf).at(0) ?? null);
    },

    create: (title, event) => sure(async () => {
      const { markdown, plain } = commentOf(event, place);
      await change("create", { title, label: knowledge?.label, markdown, plain });
    }),

    lastCare: ({ ref }) => sure(async () => {
      const finished = (await eventsOf(ref)).findLast((item) => item.event === "maintained")?.finished;
      return typeof finished === "string" ? finished : null;
    }),

    // Not as setRun: a label of merged tickets would belong to a run.
    close: ({ ref }) => sure(async () => {
      const status = runs.merged?.status;
      if (status !== undefined) await apply(ref, { status }, []);
      return status !== undefined;
    }),

    report: ({ ref }, event) => sure(async () => { await change("comment", { ref, ...commentOf(event, place) }); }),

    async check() {
      const findings: Finding[] = [];
      try {
        findings.push(await login() ? { ok: true, what: `${account} may write to the ticket tool` }
          : { ok: false, what: `${account} may not write to the ticket tool`, fix: `give ${account} write access` });
        return [...findings, ...await nameFindings()];
      } catch (error) {
        if (!(error instanceof ScriptError)) throw error;
        return [...findings, { ok: false, what: errorMessage(error), ...(error instanceof TrackerError && error.passing && { passing: true }) }];
      }
    },
  };
}
