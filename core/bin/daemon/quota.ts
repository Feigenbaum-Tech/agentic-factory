// The pause after an empty quota. Every workspace uses the same login of Claude, so it holds for
// all of them. It lives only in this process: after a restart one run finds out again.

import type { QuotaNews } from "../factory/session.ts";

/** resetKnown: whether until is the reset Claude has named. run: the one that has begun to try; the others wait for Claude to answer. */
export type Quota = { is: "open" } | { is: "closed"; until: Date; resetKnown: boolean } | { is: "probe"; run: string | null };

export const OPEN: Quota = { is: "open" };

const UNKNOWN_RESET_MS = 30 * 60_000;

/** The pause once a session waits for quota or has ended without any. A reset that is over already names no time to wait for either. */
export const closedUntil = (resetsAt: Date | null, now: Date): Quota =>
  (resetsAt && resetsAt > now ? { is: "closed", until: resetsAt, resetKnown: true }
    : { is: "closed", until: new Date(now.getTime() + UNKNOWN_RESET_MS), resetKnown: false });

/** The quota after what a session has told. */
export const quotaAfter = (news: QuotaNews, now: Date): Quota => (news.waits ? closedUntil(news.resetsAt, now) : OPEN);

/** The quota as it stands now. Once the pause is over, only a reset Claude has named makes it open again. */
export function quotaAt(quota: Quota, now: Date): Quota {
  if (quota.is !== "closed" || quota.until > now) return quota;
  return quota.resetKnown ? OPEN : { is: "probe", run: null };
}

/** Whether a run may begin. atWork: the runs that have no end yet; one that ended without an answer of Claude lets the next one try. */
export const mayBegin = (quota: Quota, atWork: string[]) =>
  quota.is === "open" || (quota.is === "probe" && (quota.run === null || !atWork.includes(quota.run)));
