#!/usr/bin/env bun
// What bunx starts: the command agentic-factory. Without the name of a command it sets up a project.
import { COMMANDS, main } from "../core/bin/daemon.ts";

const argv = process.argv.slice(2);
const named = COMMANDS.some((name) => name === argv[0]) || argv[0] === "--help" || argv[0] === "-h";
process.exitCode = await main(named ? argv : ["setup", ...argv]);
