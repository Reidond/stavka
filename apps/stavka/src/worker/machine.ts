import { Effect, Redacted } from "effect";

const encoder = new TextEncoder();

const digest = (value: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", encoder.encode(value))).pipe(
    Effect.map((buffer) => new Uint8Array(buffer)),
  );

/**
 * Compare two secrets without leaking where they differ: both are hashed to
 * 32 bytes first, so neither the length nor the position of a mismatch changes
 * the work done.
 */
export const constantTimeEqual = (provided: string, expected: string): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const [left, right] = yield* Effect.all([digest(provided), digest(expected)]);
    let difference = 0;
    for (let index = 0; index < left.length; index += 1) {
      difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
    }
    return difference === 0 && provided.length > 0 && expected.length > 0;
  });

const bearerOf = (authorization: string | undefined): string | undefined => {
  if (authorization === undefined || !authorization.startsWith("Bearer ")) return undefined;
  const token = authorization.slice(7);
  return token.length > 0 ? token : undefined;
};

/** True only for `Authorization: Bearer <the machine bearer>`. */
export const authorizeMachine = (
  authorization: string | undefined,
  expected: Redacted.Redacted<string>,
): Effect.Effect<boolean> => {
  const provided = bearerOf(authorization);
  // A missing header still hashes, so its timing matches a wrong token.
  return constantTimeEqual(provided ?? "", Redacted.value(expected)).pipe(
    Effect.map((equal) => equal && provided !== undefined),
  );
};
