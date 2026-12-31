// The ticket tool in config.json: what a ticket looks like at each step, and the calls that read
// and change it. Everything that is wrong is named with its place.

import { isObject } from "../shared/files.ts";
import { STATES } from "../task/status.ts";
import type { TaskState } from "../task/status.ts";
import { WorkspaceError } from "./errors.ts";
import { nonEmpty } from "./test-management.ts";
import { KINDS, REQUIRED_EVENTS, RUN_EVENTS, covers, same } from "./ticket-targets.ts";
import type { Runs, Target } from "./ticket-targets.ts";

/** What the service fills in at each call, besides values. */
export const FILLED = {
  list: [], get: ["ref"], comments: ["ref"], blockers: ["ref"], me: [], names: [],
  add_label: ["ref", "label"], remove_label: ["ref", "label"], set_status: ["ref", "status"],
  assign: ["ref", "person"], comment: ["ref", "markdown", "plain", "data"], create: ["title", "label", "markdown", "plain"],
} as const;
export type CallName = keyof typeof FILLED;
/** Without them the factory leaves something out and says so in check. */
const OPTIONAL_CALLS = ["names", "create"] as const satisfies readonly CallName[];
type OptionalCall = (typeof OPTIONAL_CALLS)[number];
export const READING: readonly string[] = ["list", "get", "comments", "blockers", "me", "names"];
/** A name in braces, with |uri encoded for an address. */
const PLACEHOLDER = /\{([a-z_]+)(\|uri)?\}/g;
/** One pass: a value that holds a placeholder itself stays text. */
export const fill = (text: string, values: Record<string, string>) =>
  text.replace(PLACEHOLDER, (all, name: string, uri?: string) =>
    (Object.hasOwn(values, name) ? (uri ? encodeURIComponent(values[name]) : values[name]) : all));

/** read: a jq filter for the answer, which gets the values as $values. */
export type Call = { run: string[]; input?: unknown; read?: string };
export type TrackerConfig = {
  /** Place and account; each one is a placeholder in calls. account is required: whose tickets the factory takes. */
  values: Record<string, string> & { account: string };
  runs: Runs;
  steps: Partial<Record<TaskState, Target>>;
  /** The label of the one ticket that says what the care of the knowledge leaves to a person. */
  knowledge?: { label: string };
  /** Only for the model in a session of a person. */
  fields?: Record<string, { id: string; meaning: string }>;
  notes?: string;
  /** The line in a pull request that closes the ticket when it is merged. */
  closes?: string;
  /** Patterns for all that a failed call has printed; upper and lower case count as the same, and . also matches a line break. */
  errors: { retry: string; gone: string };
  calls: Record<Exclude<CallName, OptionalCall>, Call> & Partial<Record<OptionalCall, Call>>;
};

/** What this config lacks for a ticket about the knowledge, or null. */
export const knowledgeGap = ({ knowledge, calls }: TrackerConfig) =>
  [knowledge ? [] : ["knowledge"], calls.create ? [] : ["calls.create"]].flat().join(" and ") || null;

/** The programs the calls start, each one once. */
export const programsOf = ({ calls }: TrackerConfig) => [...new Set(Object.values(calls).map(({ run: [program] }) => program))];

const ROOT = "factory.tracker";
/** The text of a comment or a ticket: too long and too free for an argument. */
const COMMENT_TEXT: readonly string[] = ["markdown", "plain", "data"];
const SECRET_NAME = /token|password|secret|api_?key/i;
const SECRET = /\bgh[a-z]_[A-Za-z0-9]{10}|\bgithub_pat_\w{10}|\bATATT[\w-]{10}|:\/\/[^\s/:@]*:[^\s/@]+@/;

const fail = (message: string): never => { throw new WorkspaceError(message); };

/** An object with these fields and no others. */
function fieldsOf(value: unknown, place: string, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!isObject(value)) return fail(`${place} must be an object`);
  for (const key of required) if (value[key] === undefined) fail(`${place}.${key} is missing`);
  for (const key of Object.keys(value)) if (!required.includes(key) && !optional.includes(key)) fail(`${place} has the unknown field ${key}`);
  return value;
}

