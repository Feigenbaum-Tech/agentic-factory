// Team workspace configuration (PRD addendum A3, R13-R14): default root, repository
// validation, flag parsing, folder and clone plan, INDEX.md rendering.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";

import { findSelf, isoWithOffset, validBranch, validIndexFile, validUrl } from "../core/bin/workspace.ts";
import { InvalidRecord } from "../lib/state/errors.ts";
import { loadLocalPreferences } from "../lib/state/preferences.ts";
import { resolveLocation } from "../lib/worktree-config.ts";
import {
  defaultBranch,
  defaultRoot,
  deriveName,
  describeSkippedAreas,
  describeWorkspace,
  mergeRepositories,
  ORIENTATION_PATH,
  ORIENTATION_SKIP_NOTE,
  appendOrientation,
  orientationSection,
  orientationText,
  parseRepositoryFlag,
  planFolders,
  planRepositories,
  proposeBranch,
  proposeRepository,
  readWorkspace,
  renderIndex,
  roleChangePlan,
  serializeWorkspace,
  targetRepository,
  teamWrites,
  validateRepositories,
} from "../lib/workspace-config.ts";
import { BUNDLE } from "./fixtures/workspace-repos.mjs";

const entry = (name, role = "reference", url = `https://git.example/${name}.git`, branch = "main") => ({ name, url, branch, role });

let scratch;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "agentic-factory-wsconfig-")));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("default root and location", () => {
  test("a Documentation Repo is its own default workspace root; an own one has the parent of repos/, elsewhere none", () => {
    for (const path of ["/w/team/repos/docs", "/w/docs"]) assert.equal(defaultRoot(path, "documentation"), path);
    assert.equal(defaultRoot("/w/team/repos/product-a", "own"), "/w/team");
    assert.equal(defaultRoot("/w/team/product-a", "own"), null);
    assert.equal(defaultRoot("/w/team/refs/product-a", "own"), null);
  });

  test("workspace worktrees lie in <root>/worktrees/<repository>", () => {
    assert.equal(
      resolveLocation({ root: "/w/team/repos/product-a", worktreesDir: ".claude", location: "workspace", base: "/w/team" }),
      "/w/team/worktrees/product-a",
    );
    assert.equal(
      resolveLocation({ root: "/elsewhere/checkout", worktreesDir: ".claude", location: "workspace", base: "/w/team", repository: "product-a" }),
      "/w/team/worktrees/product-a",
    );
    assert.throws(() => resolveLocation({ root: "/w/x", worktreesDir: ".claude", location: "workspace" }), InvalidRecord);
  });

  test("local preferences require an absolute workspace_root for the workspace location", () => {
    mkdirSync(join(scratch, ".agentic-factory"));
    const path = join(scratch, ".agentic-factory/local.json");
    writeFileSync(path, '{"host":"claude-code","worktree_location":"workspace","worktree_base":null,"workspace_root":"/w/team"}');
    assert.deepEqual(loadLocalPreferences(scratch), {
      host: "claude-code", worktree_location: "workspace", worktree_base: null, workspace_root: "/w/team",
    });
    for (const bad of ['{"worktree_location":"workspace"}', '{"workspace_root":"relative/dir"}', '{"workspace_root":null}']) {
      writeFileSync(path, bad);
      assert.throws(() => loadLocalPreferences(scratch), InvalidRecord, bad);
    }
  });
});

