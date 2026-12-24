import type { ScriptErrors } from "./schemas";

/** How many errors there were in the addon's scripts: "At least 3 script errors in the addon …". */
export const scriptErrorsTitle = ({ count, partial }: ScriptErrors): string =>
  `${partial ? "At least " : ""}${count} script error${count === 1 ? "" : "s"} in the addon since the server started`;

/** What the newest one was, where, and what it means for the match. */
export const scriptErrorText = (last: NonNullable<ScriptErrors["last"]>): string =>
  `${last.reason} (${last.file}:${last.line}). The game goes on: an error ends only the function it happens in.`;
