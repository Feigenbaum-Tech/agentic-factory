// The runs a person starts: `run` brings a task to its pull request, `implement` and `review` do
// one step of it, `maintain` takes care of the knowledge. They work in the Documentation Repo of the current folder, also one that was not
// added, with or without the service, and write their logs where the service looks for them.

import type { Env } from "../factory/command.ts";
import { runImplement } from "../factory/implement.ts";
import { asProblem } from "../factory/run-end.ts";
import { reviewText } from "../factory/review-text.ts";
import { runReview } from "../factory/review.ts";
import { runLog, sessionEntries } from "../factory/run-log.ts";
import { runTask } from "../factory/run-task.ts";
import { runExit, runText } from "../factory/run-text.ts";
import { taskExit, taskText } from "../factory/task-text.ts";
import type { Out } from "../shared/output.ts";
import { documentationWorkspace } from "../task/start.ts";
import { TrackerError } from "../tracker/tracker.ts";
import { readFactoryConfig } from "../workspace/factory-config.ts";
import { contractFinding } from "./contract.ts";
import { DaemonError } from "./errors.ts";
import { refuseInSession, runsOf } from "./home.ts";
import { runningFactory } from "./lock.ts";
import { showCare } from "./knowledge-ticket.ts";
import { maintain, maintainText } from "./maintain.ts";
import { documentationRoot, openWorkspace } from "./registry.ts";
import { knownMaintenance } from "./reservation.ts";
import { readState } from "./state-file.ts";

export const BY_HAND = ["run", "implement", "review"] as const;

/** The state names no folder when an older version runs: then its run can be in this one. */
function refuseBesideFactory(env: Env, folder: string) {
  const run = runningFactory(env) && readState(env)?.runs.find((item) => !item.ended && (item.folder ?? folder) === folder);
  if (run) throw new DaemonError(`the factory works on ${run.ticket} in ${folder}; wait for its end, see: agentic-factory status`);
}

function refuseContract(env: Env, folder: string) {
  const contract = contractFinding(folder, env);
  if (!contract.ok) throw new DaemonError(`${contract.what}; ${contract.fix}`);
}

/** Beside the service, which works in other worktrees. Exit code: 0 done, 1 any other end; a thrown ScriptError did not begin or did not push. */
export async function maintainByHand(cwd: string, env: Env): Promise<number> {
  refuseInSession(env, "maintain");
  const folder = documentationRoot(cwd);
  refuseContract(env, folder);
  const out: Out = (text) => { process.stdout.write(text); };
  // Without a config there is no ticket; one that cannot be used stops it here.
  const workspace = readFactoryConfig(folder) && openWorkspace(folder);
  const result = await maintain(folder, env, { out });
  out(maintainText(result));
  if (workspace && !("reason" in result)) {
    try {
      const done = await showCare(runsOf(env, folder), workspace.tracker, await knownMaintenance(workspace.docs));
      if (done) out(`  ticket: ${done}\n`);
    } catch (error) {
      out(`warning: the ticket about the knowledge: ${asProblem(error)}${error instanceof TrackerError && error.passing ? "; the service tries it again" : ""}\n`);
    }
  }
  return "reason" in result || result.outcome === "failed" ? 1 : 0;
}

/** phase: only for implement. Exit code: 0 done, 1 any other end; a thrown ScriptError is a run that did not start. */
export async function runByHand(command: (typeof BY_HAND)[number], slug: string, { phase, json }: { phase: number | undefined; json: boolean }, cwd: string, env: Env): Promise<number> {
  refuseInSession(env, command);
  // First: in any other repository the advice to update the skills would be wrong.
  const { main: folder } = await documentationWorkspace(cwd, command === "review" ? "review" : "run");
  refuseContract(env, folder);
  refuseBesideFactory(env, folder);
  // With --json, stdout carries the result only and the report goes to stderr.
  const out: Out = (text) => { (json ? process.stderr : process.stdout).write(text); };
  const runs = runsOf(env, folder);
  const end = (result: object, text: string) => { process.stdout.write(json ? `${JSON.stringify(result)}\n` : text); };
  if (command === "run") {
    const result = await runTask(cwd, slug, { runs }, { out });
    end(result, taskText(slug, result));
    return taskExit(result);
  }
  // As in the log of runTask: so the service continues the session once this process is gone, and leaves it alone until then.
  const entries = sessionEntries(runLog(runs, slug), command, { ...(phase !== undefined && { phases: [phase] }), resumed: false });
  if (command === "implement") {
    const result = await runImplement(cwd, slug, { runs, phase }, { out, onStart: entries.started });
    entries.ended(result);
    end(result, runText(slug, result));
    return runExit(result);
  }
  const result = await runReview(cwd, slug, { runs }, { out, onStart: entries.started });
  entries.ended(result);
  end(result, reviewText(slug, result));
  return runExit(result);
}