describe("repository validation", () => {
  test("accepts remote, scp-like, file:// and absolute local URLs", () => {
    for (const url of [
      "https://git.example/a.git", "ssh://git@git.example/a.git", "git@git.example:team/a.git", "file:///srv/git/a.git",
      "/srv/git/a.git", "C:\\repos\\a",
    ]) {
      assert.ok(validUrl(url), url);
    }
  });

  test("rejects relative local paths, options and control characters as URLs", () => {
    for (const url of ["", "a.git", "./a", "../a", "-u/evil", "--upload-pack=x", "https://git.example/a\n", " /srv/a"]) {
      assert.equal(validUrl(url), false, JSON.stringify(url));
    }
  });

  test("branch names follow the Git branch rules that matter before git check-ref-format", () => {
    for (const branch of ["main", "release/1.0", "feature-x"]) assert.ok(validBranch(branch), branch);
    for (const branch of ["", "-x", "a..b", "a b", "a~1", "a:b", "x.lock", "/x", "x/", "a@{1}"]) {
      assert.equal(validBranch(branch), false, branch);
    }
  });

  test("index_file: valid names, invalid names, round trip, no field without it", () => {
    for (const name of ["WORKSPACE.md", "map.md", "Workspace-Map.MD", "a.b.md"]) assert.ok(validIndexFile(name), name);
    for (const name of ["", "x", "x.txt", ".md/", "a/b.md", "a\\b.md", "../x.md", "index.md", "INDEX.md", "Index.Md", "README.md", "readme.MD", "*.md", "a*.md", "!x.md", "#x.md", ".hidden.md", "a b.md", "a\nb.md", "a\n/x.md", "[a].md", "a?.md", 5, null]) {
      assert.equal(validIndexFile(name), false, String(name));
    }
    const repositories = [entry("product-a", "own")];
    const withName = { index_file: "WORKSPACE.md", repositories };
    assert.deepEqual(validateRepositories(withName), withName);
    assert.throws(() => validateRepositories({ index_file: "index.md", repositories }), InvalidRecord);
    assert.throws(() => validateRepositories({ index_file: "a/b.md", repositories }), InvalidRecord);
    assert.throws(() => validateRepositories({ index_file: "x.md", repositories, other: 1 }), InvalidRecord);
    const bytes = serializeWorkspace({ indexFile: "WORKSPACE.md", repositories });
    assert.equal(bytes.toString(), `${JSON.stringify(withName, null, 2)}\n`);
    mkdirSync(join(scratch, ".agentic-factory"), { recursive: true });
    writeFileSync(join(scratch, ".agentic-factory", "workspace.json"), bytes);
    assert.deepEqual(readWorkspace(scratch), withName);
  });

  test("without index_file serializeWorkspace writes the 1.4.0 bytes", () => {
    const repositories = [entry("product-a", "own"), entry("producer-x")];
    const legacy = `${JSON.stringify({ repositories }, null, 2)}\n`;
    assert.equal(serializeWorkspace({ repositories }).toString(), legacy);
    assert.equal(serializeWorkspace({ indexFile: undefined, repositories }).toString(), legacy);
    assert.deepEqual(validateRepositories({ repositories }), { repositories });
  });

  test("normalizes a valid list", () => {
    const config = { repositories: [entry("product-a", "own"), entry("producer-x")] };
    assert.deepEqual(validateRepositories(config), config);
    assert.equal(
      serializeWorkspace(config).toString(),
      `${JSON.stringify(config, null, 2)}\n`,
    );
  });

  for (const [label, value] of [
    ["unknown top-level field", { repositories: [], hosts: [] }],
    ["missing list", {}],
    ["unknown entry field", { repositories: [{ ...entry("a"), path: "/x" }] }],
    ["missing entry field", { repositories: [{ name: "a", url: "/srv/a", role: "own" }] }],
    ["invalid name", { repositories: [entry("../a")] }],
    ["name with a space", { repositories: [entry("a b")] }],
    ["duplicate name (case-insensitive)", { repositories: [entry("Alpha", "own"), entry("alpha")] }],
    ["relative URL", { repositories: [entry("a", "own", "repos/a")] }],
    ["unknown role", { repositories: [entry("a", "mirror")] }],
    ["two documentation entries", { repositories: [entry("docs", "documentation"), entry("notes", "documentation")] }],
    ["invalid branch", { repositories: [entry("a", "own", "/srv/a", "a..b")] }],
  ]) {
    test(`rejects ${label}`, () => {
      assert.throws(() => validateRepositories(value), InvalidRecord);
    });
  }

  test("accepts one documentation entry next to own and reference entries", () => {
    const config = { repositories: [entry("team-docs", "documentation"), entry("product-a", "own"), entry("producer-x")] };
    assert.deepEqual(validateRepositories(config), config);
    assert.throws(
      () => validateRepositories({ repositories: [entry("a", "documentation"), entry("b", "documentation")] }),
      /at most one documentation repository may be listed \(a, b\)/,
    );
    assert.throws(() => validateRepositories({ repositories: [entry("a", "mirror")] }), /role must be documentation, own or reference/);
  });

  test("readWorkspace is null when absent and fails closed on duplicate keys", () => {
    assert.equal(readWorkspace(scratch), null);
    mkdirSync(join(scratch, ".agentic-factory"));
    writeFileSync(join(scratch, ".agentic-factory/workspace.json"), '{"repositories":[],"repositories":[]}');
    assert.throws(() => readWorkspace(scratch), InvalidRecord);
  });
});

