// User guide in docs/README.md and docs/NN-*.md: checks a Markdown linter cannot make.
// Relative links and their anchors resolve, images and diagrams carry an alternative
// text, diagrams are of a kind the guide allows, and every skill and command it names
// exists. The start page links every page, the README links the start page on top, and the
// setup page asks for the versions that agentic-factory check asks for.
// Diagrams are not rendered here.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { COMMANDS } from "../core/bin/daemon.ts";

const TOOLKIT = fileURLToPath(new URL("..", import.meta.url));
const read = (...parts) => readFileSync(join(TOOLKIT, ...parts), "utf8");
const START = "README.md";
const PAGES = readdirSync(join(TOOLKIT, "docs")).filter((name) => /^\d\d-.*\.md$/.test(name)).sort();

const TASK_COMMANDS = (() => {
  const usage = read("core", "bin", "task.ts").match(/^const USAGE =([\s\S]*?);$/m);
  assert.ok(usage, "task.ts has a USAGE constant");
  return [...usage[1].matchAll(/task\.ts ([a-z]+)/g)].map((match) => match[1]);
})();

/** Commands of Claude Code itself that the guide names. */
const BUILT_IN = ["mcp"];

/** The text outside of fenced code blocks, and the blocks with their language. */
function parse(markdown) {
  const prose = [];
  const blocks = [];
  let open;
  for (const line of markdown.split("\n")) {
    const fence = line.match(/^\s*(`{3,}|~{3,})\s*(\S*)/);
    if (!open && fence) blocks.push(open = { fence: fence[1], language: fence[2], lines: [] });
    else if (open && fence?.[1].startsWith(open.fence) && !fence[2]) open = undefined;
    else (open ? open.lines : prose).push(line);
  }
  return { prose: prose.join("\n"), blocks: blocks.map(({ language, lines }) => ({ language, text: lines.join("\n") })) };
}

/** Anchors as GitHub builds them: letters keep their umlauts, a repeated heading gets -1. */
function anchorsOf(markdown) {
  const seen = new Map();
  return [...parse(markdown).prose.matchAll(/^#{1,6} +(.+?)[ #]*$/gm)].map(([, heading]) => {
    const text = heading.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
    const slug = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "").replaceAll(" ", "-");
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    return count ? `${slug}-${count}` : slug;
  });
}

/** Images and links outside of code. */
function linksOf(markdown) {
  const prose = parse(markdown).prose.replace(/`[^`\n]+`/g, "code");
  const images = [...prose.matchAll(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g)].map(([, alt, target]) => ({ alt, target }));
  const targets = [...prose.matchAll(/\]\(([^)\s]+)[^)]*\)/g)].map((match) => match[1]);
  return { images, targets };
}

