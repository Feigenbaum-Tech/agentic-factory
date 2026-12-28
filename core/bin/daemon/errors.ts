import { ScriptError } from "../shared/errors.ts";

/** What keeps a command of the daemon from working. */
export class DaemonError extends ScriptError {}

/** An invalid command line; the only error that is printed with the usage line. */
export class DaemonUsageError extends DaemonError {}