describe("account", () => {
  const withAccount = (name, account, role = "own") => ({ ...entry(name, role), account });

  test("a workspace.json without account keeps its bytes", () => {
    const config = { repositories: [entry("product-a", "own"), entry("producer-x")] };
    const bytes = `${JSON.stringify(config, null, 2)}\n`;
    mkdirSync(join(scratch, ".agentic-factory"));
    writeFileSync(join(scratch, ".agentic-factory/workspace.json"), bytes);
    const read = readWorkspace(scratch);
    assert.equal(serializeWorkspace(read).toString(), bytes);
    assert.ok(read.repositories.every((item) => !("account" in item)));
  });

  test("an account is validated, kept and written after the other fields", () => {
    const config = { repositories: [withAccount("product-a", "ilc4pone84"), entry("producer-x")] };
    assert.deepEqual(validateRepositories(config), config);
    assert.equal(serializeWorkspace(config).toString(), `${JSON.stringify(config, null, 2)}\n`);
    assert.deepEqual(Object.keys(validateRepositories(config).repositories[0]), ["name", "url", "branch", "role", "account"]);
  });

  for (const account of ["", "-leading", "has space", "a/b", "x".repeat(40), "semi;colon", 7, null, "--token"]) {
    test(`rejects the account ${JSON.stringify(account)}`, () => {
      assert.throws(() => validateRepositories({ repositories: [{ ...entry("a", "own"), account }] }), /account must be a GitHub login/);
    });
  }

  test("adding, replacing and changing the role keep the account", () => {
    const base = [withAccount("a", "alice"), entry("b")];
    const added = mergeRepositories(base, [entry("c")]);
    assert.equal(added[0].account, "alice");
    const replaced = mergeRepositories(base, [entry("a", "own", "/srv/a2")]);
    assert.deepEqual([replaced[0].url, replaced[0].account], ["/srv/a2", "alice"]);
    const renamed = mergeRepositories(base, [{ ...base[0], role: "reference" }]);
    assert.deepEqual([renamed[0].role, renamed[0].account], ["reference", "alice"]);
    const changed = mergeRepositories(base, [withAccount("a", "bob")]);
    assert.equal(changed[0].account, "bob");
    assert.ok(!("account" in added[1]));
  });
});

describe("--workspace-repo flags", () => {
  test("parses name, URL, branch and role with defaults", () => {
    assert.deepEqual(parseRepositoryFlag("x=https://git.example/x.git"), entry("x"));
    assert.deepEqual(parseRepositoryFlag("x=https://git.example/x.git#develop:own"), entry("x", "own", "https://git.example/x.git", "develop"));
    assert.deepEqual(parseRepositoryFlag("x=git@git.example:team/x.git:reference"), entry("x", "reference", "git@git.example:team/x.git"));
    assert.deepEqual(parseRepositoryFlag("x=file:///srv/x.git#main"), entry("x", "reference", "file:///srv/x.git"));
    assert.deepEqual(parseRepositoryFlag("x=https://git.example/x.git:documentation"), entry("x", "documentation"));
    assert.deepEqual(parseRepositoryFlag("x=git@git.example:team/x.git#trunk:documentation"), entry("x", "documentation", "git@git.example:team/x.git", "trunk"));
  });

  test("a missing role is own in a documentation workspace and reference otherwise (D4)", () => {
    const flag = "x=https://git.example/x.git";
    assert.equal(parseRepositoryFlag(flag, undefined, { documentation: true }).role, "own");
    assert.equal(parseRepositoryFlag(flag, undefined, { documentation: false }).role, "reference");
    assert.equal(parseRepositoryFlag(`${flag}:reference`, undefined, { documentation: true }).role, "reference");
    assert.equal(parseRepositoryFlag(`${flag}#dev:own`, undefined, { documentation: false }).role, "own");
  });

  test("local paths become absolute against the working directory", () => {
    assert.deepEqual(parseRepositoryFlag("x=../remotes/x.git", "/w/team/repos/a"), entry("x", "reference", "/w/team/repos/remotes/x.git"));
  });

  test("rejects missing names, URLs and invalid values", () => {
    for (const value of ["https://git.example/x.git", "=x", "x=", "x=#main", "bad name=/srv/x", "x=/srv/x#a..b"]) {
      assert.throws(() => parseRepositoryFlag(value), InvalidRecord, value);
    }
  });

  test("merging replaces entries by name and appends new ones", () => {
    const merged = mergeRepositories([entry("a", "own"), entry("b")], [entry("b", "reference", "/srv/b2"), entry("c")]);
    assert.deepEqual(merged.map((item) => [item.name, item.url]), [["a", "https://git.example/a.git"], ["b", "/srv/b2"], ["c", "https://git.example/c.git"]]);
  });
});

