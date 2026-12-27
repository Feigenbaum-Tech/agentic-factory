// The pause after an empty quota. Every workspace uses the same login of Claude, so it holds for
// all of them. It lives only in this process: after a restart one run finds out again.

export type Quota = { is: "open" } | { is: "closed"; until: Date };

export const OPEN: Quota = { is: "open" };

const UNKNOWN_RESET_MS = 30 * 60_000;

/** The pause after a run without quota. A reset that is over already names no time to wait for either. */
export const closedUntil = (resetsAt: Date | null, now: Date): Quota =>
  ({ is: "closed", until: resetsAt && resetsAt > now ? resetsAt : new Date(now.getTime() + UNKNOWN_RESET_MS) });

/** The quota as it stands now: open again once the pause is over. */
export const quotaAt = (quota: Quota, now: Date): Quota => (quota.is === "closed" && quota.until > now ? quota : OPEN);
