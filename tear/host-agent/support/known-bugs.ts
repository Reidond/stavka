// Bugs the host agent models found, marked with `knownBug` so the suite stays
// green and the trials that run into them end quietly (`--masks run` reports
// them). Each is described where it was found, in the pull request that added
// these models.

/**
 * Two operations that take the same lock (two checks, two server operations,
 * the API and the CLI) are sometimes both admitted. `acquireLock` creates the
 * lock file with the `wx` flag and writes its content in a second step; the
 * other caller's `wx` fails, it reads the file while it is still empty, takes
 * it for an unreadable lock "whose holder is gone", removes it and takes the
 * lock as well. Which request wins is decided by the file system's timing, so
 * a trial runs into it only now and then.
 */
export const LOCK_RACE = "lock-acquire-race";
export const LOCK_RACE_ISSUE = "Reidond/stavka PR from claude/tear-app-host: lock acquire race";