describe("folder and clone plan", () => {
  test("lists missing folders and the action per repository", () => {
    const workspace = join(scratch, "team");
    const target = join(workspace, "repos", "product-a");
    execFileSync("git", ["init", "-q", "-b", "main", target]);
    mkdirSync(join(workspace, "refs", "present"), { recursive: true });
    assert.deepEqual(planFolders(workspace), [join(workspace, "worktrees")]);
    const repositories = [entry("product-a", "own"), entry("present"), entry("missing")];
    assert.deepEqual(
      planRepositories(workspace, target, repositories).map(({ entry: item, path, action }) => [item.name, path, action]),
      [
        ["product-a", target, "this repository"],
        ["present", join(workspace, "refs", "present"), "fast-forward"],
        ["missing", join(workspace, "refs", "missing"), "clone"],
      ],
    );
    const preview = describeWorkspace(workspace, target, repositories);
    assert.match(preview, /this repository: product-a \(own, main\) at .*product-a\n/);
    assert.match(preview, /clone: missing \(reference, main\): git clone --branch main -- https:\/\/git\.example\/missing\.git .*refs\/missing/);
    assert.doesNotMatch(preview, /never moved/);
  });

  test("a target outside repos/ is reported, never moved", () => {
    const target = join(scratch, "checkout", "product-a");
    execFileSync("git", ["init", "-q", "-b", "main", target]);
    const preview = describeWorkspace(join(scratch, "team"), target, [entry("product-a", "own")]);
    assert.match(preview, /this repository: product-a \(own, main\) at .*checkout\/product-a; not in .*team\/repos, recorded in INDEX\.md, never moved/);
    assert.match(preview, /Workspace folders to create: .*team, .*team\/repos, .*team\/refs, .*team\/worktrees/);
  });

  test("the target entry uses the origin URL, else the absolute path, and the current branch", () => {
    const target = join(scratch, "product-a");
    execFileSync("git", ["init", "-q", "-b", "trunk", target]);
    assert.deepEqual(targetRepository(target), { name: "product-a", url: target, branch: "trunk", role: "own" });
    execFileSync("git", ["-C", target, "remote", "add", "origin", "git@git.example:team/product-a.git"]);
    assert.equal(targetRepository(target).url, "git@git.example:team/product-a.git");
    assert.equal(targetRepository(target, "documentation").role, "documentation");
    assert.throws(() => targetRepository(target, "reference"), InvalidRecord);
  });

  test("findSelf prefers the documentation entry and matches own entries as before", () => {
    const workspace = join(scratch, "team");
    const docs = join(workspace, "repos", "team-docs");
    execFileSync("git", ["init", "-q", "-b", "main", docs]);
    const root = realpathSync(docs);
    const listed = [entry("product-a", "own"), entry("team-docs", "documentation"), entry("producer-x")];
    assert.equal(findSelf(listed, root, workspace).name, "team-docs");
    assert.equal(findSelf([entry("team-docs", "own"), entry("producer-x")], root, workspace).name, "team-docs", "1.1.0 own entry");
    assert.equal(findSelf([entry("team-docs"), entry("product-a", "own")], root, workspace), null, "a reference entry is never self");
    const preview = describeWorkspace(workspace, root, listed);
    assert.match(preview, /this repository: team-docs \(documentation, main\) at /);
    assert.match(preview, /clone: product-a \(own, main\): git clone --branch main -- https:\/\/git\.example\/product-a\.git .*repos\/product-a/);
  });
});

