// The runs a person starts: `run` brings a task to its pull request, `implement` and `review` do
// one step of it. They work in the Documentation Repo of the current folder, also one that was not
// added, with or without the service, and write their logs where the service looks for them.

import type { Env } from "../factory/command.ts";
import { runLog, sessionEntries } from "../factory/run-log.ts";
import { runTask } from "../factory/run-task.ts";
import { taskExit, taskText } from "../factory/task-text.ts";
import type { Out } from "../shared/output.ts";
import { reviewText } from "../task/review-text.ts";
import { runReview } from "../task/review.ts";
import { runExit, runText } from "../task/run-text.ts";
import { runImplement } from "../task/run.ts";
import { mainRoot } from "../workspace/context.ts";
import { contractFinding } from "./contract.ts";
import { DaemonError } from "./errors.ts";
import { refuseInSession, runsOf } from "./home.ts";
import { runningFactory } from "./lock.ts";
import { readState } from "./state-file.ts";

export const BY_HAND = ["run", "implement", "review"] as const;

/** The state names no folder when an older version runs: then its run can be in this one. */
function refuseBesideFactory(env: Env, folder: string) {
  const run = runningFactory(env) && readState(env)?.runs.find((item) => !item.ended && (item.folder ?? folder) === folder);
  if (run) throw new DaemonError(`the factory works on ${run.ticket} in ${folder}; wait for its end, see: agentic-factory status`);
}

/** phase: only for implement. Exit code: 0 done, 1 any other end; a thrown ScriptError is a run that did not start. */
export async function runByHand(command: (typeof BY_HAND)[number], slug: string, { phase, json }: { phase: number | undefined; json: boolean }, cwd: string, env: Env): Promise<number> {
  refuseInSession(env, command);
  const folder = mainRoot(cwd);
  const contract = contractFinding(folder);
  if (!contract.ok) throw new DaemonError(`${contract.what}; ${contract.fix}`);
  refuseBesideFactory(env, folder);
  // With --json, stdout carries the result only and the report goes to stderr.
  const out: Out = (text) => { (json ? process.stderr : process.stdout).write(text); };
  const runs = runsOf(env, folder);
  const heading = `factory ${command}`;
  const end = (result: object, text: string) => { process.stdout.write(json ? `${JSON.stringify(result)}\n` : text); };
  if (command === "run") {
    const result = await runTask(cwd, slug, { runs }, { out });
    end(result, taskText(slug, result));
    return taskExit(result);
  }
  // As in the log of runTask: so the service continues the session once this process is gone, and leaves it alone until then.
  const entries = sessionEntries(runLog(runs, slug), command, { ...(phase !== undefined && { phases: [phase] }), resumed: false });
  if (command === "implement") {
    const result = await runImplement(cwd, slug, { runs, heading, phase }, { out, onStart: entries.started });
    entries.ended(result);
    end(result, runText(slug, result, heading));
    return runExit(result);
  }
  const result = await runReview(cwd, slug, { runs, heading }, { out, onStart: entries.started });
  entries.ended(result);
  end(result, reviewText(slug, result, heading));
  return runExit(result);
}