/** Every text in a JSON value, without the names of its fields. */
const textsIn = (value: unknown): string[] =>
  typeof value === "string" ? [value] : value !== null && typeof value === "object" ? Object.values(value).flatMap(textsIn) : [];

/** Says where a login stands, never what it is. */
function refuseSecrets(value: unknown, place: string) {
  if (typeof value === "string" && SECRET.test(value)) fail(`${place} holds a login; the program of a call has to bring its own`);
  if (value === null || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    if (SECRET.test(key)) fail(`${place} has a login as the name of a field`);
    refuseSecrets(item, `${place}.${key}`);
  }
}

function checkValues(given: unknown) {
  const place = `${ROOT}.values`;
  const values = fieldsOf(given, place, ["account"], isObject(given) ? Object.keys(given) : []);
  const taken: readonly string[] = Object.values(FILLED).flat();
  for (const [key, value] of Object.entries(values)) {
    if (SECRET_NAME.test(key)) fail(`${place}.${key} looks like a login; the program of a call has to bring its own`);
    if (!/^[a-z_]+$/.test(key)) fail(`${place}.${key} must have a name of small letters and _, to be a placeholder`);
    if (taken.includes(key)) fail(`${place}.${key} has the name of a placeholder that the factory fills in`);
    if (!nonEmpty(value)) fail(`${place}.${key} must be a text`);
  }
  return Object.keys(values);
}

type Named = { place: string; target: Target };

function targetAt(value: unknown, place: string): Named {
  const { status, label } = fieldsOf(value, place, [], ["status", "label"]);
  if (status === undefined && label === undefined) fail(`${place} needs a status or a label`);
  for (const [key, name] of Object.entries({ status, label })) {
    if (name !== undefined && (!nonEmpty(name) || name !== name.trim())) fail(`${place}.${key} must be a name without outer spaces`);
  }
  // Some tools separate labels with commas.
  if (typeof label === "string" && label.includes(",")) fail(`${place}.label must be a name without a comma`);
  return { place, target: value as Target };
}

function checkTargets(givenRuns: unknown, givenSteps: unknown, givenKnowledge: unknown) {
  const runs = fieldsOf(givenRuns, `${ROOT}.runs`, REQUIRED_EVENTS, RUN_EVENTS);
  const steps = fieldsOf(givenSteps, `${ROOT}.steps`, [], STATES);
  const targetsAt = (event: string): Named[] => {
    const place = `${ROOT}.runs.${event}`;
    const given = runs[event];
    if (!isObject(given) || !KINDS.some((kind) => kind in given)) return [targetAt(given, place)];
    return KINDS.map((kind) => targetAt(fieldsOf(given, place, KINDS)[kind], `${place}.${kind}`));
  };
  const before = ["released", "started"].flatMap(targetsAt);
  const blocked = targetAt(runs.blocked, `${ROOT}.runs.blocked`);
  const ends = ["documents_done", "pr_ready", "merged"].filter((event) => runs[event] !== undefined).map((event) => targetAt(runs[event], `${ROOT}.runs.${event}`));
  const ofRuns = [...before, blocked, ...ends];
  const ofSteps = Object.keys(steps).map((state) => targetAt(steps[state], `${ROOT}.steps.${state}`));

  const refuse = (a: Named, others: Named[]) => {
    const other = others.find((b) => b !== a && covers(a.target, b.target));
    if (other) fail(`a ticket at ${other.place} would also stand at ${a.place}; give them different labels or statuses`);
  };
  for (const target of before) refuse(target, [...ofRuns, ...ofSteps]);
  refuse(blocked, before);
  const refuseLabel = ({ place, target: { label } }: Named, others: Named[]) => {
    const other = label === undefined ? undefined : others.find(({ target }) => target.label !== undefined && same(target.label, label));
    if (other) fail(`the label ${label} stands at both ${other.place} and ${place}`);
  };
  // A change in one group removes the other labels of that group only.
  for (const step of ofSteps) refuseLabel(step, ofRuns);
  if (givenKnowledge === undefined) return;
  const place = `${ROOT}.knowledge`;
  fieldsOf(givenKnowledge, place, ["label"]);
  refuseLabel(targetAt(givenKnowledge, place), [...ofRuns, ...ofSteps]);
}

