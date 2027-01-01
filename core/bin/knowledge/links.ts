// The links of a page to other files of the repository. What counts is Git, not the disk: a
// target that nobody commits is dead for everybody else.
import { posix } from "node:path";

const FENCE = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)?(`{3,}(?!.*`)|~{3,})/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
const CODE_SPAN = /(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\1(?!`)/g;
const COMMENT = /<!--[\s\S]*?-->/g;
/** The end of a link or an image: ](target "title"), so that an image within a link counts too. */
const INLINE = /\]\([ \t]*(?:<([^<>\n]*)>|((?:\\.|\((?:\\.|[^\s()\\])*\)|[^\s()\\])+))(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)/g;
/** [name]: target "title", but not a footnote. */
const DEFINITION = /^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*(?:<([^<>\n]*)>|(\S+))[ \t]*(?:"[^"]*"|'[^']*'|\([^()]*\))?[ \t]*$/gm;
/** A URL, or a place on this page. */
const NO_FILE = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\?|$)/i;

/** The text without its code blocks; the lines keep their numbers. */
function withoutBlocks(text: string) {
  let fence = "";
  let inList = false;
  let codeBefore = true; // an indented block starts after an empty line, and goes on after code
  return text.split(/\r?\n/).map((line) => {
    if (fence) {
      const end = line.replace(/^[\s>]*/, "").trimEnd();
      if (end.length >= fence.length && end === fence[0].repeat(end.length)) fence = "";
      return "";
    }
    fence = FENCE.exec(line)?.[1] ?? "";
    if (fence) return "";
    const indented = /^(?: {4}|\t)/.test(line);
    if (indented && !inList && codeBefore) return "";
    const empty = !line.trim();
    if (LIST_ITEM.test(line)) inList = true;
    else if (!empty && !/^\s/.test(line)) inList = false;
    codeBefore = empty;
    return line;
  }).join("\n");
}

const blank = (text: string) => text.replace(/[^\n]/g, " ");

function decoded(target: string) {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}

/** Every link to a file, with its line and the path from the root of the repository; / is that root. */
function linksOf(file: string, text: string) {
  const prose = withoutBlocks(text).replace(COMMENT, blank).replace(CODE_SPAN, blank);
  return [INLINE, DEFINITION].flatMap((kind) => [...prose.matchAll(kind)]).map((match) => ({ index: match.index, target: match[1] ?? match[2] }))
    .filter(({ target }) => !NO_FILE.test(target)).sort((a, b) => a.index - b.index).map(({ index, target }) => {
      const path = decoded(target.replace(/[#?].*$/, "").replace(/\\([!-/:-@[-`{-~])/g, "$1"));
      const from = path.startsWith("/") ? path.slice(1) : posix.join(posix.dirname(file), path);
      return { line: prose.slice(0, index).split("\n").length, target, path: posix.normalize(from || ".").replace(/\/$/, "") };
    });
}

/** The dead links of this file; tree: every file of the repository after the commit. */
export function deadLinks(file: string, text: string, tree: Set<string>): { line: number; target: string }[] {
  const exists = (path: string) => path === "." || tree.has(path) || [...tree].some((known) => known.startsWith(`${path}/`));
  return linksOf(file, text).filter(({ path }) => !exists(path)).map(({ line, target }) => ({ line, target }));
}
