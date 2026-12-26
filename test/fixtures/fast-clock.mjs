// The 30 seconds between two questions to GitHub take a moment here, but count as 30 seconds.
// Everything else keeps its time. Two ways in: fastClock() for a run in this process, and
// `bun --preload fast-clock.mjs` for the installed command, where only the waiting is short.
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

if (process.execArgv.some((arg) => arg.includes("fast-clock"))) {
  const { setTimeout: real } = globalThis;
  globalThis.setTimeout = (fn, ms, ...args) => real(fn, ms === POLL_MS ? SHORT_MS : ms, ...args);
}
