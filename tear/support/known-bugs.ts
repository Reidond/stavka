// Bugs the models found and the product still has. Each is marked with
// `knownBug` where a model meets it, so the suite stays green and a trial that
// runs into one ends quietly; `--masks run` reports them instead. The pull
// request that added the model describes each one with its replay token.

const FOUND_IN = "found by the Tear models of the app and host agent (branch claude/tear-app-host)";

/**
 * Two operations that take the same lock of the host agent (two checks, two
 * server operations, the API and the CLI) are sometimes both admitted.
 * `acquireLock` creates the lock file with the `wx` flag and writes its content
 * in a second step; the other caller's `wx` fails, it reads the file while it
 * is still empty, takes it for an unreadable lock "whose holder is gone",
 * removes it and takes the lock as well. Which request wins is decided by the
 * file system's timing, so a trial runs into it only now and then.
 */
export const LOCK_RACE = "lock-acquire-race";
export const LOCK_RACE_ISSUE = `host agent lock acquire race; ${FOUND_IN}`;

/**
 * An operator request whose body the contract refuses is answered 400 with an
 * empty body, not the `{ error: { code: "BAD_REQUEST", message } }` that
 * `@stavka/operator-api` declares for 400 (`OperatorBadRequest`).
 */
export const BARE_400 = "operator-400-without-envelope";
export const BARE_400_ISSUE = `operator API 400 without its envelope; ${FOUND_IN}`;