describe("knowledge bundle of a documentation repository", () => {
  // A host without an orientation file.
  const docsEntry = entry("team-docs", "documentation");
  const root = () => join(scratch, "team-docs");

  test("a new documentation repository gets the bundle once", () => {
    mkdirSync(root());
    const { writes, skipped } = teamWrites(root(), docsEntry, null, "none");
    assert.deepEqual([...writes.keys()].sort(), [...BUNDLE].sort());
    assert.deepEqual(skipped, []);
    assert.match(writes.get("index.md").toString(), /^---\nokf_version: "0\.3"\ntitle: "team-docs"\n/);
    for (const [path, content] of writes) assert.doesNotMatch(content.toString(), /\{\{|x-hs-/, path);
    assert.equal(teamWrites(root(), docsEntry, { repositories: [entry("team-docs", "own")] }, "none").writes.size, BUNDLE.length, "own becomes documentation");
  });

  test("nothing is proposed for own repositories, no target entry or an already listed documentation repository", () => {
    mkdirSync(join(root(), "knowledge"), { recursive: true });
    for (const [self, previous] of [[entry("team-docs", "own"), null], [null, null], [docsEntry, { repositories: [docsEntry] }]]) {
      const { writes, skipped } = teamWrites(root(), self, previous, "none");
      assert.deepEqual([writes.size, skipped], [0, []]);
    }
  });

  test("an area that exists as folder, file or symlink is left out as a whole and named", () => {
    mkdirSync(join(root(), "knowledge"), { recursive: true });
    writeFileSync(join(root(), "templates"), "a file\n");
    writeFileSync(join(root(), "index.md"), "ours\n");
    symlinkSync(join(scratch, "nowhere"), join(root(), "projects"));
    const { writes, skipped } = teamWrites(root(), docsEntry, null, "none");
    assert.deepEqual([...writes.keys()].sort(), ["log.md", "tasks/index.md"]);
    assert.deepEqual([...skipped].sort(), ["index.md", "knowledge", "projects", "templates"]);
  });

  test("the links of the new index.md work next to folders the team already has", () => {
    const areas = ["knowledge", "projects", "tasks", "templates"];
    for (const area of areas) mkdirSync(join(root(), area), { recursive: true });
    const { writes } = teamWrites(root(), docsEntry, null, "none");
    const links = [...writes.get("index.md").toString().matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1]);
    assert.equal(links.length, areas.length + 1);
    for (const link of links) assert.ok(writes.has(link) || existsSync(join(root(), link)), link);
  });

  test("only skipped templates come with the hint that the orientation file names them", () => {
    const line = (area) => `skipped: ${area} already exists and stays unchanged; setup adds no bundle files there`;
    assert.equal(describeSkippedAreas(["knowledge", "templates"]),
      `${line("knowledge")}\n${line("templates")}. The orientation file names templates/README.md: put the rules of your bundle there\n`);
    assert.equal(describeSkippedAreas([]), "");
  });
});

describe("orientation file of a documentation repository", () => {
  const docsEntry = entry("team-docs", "documentation");
  /** The orientation file in the separate layout, with the default map name. */
  const SEPARATE_TEXT = readFileSync(new URL("./fixtures/orientation-separate.md", import.meta.url));
  let place;

  beforeEach(() => {
    place = { workspaceRoot: scratch, indexFile: "INDEX.md" };
  });

  test("the host's orientation file is proposed once, next to the bundle", () => {
    const root = join(scratch, "repos", "team-docs");
    mkdirSync(root, { recursive: true });
    assert.equal(ORIENTATION_PATH["claude-code"], "CLAUDE.md");
    const { writes } = teamWrites(root, docsEntry, null, "claude-code", place);
    assert.deepEqual([...writes.keys()], [...BUNDLE, "CLAUDE.md"]);
    assert.deepEqual(writes.get("CLAUDE.md"), SEPARATE_TEXT);
    const text = writes.get("CLAUDE.md").toString();
    assert.match(text, /^# Team Workspace Orientation\n/);
    for (const pointer of ["`../../INDEX.md`", "workspace.ts status", "`CLAUDE.md`, `AGENTS.md` or README",
      "Another task's worktree", "task.ts start <slug>",
      "`knowledge/`", "`okf-generate`", "`okf-consume`"]) {
      assert.ok(text.includes(pointer), pointer);
    }
    assert.doesNotMatch(text, /team-docs|product-a/, "the template names no repository");
    assert.equal(teamWrites(root, docsEntry, { repositories: [entry("team-docs", "own")] }, "claude-code", place).writes.size, BUNDLE.length + 1, "own becomes documentation");
  });

  test("each host's orientation file comes from ORIENTATION_PATH", () => {
    assert.deepEqual({ ...ORIENTATION_PATH }, { "claude-code": "CLAUDE.md", "copilot-vscode": "AGENTS.md", "codex-cli": "AGENTS.md" });
    for (const [host, path] of Object.entries(ORIENTATION_PATH)) {
      const root = join(scratch, "repos", host);
      mkdirSync(root, { recursive: true });
      const { writes } = teamWrites(root, docsEntry, null, host, place);
      assert.deepEqual([...writes.keys()], [...BUNDLE, path], host);
      assert.deepEqual(writes.get(path), SEPARATE_TEXT, host);
    }
  });

  test("the paths fit the place of the repository in its workspace and the name of the map", () => {
    const text = (root, indexFile = "INDEX.md") => orientationText({ root, workspaceRoot: scratch, indexFile });
    const paths = (content) => [...content.matchAll(/`([^`]*(?:\.md|knowledge\/|<repository>\/|worktrees\/|<slug>\/))`/g)].map((match) => match[1])
      .filter((path) => !["CLAUDE.md", "AGENTS.md", "tasks/<slug>/"].includes(path));
    const separate = join(scratch, "repos", "team-docs");
    assert.equal(text(separate), SEPARATE_TEXT.toString());
    assert.equal(text(separate, "WORKSPACE.md"), SEPARATE_TEXT.toString().replace("INDEX.md", "WORKSPACE.md"));
    for (const indexFile of ["INDEX.md", "WORKSPACE.md"]) {
      const root = text(scratch, indexFile);
      assert.match(root, /repository's root, which is the workspace root itself\.\n/);
      assert.deepEqual(paths(root), [indexFile, "repos/<repository>/", "refs/<repository>/", "knowledge/", "projects/<slug>/project.md", "templates/README.md",
        "worktrees/", "worktrees/", "worktrees/<repository>/<slug>/"]);
      assert.doesNotMatch(root, /\.\.\/|\{\{|undefined/);
    }
    // The team shares the file: a checkout of one member next to the workspace does not show in it.
    const beside = orientationText({ root: join(scratch, "docs"), workspaceRoot: join(scratch, "ws"), indexFile: "INDEX.md" });
    assert.equal(beside, SEPARATE_TEXT.toString());
  });

  test("a section appended in root layout has its paths too", () => {
    writeFileSync(join(scratch, "AGENTS.md"), "# Agent Rules\n");
    const append = teamWrites(scratch, docsEntry, null, "codex-cli", { workspaceRoot: scratch, indexFile: "WORKSPACE.md" }).writes.get("AGENTS.md");
    const text = append.content.toString();
    assert.ok(text.startsWith("# Agent Rules\n\n## Team Workspace Orientation\n"), text);
    assert.ok(text.includes("`WORKSPACE.md`") && text.includes("`repos/<repository>/`"), text);
    assert.doesNotMatch(text, /\.\.\/|\{\{/);
  });

  test("an existing AGENTS.md gets the optional append for Copilot and Codex, but not for Claude Code", () => {
    const own = Buffer.from("# Agent Rules\n");
    for (const host of ["copilot-vscode", "codex-cli"]) {
      const root = join(scratch, "repos", host);
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, "AGENTS.md"), own);
      const append = teamWrites(root, docsEntry, null, host, place).writes.get("AGENTS.md");
      assert.equal(append.optional, true, host);
      assert.equal(append.note, ORIENTATION_SKIP_NOTE, host);
      assert.ok(append.content.equals(appendOrientation(own, { root, ...place })), host);
    }
    const root = join(scratch, "repos", "claude");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "AGENTS.md"), own);
    assert.deepEqual([...teamWrites(root, docsEntry, null, "claude-code", place).writes.keys()], [...BUNDLE, "CLAUDE.md"], "Claude Code creates CLAUDE.md, AGENTS.md stays");
  });

  test("an existing orientation file gets an optional append that keeps its bytes as prefix", () => {
    const root = join(scratch, "repos", "team-docs");
    mkdirSync(root, { recursive: true });
    const own = Buffer.from("# Our Rules\n\nKeep it short.\n");
    writeFileSync(join(root, "CLAUDE.md"), own);
    const { writes } = teamWrites(root, docsEntry, null, "claude-code", place);
    assert.deepEqual([...writes.keys()], [...BUNDLE, "CLAUDE.md"]);
    const append = writes.get("CLAUDE.md");
    assert.equal(append.optional, true);
    assert.equal(append.note, ORIENTATION_SKIP_NOTE);
    assert.ok(append.content.subarray(0, own.length).equals(own), "existing bytes stay the prefix");
    assert.ok(append.content.equals(appendOrientation(own, { root, ...place })));
    const added = append.content.subarray(own.length).toString();
    assert.match(added, /^\n## Team Workspace Orientation\n/, "one blank line, then a second-level section");
    assert.doesNotMatch(added, /^# /m, "no second top-level heading");
    assert.ok(added.includes("appended this section once"));
    assert.ok(added.includes("`../../INDEX.md`"));
  });

  test("the append separates a file without a final newline and fills an empty file", () => {
    const at = { root: join(scratch, "repos", "team-docs"), ...place };
    const section = orientationSection(at);
    assert.ok(appendOrientation(Buffer.from("no newline"), at).equals(Buffer.concat([Buffer.from("no newline\n\n"), section])));
    assert.ok(appendOrientation(Buffer.alloc(0), at).equals(section));
  });

  test("a symlinked or folder orientation path is left alone", () => {
    const root = join(scratch, "repos", "team-docs");
    mkdirSync(join(root, "CLAUDE.md"), { recursive: true });
    assert.deepEqual([...teamWrites(root, docsEntry, null, "claude-code", place).writes.keys()], BUNDLE);
    const linked = join(scratch, "repos", "linked");
    mkdirSync(linked, { recursive: true });
    writeFileSync(join(scratch, "elsewhere.md"), "outside\n");
    symlinkSync(join(scratch, "elsewhere.md"), join(linked, "CLAUDE.md"));
    assert.deepEqual([...teamWrites(linked, docsEntry, null, "claude-code", place).writes.keys()], BUNDLE);
  });

  test("an existing orientation file gets no append on a rerun", () => {
    const root = join(scratch, "repos", "team-docs");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "CLAUDE.md"), "our own\n");
    assert.equal(teamWrites(root, docsEntry, { repositories: [docsEntry] }, "claude-code", place).writes.size, 0, "a declined append is not asked again");
  });

  test("nothing is proposed for own repositories, no target entry, a rerun or a host without a mapping", () => {
    const root = join(scratch, "repos", "team-docs");
    mkdirSync(root, { recursive: true });
    assert.equal(teamWrites(root, entry("team-docs", "own"), null, "claude-code", place).writes.size, 0);
    assert.equal(teamWrites(root, null, null, "claude-code", place).writes.size, 0);
    assert.equal(teamWrites(root, docsEntry, { repositories: [docsEntry] }, "claude-code", place).writes.size, 0, "a removed file stays removed");
    assert.deepEqual([...teamWrites(root, docsEntry, null, "unknown-host", place).writes.keys()], BUNDLE);
    assert.deepEqual([...teamWrites(root, docsEntry, null, "toString", place).writes.keys()], BUNDLE, "no prototype key");
  });
});

describe("INDEX.md", () => {
  test("renders a table with paths, commits, rules and repositories outside repos/", () => {
    const rows = [
      { ...entry("product-a", "own"), path: "/elsewhere/product-a", commit: "a".repeat(40) },
      { ...entry("producer-x"), path: "/w/team/refs/producer-x", commit: null },
    ];
    const text = renderIndex("/w/team", rows, "2026-11-12T10:00:00+01:00");
    assert.match(text, /^# Team Workspace\n/);
    assert.match(text, /at 2026-11-12T10:00:00\+01:00\./);
    assert.match(text, /\| product-a \| own \| `\/elsewhere\/product-a` \| main \| `a{40}` \| https:\/\/git\.example\/product-a\.git \|/);
    assert.match(text, /\| producer-x \| reference \| `\/w\/team\/refs\/producer-x` \| main \| missing \|/);
    assert.match(text, /Own repository `product-a` lies outside `repos\/`: `\/elsewhere\/product-a`\./);
    assert.match(text, /from its root a reference\n {2}repository is `\.\.\/\.\.\/\.\.\/refs\/<repository>\/`/);
    assert.equal(renderIndex("/w/team", rows, "t"), renderIndex("/w/team", rows, "t"), "deterministic");
    assert.doesNotMatch(text, /documentation/, "a 1.1.0 workspace index is unchanged");
    assert.doesNotMatch(text, /Search only the local clones/, "no search-scope rule without a documentation repository");
  });

  test("a documentation repository shows its role and the task and code rules", () => {
    const rows = [
      { ...entry("team-docs", "documentation"), path: "/w/team/repos/team-docs", commit: "b".repeat(40) },
      { ...entry("product-a", "own"), path: "/w/team/repos/product-a", commit: null },
    ];
    const text = renderIndex("/w/team", rows, "t");
    assert.match(text, /\| team-docs \| documentation \| `\/w\/team\/repos\/team-docs` \| main \| `b{40}` \|/);
    assert.match(text, /\| product-a \| own \| `\/w\/team\/repos\/product-a` \|/);
    assert.match(text, /`\.agentic-factory\/workspace\.json` in the\ndocumentation repository,/);
    assert.match(text, /- `team-docs` is the documentation repository: task artifacts live in\n {2}`repos\/team-docs\/tasks\/<slug>\/` on its `main` branch, never in a task worktree\./);
    assert.match(text, /- Code changes happen only in `worktrees\/<repository>\/<slug>\/` of a code repository;/);
    assert.match(text, /- Search only the local clones and worktrees under this workspace root \(`repos\/`,\n {2}`refs\/`, `worktrees\/`\), never parent folders, other workspaces or repository remote\n {2}URLs: no `git --git-dir=<remote>` and no fetch for research\./);
    assert.match(text, /found there as not in this workspace\.\n- Another task's worktree is out of scope unless the user names it\.\n/);
    assert.doesNotMatch(text, /lies outside/);
    const outside = renderIndex("/w/team", [{ ...rows[0], path: "/elsewhere/team-docs" }], "t");
    assert.match(outside, /Documentation repository `team-docs` lies outside `repos\/`: `\/elsewhere\/team-docs`\./);
  });

  test("in root layout the search scope is for code, not for the knowledge in the same root", () => {
    const text = renderIndex("/w/team", [{ ...entry("team-docs", "documentation"), path: "/w/team", commit: null }], "t", { rootLayout: true });
    assert.match(text, /- Search code only in `repos\/`, `refs\/` and `worktrees\/` under this root,/);
    assert.match(text, /Report code not found there as not in this workspace\./);
  });

  test("timestamps carry a numeric offset", () => {
    assert.match(isoWithOffset(new Date()), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  });
});

describe("repository proposal from a URL (R7)", () => {
  const gitIn = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

  test("the branch is the remote default branch from git ls-remote (AC-04)", async () => {
    const bare = join(scratch, "remote.git");
    gitIn("init", "-q", "--bare", "-b", "trunk", bare);
    const seed = join(scratch, "seed");
    gitIn("init", "-q", "-b", "trunk", seed);
    writeFileSync(join(seed, "README.md"), "x\n");
    gitIn("-C", seed, "add", "-A");
    gitIn("-C", seed, "-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
    gitIn("-C", seed, "push", "-q", bare, "trunk");
    assert.deepEqual(await proposeBranch(bare), { branch: "trunk", source: "remote", detail: "" });
    assert.equal(await defaultBranch(bare), "trunk");
  });

  test("a failing git ls-remote proposes main (AC-05)", async () => {
    const proposal = await proposeBranch(join(scratch, "missing.git"));
    assert.equal(proposal.branch, "main");
    assert.equal(proposal.source, "fallback");
    assert.match(proposal.detail, /missing\.git/);
    assert.equal(await defaultBranch(join(scratch, "missing.git")), null);
  });

  test("an empty remote proposes main and is marked empty", async () => {
    const bare = join(scratch, "empty.git");
    gitIn("init", "-q", "--bare", bare);
    assert.deepEqual(await proposeBranch(bare), { branch: "main", source: "empty", detail: "" });
  });

  test("name derives from the URL and the role defaults to reference", () => {
    assert.deepEqual(proposeRepository("https://git.example/team/lib-x.git", "dev"),
      { name: "lib-x", url: "https://git.example/team/lib-x.git", branch: "dev", role: "reference" });
    assert.equal(proposeRepository("https://git.example/team/-x", "main").name, null);
    assert.equal(proposeRepository("https://git.example/team/lib-x.git", "dev", { documentation: true }).role, "own");
    assert.equal(proposeRepository("https://git.example/team/lib-x.git", "dev", { documentation: false }).role, "reference");
    assert.equal(deriveName("git@git.example:team/lib-x"), "lib-x");
  });
});

describe("roleChangePlan (D5, D6)", () => {
  const run = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@e.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@e.invalid" } });
  const cloneAt = (folder, name) => {
    const path = join(scratch, folder, name);
    mkdirSync(path, { recursive: true });
    run(path, "init", "-q", "-b", "main");
    writeFileSync(join(path, "README.md"), "x\n");
    run(path, "add", "-A");
    run(path, "commit", "-q", "-m", "init");
    return path;
  };

  test("a clean clone moves between refs/ and repos/; a missing clone has nothing to move", () => {
    const from = cloneAt("refs", "lib");
    const plan = roleChangePlan(scratch, entry("lib", "reference"), "own");
    assert.deepEqual(plan, { name: "lib", role: "own", move: { from, to: join(scratch, "repos", "lib") }, blocked: null });
    assert.deepEqual(roleChangePlan(scratch, entry("none", "own"), "reference"), { name: "none", role: "reference", move: null, blocked: null });
  });

  test("a dirty clone, a linked worktree, an occupied target and a same role block it", () => {
    const dirty = cloneAt("refs", "dirty");
    writeFileSync(join(dirty, "new.txt"), "x\n");
    assert.match(roleChangePlan(scratch, entry("dirty", "reference"), "own").blocked, /uncommitted changes/);
    const linked = cloneAt("repos", "linked");
    run(linked, "worktree", "add", "-q", "-b", "task", join(scratch, "worktrees", "linked", "task"));
    assert.match(roleChangePlan(scratch, entry("linked", "own"), "reference").blocked, /1 linked worktree/);
    cloneAt("refs", "both");
    cloneAt("repos", "both");
    assert.match(roleChangePlan(scratch, entry("both", "reference"), "own").blocked, /already exists/);
    assert.match(roleChangePlan(scratch, entry("both", "own"), "own").blocked, /already own/);
    assert.match(roleChangePlan(scratch, entry("doc", "documentation"), "own").blocked, /only own and reference/);
  });
});
