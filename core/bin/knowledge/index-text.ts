// The list of pages a session starts with: rules, then the pages by folder, short enough
// for Claude Code.
import type { Page } from "./pages.ts";

/** Claude Code shows only a preview of a hook output with more than 10,000 characters. */
export const MAX_CHARACTERS = 9_500;
const SHORT_DESCRIPTION = 80;

const HEAD = `Team knowledge. Read a page before you rely on its topic; code wins over a page.
Subagents do not see this list: name the pages they need in their task.
`;
const WRITE_RULE = `If a person makes a lasting decision about the domain, record it now with okf-generate,
then run \`knowledge.ts save\`. Personal preferences stay in your own memory.
`;

const shorten = (text: string) => (text.length > SHORT_DESCRIPTION ? `${text.slice(0, SHORT_DESCRIPTION - 1).trimEnd()}…` : text);

const line = ({ name, description, draft }: Page) => `- ${name}${draft ? " (draft)" : ""}${description && `: ${description}`}\n`;

/** The text for these pages, "" without one. unattended: a session without a person, which records no decision. When it gets too long, first the descriptions are cut, then the largest folders become one line each. */
export function indexText(pages: Page[], unattended: boolean): string {
  if (!pages.length) return "";
  const folders = Map.groupBy(pages, ({ folder }) => folder);
  const sections = (describe: (page: Page) => Page) =>
    new Map([...folders].map(([folder, own]): [string, string] => [folder, `\n${folder}/\n${own.map((page) => line(describe(page))).join("")}`]));
  const text = (parts: Map<string, string>) => HEAD + (unattended ? "" : WRITE_RULE) + [...parts.values()].join("");

  const full = text(sections((page) => page));
  if (full.length <= MAX_CHARACTERS) return full;
  const parts = sections((page) => ({ ...page, description: shorten(page.description) }));
  for (const [folder] of [...parts].sort(([, a], [, b]) => b.length - a.length)) {
    if (text(parts).length <= MAX_CHARACTERS) break;
    parts.set(folder, `\n${folder}/: ${folders.get(folder)?.length} pages, see index.md\n`);
  }
  return text(parts);
}
