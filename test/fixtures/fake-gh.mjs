// Stand-in for gh with the pull requests in a JSON file, and the installer for it. No network.
//   { accounts: ["alice"], pulls: [{ repo, number, state, isDraft, url, head, base, title, body,
//     headRefOid, isCrossRepository }], calls: [{ args, token }], fail: { "pr create acme/app": "why" } }
// It is strict: an unknown command or flag, a missing --repo, --base or --head, or a branch
// that is not in the bare repository <remotes>/<name>.git is an error, as on GitHub.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const text = { type: "string" };
const LIST_FIELDS = ["number", "state", "isDraft", "url", "isCrossRepository"];

/** Put gh into the folder bin; it reads and writes the file state. */
export function installFakeGh(bin, { state, remotes, accounts = [] }) {
  const path = join(bin, "gh");
  writeFileSync(state, JSON.stringify({ accounts, pulls: [], calls: [], fail: {} }));
  writeFileSync(path, `#!/bin/sh\nexec '${process.execPath}' '${fileURLToPath(import.meta.url)}' '${state}' '${remotes}' "$@"\n`);
  chmodSync(path, 0o755);
}

export const readGh = (state) => JSON.parse(readFileSync(state, "utf8"));
/** One change at a time: two runs can call gh at once. */
export function changeGh(state, change) {
  const lock = `${state}.lock`;
  for (let attempt = 0; ; attempt += 1) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST" || attempt === 1_000) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    const value = readGh(state);
    change(value);
    writeFileSync(state, JSON.stringify(value));
  } finally {
    rmdirSync(lock);
  }
}

/** The answer to one call, or an Error whose message goes to stderr. */
function answer(value, remotes, [group, command, ...args]) {
  const options = (names) => parseArgs({ args, options: names, strict: true }).values;
  if (`${group} ${command}` === "auth token") {
    const { user } = options({ user: text });
    if (!value.accounts.includes(user)) throw new Error(`no oauth token found for github.com account ${user}`);
    return `token-of-${user}`;
  }
  const required = (given, ...names) => {
    for (const name of names) if (!given[name]) throw new Error(`--${name} is required`);
    const why = value.fail[`${group} ${command} ${given.repo}`];
    if (why) throw new Error(why);
    return given;
  };
  if (`${group} ${command}` === "pr list") {
    const given = required(options({ repo: text, head: text, state: text, json: text }), "repo", "head", "json");
    const wrong = given.json.split(",").filter((field) => !LIST_FIELDS.includes(field));
    if (wrong.length || given.state !== "all") throw new Error(`unknown field ${wrong} or state ${given.state}`);
    const pulls = value.pulls.filter((pull) => pull.repo === given.repo && pull.head === given.head);
    return JSON.stringify(pulls.map((pull) => Object.fromEntries(given.json.split(",").map((field) => [field, pull[field]]))));
  }
  if (`${group} ${command}` === "pr create") {
    const { repo, base, head, title, body, draft } = required(
      options({ draft: { type: "boolean" }, repo: text, base: text, head: text, title: text, body: text }), "repo", "base", "head", "title", "body");
    if (value.pulls.some((pull) => pull.repo === repo && pull.head === head && pull.state === "OPEN")) throw new Error(`a pull request for branch "${head}" already exists`);
    const git = (...rest) => spawnSync("git", ["--git-dir", join(remotes, `${basename(repo)}.git`), ...rest], { encoding: "utf8" }).stdout.trim();
    const headRefOid = git("for-each-ref", "--format=%(objectname)", `refs/heads/${head}`);
    if (!headRefOid) throw new Error("Head sha can't be blank, Base sha can't be blank");
    if (git("rev-list", "--count", `refs/heads/${base}..${headRefOid}`) === "0") throw new Error(`No commits between ${base} and ${head}`);
    const number = value.pulls.length + 1;
    const url = `https://github.com/${repo}/pull/${number}`;
    value.pulls.push({ repo, number, state: "OPEN", isDraft: draft === true, url, head, base, title, body, headRefOid, isCrossRepository: false });
    return url;
  }
  throw new Error(`unknown command: ${group} ${command}`);
}

if (import.meta.main) {
  const [state, remotes, ...args] = process.argv.slice(2);
  changeGh(state, (value) => {
    value.calls.push({ args, token: process.env.GH_TOKEN ?? null });
    try {
      console.log(answer(value, remotes, args));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  });
}
