import type { ScriptErrors } from "./schemas";

/** That there were errors in the addon's scripts. How many is said apart (`scriptErrorsSoFar`): it grows. */
export const SCRIPT_ERRORS = "Script errors in the addon since the server started";

/** "3 script errors so far", or "At least 3 …" when the host did not read all of the log. */
export const scriptErrorsSoFar = ({ count, partial }: ScriptErrors): string =>
  `${partial ? "At least " : ""}${count} script error${count === 1 ? "" : "s"} so far`;

/** What the newest one was, where, and what it means for the match. */
export const scriptErrorText = (last: NonNullable<ScriptErrors["last"]>): string =>
  `${last.reason} (${last.file}:${last.line}). The game goes on: an error ends only the function it happens in.`;
