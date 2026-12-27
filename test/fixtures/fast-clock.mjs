// The 30 seconds between two questions to GitHub take a moment here, but count as 30 seconds.
// Everything else keeps its time. Two ways in: fastClock() for a run in this process, and
// `bun --preload fast-clock.mjs` for the installed command, where only the waiting is short.
import { dirname, join } from "node:path";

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
  clock.after = (ms, fn) => after(ms === POLL_MS ? SHORT_MS : ms, fn);
}
