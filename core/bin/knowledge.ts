#!/usr/bin/env bun
// The team's knowledge for a session, installed by agentic-factory setup as
// .agentic-factory/bin/knowledge.ts with its modules in knowledge/ and shared/.
// `index` is a SessionStart hook of Claude Code: what it prints, the session knows. It
// must never disturb a session, so whatever goes wrong ends without output and with 0.
//
// usage: bun .agentic-factory/bin/knowledge.ts index

import { indexText } from "./knowledge/index-text.ts";
import { readPages } from "./knowledge/pages.ts";

const USAGE = "usage: knowledge.ts index\n";

/** The list of the pages in the folder of the session. */
function runIndex() {
  try {
    process.stdout.write(indexText(readPages(process.env.CLAUDE_PROJECT_DIR || process.cwd())));
  } catch {
    // nothing to print
  }
  return 0;
}

export function main(argv = process.argv.slice(2)) {
  if (argv.length === 1 && argv[0] === "index") return runIndex();
  process.stderr.write(USAGE);
  return 2;
}

if (import.meta.main) process.exitCode = main();
