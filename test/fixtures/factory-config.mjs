// What a workspace and a computer need before the factory starts anything there.
import { chmodSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ACCOUNT, SITE } from "./fake-twg.mjs";

/** The example for this ticket system, github or jira, for GitHub with the issues of this repository; its limits are not the defaults of a session. */
export function factoryConfig(repository = "acme/team-docs", system = "github") {
  const config = JSON.parse(readFileSync(new URL(`../../examples/config.${system}.json`, import.meta.url), "utf8"));
  Object.assign(config.factory, { session_minutes: 90, idle_minutes: 20 });
  config.factory.tracker.values = system === "jira" ? { site: SITE, project: "KEY", account: ACCOUNT } : { repository, account: "alice" };
  return config;
}

/** Where the issues of this repository are, as a run notes it. */
export const placeOf = (repository = "acme/team-docs") => JSON.stringify(factoryConfig(repository).factory.tracker.values);

/** The rules that keep a run from changing the factory; config and state: XDG_CONFIG_HOME and XDG_STATE_HOME, outside of the home folder. */
export const factoryRules = (docs, config, state) => [
  `Edit(/${config}/agentic-factory/**)`, "Edit(~/.local/share/agentic-factory/**)", `Edit(/${state}/agentic-factory/**)`, "Edit(~/.local/bin/agentic-factory)",
  "Edit(~/.config/systemd/user/agentic-factory.service)",
  `Edit(/${docs}/.claude/**)`, `Edit(/${docs}/.agentic-factory/**)`,
];

/** Give the Documentation Repo config, deny list and the account alice; repository and system as for factoryConfig(). The caller commits. */
export function writeFactorySettings(docs, config, state, repository, system) {
  writeFileSync(join(docs, ".agentic-factory/config.json"), JSON.stringify(factoryConfig(repository, system)));
  writeFileSync(join(docs, ".claude/factory.settings.json"), JSON.stringify({ permissions: { deny: ["Bash(gh *)", ...factoryRules(docs, config, state)] } }));
  const path = join(docs, ".agentic-factory/workspace.json");
  const workspace = JSON.parse(readFileSync(path, "utf8"));
  workspace.repositories.find(({ role }) => role === "documentation").account = "alice";
  // As the installer writes it: an update takes over the account only in this form.
  writeFileSync(path, `${JSON.stringify(workspace, null, 2)}\n`);
}

/** An executable shell script in the folder bin. */
export const standIn = (bin, name, text) => writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });

/** Put stand-ins for the programs of the knowledge check into the folder bin: they find nothing. */
export function installKnowledgeTools(bin) {
  standIn(bin, "gitleaks", "exit 0");
  standIn(bin, "python3", `[ "$3" = --json ] && echo '{"findings":[]}'; exit 0`);
}

/** Put bun, a stand-in for claude and those of the knowledge check into the folder bin; session: shell lines for everything but version and login. */
export function installPrograms(bin, { login, session = "exit 1" }) {
  installKnowledgeTools(bin);
  symlinkSync(process.execPath, join(bin, "bun"));
  writeFileSync(join(bin, "claude"), `#!/bin/sh\ncase "$1" in --version) echo '2.1.358 (Claude Code)'; exit;; auth) cat '${login}'; exit;; esac\n${session}\n`);
  chmodSync(join(bin, "claude"), 0o755);
}
