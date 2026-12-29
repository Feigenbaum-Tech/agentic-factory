// The toolkit as a repository with tags: a copy of this checkout, committed under the version of
// its package.json and under others, in a local bare repository that takes the place of GitHub.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { git } from "./workspace-repos.mjs";

const TOOLKIT = fileURLToPath(new URL("../..", import.meta.url));
export const { version: VERSION, repository } = JSON.parse(readFileSync(join(TOOLKIT, "package.json"), "utf8"));
/** The address the installer fetches from, without the name of the repository. */
const OWNER_URL = repository.url.replace(/^git\+/, "").replace(/[^/]*$/, "");

/** Copy the package, without tests and typecheck, to the folder. */
export function copyToolkit(folder) {
  for (const entry of ["bin", "lib", "core", "examples", "profiles", "package.json"]) cpSync(join(TOOLKIT, entry), join(folder, entry), { recursive: true });
}

/**
 * Create <scratch>/toolkit-remote/agentic-toolkit.git. Returns its path, the commit of each tag,
 * and tag(): commit another version; change(folder) can break it.
 */
export function makeToolkitRemote(scratch, env) {
  const seed = join(scratch, "toolkit-seed");
  const bare = join(scratch, "toolkit-remote", "agentic-toolkit.git");
  mkdirSync(seed, { recursive: true });
  mkdirSync(join(scratch, "toolkit-remote"));
  git(seed, ["init", "-q", "-b", "main"], env);
  git(scratch, ["init", "-q", "--bare", "-b", "main", bare], env);
  const commits = {};
  function tag(version, change = () => {}) {
    copyToolkit(seed);
    const path = join(seed, "package.json");
    writeFileSync(path, readFileSync(path, "utf8").replace(`"version": "${VERSION}"`, `"version": "${version}"`));
    change(seed);
    git(seed, ["add", "-A"], env);
    git(seed, ["commit", "-q", "--allow-empty", "-m", version], env);
    git(seed, ["tag", `v${version}`], env);
    git(seed, ["push", "-q", bare, "main", `v${version}`], env);
    commits[version] = git(seed, ["rev-parse", "HEAD"], env);
  }
  tag(VERSION);
  return { bare, commits, tag };
}

/** Git of this home folder finds the bare repositories of the scratch folder where GitHub would be. */
export function redirectGithub(scratch, env) {
  mkdirSync(env.HOME, { recursive: true });
  git(scratch, ["config", "--global", `url.${join(scratch, "toolkit-remote")}/.insteadOf`, OWNER_URL], env);
}

/**
 * Put stand-ins into the folder bin: getent names this home folder as the real one, and systemctl
 * and loginctl only write down how they were called. Returns these calls.
 */
export function installSystem(bin, home) {
  const calls = join(bin, "system-calls");
  writeFileSync(calls, "");
  writeFileSync(join(bin, "getent"), `#!/bin/sh\necho 'user:x:1000:1000::${home}:/bin/sh'\n`);
  for (const name of ["systemctl", "loginctl"]) writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${calls}'\n`);
  for (const name of ["getent", "systemctl", "loginctl"]) {
    chmodSync(join(bin, name), 0o755);
    const found = spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin` } });
    assert.equal(found.stdout.trim(), join(bin, name), "the real one is never called");
  }
  return () => readFileSync(calls, "utf8").split("\n").filter(Boolean);
}
