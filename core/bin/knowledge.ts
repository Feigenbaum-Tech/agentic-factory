#!/usr/bin/env bun
// The team's knowledge for a session, installed by agentic-factory setup as
// .agentic-factory/bin/knowledge.ts with its modules in knowledge/, shared/, task/ and workspace/.
// `index` is a SessionStart hook of Claude Code: what it prints, the session knows. It
// must never disturb a session, so whatever goes wrong ends without output and with 0.
// `save` brings changed pages to the default branch, after the check that `check` runs alone.
//
// usage: bun .agentic-factory/bin/knowledge.ts index
//        bun .agentic-factory/bin/knowledge.ts check|save <file>...
//
// Exit codes: 0 done; 1 a problem, named on stdout; 2 called wrongly or in the wrong place.

import { indexText } from "./knowledge/index-text.ts";
import { readPages } from "./knowledge/pages.ts";
import { runCheck, runSave } from "./knowledge/save.ts";
import { ScriptError } from "./shared/errors.ts";
import { SESSION_VARIABLE } from "./shared/session-variable.ts";
import { readFactoryConfig } from "./workspace/factory-config.ts";
import { knowledgeGap } from "./workspace/tracker-config.ts";

const USAGE = `usage: knowledge.ts index
       knowledge.ts check|save <file>...
`;

/** What the config lacks for a ticket about the knowledge, or null; a broken config is up to others. */
function ticketGap(root: string) {
  try {
    const config = readFactoryConfig(root);
    return config && knowledgeGap(config.factory.tracker);
  } catch {
    return null;
  }
}

/** The list of the pages in the folder of the session. */
function runIndex() {
  try {
    const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
    process.stdout.write(indexText(readPages(root), Boolean(process.env[SESSION_VARIABLE]), ticketGap(root)));
  } catch {
    // nothing to print
  }
  return 0;
}

export async function main([command, ...files] = process.argv.slice(2), cwd = process.cwd()) {
  if (command === "index" && !files.length) return runIndex();
  const run = command === "check" ? runCheck : command === "save" ? runSave : null;
  if (!run || !files.length) {
    process.stderr.write(USAGE);
    return 2;
  }
  try {
    return await run(cwd, files, (text) => process.stdout.write(text));
  } catch (error) {
    if (!(error instanceof ScriptError)) throw error;
    process.stderr.write(`knowledge: ${error.message}\n`);
    return 2;
  }
}

if (import.meta.main) process.exitCode = await main();
