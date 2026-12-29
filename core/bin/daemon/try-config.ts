// Tries a config on a ticket before the factory works with it: every call that writes, but the
// one for the status, and each change is read back. A person starts it, for a ticket of their choice.

import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { TOOLKIT_ROOT } from "../../../lib/profiles.ts";
import { ScriptError } from "../shared/errors.ts";
import { TrackerError, nameOf } from "../tracker/tracker.ts";
import type { Finding, Tracker } from "../tracker/tracker.ts";
import { same } from "../workspace/ticket-targets.ts";
import type { TrackerConfig } from "../workspace/tracker-config.ts";
import { DaemonError } from "./errors.ts";

const EXAMPLES = join(TOOLKIT_ROOT, "examples");
/** What a shell, a template or HTML would change. */
export const PROBE = "$(id) `id` \"quoted\" 'single' @file {data} <!-- x --> äöü";

/** The text of examples/config.<name>.json. */
export function exampleConfig(name: string): string {
  const names = readdirSync(EXAMPLES).flatMap((file) => /^config\.(.+)\.json$/.exec(file)?.[1] ?? []).sort();
  if (!names.includes(name)) throw new DaemonError(`no example ${name}; there are: ${names.join(", ")}`);
  return readFileSync(join(EXAMPLES, `config.${name}.json`), "utf8");
}

/** done: what is true once the work has ended without an error. */
async function point(done: string, work: () => Promise<void>, fix?: string): Promise<Finding> {
  try {
    await work();
    return { ok: true, what: done };
  } catch (error) {
    if (!(error instanceof ScriptError)) throw error;
    return { ok: false, what: `not ${done}: ${error.message}`, ...(fix && { fix }) };
  }
}

/** The ticket keeps its assignment and the comment. Throws ScriptError, with nothing changed, when this ticket cannot be used. */
export async function tryTicket(tracker: Tracker, { values: { account }, steps }: TrackerConfig, ref: string): Promise<Finding[]> {
  await tracker.ready();
  const ticket = await tracker.get(ref);
  const name = nameOf(ticket);
  if (!ticket.open) throw new DaemonError(`${name} is closed; name an open ticket for the trial`);
  // Also one of a person would lose its step, and a service that runs could take one that is released.
  const present = await tracker.labelsAt(ticket);
  if (present.length || ticket.at) throw new DaemonError(`${name} already has ${present.length ? `the label ${present.join(", ")}` : `the status for ${ticket.at}`} of the config; name one that nobody works on`);

  /** remove_label can end with 0 and change nothing. */
  const onlyLabel = async (wanted?: string) => {
    const found = await tracker.labelsAt(ticket);
    if (found.length !== (wanted ? 1 : 0) || (wanted && !same(found[0], wanted))) {
      throw new TrackerError(`${name} has ${found.length ? `the label ${found.join(", ")}` : "no label of the config"}${wanted ? ` instead of ${wanted}` : ""}`);
    }
  };

  const findings: Finding[] = [];
  const before = ticket.assignees.some((person) => same(person, account));
  const assigned = await point(`assigned to ${account}`, () => tracker.assign(ticket));
  findings.push(assigned.ok && before ? { ...assigned, what: `${assigned.what}, as before the trial`, fix: "name a ticket that is not assigned to see whether the call assign works" } : assigned);

  const states = (Object.keys(steps) as (keyof typeof steps)[]).filter((state) => steps[state]?.label !== undefined);
  const first = states[0];
  if (first) {
    const second = states.find((state) => !same(steps[state]!.label!, steps[first]!.label!));
    for (const state of [first, ...(second ? [second] : [])]) {
      const label = steps[state]!.label!;
      findings.push(await point(`at the step ${state} with only the label ${label}`, async () => {
        await tracker.setStep(ticket, state);
        await onlyLabel(label);
      }));
    }
    // Also after a failure: the label can be there although its call has failed.
    findings.push(await point("without a label of a step again", async () => {
      await tracker.clearSteps(ticket);
      await onlyLabel();
    }, `remove the labels of the config from ${name} by hand`));
  } else findings.push({ ok: true, what: "add_label and remove_label are not tried: no step of the config has a label" });

  // New each time, so that the comment of an earlier trial does not count.
  const probe = `${PROBE} ${randomUUID()}`;
  findings.push(await point("commented, and the data came back unchanged", async () => {
    await tracker.report(ticket, { event: "trial", slug: null, probe });
    if (await tracker.lastProbe(ticket) !== probe) throw new TrackerError(`the call comments does not find the comment of ${account} with its data`);
  }));
  return findings;
}
