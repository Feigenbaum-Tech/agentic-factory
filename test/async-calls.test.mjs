// What waits for a network or another program must not hold up the other runs of the same process.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, test } from "node:test";

import { lsRemote } from "../core/bin/task/check-git.ts";
import { tokenSource } from "../core/bin/task/pull-requests.ts";
import { git, gitEnv, makeRemote } from "./fixtures/workspace-repos.mjs";

const saved = { ...process.env };
let scratch;
let remote;

before(() => {
  scratch = mkdtempSync(join(tmpdir(), "async-calls-"));
  mkdirSync(join(scratch, "home"));
  const env = gitEnv(join(scratch, "home"));
  remote = makeRemote(scratch, "product", env);
  const slow = (name, text) => {
    writeFileSync(join(scratch, name), `#!/bin/sh\nsleep 1\n${text}\n`);
    chmodSync(join(scratch, name), 0o755);
  };
  slow("gh", "echo token-of-alice");
  slow("upload-pack", 'exec git-upload-pack "$@"');
  git(remote.seed, ["config", "remote.origin.uploadpack", join(scratch, "upload-pack")], env);
  Object.assign(process.env, env, { PATH: [scratch, process.env.PATH].join(delimiter) });
});

after(() => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  rmSync(scratch, { recursive: true, force: true });
});

for (const [name, call, expected] of [
  ["git ls-remote", () => lsRemote(remote.seed, "main"), () => ({ reachable: true, commit: git(remote.seed, ["rev-parse", "HEAD"], process.env) })],
  ["gh auth token", () => tokenSource()("alice"), () => "token-of-alice"],
]) {
  test(`${name}: a timer goes on while it takes a second`, { skip: process.platform === "win32" }, async () => {
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 50);
    const answer = await call();
    clearInterval(timer);
    assert.deepEqual(answer, expected());
    assert.ok(ticks >= 5, `${ticks} ticks`);
  });
}
