// Bugs the models found and the product still has. Each is marked with
// `knownBug` where a model meets it, so the suite stays green and a trial that
// runs into one ends quietly; `--masks run` reports them instead. The pull
// request that added the model describes each one with its replay token.

const FOUND_IN = "https://github.com/Reidond/stavka/pull/59";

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
 * Two writes of one JSON file by the host agent at once: `writeJson` writes
 * `<file>.<pid>.tmp` and renames it over the file, and the temporary name is
 * the same for every write of that file in the process. The second rename
 * finds no temporary file, and the request fails 500 `INTERNAL` ("could not
 * read or write its data directory") after the agent has acted. The lock
 * race above is how two installs come to write the install state together.
 */
export const TEMP_COLLISION = "json-write-temp-collision";
export const TEMP_COLLISION_ISSUE = `host agent writeJson temporary name shared by concurrent writes; ${FOUND_IN}`;

/**
 * An operator request whose body the contract refuses is answered 400 with an
 * empty body, not the `{ error: { code: "BAD_REQUEST", message } }` that
 * `@stavka/operator-api` declares for 400 (`OperatorBadRequest`).
 */
export const BARE_400 = "operator-400-without-envelope";
export const BARE_400_ISSUE = `operator API 400 without its envelope; ${FOUND_IN}`;
