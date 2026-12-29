// A comment of the factory: a text for people, and the same data in one line, which the config puts
// below it. The factory and the daily report read that line, so a field keeps its meaning while v is 1.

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

/** How a comment looks: textOf writes every event once, with one of these. */
type Style = { bold(text: string): string; code(text: string): string; link(name: string, url: string): string; block(text: string): string };
const MARKDOWN: Style = { bold: (text) => `**${text}**`, code: (text) => `\`${text}\``, link: (name, url) => `[${name}](${url})`, block: codeBlock };
/** For a tool that would show the characters of Markdown. */
const PLAIN: Style = { bold: (text) => text, code: (text) => text, link: (name, url) => `${name}: ${url}`, block: (text) => text };

const listed = (pulls: PullInfo[] = []) => pulls.map((pull) => `- ${pull.repository}: ${pull.url ?? pull.state}`).join("\n");

function textOf(event: FactoryEvent, { host, folder }: Place, { bold, code, link, block }: Style): string[] {
  switch (event.event) {
    case "started": {
      const what = "plan" in event ? `Plan: ${code(`tasks/${event.slug}/${event.plan}`)}` : `Step: ${event.step}`;
      return [bold("Factory: started"), `${what}, ${event.commit ? `commit ${event.commit}` : "with changes that are not committed yet"}`];
    }
    case "handed_over":
      return [
        bold("Factory: ready for review"), listed(event.pulls), (event.documents ?? []).map(({ name, url }) => (url ? `- ${link(name, url)}` : `- ${name}`)).join("\n"),
        event.next ? `Next: ${event.next}` : "", event.open_phases.length ? `Open for you: ${numbered(event.open_phases)}` : "",
      ];
    case "blocked":
      return [
        bold("Factory: blocked"), block(event.reason), listed(event.pulls),
        event.session ? `Continue asking: ${code(`claude --resume ${event.session}`)} on ${host} in ${code(folder)}` : "",
      ];
    case "quota":
      return [bold("Factory: quota used up"), `Resets at: ${event.resets_at ?? "unknown"}`];
    case "closed":
      return [bold("Factory: closed"), "Every pull request is merged, and every phase is done.", listed(event.pulls)];
  }
}

/** The run a comment says was started, else null. Only the last line counts: a reason above it can hold any text. */
export function startedRun(body: string): string | null {
  const [, data] = /^<!-- agentic-factory (.*) -->$/.exec(body.trimEnd().split("\n").at(-1)!) ?? [];
  const event = data === undefined ? null : parsed(data);
  return isObject(event) && event.event === "started" && typeof event.run === "string" ? event.run : null;
}

/** The text in both styles, of which the config takes one, and the data, always one line. */
export function commentOf(given: FactoryEvent, place: Place): { markdown: string; plain: string; data: string } {
  const event = given.event === "blocked" ? { ...given, reason: readable(given.reason) } : given;
  const { event: name, slug, ...more } = event;
  // Encoded, no text can end the HTML comment.
  const data = JSON.stringify({ v: 1, event: name, slug, ...more }).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
  const text = (style: Style) => textOf(event, place, style).filter(Boolean).join("\n\n");
  return { markdown: text(MARKDOWN), plain: text(PLAIN), data };
}
