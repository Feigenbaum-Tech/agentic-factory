// A comment of the factory: a text for people, and the same data in one line, which the config puts
// below it. The factory and the daily report read that line, so a field keeps its meaning while v is 1.

import { numbered } from "../task/plan-phases.ts";
import type { PullInfo } from "../task/pull-requests.ts";
import type { FactoryEvent } from "./tracker.ts";

/** Where the factory runs, for the command that continues a session; folder is only shown. */
export type Place = { host: string; folder: string };

/** GitHub takes 65536 characters; a reason or summary is in the comment twice, the second time encoded. */
const TEXT_LENGTH = 4_000;

/** A reason can hold the output of any program, a summary whatever Claude writes: no control characters, and not endless. */
function readable(given: string) {
  const text = given.replace(/\r\n/g, "\n").replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  return text.length > TEXT_LENGTH ? `${text.slice(0, TEXT_LENGTH)}\n… (cut off)` : text;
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

/** A summary stands outside a code block: an invisible space behind each @ and < keeps it from notifying somebody or hiding what follows. */
const harmless = (text: string) => text.replace(/[@<]/g, "$&\u200b");

/** Together not longer than one text; the rest stands in the file of the factory. */
function readableList(items: string[]) {
  const shown: string[] = [];
  let left = TEXT_LENGTH;
  for (const item of items.map(readable)) {
    left -= item.length;
    if (left < 0 && shown.length) break;
    shown.push(item);
  }
  const more = items.length - shown.length;
  return more ? [...shown, `… and ${more} more in .agentic-factory/knowledge-maintenance.json`] : shown;
}

/** How it goes on after a care of the knowledge that leaves something to a person. */
const AFTER_CARE = "When the next care finds nothing open, it says so here.";

/** The document as an item of a list. */
const documentItem = ({ name, url }: { name: string; url: string | null }, link: Style["link"]) => `- ${url ? link(name, url) : name}`;

const listed = (pulls: PullInfo[] = []) => pulls.map((pull) => `- ${pull.repository}: ${pull.url ?? pull.state}`).join("\n");

function textOf(event: FactoryEvent, { host, folder }: Place, { bold, code, link, block }: Style): string[] {
  switch (event.event) {
    case "started": {
      const what = "plan" in event ? `Plan: ${code(`tasks/${event.slug}/${event.plan}`)}` : `Step: ${event.step}`;
      return [bold("Factory: started"), `${what}, ${event.commit ? `commit ${event.commit}` : "with changes that are not committed yet"}`];
    }
    case "step":
      return [bold(`Factory: ${event.state} is done`), harmless(event.summary), documentItem(event.document, link), `Next: ${event.next}`];
    case "handed_over":
      return [
        bold("Factory: ready for review"), harmless(event.summary ?? ""), listed(event.pulls), (event.documents ?? []).map((item) => documentItem(item, link)).join("\n"),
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
      return [bold("Factory: finished"), "Every pull request is merged, and every phase is done.", listed(event.pulls)];
    case "maintained": {
      const { result, summary, open } = event;
      if (result === "failed") {
        return [bold("Knowledge: the care has failed"), block(summary), `No page has changed. The log is on ${host}. The factory tries again in a week, and ${code("agentic-factory maintain")} does it now.`, AFTER_CARE];
      }
      return [
        bold(open.length ? "Knowledge: questions for a person" : "Knowledge: nothing is open any more"), harmless(summary),
        open.map((item) => `- ${harmless(item).replace(/\n/g, "\n  ")}`).join("\n"),
        open.length ? `Answer them in a session with Claude, which records what you decide. ${AFTER_CARE}` : "",
      ];
    }
    case "trial":
      return [bold("Factory: trial of the config"), "Nothing starts. This text has to arrive unchanged:", block(event.probe)];
  }
}

function readableEvent(event: FactoryEvent): FactoryEvent {
  if (event.event === "blocked") return { ...event, reason: readable(event.reason) };
  if (event.event === "maintained") return { ...event, summary: readable(event.summary), open: readableList(event.open) };
  if (event.event === "step") return { ...event, summary: readable(event.summary) };
  return event.event === "handed_over" && event.summary ? { ...event, summary: readable(event.summary) } : event;
}

/** The text in both styles, of which the config takes one, and the data, always one line. */
export function commentOf(given: FactoryEvent, place: Place): { markdown: string; plain: string; data: string } {
  const event = readableEvent(given);
  const { event: name, slug, ...more } = event;
  // Encoded, no text can end the HTML comment.
  const data = JSON.stringify({ v: 1, event: name, slug, ...more }).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
  const text = (style: Style) => textOf(event, place, style).filter(Boolean).join("\n\n");
  return { markdown: text(MARKDOWN), plain: text(PLAIN), data };
}
