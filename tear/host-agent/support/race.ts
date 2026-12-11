// The lock race of the host agent (`../../support/known-bugs.ts`) lets two
// operations hold one lock, and what follows from that is not one failure but
// many: a second run beside the first, a lock released under a run, a state
// file written twice. A trial in which two requests of one round were both
// admitted ends as that known bug whatever invariant breaks first.
import { knownBug } from "@anomaly/tear/mbt";

import { LOCK_RACE, LOCK_RACE_ISSUE } from "../../support/known-bugs.ts";

/** `admitted`: the step each admitted request was sent in, by request. */
export const raced = (admitted: Readonly<Record<string, number>>): boolean => {
  const steps = Object.values(admitted);
  return steps.length !== new Set(steps).size;
};

export const underRace = async (
  admitted: Readonly<Record<string, number>>,
  body: () => void | Promise<void>,
): Promise<void> => {
  try {
    await body();
  } catch (failure) {
    if (raced(admitted)) knownBug(LOCK_RACE, { issue: LOCK_RACE_ISSUE });
    throw failure;
  }
};
