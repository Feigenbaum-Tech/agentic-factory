// The claude call of a session as a pure function: arguments, environment, ports.
// Starts nothing; session.ts does.

import { delimiter, resolve } from "node:path";

import { SESSION_VARIABLE } from "../shared/session-variable.ts";
import { SETTINGS_FILE } from "./deny-list.ts";
import { FactoryError } from "./errors.ts";

export type Env = Record<string, string | undefined>;

export type SessionRequest = {
  prompt: string;
  /** Documentation Repo, as for task.ts start. */
  cwd: string;
  /** Programs the session finds only as stand-ins that fail, besides those no session has. */
  blockedPrograms?: string[];
  /** One --add-dir each. */
  worktrees: string[];
  /** The workspace the session belongs to, as workspaceOf names it. */
  workspace?: string;
  /** Decides the ports; 0 is for sessions by hand. */
  slot: number;
  /** sessionMinutes starts again with progress, idleMinutes with any output; quota waits count for neither. */
  limits: { sessionMinutes: number; idleMinutes: number; quotaWaitMinutes: number };
  /** A value the session reads every 15 seconds; a change is progress. */
  progress?: {
    /** May throw while the session writes what is read; that counts as unchanged. */
    read: () => unknown;
    /** Called in order, never twice at once; the result of the session waits for it. */
    onChange?: (value: unknown) => void | Promise<void>;
  };
  /** Log file (JSON lines); the caller picks the place. */
  log: string;
  /** Default: <cwd>/.claude/factory.settings.json */
  settings?: string;
  agent?: string;
  model?: string;
  /** Session name, as --name. */
  name?: string;
  /** Chosen by the caller, so that it can record the session before the start. */
  sessionId?: string;
  /** Continue the session with this id, which must have run in the same cwd, instead of starting it. */
  resume?: boolean;
  /** Answer as JSON of this schema, in `structured`. */
  schema?: object;
  /** Without it the stored login applies. */
  claudeToken?: string;
};

export type SessionCommand = { command: string; args: string[]; cwd: string; env: Record<string, string> };
export type CommandContext = {
  env: Env; sessionKey: string; ghConfigDir: string; blockedDir: string;
  /** Text of unattended.md: the rules of every session without a person. */
  rules: string;
  claude?: string;
};

/** Names the workspace of a session: another one can have a task of the same slug. */
export const WORKSPACE_VARIABLE = "FACTORY_WORKSPACE";

/** What Docker Compose labels everything of the session with. */
export const projectOf = (sessionKey: string) => `factory-${sessionKey}`;

const PORT_BASE = 42100;
const PORTS_PER_SLOT = 10;
/** It ends at 44099, below the ports the system hands out itself. */
export const LAST_SLOT = 199;

/** Slot 0 has 42100 to 42109, slot 1 the next ten. */
export function portsOf(slot: number) {
  const first = PORT_BASE + PORTS_PER_SLOT * slot;
  return { first, last: first + PORTS_PER_SLOT - 1 };
}

/** As a session finds them in FACTORY_PORTS. */
export function portsText(slot: number) {
  const { first, last } = portsOf(slot);
  return `${first}-${last}`;
}

/** How programs reach the network behind a proxy or with a certificate authority of their own. */
export const NETWORK_VARIABLES = [
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
];

// Everything else is dropped: tokens under any name, ANTHROPIC_API_KEY, SSH_AUTH_SOCK,
// XDG_RUNTIME_DIR (agent and systemd sockets) and the variables of a surrounding session.
const PASSED = new Set([
  "HOME", "USER", "LOGNAME", "SHELL", "PATH", "LANG", "TZ", "TERM", "TMPDIR",
  "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "CLAUDE_CONFIG_DIR",
  ...NETWORK_VARIABLES,
]);

export const settingsPath = (request: SessionRequest) =>
  resolve(request.cwd, request.settings ?? SETTINGS_FILE);

/** Throws FactoryError for a request no session can be started from. */
export function checkRequest({ prompt, slot, limits, resume, sessionId }: SessionRequest) {
  if (!prompt.trim() || prompt.startsWith("-")) throw new FactoryError("prompt must not be empty or start with -");
  if (resume && !sessionId) throw new FactoryError("resume needs a sessionId");
  if (!Number.isInteger(slot) || slot < 0 || slot > LAST_SLOT) throw new FactoryError(`slot must be 0 to ${LAST_SLOT}: ${slot}`);
  for (const name of ["sessionMinutes", "idleMinutes", "quotaWaitMinutes"] as const) {
    const value = limits[name];
    if (!Number.isFinite(value) || value <= 0) throw new FactoryError(`${name} must be a positive number: ${value}`);
  }
}

/** The variables a program may see that runs without a person. */
export const passedEnv = (env: Env): Record<string, string> => Object.fromEntries(
  Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && (PASSED.has(entry[0]) || entry[0].startsWith("LC_"))),
);

function sessionEnv({ workspace, slot, limits, claudeToken }: SessionRequest, { env, sessionKey, ghConfigDir, blockedDir }: CommandContext) {
  return {
    ...passedEnv(env),
    PATH: [blockedDir, env.PATH].filter(Boolean).join(delimiter),
    PORT: String(portsOf(slot).first),
    FACTORY_PORTS: portsText(slot),
    // Before a name: in the Compose file; containers.ts removes what carries it.
    COMPOSE_PROJECT_NAME: projectOf(sessionKey),
    // A background subagent could still be working when the session ends.
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
    CLAUDE_CODE_RETRY_WATCHDOG: "1",
    CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS: String(Math.round(limits.quotaWaitMinutes * 60_000)),
    // The gh login lies in a file and Git asks gh for it; an empty folder hides both.
    GH_CONFIG_DIR: ghConfigDir,
    GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: "false",
    // A git status of the session must not hold a lock while the factory commits.
    GIT_OPTIONAL_LOCKS: "0",
    [SESSION_VARIABLE]: sessionKey,
    ...(workspace && { [WORKSPACE_VARIABLE]: workspace }),
    ...(claudeToken && { CLAUDE_CODE_OAUTH_TOKEN: claudeToken }),
  };
}

/** The prompt stands before --add-dir, which takes several values. */
export function sessionCommand(request: SessionRequest, context: CommandContext): SessionCommand {
  return {
    command: context.claude ?? "claude",
    args: [
      "-p", request.prompt,
      "--permission-mode", "auto", "--permission-prompts", "none",
      "--settings", settingsPath(request), "--strict-mcp-config",
      "--output-format", "stream-json", "--verbose",
      // The first does not reach subagents, so they get the rules through the second.
      "--append-system-prompt", context.rules, "--append-subagent-system-prompt", context.rules,
      ...(request.model ? ["--model", request.model] : []),
      ...(request.name ? ["--name", request.name] : []),
      ...(request.sessionId ? [request.resume ? "--resume" : "--session-id", request.sessionId] : []),
      ...(request.agent ? ["--agent", request.agent] : []),
      ...(request.schema ? ["--json-schema", JSON.stringify(request.schema)] : []),
      ...request.worktrees.flatMap((path) => ["--add-dir", path]),
    ],
    cwd: request.cwd,
    env: sessionEnv(request, context),
  };
}
