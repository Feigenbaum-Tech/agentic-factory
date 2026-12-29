// The ports of the runs. Each gets a slot of its own, and with it ten ports; command.ts knows which.

import { createServer } from "node:net";

import { LAST_SLOT, portsOf } from "../factory/command.ts";

/** The lowest slot from 1 that no run has and where nothing listens; null without one. */
export async function freeSlot(taken: number[], listens: (port: number) => Promise<boolean>): Promise<number | null> {
  for (let slot = 1; slot <= LAST_SLOT; slot += 1) {
    if (taken.includes(slot)) continue;
    const { first, last } = portsOf(slot);
    const used = await Promise.all(Array.from({ length: last - first + 1 }, (_, index) => listens(first + index)));
    if (!used.includes(true)) return slot;
  }
  return null;
}

/** Whether a program uses the port, on any address of this computer. */
export const portListens = (port: number) => new Promise<boolean>((done) => {
  const server = createServer();
  server.once("error", () => done(true));
  server.listen({ port, exclusive: true }, () => server.close(() => done(false)));
});
