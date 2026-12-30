// Which step follows for a task, and who starts it. A person chooses the workflow; without one a
// task counts as freestyle, and there the factory starts nothing. Steps may be left out: only the
// state of the task counts. Pure functions, so task.ts list and the factory give the same answer.

import type { TaskState } from "./status.ts";

export const WORKFLOWS = ["rpi", "prd", "freestyle"] as const;
export type Workflow = (typeof WORKFLOWS)[number];

/** skill: what the step begins with; none where a run goes on with work it has begun. */
export type Step = { state: TaskState; by: "factory" | "human"; skill?: string };

/** The states with a step after them that is not only a person's acceptance. */
type Working = Exclude<TaskState, "acceptance" | "done" | "blocked" | "cancelled">;

export function isWorkflow(value: unknown): value is Workflow {
  const workflows: readonly unknown[] = WORKFLOWS;
  return workflows.includes(value);
}

const factory = (state: TaskState, skill?: string): Step => ({ state, by: "factory", ...(skill && { skill }) });
const human = (state: TaskState, skill: string): Step => ({ state, by: "human", skill });

/** By the state of the task: the step that is next, or the one that goes on. */
const NEXT: Record<Exclude<Workflow, "freestyle">, Record<Working, Step>> = {
  rpi: {
    captured: factory("questions", "create-research-questions"),
    questions: factory("research", "create-research"),
    research: factory("design", "create-design-discussion"),
    design: human("plan", "create-plan"),
    // A person can write an outline first, and can release it without a plan.
    outline: factory("implementing", "implement-outline"),
    plan: factory("implementing", "implement-plan"),
    implementing: factory("implementing"),
    review: factory("review"),
    pr: factory("pr"),
    // Only after a change of the workflow.
    prd: human("plan", "create-plan"),
    "tech-design": human("plan", "create-plan"),
  },
  prd: {
    captured: factory("questions", "create-research-questions"),
    questions: factory("research", "create-research"),
    research: human("prd", "create-prd"),
    prd: human("tech-design", "create-tech-design"),
    "tech-design": human("outline", "create-structure-outline"),
    outline: factory("implementing", "implement-outline"),
    implementing: factory("implementing"),
    review: factory("review"),
    pr: factory("pr"),
    // Only after a change of the workflow. A plan does not count here.
    design: human("tech-design", "create-tech-design"),
    plan: factory("implementing", "implement-outline"),
  },
};

/** What follows for a task at this state; null for freestyle and where no step follows. */
export function nextStep(workflow: Workflow, state: TaskState): Step | null {
  if (workflow === "freestyle") return null;
  const steps: Partial<Record<TaskState, Step>> = NEXT[workflow];
  return steps[state] ?? null;
}

/** For a person who starts every step. */
const BY_HAND: Readonly<Partial<Record<TaskState, string>>> = {
  captured: "/create-research",
  questions: "/create-research",
  research: "/create-design-discussion",
  prd: "/create-tech-design",
  design: "Clear the questions, then /create-structure-outline",
  "tech-design": "/create-structure-outline",
  outline: "/create-plan",
  plan: "Approve the plan, then task.ts start",
  implementing: "Continue with task.ts start",
  review: "Fix the open defects of the review if there are any, then continue with agentic-factory run",
  pr: "Continue with agentic-factory run, or review and merge the pull request",
  acceptance: "Accept it, then set the state to done",
};

/** What to do next, for task.ts list and the messages of the factory; "" where nothing follows. */
export function nextText(workflow: Workflow, state: TaskState): string {
  const step = nextStep(workflow, state);
  if (!step || state === "review" || state === "pr") return BY_HAND[state] ?? "";
  if (step.by === "human") return `${state === "design" ? "Clear the questions, then " : ""}/${step.skill}`;
  if (state === "implementing") return "Continue with agentic-factory run";
  if (step.state !== "implementing") return `Release it, then the factory goes on with: ${step.state}`;
  const outline = step.skill === "implement-outline";
  return `Approve the ${outline ? "outline" : "plan"} and release it for the factory${workflow === "rpi" && outline ? ", or /create-plan" : ""}`;
}
