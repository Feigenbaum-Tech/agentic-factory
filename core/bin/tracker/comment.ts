// A comment of the factory: a text for people, and below it the same data in a line that GitHub
// does not show. The daily report reads that line, so a field keeps its meaning while v is 1.

import { numbered } from "../task/plan-phases.ts";
import { parsed } from "../factory/pull-request.ts";
import { isObject } from "../shared/files.ts";
import type { PullInfo } from "../task/pull-requests.ts";
import type { FactoryEvent } from "./tracker.ts";

/** Where the factory runs, for the command that continues a session; folder is only shown. */
export type Place = { host: string; folder: string };

/** GitHub takes 65536 characters; the reason is in the comment twice, the second time encoded. */
const REASON_LENGTH = 4_000;

/** The reason can hold the output of any program: no control characters, and not endless. */
function readable(reason: string) {
  const text = reason.replace(/\r\n/g, "\n").replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  return text.length > REASON_LENGTH ? `${text.slice(0, REASON_LENGTH)}\n… (cut off)` : text;
}

/** In a code block nobody is notified by an @name; the fence is longer than any in the text. */
function codeBlock(text: string) {
  const fence = "`".repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((ticks) => ticks.length + 1)));
  return `${fence}text\n${text}\n${fence}`;
}

const listed = (pulls: PullInfo[] = []) => pulls.map((pull) => `- ${pull.repository}: ${pull.url ?? pull.state}`).join("\n");

function textOf(event: FactoryEvent, { host, folder }: Place): string[] {
  switch (event.event) {
    case "started": {
      const what = "plan" in event ? `Plan: \`tasks/${event.slug}/${event.plan}\`` : `Step: ${event.step}`;
      return ["**Factory: started**", `${what}, ${event.commit ? `commit ${event.commit}` : "with changes that are not committed yet"}`];
    }
    case "handed_over":
      return [
        "**Factory: ready for review**", listed(event.pulls), (event.documents ?? []).map(({ name, url }) => (url ? `- [${name}](${url})` : `- ${name}`)).join("\n"),
        event.next ? `Next: ${event.next}` : "", event.open_phases.length ? `Open for you: ${numbered(event.open_phases)}` : "",
      ];
    case "blocked":
      return [
        "**Factory: blocked**", codeBlock(event.reason), listed(event.pulls),
        event.session ? `Continue asking: \`claude --resume ${event.session}\` on ${host} in \`${folder}\`` : "",
      ];
    case "quota":
      return ["**Factory: quota used up**", `Resets at: ${event.resets_at ?? "unknown"}`];
    case "closed":
      return ["**Factory: closed**", "Every pull request is merged, and every phase is done.", listed(event.pulls)];
  }
}

/** The run a comment says was started, else null. Only the last line counts: a reason above it can hold any text. */
export function startedRun(body: string): string | null {
  const [, data] = /^<!-- agentic-factory (.*) -->$/.exec(body.trimEnd().split("\n").at(-1)!) ?? [];
  const event = data === undefined ? null : parsed(data);
  return isObject(event) && event.event === "started" && typeof event.run === "string" ? event.run : null;
}

export function commentOf(given: FactoryEvent, place: Place): string {
  const event = given.event === "blocked" ? { ...given, reason: readable(given.reason) } : given;
  const { event: name, slug, ...more } = event;
  // Encoded, no text can end the HTML comment.
  const data = JSON.stringify({ v: 1, event: name, slug, ...more }).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
  return [...textOf(event, place).filter(Boolean), `<!-- agentic-factory ${data} -->`].join("\n\n");
}
