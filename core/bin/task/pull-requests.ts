// The pull request of a task's branch, asked from GitHub through `gh`. The repositories of a
// workspace belong to different accounts, so a repository may name its `account`: the token of
// that account is fetched with `gh auth token --user` and goes only into the environment of the
// one `gh pr list` call. It is never printed, never part of an error and never written, and
// `gh auth switch` is never used. Every failure becomes "unknown"; nothing here throws.
import { isObject } from "../shared/files.ts";
import { runProgram } from "../shared/program.ts";
import type { RepositoryEntry } from "../workspace/config.ts";

export type PullState = "open" | "draft" | "merged" | "closed" | "none" | "unknown";

export type PullInfo = { repository: string; state: PullState; number?: number; url?: string };

/** How the programs are started. */
export type Run = typeof runProgram;

export const GH_TIMEOUT_MS = 10_000;

/**
 * A GitHub login as workspace.json allows it (validAccount in workspace/config.ts, which the
 * installed task script cannot import). Checked again here because the login becomes a
 * command line argument.
 */
export const safeAccount = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/.test(value);

/** owner/name of a github.com remote URL; null for any other host or a local path. */
export function githubSlug(url: string): string | null {
  const match = /^(?:https?:\/\/(?:[^/@]+@)?|ssh:\/\/git@|git@)github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url);
  return match ? `${match[1]}/${match[2]}` : null;
}

/** Fetches and remembers the token of each account for one call of the list. */
export function tokenSource(run: Run = runProgram, cwd?: string) {
  const tokens = new Map<string, Promise<string | null>>();
  async function ask(account: string) {
    try {
      const result = await run("gh", ["auth", "token", "--user", account], { timeout: GH_TIMEOUT_MS, cwd, env: process.env });
      return (result.status === 0 && result.stdout.trim()) || null;
    } catch {
      return null;
    }
  }
  return (account: string): Promise<string | null> => {
    const token = tokens.get(account) ?? ask(account);
    tokens.set(account, token);
    return token;
  };
}

function parsePull(stdout: string): Omit<PullInfo, "repository"> {
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed)) return { state: "unknown" };
  if (!parsed.length) return { state: "none" };
  const [pull] = parsed as unknown[];
  if (!isObject(pull) || typeof pull.number !== "number") return { state: "unknown" };
  const state = pull.state === "MERGED" ? "merged" : pull.state === "CLOSED" ? "closed"
    : pull.state === "OPEN" ? (pull.isDraft === true ? "draft" : "open") : "unknown";
  return { state, number: pull.number, ...(typeof pull.url === "string" ? { url: pull.url } : {}) };
}

/**
 * The pull request of `branch` in a repository, or null when the repository is not on
 * github.com (nothing to ask). With an account, the token of exactly that account is used;
 * when it cannot be fetched the answer is unknown, never another account's token.
 */
export async function pullRequest(
  repository: RepositoryEntry,
  branch: string,
  { run = runProgram, cwd, token = tokenSource(run, cwd) }: { run?: Run; cwd?: string; token?: ReturnType<typeof tokenSource> } = {},
): Promise<PullInfo | null> {
  const slug = githubSlug(repository.url);
  if (!slug) return null;
  const unknown: PullInfo = { repository: repository.name, state: "unknown" };
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (repository.account !== undefined) {
    const value = safeAccount(repository.account) ? await token(repository.account) : null;
    if (!value) return unknown;
    env.GH_TOKEN = value;
  }
  try {
    const result = await run("gh", [
      "pr", "list", "--repo", slug, "--head", branch, "--state", "all", "--limit", "1", "--json", "number,state,isDraft,url",
    ], { timeout: GH_TIMEOUT_MS, env, cwd });
    if (result.status !== 0) return unknown;
    return { repository: repository.name, ...parsePull(result.stdout) };
  } catch {
    return unknown;
  }
}