/** Everything that is wrong on a page in docs/. */
function problemsOf(markdown, name = "page.md") {
  const { prose, blocks } = parse(markdown);
  const { images, targets } = linksOf(markdown);
  const problems = [];

  for (const target of targets.filter((target) => !/^[a-z]+:/i.test(target))) {
    const [path, anchor] = target.split("#");
    const file = path ? join(TOOLKIT, "docs", path) : undefined;
    if (file && !existsSync(file)) problems.push(`dead link ${target}`);
    else if (anchor !== undefined && !anchorsOf(file && path !== name ? readFileSync(file, "utf8") : markdown).includes(decodeURIComponent(anchor))) {
      problems.push(`dead anchor ${target}`);
    }
  }
  for (const { alt, target } of images) if (!alt.trim()) problems.push(`no alternative text for ${target}`);

  for (const { text } of blocks.filter(({ language }) => language === "mermaid")) {
    // Settings such as the layout can stand before the diagram.
    const kind = text.replace(/^---\n[\s\S]*?\n---\n/, "").trim().split(/\s/)[0];
    if (!["flowchart", "sequenceDiagram", "stateDiagram-v2"].includes(kind)) problems.push(`diagram of the kind ${kind}`);
    for (const key of ["accTitle", "accDescr"]) {
      // The text stands on the line of the colon, or in braces that can span lines.
      if (!new RegExp(`^\\s*${key}\\s*(:[^\\S\\n]*\\S|\\{\\s*[^\\s}])`, "m").test(text)) problems.push(`${kind} without ${key}`);
    }
  }

  const code = [...blocks.map(({ text }) => text), ...[...prose.matchAll(/`([^`\n]+)`/g)].map((match) => match[1])]
    .join("\n").replace(/<br\s*\/?>/g, " ");
  // A name behind a word, a placeholder or a * and one that goes on as a path is no skill: tasks/<slug>/, */gh, /etc/wsl.conf.
  for (const [, skill] of code.matchAll(/(?<![\w./<>~*-])\/([a-z][a-z0-9-]*)(?![\w/-]|\.\w)/g)) {
    if (!BUILT_IN.includes(skill) && !existsSync(join(TOOLKIT, "core", "skills", skill, "SKILL.md"))) problems.push(`unknown skill /${skill}`);
  }
  for (const [text, command] of code.matchAll(/agentic-factory ([a-z][a-z-]*)/g)) {
    if (!COMMANDS.includes(command)) problems.push(`unknown command ${text}`);
  }
  for (const [text, command] of code.matchAll(/task\.ts ([a-z][a-z-]*)/g)) {
    if (!TASK_COMMANDS.includes(command)) problems.push(`unknown command ${text}`);
  }
  return problems;
}

/** The programs agentic-factory check asks for, with their least versions. */
const PROGRAMS = (() => {
  const list = read("core", "bin", "daemon", "check.ts").match(/^const PROGRAMS = \[\n([\s\S]*?)^\];$/m);
  assert.ok(list, "check.ts has a constant PROGRAMS");
  return Object.fromEntries([...list[1].matchAll(/name: "([^"]+)", least: "([^"]+)"/g)].map(([, name, least]) => [name, least]));
})();
/** Those in the table of a page: | `git` | 2.38.0 | … */
const versionsOf = (markdown) =>
  Object.fromEntries([...parse(markdown).prose.matchAll(/^\| `([^`]+)` \| (\d[\d.]*) \|/gm)].map(([, name, least]) => [name, least]));

const notLinked = (start, pages) => pages.filter((page) => !linksOf(start).targets.includes(page));
const linksGuideOnTop = (readme) => linksOf(readme.split(/^## /m)[0]).targets.includes("docs/README.md");

describe("user guide", () => {
  for (const name of [START, ...PAGES]) {
    test(`docs/${name}: links, images, diagrams, skills and commands`, () => {
      assert.deepEqual(problemsOf(read("docs", name), name), []);
    });
  }

  test("the start page links every page", () => {
    assert.ok(PAGES.length > 0, "the guide has pages");
    assert.deepEqual(notLinked(read("docs", START), PAGES), []);
  });

  test("the setup page asks for the versions check and package.json ask for", () => {
    const versions = versionsOf(read("docs", "03-einrichten.md"));
    assert.deepEqual(versions, PROGRAMS);
    assert.equal(`>=${versions.bun}`, JSON.parse(read("package.json")).engines.bun);
  });

  test("the README links the start page before its first section", () => {
    assert.ok(linksGuideOnTop(read("README.md")));
  });
});

describe("the checks of the user guide", () => {
  const diagram = (...lines) => ["```mermaid", ...lines, "```"].join("\n");
  const title = "accTitle: Titel";
  const description = "accDescr: Beschreibung";

  const faults = [
    ["dead link", "[Seite](99-fehlt.md)", "dead link 99-fehlt.md"],
    ["dead anchor in the page", "# Da\n[Text](#weg)", "dead anchor #weg"],
    ["dead anchor in another file", "[Text](../README.md#weg)", "dead anchor ../README.md#weg"],
    ["anchor of a heading in code", "```bash\n# weg\n```\n[Text](#weg)", "dead anchor #weg"],
    ["empty alternative text", "![](../README.md)", "no alternative text for ../README.md"],
    ["diagram without title", diagram("flowchart LR", description, "a --> b"), "flowchart without accTitle"],
    ["diagram without description", diagram("sequenceDiagram", title, "A->>B: x"), "sequenceDiagram without accDescr"],
    ["diagram with an empty title", diagram("flowchart LR", "accTitle:", description, "a --> b"), "flowchart without accTitle"],
    ["diagram with an empty description", diagram("flowchart LR", title, "accDescr: ", "a --> b"), "flowchart without accDescr"],
    ["diagram with an empty description in braces", diagram("flowchart LR", title, "accDescr {", "}", "a --> b"), "flowchart without accDescr"],
    ["diagram of another kind", diagram("pie", title, description), "diagram of the kind pie"],
    ["unknown skill", "Rufe `/create-nothing` auf.", "unknown skill /create-nothing"],
    ["unknown skill in a diagram", diagram("flowchart LR", title, description, 'a["Plan<br/>/create-nothing"]'), "unknown skill /create-nothing"],
    ["unknown command of agentic-factory", "`agentic-factory restart`", "unknown command agentic-factory restart"],
    ["unknown command of task.ts", "```bash\nbun .agentic-factory/bin/task.ts close x\n```", "unknown command task.ts close"],
  ];
  for (const [name, markdown, problem] of faults) {
    test(`find: ${name}`, () => assert.deepEqual(problemsOf(markdown), [problem]));
  }

  test("accept a correct page", () => {
    assert.deepEqual(problemsOf([
      "# Was prüft die CI?", "## Schritt", "## Schritt",
      "[a](#was-prüft-die-ci) [b](#schritt-1) [c](../README.md#requirements) [d](https://example.com/x#y) ![Bild](../README.md)",
      "`/create-plan 60`, `/etc/wsl.conf`, `tasks/<slug>/`, `Bash(*/gh *)`, `[kein Link](weg.md)`",
      "`agentic-factory check`, `systemctl --user restart agentic-factory`, `task.ts list`",
      diagram("---", "config:", "  layout: dagre", "---", "flowchart TB", title, description, "a --> b"),
      diagram("stateDiagram-v2", title, "accDescr {", "  Beschreibung", "}", "[*] --> a"),
    ].join("\n")), []);
  });

  test("read the least versions from a table, and nothing else", () => {
    const table = ["| Programm | Mindestens |", "|---|---|", "| `git` | 2.38.0 | Repos |", "| `twg` | geprüft mit 1.6.3 | Jira |"].join("\n");
    assert.deepEqual(versionsOf(`${table}\n\`\`\`text\n| \`jq\` | 1.6.0 |\n\`\`\``), { git: "2.38.0" });
  });

  test("find a page the start page leaves out, and a README without the link on top", () => {
    assert.deepEqual(notLinked("[1](01-a.md) `[2](02-b.md)`", ["01-a.md", "02-b.md"]), ["02-b.md"]);
    assert.equal(linksGuideOnTop("# Titel\n[Doku](docs/README.md)\n## Rest"), true);
    assert.equal(linksGuideOnTop("# Titel\n## Rest\n[Doku](docs/README.md)"), false);
  });
});
