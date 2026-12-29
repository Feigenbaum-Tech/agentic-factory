// Tries a config on a ticket before the factory works with it: every call that writes, then every
// change of a run, and each one is read back. A person starts it, for a ticket of their choice.

import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { TOOLKIT_ROOT } from "../../../lib/profiles.ts";
import { ScriptError } from "../shared/errors.ts";
import { TrackerError, nameOf } from "../tracker/tracker.ts";
import type { Finding, Ticket, Tracker } from "../tracker/tracker.ts";
import { KINDS, same, targetFor } from "../workspace/ticket-targets.ts";
import type { Kind, RunEvent, Runs, Shown } from "../workspace/ticket-targets.ts";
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

type Stop = { event: RunEvent; kind: Kind };

/** Every change a run or a person makes. Only a ticket that goes these ways shows whether the workflow allows them. */
export function trialRoute(runs: Runs): Stop[] {
  const twoTargets = "documents" in runs.released || "documents" in runs.started;
  return KINDS.flatMap((kind, index) => {
    const begin: RunEvent[] = ["released", "started"];
    // Refused before it begins and released again, the same during the run; then the quota is used up and the ticket goes back.
    const back: RunEvent[] = index === 0 || twoTargets ? ["released", "blocked", ...begin, "blocked", ...begin] : [];
    const end: RunEvent[] = kind === "documents" ? ["documents_done"] : ["pr_ready", "merged"];
    return [...back, ...begin, ...end].filter((event) => runs[event]).map((event) => ({ event, kind }));
  });
}

const placeText = ({ status, labels }: Shown) => [status, ...labels].join(" + ");

/** Where the ticket is, with no other label of the config: remove_label can end with 0 and change nothing. */
async function withOnly(tracker: Tracker, ticket: Ticket, wanted?: string): Promise<Shown> {
  const place = await tracker.shown(ticket);
  const { labels } = place;
  if (labels.length !== (wanted ? 1 : 0) || (wanted && !same(labels[0], wanted))) {
    throw new TrackerError(`${nameOf(ticket)} has ${labels.length ? `the label ${labels.join(", ")}` : "no label of the config"}${wanted ? ` instead of ${wanted}` : ""}`);
  }
  return place;
}

/** One finding for each change, up to the first that fails. from: where the ticket is. */
async function goRoute(tracker: Tracker, runs: Runs, ticket: Ticket, from: Shown): Promise<Finding[]> {
  const findings: Finding[] = [];
  const route = trialRoute(runs);
  for (const { event, kind } of route) {
    const { status = from.status, label } = targetFor(runs[event]!, kind);
    const what = `${placeText(from)} → ${placeText({ status, labels: label === undefined ? [] : [label] })}`;
    try {
      await tracker.setRun(ticket, event, kind);
      from = await withOnly(tracker, ticket, label);
      findings.push({ ok: true, what });
    } catch (error) {
      if (!(error instanceof ScriptError)) throw error;
      // The label can have changed although the status has not.
      const place = await tracker.shown(ticket).then(placeText, () => "a place that cannot be read now");
      return [...findings, { ok: false, what: `${what}: ${error.message}`, fix: `the ticket stays at ${place}; move it to a place that runs does not name before the factory starts again, also when you try another ticket next; changes not tried after this one: ${route.length - findings.length - 1}` }];
    }
  }
  return findings;
}

/** The ticket keeps its assignment and the comment, and ends where runs puts it last. Throws ScriptError, with nothing changed, when this ticket cannot be used. */
export async function tryTicket(tracker: Tracker, { values: { account }, runs, steps }: TrackerConfig, ref: string): Promise<Finding[]> {
  await tracker.ready();
  const ticket = await tracker.get(ref);
  const name = nameOf(ticket);
  if (!ticket.open) throw new DaemonError(`${name} is closed; name an open ticket for the trial`);
  // Also one of a person would lose its step, and a service that runs could take one that is released.
  const place = await tracker.shown(ticket);
  const present = place.labels;
  if (present.length || ticket.at) throw new DaemonError(`${name} already has ${present.length ? `the label ${present.join(", ")}` : `the status for ${ticket.at}`} of the config; name one that nobody works on`);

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
        await withOnly(tracker, ticket, label);
      }));
    }
    // Also after a failure: the label can be there although its call has failed.
    findings.push(await point("without a label of a step again", async () => {
      await tracker.clearSteps(ticket);
      await withOnly(tracker, ticket);
    }, `remove the labels of the config from ${name} by hand`));
  } else findings.push({ ok: true, what: "the label of a step is not tried: no step of the config has one" });

  // New each time, so that the comment of an earlier trial does not count.
  const probe = `${PROBE} ${randomUUID()}`;
  findings.push(await point("commented, and the data came back unchanged", async () => {
    await tracker.report(ticket, { event: "trial", slug: null, probe });
    if (await tracker.lastProbe(ticket) !== probe) throw new TrackerError(`the call comments does not find the comment of ${account} with its data`);
  }));
  // The same ticket can then be used for the next trial.
  if (findings.some(({ ok }) => !ok)) return [...findings, { ok: true, what: "the changes of a run are not tried before the points above are in order" }];
  return [...findings, ...await goRoute(tracker, runs, ticket, place)];
}
