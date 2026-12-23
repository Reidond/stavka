import type { ScriptErrors } from "@stavka/host-api";

import type { RawLogLine } from "./podman";

/**
 * An error in a script, as game 1.9.0 writes it to the server's output:
 *
 *     SCRIPT    (E): Virtual Machine Exception
 *
 *     Reason: NULL pointer to instance. Variable 'group'
 *
 *     Class:      'StavkaRuntime'
 *     Function: 'Fail'
 *     Stack trace:
 *     scripts/Game/Stavka/StavkaRuntime.c:467 Function Fail
 *     scripts/Game/Stavka/StavkaRuntime.c:292 Function Response
 *
 * Only its first line is a log line of its own; the next one ends it.
 */
const BEGINS = /^\s*SCRIPT\s*\(E\)\s*:\s*Virtual Machine Exception\s*$/;
const LOG_LINE = /^\s*[A-Z]{2,}\s*(?:\([A-Z]\)\s*)?:/;
const REASON = /^Reason: (.+)$/;
/** The development-only addon's scripts are in `scripts/Game/StavkaTools/`, which this is not. */
const ADDON_SCRIPT = /^(scripts\/Game\/Stavka\/[\w./-]{1,100}\.c):(\d{1,9})(?!\d)/;

const MAX_REASON_LENGTH = 200;

/** What the agent keeps of the errors between two reads of the log of one server process. */
export interface ErrorScan extends ScriptErrors {
  /** The error the last line read belongs to, until its stack names one of the addon's scripts. */
  readonly open: { readonly at_ms: number | null; readonly reason: string } | null;
}

export const NO_ERRORS: ErrorScan = { count: 0, partial: false, last: null, open: null };

/** Lines were not read, those that end the open error perhaps among them. */
export const withGap = (known: ErrorScan): ErrorScan => ({ ...known, partial: true, open: null });

/** One log line, which must not have been applied before. */
export const applyErrorLine = (known: ErrorScan, { atMs, text }: RawLogLine): ErrorScan => {
  if (BEGINS.test(text)) {
    return { ...known, open: { at_ms: atMs, reason: "Virtual Machine Exception" } };
  }
  const { open } = known;
  if (open === null) return known;
  if (LOG_LINE.test(text)) return { ...known, open: null };
  const reason = REASON.exec(text)?.[1];
  if (reason !== undefined) {
    return { ...known, open: { ...open, reason: reason.slice(0, MAX_REASON_LENGTH) } };
  }
  const [, file, line] = ADDON_SCRIPT.exec(text) ?? [];
  if (file === undefined) return known;
  return {
    ...known,
    count: known.count + 1,
    last: { ...open, file, line: Number(line) },
    open: null,
  };
};
