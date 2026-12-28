// The command agentic-factory and the service that runs it, as text, and the calls that start it.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

import { NETWORK_VARIABLES } from "../factory/command.ts";
import type { Env } from "../factory/command.ts";
import { CONTAINERS_TIMEOUT_MS } from "../factory/containers.ts";
import { PROCESSES_END_MS } from "../factory/processes.ts";
import { errorMessage } from "../shared/errors.ts";
import { DEFAULT_TIMEOUT_MS, runProgram } from "../shared/program.ts";
import { shellWord } from "../task/check-run.ts";
import { DaemonError } from "./errors.ts";
import { commandPath, homeOf, writeWhole } from "./home.ts";
import { versionFolder, versionsPath } from "./versions.ts";

const SERVICE = "agentic-factory.service";

export const servicePath = (env: Env) => join(homeOf(env), ".config", "systemd", "user", SERVICE);

/**
 * After SIGTERM the factory ends Claude and what it has started, removes the containers and
 * pushes. Without a network the last push of the code and that of the task files each wait for
 * their own time limit. Later systemd ends it, and the next start goes on as after a crash.
 */
const STOP_SECONDS = 60 * Math.ceil((PROCESSES_END_MS + CONTAINERS_TIMEOUT_MS + 2 * DEFAULT_TIMEOUT_MS) / 60_000);

/**
 * The PATH of this shell, because a service gets none with bun, claude or npm. bunx and `bun run`
 * put folders of packages in front, which are gone or wrong later; a relative one depends on the
 * current folder.
 */
const pathOf = (env: Env) => [...new Set((env.PATH ?? "").split(":"))]
  .filter((folder) => isAbsolute(folder) && !/\/node_modules\/\.bin\/?$|\n/.test(folder)).join(":");

/** The variables that decide where the factory and its programs find their files and how they reach the network; a service would not have them. */
const environmentOf = (env: Env) => Object.entries({
  PATH: pathOf(env), XDG_CONFIG_HOME: env.XDG_CONFIG_HOME, XDG_STATE_HOME: env.XDG_STATE_HOME, CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR,
  GH_CONFIG_DIR: env.GH_CONFIG_DIR, ...Object.fromEntries(NETWORK_VARIABLES.map((name) => [name, env[name]])),
}).filter(([, value]) => value);

const environmentLine = ([name, value]: [string, string | undefined]) =>
  `Environment="${name}=${value!.replace(/[\\"]/g, "\\$&").replace(/%/g, "%%")}"`;

export const serviceText = (env: Env) => `# Written by agentic-factory install; the next one replaces it.
[Unit]
Description=agentic-factory: brings released tickets to a pull request
# Never give up after several crashes
StartLimitIntervalSec=0

[Service]
ExecStart=%h/.local/bin/agentic-factory start
${environmentOf(env).map(environmentLine).join("\n")}
Restart=always
RestartSec=10
# Only the factory gets the signal: it ends Claude itself and still pushes
KillMode=mixed
TimeoutStopSec=${STOP_SECONDS}

[Install]
WantedBy=default.target
`;

/**
 * Starts the version that versions.json names at this moment, with the Bun that has tested it.
 * Before `start` that version says which one is to run; when it cannot, it runs itself.
 */
const commandText = (env: Env) => `#!/bin/sh
# Written by agentic-factory install; the next one replaces it.
version=$(sed -n 's/^  "active": "\\(.*\\)",$/\\1/p' ${shellWord(versionsPath(env))})
versions=${shellWord(versionFolder(env, ""))}
if [ "$*" = start ]; then
  chosen=$(${shellWord(process.execPath)} "$versions/$version/core/bin/daemon.ts" choose) && version=$chosen
fi
exec ${shellWord(process.execPath)} "$versions/$version/core/bin/daemon.ts" "$@"
`;

/** Whether the installed command asks for the version before a start; that of 2.1.0 does not. */
export const commandChooses = (env: Env) => existsSync(commandPath(env)) && readFileSync(commandPath(env), "utf8").includes('daemon.ts" choose)');

export function writeService(env: Env) {
  writeWhole(commandPath(env), commandText(env), 0o755);
  // The address of a proxy can hold a password.
  writeWhole(servicePath(env), serviceText(env), 0o600);
}

/** Returns the problem or null; rejects when the program is missing. */
async function call(program: string, ...args: string[]): Promise<string | null> {
  // A restart waits until the old process has ended.
  const { status, stderr } = await runProgram(program, args, { env: process.env, timeout: STOP_SECONDS * 1000 + DEFAULT_TIMEOUT_MS });
  return status === 0 ? null : `${[program, ...args].join(" ")}: ${stderr || `exit ${status}`}`;
}

/** Start the service with the active version, now and with the computer. Returns what a person should know. */
export async function restartService(): Promise<string[]> {
  for (const args of [["daemon-reload"], ["enable", SERVICE], ["restart", SERVICE]]) {
    let problem;
    try {
      problem = await call("systemctl", "--user", ...args);
    } catch (error) {
      return [`the version is installed, but without systemd there is no service: ${errorMessage(error)}; run it in a terminal with: agentic-factory start`];
    }
    if (problem) throw new DaemonError(`the version is installed, but its service does not start: ${problem}`);
  }
  const lingers = await call("loginctl", "enable-linger").catch((error: Error) => error.message);
  return [
    ...(lingers ? [`the service only runs while you are logged in: ${lingers}`] : []),
    ...(isWsl() ? ["the service only runs while WSL is open: keep a terminal or an editor open in it"] : []),
  ];
}

const isWsl = () => /microsoft/i.test(spawnSync("uname", ["-r"], { encoding: "utf8" }).stdout ?? "");
