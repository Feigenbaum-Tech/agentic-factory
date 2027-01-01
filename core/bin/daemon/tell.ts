// What a round has left to say: the whole state for `status`, and for the terminal only what is new.

import { portsText } from "../factory/command.ts";
import { nameOf } from "../tracker/tracker.ts";
import type { LoopDeps, Place } from "./loop.ts";
import type { Quota } from "./quota.ts";
import type { Run } from "./run-list.ts";
import type { FactoryState } from "./state-file.ts";

type Told = Pick<FactoryState, "updated" | "waiting" | "last_error" | "knowledge"> & {
  places: Place[]; runs: Run[]; quota: Quota;
  /** The version that follows once what is at work has ended, else null. */
  update: string | null;
  /** What keeps merged tickets open. */
  unclosed: string[];
};

export function createTeller({ out, save }: Pick<LoopDeps, "out" | "save">) {
  /** What was printed about workspaces and tickets, so that it is not said again every minute. */
  let told = new Set<string>();

  return ({ places, runs, quota, update, unclosed, waiting, ...state }: Told) => {
    const problems = places.map(({ folder, checked }) => ({ folder, findings: checked?.findings.filter((item) => !item.ok || item.fix) ?? [] }));
    const pausedUntil = quota.is === "closed" ? quota.until.toISOString() : null;
    const lines = new Set([
      ...(pausedUntil ? [`the quota is used up; nothing starts before ${pausedUntil}`] : []),
      ...(update ? [`no other task starts; the update to ${update} follows`] : []),
      ...problems.flatMap(({ folder, findings }) => findings.map(({ ok, what, fix }) => `${folder}: ${ok ? "" : "nothing starts: "}${what}${fix ? `; ${fix}` : ""}`)),
      ...waiting.map(({ ticket, reason }) => `${ticket} is not started: it ${reason}`),
      ...unclosed,
    ]);
    for (const line of lines) if (!told.has(line)) out(`factory: ${line}\n`);
    told = lines;
    save({
      ...state, workspaces: problems, waiting, quota_until: pausedUntil,
      runs: runs.map(({ folder, ticket, slug, since, slot, end }) => ({ folder, ticket: nameOf(ticket), url: ticket.url, slug, since, ports: end ? null : portsText(slot), ended: end !== null })),
    });
  };
}
