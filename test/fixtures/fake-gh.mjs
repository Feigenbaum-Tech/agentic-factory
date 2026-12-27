// Stand-in for gh with the pull requests and their checks in a JSON file, and the installer for it. No network.
//   { accounts: ["alice"], pulls: [{ repo, number, state, isDraft, url, head, base, title, body,
//     headRefOid, isCrossRepository }], calls: [{ args, token }], fail: { "pr create acme/app": "why" },
//     views: { "acme/app": [{ statusCheckRollup, … }, …] }, reruns: { "acme/app": [[{ … }, …], …] },
//     pushes: as reruns, logs: { "acme/app": ["text of run view --log-failed" or { fail: "why" }, …] },
//     ci: { "acme/app": { name: "lint", command: ["git", "diff", "--check", "origin/main...HEAD"] } } }
// views: one answer for each `pr view`, the last one stays; without them one green check. The
// other fields come from the pull request. reruns: the views that follow each `run rerun`;
// pushes: those that follow each new commit after the first view. logs: one for each call, the
// last one stays.
// ci: in place of all of these a real command, run in a fresh clone of the bare repository at the
// commit the pull request stands on, for each new commit and each `run rerun`. Its exit code is
// the check and its output the log; every commit has a run and a log of its own.
// issues: [{ repo, number, title, state, labels: ["factory:ready"], created_at, comments: [{ body }] }],
// read and changed through `gh api`; history of an issue holds its labels after every change.
// fail names such a call as "api POST repos/acme/app/issues/1/comments".
// An open pull request stands on the commit its branch has in the bare repository.
// It is strict: an unknown command or flag, a missing --repo, --base or --head, or a branch
// that is not in the bare repository <remotes>/<name>.git is an error, as on GitHub.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const text = { type: "string" };
const LIST_FIELDS = ["number", "state", "isDraft", "url", "isCrossRepository", "headRefOid"];
const VIEW_FIELDS = ["headRefOid", "state", "isDraft", "mergeable", "statusCheckRollup", "body"];

/** One entry of statusCheckRollup as gh 2.87 prints it: a job of a GitHub Actions run. */
export const job = (name, conclusion, { run = 1, id = 1, status = conclusion ? "COMPLETED" : "IN_PROGRESS", workflowName = "CI", startedAt = "2026-12-26T10:00:00Z", ...more } = {}) => ({
  __typename: "CheckRun", name, workflowName, status, conclusion: conclusion ?? "", startedAt,
  completedAt: conclusion ? "2026-12-26T10:05:00Z" : "0001-01-01T00:00:00Z", detailsUrl: `https://github.com/acme/app/actions/runs/${run}/job/${id}`, ...more,
});
/** A commit status, as other services set it. */
export const commitStatus = (context, state) => ({ __typename: "StatusContext", context, state, targetUrl: "https://ci.example.test/1", startedAt: "2026-12-26T10:00:00Z" });

/** Put gh into the folder bin; it reads and writes the file state. */
export function installFakeGh(bin, { state, remotes, accounts = [] }) {
  const path = join(bin, "gh");
  writeFileSync(state, JSON.stringify({ accounts, pulls: [], issues: [], calls: [], fail: {}, views: {}, reruns: {}, pushes: {}, logs: {}, ci: {}, seen: {} }));
  writeFileSync(path, `#!/bin/sh\nexec '${process.execPath}' '${fileURLToPath(import.meta.url)}' '${state}' '${remotes}' "$@"\n`);
  chmodSync(path, 0o755);
}

/** An open issue with these labels. */
export const issue = (repo, number, labels, more = {}) => ({
  repo, number, title: `Issue ${number}`, state: "open", labels, created_at: `2026-12-27T10:00:${String(number).padStart(2, "0")}Z`, comments: [], history: [], ...more,
});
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

