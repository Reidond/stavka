import { Duration, Effect, Result } from "effect";

import { CliFailure, failure, isTransient, NETWORK_HINT } from "./failure";
import { explain } from "./output";

/**
 * A read with no answer is given up after this long, so a dead connection does
 * not hold a command. Longer than the app itself waits for the game host (15 s).
 */
const READ_TIMEOUT = Duration.seconds(20);

/** How long a command that follows something keeps trying while nothing answers. */
const OUTAGE_LIMIT = Duration.minutes(2);

/**
 * One read of a command that follows something on the deployment. What it
 * follows goes on without it, so a network that drops for a moment is waited
 * out instead of ending the command as if the check, the install or the
 * session had failed. `goesOn` says how to read it later, for a command that
 * does have to give up.
 */
export const followRead = <A, R>(
  read: Effect.Effect<A, CliFailure, R>,
  options: { readonly every: Duration.Duration; readonly goesOn?: string },
) =>
  Effect.gen(function* () {
    let lostAt: number | null = null;
    while (true) {
      const answer = yield* read.pipe(
        Effect.timeoutOrElse({
          duration: READ_TIMEOUT,
          orElse: () =>
            Effect.fail(
              failure(
                "failure",
                "REQUEST_FAILED",
                `No answer within ${Duration.toSeconds(READ_TIMEOUT)} s.`,
                NETWORK_HINT,
              ),
            ),
        }),
        Effect.result,
      );
      if (Result.isSuccess(answer)) {
        if (lostAt !== null) yield* explain("Reading again.");
        return answer.success;
      }
      const error = answer.failure;
      const now = Date.now();
      if (
        !isTransient(error) ||
        (lostAt !== null && now - lostAt > Duration.toMillis(OUTAGE_LIMIT))
      ) {
        const { kind, code, message, detail } = error;
        const hint = [error.hint, options.goesOn].filter((line) => line !== undefined).join("\n");
        return yield* new CliFailure({
          kind,
          code,
          message,
          ...(hint === "" ? {} : { hint }),
          ...(detail === undefined ? {} : { detail }),
        });
      }
      if (lostAt === null) {
        lostAt = now;
        yield* explain(
          `${error.message} (${error.code}) Trying again for up to ${Duration.toMinutes(OUTAGE_LIMIT)} min.`,
        );
      }
      yield* Effect.sleep(options.every);
    }
  });
