import { ScriptError } from "../shared/errors.ts";
import { TaskError } from "../task/errors.ts";

/** A wrong argument of the caller. Everything that goes wrong in a session is a result instead. */
export class FactoryError extends ScriptError {}

/** origin did not answer, so the same call can succeed later. */
export class NoAnswerError extends TaskError {}