/** Run the command of the CI on this commit: the view and the log of the repository are its result. */
function runCi(value, remotes, repo, head) {
  const ci = value.ci[repo];
  const folder = mkdtempSync(join(tmpdir(), "fake-ci-"));
  const env = { PATH: process.env.PATH, HOME: folder, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file" };
  const run = (...command) => {
    const done = spawnSync(command[0], command.slice(1), { cwd: folder, env, encoding: "utf8" });
    if (done.status === null) throw new Error(`the CI cannot run ${command[0]}: ${done.error?.message ?? done.signal}`);
    return done;
  };
  try {
    for (const command of [["clone", "-q", "--no-checkout", join(remotes, `${basename(repo)}.git`), "."], ["checkout", "-q", "--detach", head]]) {
      const done = run("git", ...command);
      if (done.status !== 0) throw new Error(`the CI has no commit ${head}: ${done.stderr}`);
    }
    const { status, stdout, stderr } = run(...ci.command);
    ci.heads = [...new Set([...(ci.heads ?? []), head])];
    ci.attempts = (ci.attempts ?? 0) + 1;
    const now = new Date().toISOString();
    const text = ci.command.join(" ");
    const lines = [`##[group]Run ${text}`, text, "shell: /usr/bin/bash -e {0}", "##[endgroup]", ...`${stdout}${stderr}`.trimEnd().split("\n"), `##[error]Process completed with exit code ${status}.`];
    ci.log = status ? lines.map((line) => `${ci.name}\tRun ${text}\t${now} ${line}`).join("\n") : "";
    value.views[repo] = [{ statusCheckRollup: [job(ci.name, status ? "FAILURE" : "SUCCESS", { run: 40 + ci.heads.length, id: ci.attempts, startedAt: now, completedAt: now })] }];
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The calls for issues, their labels and comments, as the REST API answers them. */
function api(value, method, path, fields) {
  const url = new URL(path, "https://api.github.com/");
  const why = value.fail[`api ${method} ${path.split("?")[0]}`];
  if (why) throw new Error(why);
  const [, repo, number, part, label] = /^\/repos\/([^/]+\/[^/]+)\/issues(?:\/(\d+)\/(labels|comments)(?:\/(.+))?)?$/.exec(url.pathname) ?? [];
  const known = value.issues.filter((issue) => issue.repo === repo);
  const labelsOf = (issue) => issue.labels.map((name) => ({ name }));
  const call = `${method} ${part ?? "issues"}`;
  if (call === "GET issues") {
    const { labels, ...rest } = Object.fromEntries(url.searchParams);
    if (JSON.stringify(rest) !== JSON.stringify({ state: "open", sort: "created", direction: "asc", per_page: "100" })) throw new Error(`unexpected question ${url.search}`);
    return JSON.stringify(known.filter((issue) => issue.state === "open" && issue.labels.includes(labels))
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((issue) => ({ ...issue, labels: labelsOf(issue), assignees: [], html_url: `https://github.com/${repo}/issues/${issue.number}` })));
  }
  const issue = known.find((item) => item.number === Number(number));
  if (!issue) throw new Error("gh: Not Found (HTTP 404)");
  if (call === "POST comments" && fields.length === 1 && fields[0][0] === "body") {
    issue.comments.push({ body: fields[0][1] });
    return "{}";
  }
  if (call === "POST labels" && fields.length && fields.every(([key]) => key === "labels[]")) issue.labels = [...new Set([...issue.labels, ...fields.map(([, name]) => name)])];
  else if (call === "DELETE labels" && issue.labels.includes(decodeURIComponent(label))) issue.labels = issue.labels.filter((name) => name !== decodeURIComponent(label));
  else throw new Error(`gh: Not Found (HTTP 404): ${method} ${path} ${fields}`);
  issue.history.push(issue.labels);
  return JSON.stringify(labelsOf(issue));
}

/** The answer to one call, or an Error whose message goes to stderr. */
function answer(value, remotes, [group, command, ...args]) {
  const options = (names) => parseArgs({ args, options: names, strict: true }).values;
  /** As options, with one number in front of or between the flags. */
  const numbered = (names) => {
    const { values, positionals } = parseArgs({ args, options: names, strict: true, allowPositionals: true });
    if (positionals.length !== 1 || !/^\d+$/.test(positionals[0])) throw new Error(`one number is required, not ${positionals}`);
    return { ...values, number: Number(positionals[0]) };
  };
  const git = (repo, ...rest) => spawnSync("git", ["--git-dir", join(remotes, `${basename(repo)}.git`), ...rest], { encoding: "utf8" }).stdout.trim();
  const branchHead = (repo, branch) => git(repo, "for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`);
  const withHead = (pull) => ({ ...pull, headRefOid: (pull.state === "OPEN" && branchHead(pull.repo, pull.head)) || pull.headRefOid });
  const pick = (from, fields) => Object.fromEntries(fields.split(",").map((field) => [field, from[field]]));
  const pullAt = ({ repo, number }) => {
    const pull = value.pulls.find((item) => item.repo === repo && item.number === number);
    if (!pull) throw new Error(`Could not resolve to a PullRequest with the number of ${number}.`);
    return pull;
  };
  if (group === "api") {
    const { method, "raw-field": fields = [] } = options({ method: text, "raw-field": { type: "string", multiple: true } });
    return api(value, method, command, fields.map((field) => [field.slice(0, field.indexOf("=")), field.slice(field.indexOf("=") + 1)]));
  }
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
    return JSON.stringify(pulls.map((pull) => pick(withHead(pull), given.json)));
  }
  if (`${group} ${command}` === "pr view") {
    const given = required(numbered({ repo: text, json: text }), "repo", "json");
    const wrong = given.json.split(",").filter((field) => !VIEW_FIELDS.includes(field));
    if (wrong.length) throw new Error(`Unknown JSON field: "${wrong[0]}"`);
    const pull = withHead(pullAt(given));
    if (given.json === "body") return JSON.stringify({ body: pull.body }); // does not move the checks on
    if (value.ci[given.repo]) {
      if (value.seen[given.repo] !== pull.headRefOid) runCi(value, remotes, given.repo, pull.headRefOid);
    } else if (value.seen[given.repo] && value.seen[given.repo] !== pull.headRefOid) value.views[given.repo] = value.pushes[given.repo]?.shift() ?? value.views[given.repo];
    value.seen[given.repo] = pull.headRefOid;
    const views = value.views[given.repo] ?? [];
    const now = views.length > 1 ? views.shift() : views[0];
    if (now?.fail) throw new Error(now.fail);
    return JSON.stringify(pick({ mergeable: "MERGEABLE", statusCheckRollup: [job("test", "SUCCESS")], ...pull, ...now }, given.json));
  }
  if (`${group} ${command}` === "pr ready") {
    const given = required(numbered({ repo: text, undo: { type: "boolean" } }), "repo");
    const pull = pullAt(given);
    if (pull.state !== "OPEN") throw new Error(`Pull request ${given.repo}#${given.number} is closed.`);
    pull.isDraft = given.undo === true;
    return "";
  }
  if (`${group} ${command}` === "pr edit") {
    const given = required(numbered({ repo: text, body: text }), "repo", "body");
    pullAt(given).body = given.body;
    return "";
  }
  const jobsOf = ({ repo, number }) => (value.views[repo]?.[0]?.statusCheckRollup ?? []).filter((check) => check.detailsUrl?.includes(`/runs/${number}/`));
  if (`${group} ${command}` === "run view") {
    const given = required(numbered({ repo: text, "log-failed": { type: "boolean" } }), "repo", "log-failed");
    const checks = jobsOf(given);
    if (!checks.length) throw new Error(`failed to get run: HTTP 404: Not Found (run ${given.number})`);
    if (checks.some((check) => check.status !== "COMPLETED")) throw new Error(`run ${given.number} is still in progress; logs will be available when it is complete`);
    if (value.ci[given.repo]) return value.ci[given.repo].log; // jobsOf knows only the run of the commit seen last
    const logs = value.logs[given.repo] ?? [];
    const log = (logs.length > 1 ? logs.shift() : logs[0]) ?? "";
    if (log.fail) throw new Error(log.fail);
    return log;
  }
  if (`${group} ${command}` === "run rerun") {
    const given = required(numbered({ repo: text, failed: { type: "boolean" } }), "repo", "failed");
    const checks = jobsOf(given);
    if (!checks.length || checks.some((check) => check.status !== "COMPLETED")) throw new Error(`run ${given.number} cannot be rerun; This workflow is already running`);
    if (value.ci[given.repo]) {
      runCi(value, remotes, given.repo, value.seen[given.repo]);
      return "";
    }
    const next = value.reruns[given.repo]?.shift();
    if (next) value.views[given.repo] = next;
    return "";
  }
  if (`${group} ${command}` === "pr create") {
    const { repo, base, head, title, body, draft } = required(
      options({ draft: { type: "boolean" }, repo: text, base: text, head: text, title: text, body: text }), "repo", "base", "head", "title", "body");
    if (value.pulls.some((pull) => pull.repo === repo && pull.head === head && pull.state === "OPEN")) throw new Error(`a pull request for branch "${head}" already exists`);
    const headRefOid = branchHead(repo, head);
    if (!headRefOid) throw new Error("Head sha can't be blank, Base sha can't be blank");
    if (git(repo, "rev-list", "--count", `refs/heads/${base}..${headRefOid}`) === "0") throw new Error(`No commits between ${base} and ${head}`);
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
      const said = answer(value, remotes, args);
      if (said) console.log(said);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  });
}