function checkPlaceholders(texts: string[], place: string, known: readonly string[]) {
  const names = texts.flatMap((text) => [...text.matchAll(PLACEHOLDER)].map(([, name]) => name));
  const unknown = names.find((name) => !known.includes(name));
  if (unknown !== undefined) fail(`${place} has the placeholder {${unknown}}, which ${COMMENT_TEXT.includes(unknown) ? `only the input of comment${unknown === "data" ? "" : " or create"} can have` : "nobody fills in"}`);
  return names;
}

function checkCall(name: CallName, given: unknown, values: string[]) {
  const place = `${ROOT}.calls.${name}`;
  const { run, input, read } = fieldsOf(given, place, ["run"], ["input", "read"]);
  if (!Array.isArray(run) || !run.length || !run.every((arg) => typeof arg === "string")) return fail(`${place}.run must be a program and its arguments, each one a text`);
  if (!/^[\w.-]+$/.test(run[0])) fail(`${place}.run must begin with the plain name of a program`);
  if (READING.includes(name)) {
    if (read === undefined) fail(`${place}.read is missing`);
    // jq would take it for an option.
    if (!nonEmpty(read) || read.startsWith("-")) fail(`${place}.read must be a jq filter that does not begin with -`);
  } else if (read !== undefined) fail(`${place}.read is only for calls that read`);

  const known = [...values, ...FILLED[name]];
  const inRun = checkPlaceholders(run, `${place}.run`, known.filter((key) => !COMMENT_TEXT.includes(key)));
  const used = checkPlaceholders(textsIn(input), `${place}.input`, known);
  if (name === "create") {
    for (const key of ["title", "label"]) if (![...inRun, ...used].includes(key)) fail(`${place} needs the placeholder {${key}}`);
  } else if (name !== "comment") return;
  else if (!used.includes("data")) fail(`${place}.input needs the placeholder {data}`);
  if (used.includes("markdown") === used.includes("plain")) fail(`${place}.input needs exactly one of the placeholders {markdown} and {plain}`);
}

/** Validate factory.tracker of config.json; return it unchanged. */
export function validateTracker(value: unknown): TrackerConfig {
  // First, so that no other message can show a login.
  refuseSecrets(value, ROOT);
  const tracker = fieldsOf(value, ROOT, ["values", "runs", "steps", "errors", "calls"], ["fields", "notes", "closes", "knowledge"]);
  const values = checkValues(tracker.values);
  checkTargets(tracker.runs, tracker.steps, tracker.knowledge);

  if (tracker.fields !== undefined) {
    if (!isObject(tracker.fields)) return fail(`${ROOT}.fields must be an object`);
    for (const [name, field] of Object.entries(tracker.fields)) {
      const place = `${ROOT}.fields.${name}`;
      for (const [key, text] of Object.entries(fieldsOf(field, place, ["id", "meaning"]))) if (!nonEmpty(text)) fail(`${place}.${key} must be a text`);
    }
  }
  for (const key of ["notes", "closes"]) if (tracker[key] !== undefined && !nonEmpty(tracker[key])) fail(`${ROOT}.${key} must be a text`);
  checkPlaceholders(textsIn(tracker.closes), `${ROOT}.closes`, [...values, "ref"]);

  for (const [key, pattern] of Object.entries(fieldsOf(tracker.errors, `${ROOT}.errors`, ["retry", "gone"]))) {
    if (!nonEmpty(pattern)) return fail(`${ROOT}.errors.${key} must be a pattern`);
    try {
      new RegExp(pattern);
    } catch {
      fail(`${ROOT}.errors.${key} is not a valid pattern: ${pattern}`);
    }
  }

  const names = Object.keys(FILLED) as CallName[];
  const calls = fieldsOf(tracker.calls, `${ROOT}.calls`, names.filter((name) => !(OPTIONAL_CALLS as readonly string[]).includes(name)), OPTIONAL_CALLS);
  for (const name of names) if (calls[name] !== undefined) checkCall(name, calls[name], values);
  return value as TrackerConfig;
}
