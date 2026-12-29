// What a workspace and a computer need before the factory starts anything there.
import { chmodSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A valid .agentic-toolkit/config.json whose tickets are in this repository of workspace.json; its limits are not the defaults of a session. */
export const factoryConfig = () => ({
  schema_version: 1,
  factory: {
    session_minutes: 90,
    idle_minutes: 20,
    tracker: {
      type: "github", repository: "team-docs",
      states: Object.fromEntries(["ready", "running", "review", "blocked"].map((state) => [state, { label: `factory:${state}`, description: state }])),
    },
  },
});

/** The rules that keep a run from changing the factory; config and state: XDG_CONFIG_HOME and XDG_STATE_HOME, outside of the home folder. */
export const factoryRules = (docs, config, state) => [
  `Edit(/${config}/agentic-factory/**)`, "Edit(~/.local/share/agentic-factory/**)", `Edit(/${state}/agentic-factory/**)`, "Edit(~/.local/bin/agentic-factory)",
  "Edit(~/.config/systemd/user/agentic-factory.service)",
  `Edit(/${docs}/.claude/**)`, `Edit(/${docs}/.agentic-toolkit/**)`,
];

/** Give the Documentation Repo config, deny list and the account alice; the caller commits. */
export function writeFactorySettings(docs, config, state) {
  writeFileSync(join(docs, ".agentic-toolkit/config.json"), JSON.stringify(factoryConfig()));
  writeFileSync(join(docs, ".claude/factory.settings.json"), JSON.stringify({ permissions: { deny: ["Bash(gh *)", ...factoryRules(docs, config, state)] } }));
  const path = join(docs, ".agentic-toolkit/workspace.json");
  const workspace = JSON.parse(readFileSync(path, "utf8"));
  workspace.repositories.find(({ role }) => role === "documentation").account = "alice";
  // As the installer writes it: an update takes over the account only in this form.
  writeFileSync(path, `${JSON.stringify(workspace, null, 2)}\n`);
}

/** Put bun and a stand-in for claude into the folder bin; session: shell lines for everything but version and login. */
export function installPrograms(bin, { login, session = "exit 1" }) {
  symlinkSync(process.execPath, join(bin, "bun"));
  writeFileSync(join(bin, "claude"), `#!/bin/sh\ncase "$1" in --version) echo '2.1.358 (Claude Code)'; exit;; auth) cat '${login}'; exit;; esac\n${session}\n`);
  chmodSync(join(bin, "claude"), 0o755);
}
