// The 30 seconds between two questions to GitHub take a moment here, but count as 30 seconds.
// Everything else keeps its time. Two ways in: fastClock() for a run in this process, and
// `bun --preload fast-clock.mjs` for the installed command, where only the waiting is short. With
// FAST_ROUNDS_MS a round of the factory follows after so many milliseconds instead of a minute.
import { dirname, join } from "node:path";

import { ROUND_MS } from "../../core/bin/daemon/loop.ts";
import { POLL_MS } from "../../core/bin/factory/checks.ts";
import { systemClock } from "../../core/bin/factory/time-limit.ts";

const SHORT_MS = 5;

/** progressMs: the plan is read this often instead of every 15 seconds. */
export function fastClock({ progressMs = 15_000 } = {}) {
  let skipped = 0;
  return {
    now: () => systemClock.now() + skipped,
    after(ms, fn) {
      if (ms !== POLL_MS) return systemClock.after(ms === 15_000 ? progressMs : ms, fn);
      return systemClock.after(SHORT_MS, () => {
        skipped += POLL_MS;
        fn();
      });
    },
  };
}

// Only the clock of the started command, never the global setTimeout: Bun schedules the timeout of
// a child process with it, and one of 30 seconds would end that child at once.
if (process.execArgv.some((arg) => arg.includes("fast-clock"))) {
  const { systemClock: clock } = await import(join(dirname(process.argv[1]), "factory", "time-limit.ts"));
  const { after } = clock;
  const short = new Map([[POLL_MS, SHORT_MS], [ROUND_MS, Number(process.env.FAST_ROUNDS_MS ?? ROUND_MS)]]);
  clock.after = (ms, fn) => after(short.get(ms) ?? ms, fn);
}
