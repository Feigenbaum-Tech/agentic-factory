// The shared management record .agentic-factory/managed.json (versioned) and the content hash it stores.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { TOOLKIT_ROOT } from "../profiles.ts";
import { isObject } from "../../core/bin/shared/files.ts";
import { InvalidRecord } from "./errors.ts";
import { RECORD_PATH, isSymlink, readCurrent, resolveDestination, validatedRelativePath } from "./paths.ts";
import { readJsonFile } from "./strict-json.ts";
import { writeBytes } from "./write-bytes.ts";

export const STATE_PROFILE_ID = "agentic-factory";
const SCHEMA_VERSION = 1;
export type RecordEntry = { profile_id: string; output_sha256: string };
export type ManagedRecord = Map<string, RecordEntry>;

function readToolkitVersion(): string {
  const manifest: unknown = JSON.parse(readFileSync(join(TOOLKIT_ROOT, "package.json"), "utf8"));
  if (!isObject(manifest) || typeof manifest.version !== "string") throw new Error("package.json has no version");
  return manifest.version;
}

export const TOOLKIT_VERSION = readToolkitVersion();

export function sha256(content: Buffer | string): string {
  return createHash("sha256").update(content).digest("hex");
}

function validatedEntry(relative: string, entry: unknown): RecordEntry {
  if (!isObject(entry)) throw new InvalidRecord(`duplicate or invalid ownership entry: ${relative}`);
  const profileId = entry.profile_id;
  const digest = entry.output_sha256;
  if (typeof profileId !== "string" || !profileId) {
    throw new InvalidRecord(`missing profile id for ${relative}`);
  }
  if (typeof digest !== "string" || !/^[0-9a-fA-F]{64}$/.test(digest)) {
    throw new InvalidRecord(`invalid output hash for ${relative}`);
  }
  return { profile_id: profileId, output_sha256: digest };
}

/** Load and validate .agentic-factory/managed.json: the managed files and the IDs of the shared entries. */
function readRecord(root: string): { files: ManagedRecord; entries: string[] } {
  const recordPath = join(root, ...RECORD_PATH.split("/"));
  if (!existsSync(recordPath) && !isSymlink(recordPath)) return { files: new Map(), entries: [] };
  const stat = lstatSync(recordPath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new InvalidRecord("management record must be a regular file");
  }
  const data = readJsonFile(recordPath, "management record");
  if (!isObject(data)) throw new InvalidRecord("management record must be an object");
  for (const key of Object.keys(data)) {
    if (!["schema_version", "toolkit_version", "entries", "files"].includes(key)) {
      throw new InvalidRecord(`unknown management record field: ${key}`);
    }
  }
  if (data.schema_version !== SCHEMA_VERSION) throw new InvalidRecord("unsupported management record schema");
  if (typeof data.toolkit_version !== "string" || !data.toolkit_version) {
    throw new InvalidRecord("management record requires a toolkit_version");
  }
  const { entries = [] } = data;
  if (!Array.isArray(entries) || !entries.every((id) => typeof id === "string" && id)) {
    throw new InvalidRecord("management record entries must be a list of IDs");
  }
  if (!isObject(data.files)) throw new InvalidRecord("management record files must be an object");
  const validated: ManagedRecord = new Map();
  for (const [path, entry] of Object.entries(data.files)) {
    const relative = validatedRelativePath(path);
    if (validated.has(relative)) throw new InvalidRecord(`duplicate or invalid ownership entry: ${relative}`);
    validated.set(relative, validatedEntry(relative, entry));
  }
  return { files: validated, entries };
}

/** The managed files: Map destination -> entry. */
export const loadRecord = (root: string): ManagedRecord => readRecord(root).files;

/** IDs of the entries setup has once brought to files of the team (lib/shared-entries.ts). */
export const loadEntries = (root: string): string[] => readRecord(root).entries;

/** Serialize a record (Map or object of destination -> entry) deterministically; without IDs it has no field `entries`. */
export function serializeRecord(files: ManagedRecord | Record<string, unknown>, ids: readonly string[] = []): Buffer {
  const entries: [string, unknown][] = files instanceof Map ? [...files] : Object.entries(files);
  const normalized: Record<string, RecordEntry> = {};
  for (const [destination, entry] of entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const relative = validatedRelativePath(destination);
    normalized[relative] = validatedEntry(relative, entry);
  }
  const record = { schema_version: SCHEMA_VERSION, toolkit_version: TOOLKIT_VERSION, ...(ids.length && { entries: [...ids].sort() }), files: normalized };
  return Buffer.from(`${JSON.stringify(record, null, 2)}\n`, "utf8");
}

/** Write the shared record directly (used for partial-state recovery); return its bytes. */
export function saveRecord(root: string, files: ManagedRecord | Record<string, unknown>, ids: readonly string[] = []): Buffer {
  const content = serializeRecord(files, ids);
  const path = resolveDestination(root, RECORD_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeBytes(path, readCurrent(path), content);
  return content;
}
