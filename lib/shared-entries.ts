// Entries of the factory in two files that belong to the team: its hooks in
// .claude/settings.json and a merge rule in .gitattributes. Each has an ID. managed.json keeps
// the IDs that setup has brought once, so an entry the team removes does not come back.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { errorMessage } from "../core/bin/shared/errors.ts";
import { entryExists, isObject } from "../core/bin/shared/files.ts";
import { STATE_DIR } from "./state/paths.ts";
import { parseJsonStrict } from "./state/strict-json.ts";

export const CLAUDE_SETTINGS_PATH = ".claude/settings.json";
export const GIT_ATTRIBUTES_PATH = ".gitattributes";

type Hook = { id: string; event: string; matcher?: string; script: string; argument: string };

const HOOKS: readonly Hook[] = [
  { id: "hook:knowledge-index", event: "SessionStart", matcher: "startup|clear|compact", script: "knowledge.ts", argument: "index" },
  { id: "hook:task-prompt", event: "UserPromptSubmit", script: "task.ts", argument: "hook" },
  { id: "hook:task-skill", event: "PreToolUse", matcher: "Skill", script: "task.ts", argument: "hook" },
];

const LOG_UNION = { id: "gitattributes:log-union", line: "log.md merge=union" };

/** Where the value of this key begins, in the object that opens at `open` in valid JSON. */
function valueStart(text: string, open: number, key: string): number {
  const token = /"(?:[^"\\]|\\.)*"|[{}[\]]/g;
  token.lastIndex = open + 1;
  let depth = 0;
  for (let match = token.exec(text); match; match = token.exec(text)) {
    const [found] = match;
    if (found === "{" || found === "[") depth += 1;
    else if (found === "}" || found === "]") depth -= 1;
    else if (depth === 0 && JSON.parse(found) === key) {
      const colon = /^\s*:\s*/.exec(text.slice(token.lastIndex));
      if (colon) return token.lastIndex + colon[0].length;
    }
  }
  throw new Error(`no key ${key}`);
}

/**
 * Insert an item as the first one of the object or array at `path`. In front, the lines that are
 * there keep every character, also their commas. `key` is null in an array.
 */
function insertFirst(text: string, path: string[], key: string | null, value: unknown): string {
  const open = path.reduce((at, name) => valueStart(text, at, name), text.indexOf("{"));
  const [head, rest] = [text.slice(0, open + 1), text.slice(open + 1)];
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const unit = /^[ \t]+(?=")/m.exec(text)?.[0] ?? "  ";
  const [space] = /^\s*/.exec(rest) ?? [""];
  const empty = /^[}\]]/.test(rest.slice(space.length));
  const ownLine = space.includes("\n");
  const indent = !empty && ownLine ? space.slice(space.lastIndexOf("\n") + 1) : unit.repeat(path.length + 1);
  const item = `${key === null ? "" : `${JSON.stringify(key)}: `}${JSON.stringify(value, null, unit)}`.split("\n").join(eol + indent);
  const start = `${head}${eol}${indent}${item}`;
  if (empty) return `${start}${eol}${unit.repeat(path.length)}${rest.slice(space.length)}`;
  return ownLine ? `${start},${rest}` : `${start},${eol}${indent}${rest.slice(space.length)}`;
}

/** Whether a group of the event already runs the command, however its path is written and quoted. */
const runs = (groups: unknown[], { script, argument }: Hook) =>
  groups.some((group) => isObject(group) && Array.isArray(group.hooks) && group.hooks.some((hook: unknown) =>
    isObject(hook) && typeof hook.command === "string" && hook.command.replace(/["']/g, "").includes(`${script} ${argument}`)));

/** The settings with this hook. Throws when the text is no settings file. */
function withHook(text: string, hook: Hook): string {
  const settings = parseJsonStrict(text);
  if (!isObject(settings)) throw new Error("it is no JSON object");
  const { hooks = {} } = settings;
  if (!isObject(hooks)) throw new Error("hooks is no object");
  const { event, matcher, script, argument } = hook;
  const groups = hooks[event] ?? [];
  if (!Array.isArray(groups)) throw new Error(`hooks.${event} is no list`);
  if (runs(groups, hook)) return text;
  const command = `bun "$CLAUDE_PROJECT_DIR/${STATE_DIR}/bin/${script}" ${argument}`;
  const group = { ...(matcher && { matcher }), hooks: [{ type: "command", command, timeout: 5 }] };
  const result = Object.hasOwn(hooks, event) ? insertFirst(text, ["hooks", event], null, group)
    : Object.hasOwn(settings, "hooks") ? insertFirst(text, ["hooks"], event, [group])
      : insertFirst(text, [], "hooks", { [event]: [group] });
  if (!isDeepStrictEqual(parseJsonStrict(result), { ...settings, hooks: { ...hooks, [event]: [group, ...groups] } })) {
    throw new Error(`the hook for ${event} cannot be inserted`);
  }
  return result;
}

/** The attributes with the rule for log.md. A merge rule the team has for this file stays the only one. */
function withLogUnion(text: string): string {
  if (/^\/?log\.md[ \t].*\bmerge\b/m.test(text)) return text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  return `${text}${text && !text.endsWith("\n") ? eol : ""}${LOG_UNION.line}${eol}`;
}

/** writes: files with new entries. ids: what managed.json records from now on. waiting: why a file was left out. */
export type SharedEntries = { writes: Map<string, Buffer>; ids: string[]; waiting: string[] };

/**
 * Add the entries of the factory that setup has not brought yet; `known` are the recorded IDs.
 * An entry that is there already is only recorded. A file that cannot be changed safely keeps
 * its bytes, and its entries stay unrecorded, so the next setup tries again.
 */
export function sharedEntries(root: string, known: readonly string[]): SharedEntries {
  const result: SharedEntries = { writes: new Map(), ids: [...known], waiting: [] };
  const add = (path: string, fresh: string, ids: string[], change: (text: string) => string) => {
    if (!ids.length) return;
    try {
      const file = join(root, path);
      const exists = entryExists(file);
      if (exists && !lstatSync(file).isFile()) throw new Error("it is no regular file");
      // Keeps a BOM, and stops at bytes that would not come back as they were.
      const before = exists ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(file)) : fresh;
      const after = change(before);
      if (after !== before) result.writes.set(path, Buffer.from(after));
      result.ids.push(...ids);
    } catch (error) {
      result.waiting.push(`skipped: ${path} left unchanged, it lacks entries of the factory (${ids.join(", ")}): ${errorMessage(error)}\n`);
    }
  };
  const hooks = HOOKS.filter(({ id }) => !known.includes(id));
  // Each one goes in front of the last, so the file has them in the order of the list.
  add(CLAUDE_SETTINGS_PATH, "{}\n", hooks.map(({ id }) => id), (text) => hooks.toReversed().reduce(withHook, text));
  add(GIT_ATTRIBUTES_PATH, "", [LOG_UNION.id].filter((id) => !known.includes(id)), withLogUnion);
  return result;
}
