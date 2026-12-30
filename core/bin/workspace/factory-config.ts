import { isObject } from "../shared/files.ts";
import { STATE_DIR } from "../shared/state-dir.ts";
import { readSetting } from "../shared/team-settings.ts";
import { WorkspaceError } from "./errors.ts";
import { sameKeys } from "./test-management.ts";
import { validateTracker } from "./tracker-config.ts";
import type { TrackerConfig } from "./tracker-config.ts";

export const FACTORY_CONFIG_PATH = `${STATE_DIR}/config.json`;

export type FactoryConfig = {
  schema_version: 2;
  factory: { session_minutes: number; idle_minutes: number; tracker: TrackerConfig };
};

const isMinutes = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 0;

/** Validate config.json; return it unchanged. Unknown fields are refused, so that no login ends up here unnoticed. */
export function validateFactoryConfig(value: unknown): FactoryConfig {
  const fields = (part: unknown, name: string, keys: readonly string[]): Record<string, unknown> => {
    if (!isObject(part) || !sameKeys(part, keys)) throw new WorkspaceError(`${name} requires exactly the fields ${keys.join(", ")}`);
    return part;
  };
  const config = fields(value, "factory config", ["schema_version", "factory"]);
  if (config.schema_version !== 2) throw new WorkspaceError("factory config schema_version must be 2; let /setup write the file anew");
  const factory = fields(config.factory, "factory", ["session_minutes", "idle_minutes", "tracker"]);
  for (const key of ["session_minutes", "idle_minutes"]) {
    if (!isMinutes(factory[key])) throw new WorkspaceError(`factory.${key} must be a whole number from 1`);
  }
  validateTracker(factory.tracker);
  return value as FactoryConfig;
}

/** The valid config.json of this Documentation Repo, or null without one. */
export function readFactoryConfig(root: string): FactoryConfig | null {
  const value = readSetting(root, "config.json");
  return value === null ? null : validateFactoryConfig(value);
}
