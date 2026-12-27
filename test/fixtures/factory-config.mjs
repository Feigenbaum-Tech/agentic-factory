/** A valid .agentic-toolkit/config.json whose tickets are in this repository of workspace.json. */
export const factoryConfig = (repository = "team-docs") => ({
  schema_version: 1,
  factory: {
    session_minutes: 120,
    idle_minutes: 30,
    tracker: {
      type: "github", repository,
      states: Object.fromEntries(["ready", "running", "review", "blocked"].map((state) => [state, { label: `factory:${state}`, description: state }])),
    },
  },
});
