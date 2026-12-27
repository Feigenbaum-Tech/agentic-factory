// Reads the log of a review session: which steps the main session took and how long each one
// was, who ran tests, and what /code-review reported. A module of its own, so that it also works on the log of any
// earlier review without starting a session.
import { readFileSync } from "node:fs";

// A test command at the start of a shell command, up to the next one.
const TEST = /(?:^|[;&|(\n]|\bdo\b|\bthen\b)[ \t]*(?:\w+=\S*\s+|(?:timeout|nice)(?:\s+-\S+)*\s+\d\S*\s+|time\s+)*(?:(?:bun|npm|pnpm|yarn|deno|node)(?:\s+run)?(?:\s+-\S+)*\s+(?:test\b(?!\/)|--test\b)|(?:uv\s+run\s+(?:\S+\s+)*?)?pytest\b)([^;&|)\n]*)/g;

/** The test commands in a shell command; whole when no file or name limits them. */
export function testsIn(command) {
  // Text for a file or a commit message, not a command.
  const shell = command.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g, "");
  return [...shell.matchAll(TEST)].map(([text, rest]) => {
    const limits = rest.replace(/\d*[<>].*$/, "").replace(/--timeout[ =]\d+/g, "").split(/\s+/)
      .filter((word) => word && !word.startsWith("-"));
    return { text: text.replace(/^[;&|(\s]+/, "").trim(), whole: !limits.length };
  });
}

const seconds = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 1000);

/**
 * The tool calls of the main session in their order. who is the kind of subagent, or "main".
 * tests are the test commands of the call, for a subagent all it ran, also through others.
 * result is what the call returned.
 */
export function stepsOf(log) {
  const events = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const steps = new Map();
  /** The step of the main session a call belongs to, by the id of the call. */
  const owner = new Map();
  for (const event of events) {
    if (event.type !== "assistant" && event.type !== "user") continue;
    const parent = event.parent_tool_use_id ? owner.get(event.parent_tool_use_id) : null;
    if (parent === undefined) continue;
    // A subagent can wait for another one: its time starts with its first event.
    if (parent) parent.begin ??= event.timestamp;
    for (const block of Array.isArray(event.message.content) ? event.message.content : []) {
      if (block.type === "tool_result" && !parent && steps.has(block.tool_use_id)) {
        Object.assign(steps.get(block.tool_use_id), { end: event.timestamp, result: block.content });
      }
      if (block.type !== "tool_use") continue;
      const { id, name, input } = block;
      const step = parent ?? {
        name, input, called: event.timestamp, begin: null, end: null, result: null, tests: [],
        who: name === "Skill" ? `/${input.skill}` : input.subagent_type ?? "main",
      };
      if (!parent) steps.set(id, step);
      owner.set(id, step);
      if (name === "Bash") step.tests.push(...testsIn(input.command ?? ""));
    }
  }
  return [...steps.values()];
}

/**
 * What /code-review returned to the main session, over all its calls. Throws without a call
 * and when a call has no list that can be read, so that this never looks like "no findings".
 */
export function findingsOf(log) {
  const calls = stepsOf(log).filter((step) => step.who === "/code-review");
  if (!calls.length) throw new Error(`no call of /code-review in ${log}`);
  return calls.flatMap(({ result }) => {
    // Other text can stand before and after the list.
    const list = /^```json\n([\s\S]*?)\n```$/m.exec(result)?.[1];
    if (!list) throw new Error(`/code-review returned no list of findings in ${log}: ${String(result).slice(0, 200)}`);
    return JSON.parse(list).map(({ file, line, severity, summary, failure_scenario }) => (
      { file, line: line ?? null, severity, problem: summary, evidence: failure_scenario }));
  });
}

/** The steps that delegated work or ran tests, with their start and duration in seconds. */
export function durations(steps) {
  return steps.filter((step) => step.who !== "main" || step.tests.length).map((step) => {
    const begin = step.begin ?? step.called;
    return {
      step: step.who === "main" ? "checks" : step.who,
      start: seconds(steps[0].called, begin),
      seconds: step.end ? seconds(begin, step.end) : null,
      tests: step.tests.length,
      "whole suite": step.tests.filter((item) => item.whole).length,
    };
  });
}
