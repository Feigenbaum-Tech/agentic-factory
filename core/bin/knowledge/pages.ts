// The pages of the knowledge bundle with what their frontmatter says.
import { readFileSync, readdirSync } from "node:fs";
import type { Dirent } from "node:fs";
import { join } from "node:path";

import { isObject } from "../shared/files.ts";

export const KNOWLEDGE_DIR = "knowledge";

/** folder: from the root of the repository, for example knowledge/notes. */
export type Page = { folder: string; name: string; description: string; draft: boolean };

/** Part of Bun since 1.2.21; the types of the project are those of Node. */
declare const Bun: { YAML: { parse(text: string): unknown } };

/** Files of the bundle that are no pages. */
const NO_PAGES = ["index.md", "log.md"];
const FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** The page, or null for a file without a type, one that is deprecated and one that cannot be read. */
function readPage(root: string, folder: string, name: string): Page | null {
  try {
    const block = FRONTMATTER.exec(readFileSync(join(root, folder, name), "utf8"));
    const meta = block && Bun.YAML.parse(block[1]);
    if (!isObject(meta) || typeof meta.type !== "string" || !meta.type.trim() || meta.status === "deprecated") return null;
    const description = typeof meta.description === "string" ? meta.description.replace(/\s+/g, " ").trim() : "";
    return { folder, name, description, draft: meta.status === "draft" };
  } catch {
    return null;
  }
}

/** Every valid page below knowledge/, by folder and name. A folder that cannot be read has none. */
export function readPages(root: string, folder = KNOWLEDGE_DIR): Page[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(join(root, folder), { withFileTypes: true });
  } catch {
    return [];
  }
  entries = entries.filter(({ name }) => !name.startsWith(".")).sort((a, b) => (a.name < b.name ? -1 : 1));
  const pages = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".md") && !NO_PAGES.includes(entry.name))
    .map(({ name }) => readPage(root, folder, name)).filter((page) => page !== null);
  return [...pages, ...entries.filter((entry) => entry.isDirectory()).flatMap(({ name }) => readPages(root, `${folder}/${name}`))];
}
