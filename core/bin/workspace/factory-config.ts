import { isObject } from "../shared/files.ts";
import { STATE_DIR } from "./config.ts";
import { WorkspaceError } from "./errors.ts";
import { nonEmpty, sameKeys } from "./test-management.ts";

export const FACTORY_CONFIG_PATH = `${STATE_DIR}/config.json`;

/** The states a ticket has for the factory; only the config knows what the ticket tool calls them. */
export const TICKET_STATES = ["ready", "running", "review", "blocked"] as const;

export type TicketState = (typeof TICKET_STATES)[number];
export type FactoryConfig = {
  schema_version: 1;
  factory: {
    session_minutes: number; idle_minutes: number;
    /** repository: its name in workspace.json. */
    tracker: { type: "github"; repository: string; states: Record<TicketState, { label: string; description: string }> };
  };
};

const isMinutes = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 0;

/** Validate config.json; return it unchanged. Unknown fields are refused, so that no login ends up here unnoticed. */
export function validateFactoryConfig(value: unknown): FactoryConfig {
  const fields = (part: unknown, name: string, keys: readonly string[]): Record<string, unknown> => {
    if (!isObject(part) || !sameKeys(part, keys)) throw new WorkspaceError(`${name} requires exactly the fields ${keys.join(", ")}`);
    return part;
  };
  const config = fields(value, "factory config", ["schema_version", "factory"]);
  if (config.schema_version !== 1) throw new WorkspaceError("factory config schema_version must be 1");
  const factory = fields(config.factory, "factory", ["session_minutes", "idle_minutes", "tracker"]);
  for (const key of ["session_minutes", "idle_minutes"]) {
    if (!isMinutes(factory[key])) throw new WorkspaceError(`factory.${key} must be a whole number from 1`);
  }
  const tracker = fields(factory.tracker, "factory.tracker", ["type", "repository", "states"]);
  if (tracker.type !== "github") throw new WorkspaceError("factory.tracker.type must be github");
  if (!nonEmpty(tracker.repository)) throw new WorkspaceError("factory.tracker.repository must be a repository name from workspace.json");
  const states = fields(tracker.states, "factory.tracker.states", TICKET_STATES);
  const labels = TICKET_STATES.map((state) => {
    const { label, description } = fields(states[state], `factory.tracker.states.${state}`, ["label", "description"]);
    // GitHub separates the labels of a question with commas.
    if (!nonEmpty(label) || label !== label.trim() || label.includes(",")) {
      throw new WorkspaceError(`factory.tracker.states.${state}.label must be a label name without a comma or outer spaces`);
    }
    if (typeof description !== "string") throw new WorkspaceError(`factory.tracker.states.${state}.description must be a text`);
    return label.toLowerCase();
  });
  if (new Set(labels).size !== labels.length) throw new WorkspaceError("factory.tracker.states must have a different label for each state");
  return value as FactoryConfig;
}
