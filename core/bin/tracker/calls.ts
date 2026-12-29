// Runs the calls of the ticket tool in config.json: fills in the values, passes texts through
// stdin, reads the answer with jq, and tells a failure that passes from a final one.

import { messageOf } from "../factory/git-queue.ts";
import { parsed } from "../factory/pull-request.ts";
import { errorMessage } from "../shared/errors.ts";
import { isObject } from "../shared/files.ts";
import { runProgram } from "../shared/program.ts";
import type { ProgramResult } from "../shared/program.ts";
import { PLACEHOLDER } from "../workspace/tracker-config.ts";
import type { CallName, TrackerConfig } from "../workspace/tracker-config.ts";
import { TicketGoneError, TrackerError, nameOf } from "./tracker.ts";

const TIMEOUT_MS = 60_000;
/** The only value of the ticket tool in arguments: it must not look like an option or a path. */
const REF = /^\w[\w.-]*$/;

type Given = Partial<Record<"ref" | "label" | "status" | "person" | "markdown" | "plain" | "data", string>>;

/** One pass: a value that holds a placeholder itself stays text. */
const fill = (text: string, values: Record<string, string>) =>
  text.replace(PLACEHOLDER, (all, name: string, uri?: string) =>
    (Object.hasOwn(values, name) ? (uri ? encodeURIComponent(values[name]) : values[name]) : all));

/** The same in every text of a JSON value; the names of fields stay. */
function fillAll(value: unknown, values: Record<string, string>): unknown {
  if (typeof value === "string") return fill(value, values);
  if (Array.isArray(value)) return value.map((item) => fillAll(item, values));
  return isObject(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fillAll(item, values)])) : value;
}

/** cwd: where the programs run; token: of a GitHub account, asked for every call of gh, null when there is none. */
export function caller({ values, calls, errors }: Pick<TrackerConfig, "values" | "calls" | "errors">,
  { cwd, token }: { cwd: string; token: (account: string) => Promise<string | null> }) {
  const [retry, gone] = [errors.retry, errors.gone].map((pattern) => new RegExp(pattern, "is"));

  /** gh can hold several logins and has to use the one of the config; every other program brings its own. */
  async function envFor(program: string): Promise<NodeJS.ProcessEnv> {
    if (program !== "gh") return process.env;
    const value = await token(values.account);
    if (!value) throw new TrackerError(`no GitHub token for the account ${values.account}; log in with: gh auth login`);
    return { ...process.env, GH_PROMPT_DISABLED: "1", GH_TOKEN: value };
  }

  function failure(what: string, done: ProgramResult) {
    const message = `${what}: ${messageOf(done)}`;
    const said = `${done.stderr}\n${done.stdout}`;
    // Without a status it was ended, by the time limit or from outside.
    if (done.status === null || retry.test(said)) return new TrackerError(message, { passing: true });
    return gone.test(said) ? new TicketGoneError(message) : new TrackerError(message);
  }

  async function start(what: string, program: string, args: string[], env: NodeJS.ProcessEnv, input?: string) {
    try {
      return await runProgram(program, args, { cwd, env, input, timeout: TIMEOUT_MS });
    } catch (error) {
      throw new TrackerError(`${what}: ${errorMessage(error)}`);
    }
  }

  async function run(name: CallName, given: Given) {
    const call = calls[name];
    if (!call) throw new TrackerError(`the config has no call ${name}`);
    if (given.ref !== undefined && !REF.test(given.ref)) throw new TrackerError(`${name}: ${JSON.stringify(given.ref)} cannot name a ticket`);
    const { run: [program, ...args], input, read } = call;
    const all = { ...values, ...given } as Record<string, string>;
    const sent = input === undefined || typeof input === "string" ? input && fill(input, all) : JSON.stringify(fillAll(input, all));
    const what = [name, given.ref && nameOf({ ref: given.ref }), given.label ?? given.status ?? given.person].filter(Boolean).join(" ");
    const done = await start(what, program, args.map((arg) => fill(arg, all)), await envFor(program), sent);
    if (done.status !== 0) throw failure(what, done);
    return { what, read, done };
  }

  return {
    /** What the filter of a reading call makes of the answer. */
    async ask(name: CallName, given: Given = {}): Promise<unknown> {
      const { what, read, done } = await run(name, given);
      // Some programs answer with plain text: the filter gets it as a JSON string.
      const answer = parsed(done.stdout) === null ? JSON.stringify(done.stdout) : done.stdout;
      const filtered = await start(what, "jq", ["-c", "--argjson", "values", JSON.stringify(values), read!], process.env, answer);
      // The patterns are for the ticket tool; what jq says can hold any text of a ticket.
      if (filtered.status !== 0) throw new TrackerError(`${what}: the filter in read failed: ${messageOf(filtered)}`, { passing: filtered.status === null });
      return parsed(filtered.stdout);
    },
    /** Make a change. Returns what the program has said: some say no and still end with 0. */
    async change(name: CallName, given: Given): Promise<string> {
      const { done } = await run(name, given);
      return done.stdout || done.stderr ? messageOf(done) : "";
    },
  };
}
